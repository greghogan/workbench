import { cacheDeletionIdentity } from "../../core/storage/cache-plan-identity.js";
import { totalBytes } from "../../core/runtime/byte-size.js";
import { workerFailure } from "../http/error-response.js";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Worker, parentPort } from "node:worker_threads";
import { distributionRoot } from "../../core/projects/project-context.js";
import { applicationWorkerFile } from "../../core/distribution/bundle-layout.mts";
import { InvalidInput, StateConflict } from "../../core/runtime/input-errors.js";
import { applyProjectCachePlan, projectCachePlan, type ProjectCachePlan } from "../../core/projects/project-cache.js";
import { registerConsumingProject } from "../../core/projects/project-registration.js";
import { keepCacheAsset, withProjectRegistryWrite } from "../../core/projects/project-registry.js";
import { pinInventory, type ToolPinVersion, type ToolPins } from "../../core/toolchains/pin-inventory.js";
import { inspectToolCache, prunableTools, pruneToolCache } from "../../core/toolchains/tool-cache.js";
import { collectCacheInventory, type CacheInventory, type CacheProgress } from "./cache-inventory.js";
import {
  collectProjectCacheOverview,
  type ProjectCacheOverview,
  type ProjectCacheProgress,
} from "./project-cache-overview.js";
import { decodeCacheError, decodeCacheProgress, decodeCacheResult, decodeCacheTask } from "./cache-protocol.js";
import { WebError } from "../http/errors.js";
import { savedSize, measureCacheSize, type CacheSize } from "../../core/storage/cache-size.js";
import { inspectKnownCacheOperations, recoverKnownCacheOperation } from "../../core/storage/cache-operation-service.js";
import type { CacheOperation } from "../../core/storage/cache-operation-contract.js";

import { projectStatus, type ProjectStatus } from "../../core/projects/project-status.js";
export type CacheTask =
  | { kind: "setup"; path: string; distribution: string }
  | { kind: "inventory"; force?: boolean; priority?: string }
  | { kind: "overview" }
  | { kind: "pins"; distribution: string; expand?: string }
  | { kind: "measure"; directory: string }
  | { kind: "register"; path: string }
  | { kind: "project"; path: string; root?: string }
  | { kind: "apply"; plan: ProjectCachePlan; remove: boolean }
  | { kind: "assets"; digest?: string }
  | { kind: "keep"; identity: string; keep: boolean }
  | { kind: "recover"; directory: string; digest?: string };
export function assetPlan() {
  const report = inspectToolCache();
  const entries = prunableTools(report);
  const digest = createHash("sha256")
    .update(
      JSON.stringify(
        entries.map((entry) => [
          entry.id,
          entry.identity,
          entry.directory,
          cacheDeletionIdentity(entry.directory),
          entry.protections,
          entry.pinnedBy,
        ]),
      ),
    )
    .digest("hex");
  return { entries, digest, bytes: totalBytes(entries.map((entry) => entry.bytes)), issues: report.issues };
}
export interface PinOverview {
  tools: (Omit<ToolPins, "versions"> & { count: number; repositories?: string[]; versions?: ToolPinVersion[] })[];
  issues: string[];
}
export interface CacheResults {
  pins: PinOverview;
  setup: ProjectStatus;
  inventory: CacheInventory;
  overview: ProjectCacheOverview;
  measure: { size: CacheSize };
  register: { registered: true };
  project: ProjectCachePlan;
  apply: { applied: true };
  assets: ReturnType<typeof assetPlan>;
  keep: { applied: true };
  recover: { entry: CacheOperation; applied: boolean };
}
export type CacheWorkerProgress = CacheProgress | ProjectCacheProgress;
export function cacheTask<T extends CacheTask>(
  task: T,
  progress?: (event: CacheWorkerProgress) => void,
  signal?: AbortSignal,
): Promise<CacheResults[T["kind"]]>;
export async function cacheTask(
  task: CacheTask,
  progress?: (event: CacheWorkerProgress) => void,
  signal?: AbortSignal,
): Promise<CacheResults[keyof CacheResults]> {
  switch (task.kind) {
    case "recover": {
      const entry = inspectKnownCacheOperations().entries.find((entry) => entry.directory === task.directory);
      if (!entry) throw new WebError(404, "Cache operation is no longer in the inventory");
      if (task.digest !== undefined) await recoverKnownCacheOperation(task.directory, task.digest);
      return { entry, applied: task.digest !== undefined };
    }
    case "inventory":
      return collectCacheInventory(progress, task.force, task.priority, signal);
    case "setup":
      return projectStatus(task.path, task.distribution);
    case "overview":
      return collectProjectCacheOverview(progress, signal);
    case "pins": {
      const inventory = await pinInventory(task.distribution, {
        ...(signal ? { signal } : {}),
      });
      const expand = task.expand?.toLowerCase();
      const tools = inventory.tools.map(({ versions, ...tool }) => ({
        ...tool,
        count: versions.length,
        ...(tool.tool === "workbench"
          ? { repositories: [...new Set(versions.flatMap(({ repository }) => (repository ? [repository] : [])))] }
          : {}),
        ...(tool.tool === expand ? { versions } : {}),
      }));
      return { tools, issues: inventory.issues };
    }
    case "measure":
      return { size: await measureCacheSize(savedSize(task.directory), false, signal) };
    case "register":
      if (!task.path.trim()) throw new InvalidInput("Choose a Workbench project directory");
      await registerConsumingProject(task.path, signal);
      return { registered: true };
    case "project":
      return projectCachePlan(task.path, task.root, signal);
    case "apply":
      await applyProjectCachePlan(task.plan, task.remove);
      return { applied: true };
    case "assets": {
      const plan = assetPlan();
      if (task.digest !== undefined) {
        if (task.digest !== plan.digest || plan.issues.length)
          throw new StateConflict("Unused assets changed or need inspection; prepare a fresh plan");
        const report = inspectToolCache();
        await pruneToolCache(
          {
            ...report,
            entries: report.entries.filter((entry) => plan.entries.some((selected) => selected.id === entry.id)),
          },
          undefined,
          true,
        );
      }
      return plan;
    }
    case "keep":
      await withProjectRegistryWrite(() => {
        keepCacheAsset(task.identity, task.keep);
      }, signal);
      return { applied: true };
  }
}
export function serveCacheWorker(input: unknown): void {
  const cancellation = new AbortController();
  const cancel = (message: unknown) => {
    if (message && typeof message === "object" && "cancel" in message && message.cancel === true) cancellation.abort();
  };
  parentPort?.on("message", cancel);
  const post = (value: unknown) => {
    if (Buffer.byteLength(JSON.stringify(value)) > 16 * 1024 * 1024)
      throw new Error("Cache worker message exceeds the browser limit; use the cache CLI");
    parentPort?.postMessage(value);
  };
  void Promise.resolve()
    .then(() =>
      cacheTask(
        decodeCacheTask(input),
        (value) => {
          post({ progress: value });
        },
        cancellation.signal,
      ),
    )
    .then((value) => {
      post({ value });
    })
    .catch((error: unknown) => {
      post(workerFailure(error));
    })
    .finally(() => {
      parentPort?.off("message", cancel);
      parentPort?.close();
    });
}
/** Scans have no elapsed deadline; shutdown cancels reads and drains admitted mutations. */
export class CacheTasks {
  private readonly running = new Set<Promise<unknown>>();
  private readonly inspections = new Set<Worker>();
  private readonly mutations = new Set<Worker>();
  private measurements = 0;
  private closed = false;
  private stopping = false;
  constructor(
    distribution: string,
    private readonly createWorker: (task: CacheTask) => Worker = (task) =>
      new Worker(bundle ?? join(distributionRoot(distribution), "bundle", applicationWorkerFile), {
        workerData: { workbenchCache: task },
      }),
    bundle?: string,
  ) {}
  run<T extends CacheTask>(
    task: T,
    progress?: (event: CacheWorkerProgress) => void,
    signal?: AbortSignal,
    admitted?: () => void,
  ): Promise<CacheResults[T["kind"]]> {
    const measuring = task.kind === "inventory" || task.kind === "overview" || task.kind === "measure";
    const readOnly =
      measuring ||
      task.kind === "project" ||
      task.kind === "pins" ||
      task.kind === "setup" ||
      (task.kind === "recover" && task.digest === undefined) ||
      (task.kind === "assets" && task.digest === undefined);
    // A scan and a remeasurement may overlap. Leave a slot for an explicit user action in that case.
    const capacity = !measuring && this.measurements === 2 ? 3 : 2;
    if (this.closed || (this.stopping && readOnly) || this.running.size >= capacity)
      return Promise.reject(new WebError(503, "Cache maintenance is busy; retry when the current operation completes"));
    const operation = new Promise<CacheResults[T["kind"]]>((resolve, reject) => {
      const worker = this.createWorker(task);
      admitted?.();
      if (readOnly) this.inspections.add(worker);
      else this.mutations.add(worker);
      if (this.stopping && !readOnly) worker.postMessage({ cancel: true });
      let message: CacheResults[T["kind"]] | undefined;
      let failure: Error | undefined;
      const cancel = () => {
        if (readOnly) {
          failure = new WebError(503, "Cache inspection superseded or cancelled");
          failure.name = "AbortError";
        }
        worker.postMessage({ cancel: true });
      };
      worker.on("message", (input: unknown) => {
        try {
          if (!input || typeof input !== "object") throw new Error("Invalid cache worker message");
          if ("progress" in input) {
            const event = decodeCacheProgress(input.progress);
            const expected = event.kind === "metadata" || event.kind === "size" ? "inventory" : "overview";
            if (task.kind !== expected) throw new Error("Unexpected cache worker progress");
            if (!signal?.aborted && !this.stopping) progress?.(event);
          } else if ("error" in input) failure = decodeCacheError(input);
          else if ("value" in input && message === undefined)
            message = decodeCacheResult<T["kind"]>(task.kind, input.value);
          else throw new Error("Invalid or repeated cache worker result");
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error));
          worker.postMessage({ cancel: true });
        }
      });
      worker.once("error", (error: Error) => {
        failure = error;
      });
      worker.once("exit", (code) => {
        signal?.removeEventListener("abort", cancel);
        this.inspections.delete(worker);
        this.mutations.delete(worker);
        if (readOnly && (signal?.aborted || this.stopping)) {
          const aborted = new WebError(503, "Cache inspection cancelled");
          aborted.name = "AbortError";
          reject(aborted);
        } else if (failure) reject(failure);
        else if (code !== 0 || !message) reject(new Error(`Cache worker stopped without a result (${String(code)})`));
        else resolve(message);
      });
      signal?.addEventListener("abort", cancel, { once: true });
      if (signal?.aborted) cancel();
    });
    this.running.add(operation);
    if (measuring) this.measurements++;
    void operation
      .finally(() => {
        this.running.delete(operation);
        if (measuring) this.measurements--;
      })
      .catch(() => undefined);
    return operation;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.cancelPending();
    await Promise.allSettled([...this.running]);
  }
  cancelPending(): void {
    this.stopping = true;
    for (const worker of [...this.mutations, ...this.inspections]) worker.postMessage({ cancel: true });
  }
}
