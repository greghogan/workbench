import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { lstatSync, unlinkSync } from "node:fs";
import { createConnection, Socket } from "node:net";
import { join } from "node:path";
import { systemRuntimeDirectory, verifySystemPath } from "../../distribution/unix-system-authority.js";
import { combineFailures } from "../../diagnostics/diagnostic-errors.mjs";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { isRecord } from "../../runtime/values.mjs";
import { acquireProcessLock, type ProcessLock } from "../../storage/process-lock.js";
import {
  administratorOwned,
  jobserverPaths,
  jobserverClaim,
  jobserverProject,
  jobserverProtocol,
  jobserverWorkerPipe,
  readJobFrames,
  sendJobFrame,
} from "./unix-jobserver-protocol.js";

export function unixJobserverIdentity(): string | undefined {
  if ((process.platform !== "linux" && process.platform !== "darwin") || process.getuid?.() === 0) return undefined;
  const runtime = systemRuntimeDirectory();
  const endpoint = lstatSync(jobserverPaths(runtime).socket, { bigint: true, throwIfNoEntry: false });
  if (!endpoint) return undefined;
  verifySystemPath(runtime);
  if (!endpoint.isSocket() || !administratorOwned(endpoint.uid))
    throw new Error("The machine jobserver socket is not administrator-owned");
  return (endpoint.mode & 0o222n) === 0o222n ? `${String(endpoint.dev)}:${String(endpoint.ino)}` : undefined;
}

export async function findUnixJobserver(signal: AbortSignal): Promise<string | undefined> {
  const identity = unixJobserverIdentity();
  if (!identity) return undefined;
  return new Promise((resolve, reject) => {
    const probe = createConnection({ path: jobserverPaths(systemRuntimeDirectory()).socket, signal });
    probe.once("connect", () => {
      resolve(identity);
      probe.destroy();
    });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") resolve(undefined);
      else reject(error);
    });
    probe.setTimeout(5000, () => {
      probe.destroy(new Error("Machine jobserver discovery timed out"));
    });
  });
}

export async function withUnixJobLease<T>(
  expected: string,
  project: string,
  signal: AbortSignal,
  action: (owner: ProcessLock, signal: AbortSignal, workerPipe?: string) => Promise<T>,
  workers?: number,
  claim: string = randomUUID(),
  observer?: (reason?: string) => void,
): Promise<T> {
  signal.throwIfAborted();
  if (!jobserverClaim.test(claim)) throw new Error("Invalid machine job claim");
  if (!jobserverProject.test(project)) throw new Error("Invalid project identity for machine job admission");
  if (unixJobserverIdentity() !== expected)
    throw new Error("The machine jobserver stopped or restarted during this check run");
  const runtime = systemRuntimeDirectory();
  const paths = jobserverPaths(runtime);
  const inbox = lstatSync(paths.inbox);
  if (!inbox.isDirectory() || !administratorOwned(inbox.uid) || (inbox.mode & 0o7777) !== 0o1733)
    throw new Error("The machine job request directory is unavailable");
  const owner = acquireProcessLock(join(paths.inbox, claim), true);
  if (!owner) throw new Error("Could not retain machine job ownership");
  const workerPipe = workers === undefined ? undefined : jobserverWorkerPipe(runtime, claim);
  let madePipe = false;
  const lost = new AbortController();
  const socket = new Socket();
  const stopWaiting = () => {
    socket.destroy();
  };
  const close = () => {
    signal.removeEventListener("abort", stopWaiting);
    try {
      owner.release();
      if (madePipe && workerPipe) unlinkSync(workerPipe);
    } finally {
      socket.destroy();
    }
  };
  let result: T;
  try {
    if (workerPipe) {
      const result = spawnSync("/usr/bin/mkfifo", ["-m", "600", workerPipe], { stdio: "ignore" });
      if (result.status !== 0) throw new Error("Could not create the machine worker pipe", { cause: result.error });
      madePipe = true;
    }
    await new Promise<void>((resolve, reject) => {
      let granted = false;
      let previous: string | undefined;
      let deadline: NodeJS.Timeout;
      // Only complete, valid replies extend the wait.
      const expectReply = (ms: number) => {
        clearTimeout(deadline);
        deadline = setTimeout(() => socket.destroy(new Error("Machine jobserver response timed out")), ms);
      };
      expectReply(5000);
      socket.once("close", () => {
        clearTimeout(deadline);
      });
      socket.once("connect", () => {
        try {
          if (unixJobserverIdentity() !== expected) throw new Error("The machine jobserver changed while connecting");
          expectReply(15_000);
          sendJobFrame(socket, {
            version: jobserverProtocol,
            project,
            claim,
            ...(workers === undefined ? {} : { workers }),
          });
        } catch (error) {
          socket.destroy(error instanceof Error ? error : new Error("Could not verify the machine jobserver"));
        }
      });
      const connectionLost = (failure: Error) => {
        if (granted) lost.abort(failure);
        else reject(failure);
      };
      socket.on("error", connectionLost);
      socket.once("close", () => {
        connectionLost(new Error("Connection to the machine jobserver closed"));
      });
      readJobFrames(socket, (reply) => {
        if (isRecord(reply) && reply.state === "waiting" && typeof reply.reason === "string" && !granted) {
          expectReply(15_000);
          if (previous !== reply.reason && observer) observer(reply.reason);
          else if (previous !== reply.reason)
            writeDiagnosticText(`Waiting for the machine jobserver (${reply.reason}).`);
          previous = reply.reason;
        } else if (isRecord(reply) && reply.state === "granted" && !granted) {
          clearTimeout(deadline);
          observer?.();
          granted = true;
          resolve();
        } else if (isRecord(reply) && reply.state === "error" && typeof reply.message === "string") {
          socket.destroy(new Error(reply.message));
        } else socket.destroy(new Error("Invalid machine jobserver response"));
      });
      signal.addEventListener("abort", stopWaiting, { once: true });
      if (signal.aborted) stopWaiting();
      else socket.connect(paths.socket);
    });
    signal.removeEventListener("abort", stopWaiting);
    const execution = AbortSignal.any([signal, lost.signal]);
    execution.throwIfAborted();
    result = await action(owner, execution, workerPipe);
    execution.throwIfAborted();
  } catch (error) {
    const failure: unknown = signal.aborted ? signal.reason : error;
    try {
      close();
    } catch (cleanup) {
      throw combineFailures(failure, cleanup, "Machine job and process cleanup failed");
    }
    throw failure;
  }
  close();
  return result;
}
