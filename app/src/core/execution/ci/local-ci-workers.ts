import { RetainedProcessLogs } from "../../storage/retained-process-logs.js";
import { join, dirname } from "node:path";
import { CheckLines } from "../checks/check-progress.js";
import { checkProgressLimit, ciProgressPrefix } from "../checks/check-progress-event.mjs";
import {
  writeDiagnosticText,
  LogLevel,
  LogCompression,
  DiagnosticOperation,
  DiagnosticOutcome,
  diagnostic,
  describeError,
} from "../../diagnostics/diagnostics.mjs";
import { compressLogFile, logRetention } from "../../storage/logs/log-storage.js";
import { errorFrom } from "../../runtime/values.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { runOwnedChild, type ChildOutcome } from "../../runtime/owned-child.mjs";
import { positiveInteger } from "../checks/cpu-budget.mjs";
import { CILifecycle, ciCompletion, ciProcessOwner } from "./support/ci-lifecycle.mjs";
import { configuredMachineAdmission } from "../checks/machine-admission.js";
import { sampleMemoryActivity } from "../checks/host-activity.js";
import { type InfrastructureError } from "./support/ci-results.mjs";
import { userConfigValues } from "../../configuration/user-config.js";

export interface CIInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface CIWorker {
  id: string;
  log: string;
  ready?: Promise<void>;
  start: () => Promise<CIInvocation>;
  cleanup?: (descendantsActive?: boolean) => Promise<InfrastructureError[]>;
  finish: (outcome: CIWorkerOutcome) => void | Promise<void>;
}

export type CIWork = CIWorker | { id: string; ready?: Promise<void>; prepare: () => Promise<void> };

interface CIWorkerOutcome {
  error?: Error | undefined;
  logIssues: string[];
  logRetentionFailed: boolean;
  cleanup: InfrastructureError[];
  logs: { stdout: string; stderr: string };
  executionMilliseconds?: number | undefined;
}

/** Bound preparation and execution together; drain active jobs before cleanup. */
export async function runCIWorkers(
  workers: CIWork[],
  concurrency: number,
  lifecycle: CILifecycle,
  root?: string,
): Promise<void> {
  positiveInteger(concurrency, "CI worker concurrency");
  if (!workers.length) return;
  const { compression } = logRetention(root);
  const admission = configuredMachineAdmission(userConfigValues(), concurrency);
  let sampling = false;
  const sample = async () => {
    if (sampling || lifecycle.interrupted) return;
    sampling = true;
    try {
      const { availableMemory, memoryPressure } = await sampleMemoryActivity();
      admission.observe({
        availableMemory: Math.min(availableMemory ?? Infinity, process.availableMemory()),
        ...(memoryPressure === undefined ? {} : { memoryPressure }),
      });
    } finally {
      sampling = false;
    }
  };
  await sample();
  const timer = setInterval(() => {
    void sample();
  }, 500);
  const ready = workers.filter((worker) => !worker.ready);
  let pending = workers.length - ready.length;
  let changed = ciCompletion();
  const notify = () => {
    const previous = changed;
    changed = ciCompletion();
    previous.resolve();
  };
  const coordinationFailures: unknown[] = [];
  for (const worker of workers) {
    if (!worker.ready) continue;
    const settle = (available?: CIWork) => {
      if (available) ready.push(available);
      pending--;
      notify();
    };
    void worker.ready.then(
      () => {
        settle(worker);
      },
      (error: unknown) => {
        if ("prepare" in worker) {
          coordinationFailures.push(error);
          settle();
        } else settle({ ...worker, start: () => Promise.reject(errorFrom(error)) });
      },
    );
  }
  const nextWorker = async () => {
    while (!lifecycle.interrupted) {
      const worker = ready.shift();
      if (worker || !pending) return worker;
      await changed.promise;
    }
    return undefined;
  };
  lifecycle.signal.addEventListener("abort", notify, { once: true });
  // Workers may move on while one completed operation at a time compresses its logs.
  let finalization = Promise.resolve();
  let finalizing = 0;
  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, workers.length) }, async () => {
      while (await lifecycle.ready()) {
        if (finalizing >= 2 * concurrency) await finalization;
        const worker = await nextWorker();
        if (!worker) break;
        const lease = await admission.acquire(root ?? process.cwd(), lifecycle.signal).catch((error: unknown) => {
          if (!lifecycle.interrupted) throw error;
          return undefined;
        });
        if (!lease) break;
        let result: CIWorkerOutcome | undefined;
        try {
          if (!(await lifecycle.ready())) break;
          if ("prepare" in worker) await worker.prepare();
          else result = await executeWorker(worker);
        } finally {
          await lease.release();
        }
        if (result && "finish" in worker) {
          const completed = result;
          finalizing++;
          finalization = finalization.then(async () => {
            try {
              if (compression !== LogCompression.None)
                for (const stream of ["stdout", "stderr"] as const) {
                  const path = completed.logs[stream];
                  try {
                    const retained = await compressLogFile(path, compression);
                    completed.logs[stream] = join(dirname(path), retained.name);
                  } catch (failure) {
                    completed.logIssues.push(describeError(failure));
                    diagnostic(
                      LogLevel.Warn,
                      DiagnosticOperation.CILogCompression,
                      DiagnosticOutcome.Preserved,
                      { file: path },
                      failure,
                      "complete source preserved",
                    );
                  }
                }
              await worker.finish(completed);
              const { logs, error } = completed;
              writeDiagnosticText(
                `Finished CI target ${worker.id}; stdout: ${logs.stdout}; stderr: ${logs.stderr}${error ? `; ${describeError(error)}` : ""}`,
              );
            } catch (error) {
              coordinationFailures.push(error);
            } finally {
              finalizing--;
            }
          });
        }
      }
    }),
  );
  await finalization;
  lifecycle.signal.removeEventListener("abort", notify);
  clearInterval(timer);
  admission.close();
  const failures = [
    ...coordinationFailures,
    ...outcomes.flatMap((outcome) => (outcome.status === "rejected" ? [outcome.reason as unknown] : [])),
  ];
  if (failures.length) throw new AggregateError(failures, "CI worker coordination failed after draining active jobs");
}

async function executeWorker(worker: CIWorker): Promise<CIWorkerOutcome> {
  writeDiagnosticText(`Starting CI target ${worker.id}`);
  let error: Error | undefined;
  let outcome: ChildOutcome | undefined;
  let started: number | undefined;
  const logs = { stdout: worker.log, stderr: worker.log + ".stderr" };
  const logIssues: string[] = [];
  let previous: string | undefined;
  const progress = new CheckLines((line) => {
    if (!line.startsWith(ciProgressPrefix)) return;
    const detail = line.slice(ciProgressPrefix.length);
    if (detail && detail.length <= checkProgressLimit && detail !== previous) {
      previous = detail;
      writeDiagnosticText(`${worker.id}: ${detail}`);
    }
  });
  const retained = new RetainedProcessLogs(logs.stdout, logs.stderr, (failure) =>
    logIssues.push(describeError(failure)),
  );
  try {
    await retained.open();
    const invocation = await worker.start();
    const owner = ciProcessOwner();
    started = performance.now();
    outcome = await runOwnedChild(invocation.command, invocation.args, {
      cwd: process.cwd(),
      env: invocation.env,
      signal: new AbortController().signal,
      shutdown: "drain",
      ...(owner ? { owner } : {}),
      output(stdout, stderr) {
        stdout.on("data", (bytes: Buffer) => {
          progress.push(bytes);
        });
        stdout.once("end", () => {
          progress.end();
        });
        retained.attach(stdout, "stdout");
        retained.attach(stderr, "stderr");
      },
    });
    error = processFailure(`CI worker ${worker.id}`, outcome);
  } catch (failure) {
    error = errorFrom(failure);
  } finally {
    await retained.close();
  }
  return {
    error,
    cleanup: (await worker.cleanup?.(outcome?.descendantsActive)) ?? [],
    logs,
    logIssues,
    logRetentionFailed: logIssues.length > 0,
    executionMilliseconds: started === undefined ? undefined : Math.round(performance.now() - started),
  };
}
