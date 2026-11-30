import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { processCancellation, runOwnedChild } from "../../runtime/owned-child.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { emitCheckDetail } from "./check-detail-data.mjs";

import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { commandInvocation } from "../../toolchains/tool-execution.js";
import { positiveInteger } from "./cpu-budget.mjs";

const capture = promisify(execFile);

/** Sample the simultaneous resident sets of the owned tree. Shared pages can make this conservative. */
async function residentTree(pid: number): Promise<number | undefined> {
  try {
    const { stdout } = await capture("/bin/ps", ["-ax", "-o", "pid=,ppid=,rss="], {
      timeout: 1000,
      maxBuffer: 1024 * 1024,
    });
    const children = new Map<number, number[]>();
    const memory = new Map<number, number>();
    for (const line of stdout.trim().split("\n")) {
      const [child, parent, rss] = line.trim().split(/\s+/).map(Number);
      if (!child || parent === undefined || rss === undefined || !Number.isFinite(rss)) return undefined;
      memory.set(child, rss);
      const siblings = children.get(parent) ?? [];
      siblings.push(child);
      children.set(parent, siblings);
    }
    if (!memory.has(pid)) return undefined;
    const owned = new Set([pid]);
    let bytes = 0;
    for (const id of owned) {
      bytes += (memory.get(id) ?? 0) * 1024;
      for (const child of children.get(id) ?? []) owned.add(child);
    }
    return bytes;
  } catch {
    return undefined;
  }
}

export async function observeCommand(
  [command, ...args]: string[],
  { warnSeconds, budget, ceiling }: { warnSeconds?: number; budget?: number; ceiling?: number },
): Promise<void> {
  if (
    !command ||
    (warnSeconds === undefined && budget === undefined) ||
    (warnSeconds !== undefined && (!Number.isFinite(warnSeconds) || warnSeconds <= 0))
  )
    throw new Error("Expected a command with a warning threshold or measurement budget");
  if (budget !== undefined) positiveInteger(budget, "CPU budget");
  if (ceiling !== undefined && positiveInteger(ceiling, "worker ceiling") > (budget ?? 0))
    throw new Error("Worker ceiling exceeds measurement budget");
  const [executable, ...argv] = commandInvocation(command, args);
  if (!executable) throw new Error("Missing observation command");
  const cancellation = processCancellation();
  const started = performance.now();
  const warning =
    warnSeconds === undefined
      ? undefined
      : setTimeout(() => {
          emitCheckDetail({
            version: 1,
            kind: "slow",
            scope: "suite",
            name: command,
            elapsedSeconds: (performance.now() - started) / 1000,
            thresholdSeconds: warnSeconds,
          });
          writeDiagnosticText(
            `SLOW suite: exceeded ${String(warnSeconds)}s; advisory only. Account for host resources.`,
          );
        }, warnSeconds * 1000);
  let peakMemoryBytes = 0;
  let sampling: Promise<void> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const result = await runOwnedChild(executable, argv, {
      cwd: process.cwd(),
      env: process.env,
      signal: cancellation.signal,
      inheritOutput: true,
      stopDescendantsOnExit: true,
      ...(budget === undefined || process.platform === "win32"
        ? {}
        : {
            onSpawn(pid: number) {
              timer = setInterval(() => {
                sampling ??= residentTree(pid)
                  .then((bytes) => {
                    peakMemoryBytes = Math.max(peakMemoryBytes, bytes ?? 0);
                  })
                  .finally(() => {
                    sampling = undefined;
                  });
              }, 250).unref();
            },
          }),
    });
    const elapsedMs = performance.now() - started;
    clearInterval(timer);
    clearTimeout(warning);
    await sampling;
    const failure = processFailure(command, result);
    if (warnSeconds !== undefined)
      console.log(
        `Suite: ${(elapsedMs / 1000).toFixed(3)}s (soft cap ${String(warnSeconds)}s${elapsedMs > warnSeconds * 1000 ? "; exceeded" : ""})`,
      );
    if (budget !== undefined)
      emitCheckDetail({
        version: 1,
        kind: "measurement",
        cpuBudget: budget,
        ...(ceiling === undefined ? {} : { workerCeiling: ceiling }),
        elapsedMs,
        ...(peakMemoryBytes ? { peakMemoryBytes } : {}),
      });
    if (result.status !== null && result.status !== 0)
      throw new Error(`suite failed with exit status ${String(result.status)}`, { cause: failure });
    if (failure) throw failure;
  } finally {
    clearTimeout(warning);
    clearInterval(timer);
    cancellation.close();
  }
}
