import { isAbsolute } from "node:path";
import { processCancellation } from "../../core/runtime/owned-child.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { startProjectHub } from "../projects/project-hub.js";
import { workerToken, workerReady } from "./system-workers.js";
/** The worker starts after OS privilege reduction and only accepts the supervisor's Unix transport. */
export async function serveAccountWorker(distribution: string, socket: string): Promise<void> {
  const token = process.env[workerToken];
  Reflect.deleteProperty(process.env, workerToken);
  if (
    process.getuid?.() === undefined ||
    process.geteuid?.() === 0 ||
    !process.connected ||
    !process.send ||
    !token ||
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !isAbsolute(socket)
  ) {
    throw new Error("Missing authorized Workbench worker launch");
  }
  const cancellation = processCancellation();
  const stop = () => {
    process.kill(process.pid, "SIGTERM");
  };
  process.once("disconnect", stop);
  try {
    const hub = await startProjectHub(distribution, { worker: { socket, token } });
    try {
      cancellation.signal.throwIfAborted();
      await new Promise<void>((resolve, reject) => {
        cancellation.signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
        hub.server.once("error", reject);
        process.send?.(workerReady, (error: Error | null) => {
          if (error) reject(error);
        });
      });
    } finally {
      diagnostic(LogLevel.Info, DiagnosticOperation.WebService, DiagnosticOutcome.Stopping, {
        component: "account worker",
      });
      await hub.close();
      diagnostic(LogLevel.Info, DiagnosticOperation.WebService, DiagnosticOutcome.Stopped, {
        component: "account worker",
      });
    }
  } finally {
    process.off("disconnect", stop);
    cancellation.close();
  }
}
