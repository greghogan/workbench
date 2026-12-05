import { spawn } from "node:child_process";
import type { Readable } from "node:stream";
import type { ProcessLock } from "../../storage/process-lock.js";
import type { ProcessTermination } from "../../diagnostics/diagnostic-contract.mjs";
import { CheckMessage, readCheckMessage, type CheckWorkerMessage } from "./check-protocol.js";
import type { CheckIsolationGroup } from "./check-isolation.js";
import type { CheckCancellation } from "./check-cancellation.js";

/** The worker can start only after its PID is owned. Release that ownership on
 * close, after output pipes drain, even if registration or admission failed. */
export function runCheckWorker(options: {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  owner: ProcessLock;
  cancellation: CheckCancellation;
  isolationGroups: CheckIsolationGroup[];
  message: (message: CheckWorkerMessage) => void;
  attach: (stdout: Readable, stderr: Readable) => void;
  failure: (error: Error) => void;
}) {
  const { owner, cancellation } = options;
  return new Promise<ProcessTermination>((resolve) => {
    owner.beforeSpawn();
    const child = spawn(process.execPath, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let release: (() => void) | undefined;
    let ready = false;
    const cancel = () => {
      if (child.connected)
        child.send({ type: CheckMessage.Cancel }, () => {
          /* An exiting worker still drains. */
        });
    };
    child.on("error", options.failure);
    child.once("close", (status, signal) => {
      cancellation.signal.removeEventListener("abort", cancel);
      try {
        release?.();
      } catch (error) {
        options.failure(error instanceof Error ? error : new Error(String(error)));
      }
      resolve({ pid: child.pid ?? null, status, signal });
    });
    child.on("message", (value: unknown) => {
      const message = readCheckMessage(value);
      if (!message) return;
      if (message.type !== CheckMessage.Ready) {
        options.message(message);
        return;
      }
      if (ready || !child.connected) return;
      ready = true;
      if (cancellation.cancelled) {
        cancel();
        return;
      }
      child.send({ type: CheckMessage.Start, isolationGroups: options.isolationGroups }, (failure) => {
        if (failure && child.connected) child.disconnect();
      });
    });
    cancellation.signal.addEventListener("abort", cancel, { once: true });
    try {
      release = owner.spawned(child.pid, false);
      if (!child.stdout || !child.stderr) throw new Error("Missing check worker output pipes");
      options.attach(child.stdout, child.stderr);
    } catch (error) {
      options.failure(error instanceof Error ? error : new Error(String(error)));
      child.stdout?.resume();
      child.stderr?.resume();
      cancellation.cancel();
      if (child.connected) child.disconnect();
    }
  });
}
