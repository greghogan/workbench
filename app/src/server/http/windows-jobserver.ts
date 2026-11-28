import { settleCleanup } from "../../core/diagnostics/diagnostic-errors.mjs";
import { lstatSync, mkdirSync, readdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { userConfigValues } from "../../core/configuration/user-config.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { workQueue } from "../../core/execution/checks/work-admission.mjs";
import { HostActivitySampler } from "../../core/execution/checks/host-activity.js";
import {
  IdleMonitor,
  configuredMachineAdmission,
  type MachineLease,
} from "../../core/execution/checks/machine-admission.js";
import { maximumJobserverWorkers } from "../../core/execution/checks/unix-jobserver-protocol.js";
import {
  windowsJobControl,
  windowsJobId,
  heartbeatTimeout,
  windowsJobPid,
  windowsJobProject,
  windowsJobSemaphore,
  windowsJobSid,
} from "../../core/execution/checks/windows-jobserver-protocol.js";
import { writeNew } from "../../core/runtime/file-publication.mjs";
import { readBoundedFile } from "../../core/runtime/file-reads.js";
import { isRecord } from "../../core/runtime/values.mjs";
import { userDirectory } from "../../core/storage/storage.js";
import { openWindowsWorkerSemaphore } from "./windows-worker-semaphore.js";

interface Claim {
  sid: string;
  pid: string;
  creation: string;
}
interface Connection {
  claim: Claim;
  stop: AbortController;
  seenAt: number;
  lease?: MachineLease;
  workers?: Awaited<ReturnType<typeof openWindowsWorkerSemaphore>>;
}
const receiptLimit = 4096;

function retainedClaims(directory: string): Map<string, Claim> {
  const entries = readdirSync(directory);
  if (entries.length > receiptLimit) throw new Error("Too many retained Windows machine job leases");
  return new Map(
    entries.map((id) => {
      if (!windowsJobId.test(id)) throw new Error("Invalid retained Windows machine job identifier");
      const data: unknown = JSON.parse(readBoundedFile(join(directory, id), 4096, "machine job lease").toString());
      if (
        !isRecord(data) ||
        typeof data.sid !== "string" ||
        !windowsJobSid.test(data.sid) ||
        typeof data.pid !== "string" ||
        !windowsJobPid.test(data.pid) ||
        typeof data.creation !== "string" ||
        !/^[1-9]\d{0,19}$/.test(data.creation)
      )
        throw new Error("Invalid retained Windows machine job lease");
      return [id, { sid: data.sid, pid: data.pid, creation: data.creation }];
    }),
  );
}

export function startWindowsJobserver(
  helper: string,
  generation: string,
  preferences: ReturnType<typeof userConfigValues>,
) {
  const directory = join(userDirectory("state"), "job-leases");
  mkdirSync(directory, { recursive: true });
  if (!lstatSync(directory).isDirectory()) throw new Error("The Windows machine job lease path is occupied");
  const recovered = retainedClaims(directory);
  const idle = new IdleMonitor();
  const admission = configuredMachineAdmission(preferences);
  const sampler = new HostActivitySampler();
  const connections = new Map<string, Connection>();
  const pending = new Set<Promise<unknown>>();
  function track<T>(operation: Promise<T>) {
    pending.add(operation);
    const remove = () => {
      pending.delete(operation);
    };
    void operation.then(remove, remove);
    return operation;
  }
  const stop = new AbortController();
  admission.observe({ memoryPressure: true });
  let failure: unknown;
  const unavailable = () => stop.signal.aborted || failure !== undefined;
  let workerPoolRecovering = false;
  const observe = async (id: string, pid: string, sid: string) => {
    const result = await windowsJobControl(helper, ["job-observe", id, pid, sid], stop.signal);
    const { creation, present, active } = result;
    if (
      typeof creation !== "string" ||
      !/^\d{1,20}$/.test(creation) ||
      typeof present !== "boolean" ||
      typeof active !== "number" ||
      !Number.isSafeInteger(active) ||
      active < 0
    )
      throw new Error("The Windows machine job supervisor returned an invalid process observation");
    return { creation, present, active };
  };
  const unconfirmed = new Set<string>();
  const drained = async (id: string, claim: Claim): Promise<boolean> => {
    try {
      const observation = await observe(id, claim.pid, claim.sid);
      unconfirmed.delete(id);
      return observation.creation !== claim.creation && observation.active === 0;
    } catch (error) {
      stop.signal.throwIfAborted();
      // Never free an unconfirmed lease. Retry only this observation and keep servicing the others.
      if (!unconfirmed.has(id)) {
        unconfirmed.add(id);
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Waiting,
          { operation: "confirm Windows job exit", id },
          error,
        );
      }
      return false;
    }
  };
  const monitoring = (async () => {
    while (!stop.signal.aborted) {
      if (!recovered.size && !connections.size) {
        admission.observe({ memoryPressure: true });
        await idle.wait(stop.signal);
        continue;
      }
      // A slow supervisor must not keep unrelated, confirmed exits in the pool.
      // The key snapshot belongs to this pass. Revalidate ownership across every observation.
      const ids = [...recovered.keys()];
      for (const [id, connection] of connections)
        if (performance.now() - connection.seenAt > heartbeatTimeout) ids.push(id);
      await workQueue(ids, { capacity: 4, signal: stop.signal }, async (id) => {
        const claim = recovered.get(id);
        if (claim) {
          if ((await drained(id, claim)) && recovered.get(id) === claim && !unavailable()) {
            unlinkSync(join(directory, id));
            recovered.delete(id);
          }
          return;
        }
        const connection = connections.get(id);
        if (!connection || performance.now() - connection.seenAt <= heartbeatTimeout) return;
        connection.stop.abort();
        if (connection.lease) {
          if (!(await drained(id, connection.claim)) || connections.get(id) !== connection || unavailable()) return;
          await connection.workers?.close();
          unlinkSync(join(directory, id));
          await connection.lease.release();
        }
        connections.delete(id);
      });
      const workers = [...connections.values()].filter(({ workers }) => workers);
      if (!workers.length) workerPoolRecovering = false;
      if (recovered.size || workerPoolRecovering || !connections.size) admission.observe({ memoryPressure: true });
      else admission.observe(await sampler.sample());
      if (!recovered.size && !workerPoolRecovering) {
        try {
          for (const connection of workers) {
            if (connection.stop.signal.aborted) continue;
            const action = admission.workerAction();
            if (action === "withdraw") await connection.workers?.withdraw();
            else if (action === "supply")
              await connection.workers?.supply(workers.length === 1 ? maximumJobserverWorkers : 1);
          }
        } catch (error) {
          stop.signal.throwIfAborted();
          workerPoolRecovering = true;
          admission.observe({ memoryPressure: true });
          for (const connection of workers) {
            connection.seenAt = Number.NEGATIVE_INFINITY;
            connection.stop.abort();
          }
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WebService,
            DiagnosticOutcome.Waiting,
            {},
            error,
            "Windows worker slot accounting needs recovery",
          );
        }
      }
      await delay(250, undefined, { signal: stop.signal });
    }
  })().catch((error: unknown) => {
    if (!stop.signal.aborted) {
      failure = error;
      admission.close();
      diagnostic(LogLevel.Error, DiagnosticOperation.WebService, DiagnosticOutcome.Failed, {}, error);
    }
  });

  return {
    async request(frame: string) {
      if (unavailable()) return { error: "Windows machine job admission is unavailable" };
      const [prefix, sid, operation, ...fields] = frame.split(" ");
      if (prefix !== "jobs" || !sid || !windowsJobSid.test(sid))
        return { error: "Invalid Windows machine job account" };
      if (operation === "probe" && !fields.length) return { state: "ready", generation };
      const [id, expected, project, pid, workerLimit, ...extra] = fields;
      if (!id || !windowsJobId.test(id) || expected !== generation || extra.length)
        return { error: "The Windows machine jobserver request is invalid or refers to a previous service" };
      const maximum = workerLimit === undefined ? undefined : Number(workerLimit);
      if (maximum !== undefined && (!/^[1-9]\d{0,3}$/.test(workerLimit ?? "") || maximum > maximumJobserverWorkers))
        return { error: "Invalid Windows worker limit" };
      let entry = connections.get(id);
      if (
        operation === "start" &&
        !entry &&
        project &&
        windowsJobProject.test(project) &&
        pid &&
        windowsJobPid.test(pid)
      ) {
        if (connections.size + recovered.size >= receiptLimit || recovered.has(id))
          return { error: "Windows machine job admission is full" };
        const process = await track(observe(id, pid, sid));
        // Ownership checks yield to other requests. Recheck the reservation before granting a slot.
        if (
          unavailable() ||
          connections.has(id) ||
          recovered.has(id) ||
          connections.size + recovered.size >= receiptLimit
        )
          return { error: "Windows machine job admission is unavailable" };
        if (!process.present || process.creation === "0" || process.active !== 0)
          return { error: "Could not confirm the caller's Windows job supervisor is awaiting admission" };
        const connection: Connection = {
          claim: { sid, pid, creation: process.creation },
          seenAt: performance.now(),
          stop: new AbortController(),
        };
        entry = connection;
        connections.set(id, connection);
        idle.wake();
        void track(
          admission
            .acquire(project, connection.stop.signal)
            .then(async (lease) => {
              if (connection.stop.signal.aborted) {
                await lease.release();
                return;
              }
              try {
                if (maximum !== undefined) {
                  const workers = await openWindowsWorkerSemaphore(
                    helper,
                    windowsJobSemaphore(generation, id),
                    sid,
                    maximum - 1,
                    lease,
                    stop.signal,
                  );
                  try {
                    connection.stop.signal.throwIfAborted();
                    await workers.supply(admission.inspect().active === 1 ? maximumJobserverWorkers : 1);
                    connection.stop.signal.throwIfAborted();
                  } catch (error) {
                    await workers.close();
                    throw error;
                  }
                  connection.workers = workers;
                }
                writeNew(join(directory, id), JSON.stringify(connection.claim), 0o600);
                connection.lease = lease;
              } catch (error) {
                const workers = connection.workers;
                delete connection.workers;
                await settleCleanup([() => workers?.close(), () => lease.release()], error);
              }
            })
            .catch((error: unknown) => {
              if (!connection.stop.signal.aborted)
                diagnostic(LogLevel.Warn, DiagnosticOperation.WebService, DiagnosticOutcome.Failed, {}, error);
              connection.stop.abort();
            }),
        );
      } else if (!(["poll", "release"].includes(operation ?? "") && fields.length === 2)) {
        return { error: "Invalid Windows machine job request" };
      }
      if (entry?.claim.sid !== sid) return { error: "The Windows machine job request is unavailable" };
      if (operation === "release") {
        entry.seenAt = Number.NEGATIVE_INFINITY;
        entry.stop.abort();
        return { state: "released", generation };
      }
      if (entry.stop.signal.aborted) return { error: "The Windows machine job has ended" };
      entry.seenAt = performance.now();
      return entry.lease
        ? { state: "granted", generation }
        : {
            state: "waiting",
            generation,
            reason:
              recovered.size || workerPoolRecovering
                ? "cleanup of previously admitted work"
                : (admission.inspect().reason ?? "queued work"),
          };
    },
    close: async () => {
      stop.abort();
      for (const connection of connections.values()) connection.stop.abort();
      admission.close();
      await monitoring;
      await Promise.allSettled(pending);
      await settleCleanup(
        [...connections.values()].map(
          ({ workers }) =>
            () =>
              workers?.close(),
        ),
      );
    },
  };
}
