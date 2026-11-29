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
import { processFailure } from "../../runtime/process-outcome.mjs";
import { runOwnedChild, type ChildOutcome } from "../../runtime/owned-child.mjs";
import { positiveInteger } from "../checks/cpu-budget.mjs";
import { CILifecycle, ciProcessOwner } from "./support/ci-lifecycle.mjs";

export interface CIInvocation {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
}

export interface CIWorker {
  id: string;
  log: string;
  start: () => Promise<CIInvocation>;
  finish: (outcome: CIWorkerOutcome) => Promise<void>;
}

interface CIWorkerOutcome {
  error?: Error | undefined;
  descendantsActive?: boolean | undefined;
  logs: { stdout: string; stderr: string };
}

/** Bound preparation and execution together; drain active jobs before cleanup. */
export async function runCIWorkers(
  workers: CIWorker[],
  concurrency: number,
  lifecycle: CILifecycle,
  root?: string,
): Promise<void> {
  positiveInteger(concurrency, "CI worker concurrency");
  const { compression } = logRetention(root);
  let next = 0;
  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(concurrency, workers.length) }, async () => {
      while (next < workers.length && (await lifecycle.ready())) {
        const worker = workers[next++];
        if (!worker) break;
        writeDiagnosticText(`Starting CI target ${worker.id}`);
        let error: Error | undefined;
        let outcome: ChildOutcome | undefined;
        const logs = { stdout: worker.log, stderr: worker.log + ".stderr" };
        let previous: string | undefined;
        const progress = new CheckLines((line) => {
          if (!line.startsWith(ciProgressPrefix)) return;
          const detail = line.slice(ciProgressPrefix.length);
          if (detail && detail.length <= checkProgressLimit && detail !== previous) {
            previous = detail;
            writeDiagnosticText(`${worker.id}: ${detail}`);
          }
        });
        const retained = new RetainedProcessLogs(worker.log, worker.log + ".stderr", (failure) => {
          error = error
            ? new AggregateError([error, failure], "CI execution and log retention failed")
            : failure instanceof Error
              ? failure
              : new Error(String(failure));
        });
        try {
          await retained.open();
          const invocation = await worker.start();
          if (error) throw error;
          const owner = ciProcessOwner();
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
        } catch (failure) {
          error = failure instanceof Error ? failure : new Error(String(failure));
        } finally {
          await retained.close();
        }
        if (outcome) {
          const failure =
            error && outcome.error
              ? new AggregateError([error, outcome.error], "CI execution and log retention failed")
              : (error ?? outcome.error);
          error = processFailure(`CI worker ${worker.id}`, failure ? { ...outcome, error: failure } : outcome);
        }
        if (compression !== LogCompression.None)
          for (const stream of ["stdout", "stderr"] as const) {
            const path = logs[stream];
            try {
              const retained = await compressLogFile(path, compression);
              logs[stream] = join(dirname(path), retained.name);
            } catch (failure) {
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
        await worker.finish({ error, descendantsActive: outcome?.descendantsActive, logs });
        writeDiagnosticText(
          `Finished CI target ${worker.id}; stdout: ${logs.stdout}; stderr: ${logs.stderr}${error ? `; ${describeError(error)}` : ""}`,
        );
      }
    }),
  );
  const failures = outcomes.filter((outcome) => outcome.status === "rejected");
  if (failures.length)
    throw new AggregateError(
      failures.map((outcome) => outcome.reason as unknown),
      "CI worker coordination failed after draining active jobs",
    );
}
