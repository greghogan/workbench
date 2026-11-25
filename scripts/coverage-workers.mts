import { settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { errorFrom } from "../app/src/core/runtime/values.mjs";
import { Worker } from "node:worker_threads";
import {
  collectNodeCoverageBatch,
  InvalidNodeCoverageReport,
  type CoverageBatchResult,
  type CoverageReader,
} from "./node-coverage-reports.mjs";
import {
  CoverageAccumulator,
  convertCoverageScript,
  type CoverageCandidate,
  type MeasuredScript,
  type ScannedCoverage,
} from "./coverage-processing.mjs";
import type { Profiler } from "node:inspector";
import type { FileCoverageData } from "istanbul-lib-coverage";
import { positiveInteger } from "../app/src/core/execution/checks/cpu-budget.mjs";
import { admittedWork, type WorkAdmission } from "../app/src/core/execution/checks/work-admission.mjs";

interface ScanContext {
  directory: string;
  root: string;
  candidates: CoverageCandidate[];
}

interface ConvertJob {
  kind: "convert";
  script: MeasuredScript;
  execution: Profiler.ScriptCoverage;
}

export type CoverageTransportJob =
  | ({ kind: "initialize" } & ScanContext)
  | ({ kind: "scan" } & Parameters<CoverageReader>[0])
  | { kind: "finish" }
  | ConvertJob;

export type CoverageWorkerReply =
  | { kind: "ready" }
  | { kind: "scan"; result: CoverageBatchResult }
  | { kind: "finish"; result: ScannedCoverage }
  | { kind: "convert"; result: Record<string, FileCoverageData> }
  | { kind: "error"; error: string; diagnostic?: InvalidNodeCoverageReport["diagnostic"] };

export interface ConversionTiming {
  script: string;
  functions: number;
  milliseconds: number;
}
interface CoverageQueueOptions {
  conversions?: ConversionTiming[];
  capacity: number;
  createWorker?: () => Worker;
  signal?: AbortSignal;
  admission?: WorkAdmission;
}

/** Own worker lifetime and outstanding protocol requests for both collection and conversion. */
function coverageWorkers(options: CoverageQueueOptions) {
  positiveInteger(options.capacity, "coverage workers");
  options.signal?.throwIfAborted();
  const workers: Worker[] = [];
  const failures = new WeakMap<Worker, Error>();
  const cancel = () => {
    for (const worker of workers) void worker.terminate();
  };
  options.signal?.addEventListener("abort", cancel, { once: true });

  type Reply = Exclude<CoverageWorkerReply, { kind: "error" }>;
  const exchange = <K extends Reply["kind"]>(worker: Worker, request: CoverageTransportJob, expected: K) =>
    new Promise<Extract<Reply, { kind: K }>>((resolve, reject) => {
      const existing = failures.get(worker);
      if (existing) {
        reject(existing);
        return;
      }
      if (worker.threadId === -1) {
        reject(new Error("Coverage worker already exited"));
        return;
      }
      const cleanup = () => {
        worker.off("message", message);
        worker.off("error", failure);
        worker.off("exit", exited);
      };
      const message = (reply: CoverageWorkerReply) => {
        cleanup();
        if (reply.kind === "error")
          reject(
            reply.diagnostic
              ? new InvalidNodeCoverageReport(reply.diagnostic.file, reply.diagnostic.bytes, reply.diagnostic.reason)
              : new Error(reply.error),
          );
        else if (reply.kind !== expected)
          reject(new Error("Coverage worker returned " + reply.kind + "; expected " + expected));
        else resolve(reply as Extract<Reply, { kind: K }>);
      };
      const failure = (error: Error) => {
        cleanup();
        reject(errorFrom(error));
      };
      const exited = (status: number) => {
        cleanup();
        reject(new Error("Coverage worker exited before returning a result (" + String(status) + ")"));
      };
      worker.once("message", message);
      worker.once("error", failure);
      worker.once("exit", exited);
      try {
        worker.postMessage(request);
      } catch (error) {
        cleanup();
        reject(errorFrom(error));
      }
    });

  return {
    workers,
    cancel,
    exchange,
    add() {
      const worker = options.createWorker?.() ?? new Worker(new URL("./coverage-worker.mjs", import.meta.url));
      worker.on("error", (error) => failures.set(worker, error));
      workers.push(worker);
    },
    async close(failure?: unknown) {
      options.signal?.removeEventListener("abort", cancel);
      await settleCleanup(
        workers.splice(0).map((worker) => async () => {
          await worker.terminate();
        }),
        failure,
      );
    },
  };
}

export async function coverageReaders(context: ScanContext, options: CoverageQueueOptions) {
  if (options.capacity === 1) {
    const accumulator = new CoverageAccumulator(context.root, context.candidates);
    const read: CoverageReader = (batch) =>
      admittedWork(options.admission, options.signal, () =>
        Promise.resolve(
          collectNodeCoverageBatch(context.directory, batch, (report) => {
            accumulator.add(report);
          }),
        ),
      );
    return {
      readers: [read],
      convert: conversions(options),
      finish: () => Promise.resolve([accumulator.result()]),
      close: () => Promise.resolve(),
    };
  }
  const pool = coverageWorkers(options);
  try {
    for (let index = 0; index < options.capacity; index++) pool.add();
    await Promise.all(pool.workers.map((worker) => pool.exchange(worker, { kind: "initialize", ...context }, "ready")));
    return {
      // finish clears each worker's accumulator. Its parser and module cache
      // are ready for conversion once all producers have drained.
      convert: conversions(options, pool),
      readers: pool.workers.map(
        (worker): CoverageReader =>
          (batch) =>
            admittedWork(
              options.admission,
              options.signal,
              async () => (await pool.exchange(worker, { kind: "scan", ...batch }, "scan")).result,
            ),
      ),
      finish: () =>
        Promise.all(
          pool.workers.map(async (worker) => (await pool.exchange(worker, { kind: "finish" }, "finish")).result),
        ),
      close: () => pool.close(),
    };
  } catch (error) {
    await pool.close(error);
    throw error;
  }
}

async function measureConversion(
  options: CoverageQueueOptions,
  job: ConvertJob,
  convert: () => Promise<Record<string, FileCoverageData>>,
) {
  if (!options.conversions) return convert();
  const started = performance.now();
  const result = await convert();
  options.conversions.push({
    script: job.script.url.split("/").at(-1) ?? "unknown",
    functions: job.execution.functions.length,
    milliseconds: performance.now() - started,
  });
  return result;
}
function conversions(options: CoverageQueueOptions, pool?: ReturnType<typeof coverageWorkers>) {
  return async (jobs: ConvertJob[], capacity: number) => {
    if (capacity > 1 && jobs.length > 1) return coverageJobs(jobs, { ...options, capacity }, pool);
    const results = [];
    for (const job of jobs)
      results.push(
        await admittedWork(options.admission, options.signal, () =>
          measureConversion(options, job, () => convertCoverageScript(job.script, job.execution)),
        ),
      );
    return results;
  };
}

/** Available workers claim the next conversion and release their lease when it completes. */
export async function coverageJobs(jobs: ConvertJob[], options: CoverageQueueOptions, pool = coverageWorkers(options)) {
  const scope = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, scope.signal]) : scope.signal;
  const capacity = Math.min(options.capacity, jobs.length);
  const results: Record<string, FileCoverageData>[] = [];
  // Start expensive conversions early, preserving caller order in the result array.
  const order = jobs
    .map(({ execution }, index) => ({ index, cost: execution.functions.length }))
    .sort((a, b) => b.cost - a.cost);
  let next = 0;
  let failure: unknown;
  try {
    signal.throwIfAborted();
    while (pool.workers.length < capacity) pool.add();
    await Promise.allSettled(
      pool.workers.slice(0, capacity).map(async (worker) => {
        try {
          while (!signal.aborted && next < jobs.length) {
            const index = order[next++]?.index;
            if (index === undefined) break;
            const job = jobs[index];
            if (!job) throw new Error("Missing coverage job");
            results[index] = await admittedWork(options.admission, signal, () =>
              measureConversion(options, job, async () => (await pool.exchange(worker, job, "convert")).result),
            );
          }
        } catch (error) {
          if (!signal.aborted) {
            scope.abort(error);
            pool.cancel();
          }
        }
      }),
    );
    signal.throwIfAborted();
    return results;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await pool.close(failure);
  }
}
