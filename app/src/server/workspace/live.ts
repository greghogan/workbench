import { WebError } from "../http/errors.js";
import { decodeWorkerFailure } from "../http/error-response.js";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { MessageChannel, Worker } from "node:worker_threads";
import { distributionRoot } from "../../core/projects/project-context.js";
import { applicationWorkerFile } from "../../core/distribution/bundle-layout.mts";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { WorkspaceIndex } from "./workspace-service.js";
import { WebMetrics } from "../http/observability.js";
import { decodeWorkspaceSnapshot as readSnapshot } from "./workspace-codec.js";
import { DirectoryWatches } from "./directory-watches.js";
import { WorkspaceRequest, type WorkspaceSearchRequest } from "./workspace-protocol.js";

/** Watch notifications are hints. A worker reconciles periodically; readers retain the last complete snapshot. */
export class WorkspaceMonitor extends EventEmitter {
  private readonly watchers = new DirectoryWatches(
    (directory, name) => {
      if (name && this.changedPaths.size < 256 && !this.watchOverflow) this.changedPaths.add(join(directory, name));
      else this.watchOverflow = true;
      this.schedule(120, true);
    },
    (directory, error) => {
      this.metrics.count("watchFailures");
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WorkspaceWatch,
        DiagnosticOutcome.Degraded,
        { directory },
        error,
        "periodic reconciliation fallback",
      );
    },
    (directory) => {
      this.metrics.count("watchRecoveries");
      diagnostic(LogLevel.Info, DiagnosticOperation.WorkspaceWatch, DiagnosticOutcome.Recovered, { directory });
    },
  );
  private worker: Worker | undefined;
  private generation = 0;
  private restartAttempts = 0;
  private restart: ReturnType<typeof setTimeout> | undefined;
  private workerStarted = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private readonly changedPaths = new Set<string>();
  private watchOverflow = false;
  private watchTriggered = false;
  private pending: Promise<void> | undefined;
  private queuedFresh: Promise<void> | undefined;
  private settle: { resolve: () => void; reject: (error: Error) => void } | undefined;
  private closed = false;
  private activeSearches = 0;
  private readonly searchShutdown = new AbortController();
  private exited = false;
  index: WorkspaceIndex | undefined;
  problem = "";
  constructor(
    private readonly root: string,
    interval = 3000,
    readonly metrics = new WebMetrics(),
    private readonly createWorker: (root: string) => Worker = (root) =>
      new Worker(bundle ?? join(distributionRoot(root), "bundle", applicationWorkerFile), {
        workerData: { workbenchWorkspace: root },
      }),
    bundle?: string,
  ) {
    super();
    this.startWorker();
    this.timer = setInterval(() => {
      this.schedule(0);
    }, interval);
    this.timer.unref();
  }
  private startWorker(): void {
    if (this.closed) return;
    const generation = ++this.generation;
    this.workerStarted = performance.now();
    this.exited = false;
    let worker: Worker;
    try {
      worker = this.createWorker(this.root);
    } catch (error) {
      this.exited = true;
      this.problem = error instanceof Error ? error.message : String(error);
      this.recover();
      return;
    }
    this.worker = worker;
    worker.on("message", (response: unknown) => {
      if (generation !== this.generation) return;
      const pending = this.settle;
      this.settle = undefined;
      if (!pending) return;
      try {
        if (!response || typeof response !== "object" || !("ok" in response))
          throw new Error("invalid workspace worker response");
        if (response.ok !== true) {
          throw decodeWorkerFailure(response);
        }
        if (this.closed) {
          diagnostic(
            LogLevel.Debug,
            DiagnosticOperation.WorkspaceRefresh,
            DiagnosticOutcome.Discarded,
            {},
            undefined,
            "result discarded during shutdown",
          );
          pending.resolve();
          return;
        }
        if ("cache" in response) {
          const cache = response.cache;
          if (
            !cache ||
            typeof cache !== "object" ||
            !("captureReused" in cache) ||
            typeof cache.captureReused !== "boolean" ||
            !("publicationReused" in cache) ||
            typeof cache.publicationReused !== "boolean"
          )
            throw new Error("invalid workspace worker cache observations");
          this.metrics.count(cache.captureReused ? "workspaceReuses" : "workspaceCaptures");
          if (cache.publicationReused) this.metrics.count("publicationReuses");
        }
        if ("timings" in response) {
          const timings = response.timings;
          if (
            !timings ||
            typeof timings !== "object" ||
            !("collect" in timings) ||
            !("formatting" in timings) ||
            ![timings.collect, timings.formatting].every(
              (value) => typeof value === "number" && Number.isFinite(value) && value >= 0,
            )
          )
            throw new Error("invalid workspace worker timings");
          this.metrics.phase("collect", Number(timings.collect));
          this.metrics.phase("formatting", Number(timings.formatting));
        }
        if ("unchanged" in response) {
          const current = response.unchanged;
          if (
            !current ||
            typeof current !== "object" ||
            !("revision" in current) ||
            !("collectedAt" in current) ||
            typeof current.collectedAt !== "string" ||
            !Number.isFinite(Date.parse(current.collectedAt)) ||
            !this.index ||
            current.revision !== this.index.snapshot.revision
          )
            throw new Error("invalid unchanged workspace response");
          this.index.snapshot.collectedAt = current.collectedAt;
          if (!this.watchTriggered || this.watchers.degraded) this.watchDirectories(this.index.snapshot.directories);
          this.problem = "";
          if (performance.now() - this.workerStarted >= 60_000) this.restartAttempts = 0;
          if ("gitOperationFinished" in response && response.gitOperationFinished === true)
            this.emit("gitOperationFinished");
          pending.resolve();
          return;
        }
        const snapshot = readSnapshot("snapshot" in response ? response.snapshot : undefined);
        if (snapshot.root !== this.root) throw new Error("workspace worker returned another project");
        const previous = this.revision;
        this.index = new WorkspaceIndex(snapshot, this.index);
        if (this.problem)
          diagnostic(
            LogLevel.Info,
            DiagnosticOperation.WorkspaceRefresh,
            DiagnosticOutcome.Recovered,
            { root: this.root },
            undefined,
            "Workspace refresh recovered",
          );
        this.problem = "";
        if (performance.now() - this.workerStarted >= 60_000) this.restartAttempts = 0;
        this.watchDirectories(snapshot.directories);
        if (this.revision !== previous) this.emit("change", this.revision);
        pending.resolve();
      } catch (error) {
        pending.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
    worker.on("error", (error) => {
      if (generation !== this.generation) return;
      diagnostic(LogLevel.Error, DiagnosticOperation.WorkspaceWorker, DiagnosticOutcome.Failed, {}, error);
      this.problem = error.message;
    });
    worker.on("exit", (code) => {
      if (generation !== this.generation) return;
      this.exited = true;
      this.worker = undefined;
      if (!this.closed) {
        this.problem = `Workspace worker exited (${String(code)})`;
        diagnostic(
          LogLevel.Error,
          DiagnosticOperation.WorkspaceWorker,
          DiagnosticOutcome.Stopped,
          { exitStatus: code },
          undefined,
          "exited",
        );
        this.emit("freshness");
      }
      if (this.settle) {
        this.settle.reject(new Error(`workspace worker exited before publication: ${String(code)}`));
        this.settle = undefined;
      }
      if (!this.closed) this.recover();
    });
  }
  private recover(): void {
    if (this.closed || this.restart) return;
    if (this.restartAttempts >= 3) {
      this.problem += "; automatic recovery exhausted; retry workspace refresh";
      this.emit("freshness");
      return;
    }
    const delay = 1000 * 2 ** this.restartAttempts++;
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.WorkspaceWorker,
      DiagnosticOutcome.Retrying,
      { attempt: this.restartAttempts, delayMs: delay },
      undefined,
      "restarting failed read-only worker",
    );
    this.restart = setTimeout(() => {
      this.restart = undefined;
      if (this.closed) return;
      this.startWorker();
      this.emit("restart");
      if (!this.exited) void this.reconcile().catch(() => undefined);
    }, delay);
    this.emit("freshness");
  }
  /** Initial acquisition may recover a failed worker; ordinary document errors remain visible. */
  async ready(): Promise<void> {
    while (!this.closed && !this.index) {
      try {
        await this.reconcile();
      } catch (error) {
        if (!this.restart) throw error;
        await new Promise<void>((resolve) => {
          this.once("restart", resolve);
        });
      }
    }
  }
  retry(): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.exited) {
      clearTimeout(this.restart);
      this.restart = undefined;
      this.restartAttempts = 0;
      this.startWorker();
    }
    return this.reconcile(true);
  }
  get records() {
    return this.index ? [...this.index.references.values()] : [];
  }
  get revision() {
    return this.index?.snapshot.revision ?? "";
  }
  get refreshing() {
    return this.pending !== undefined;
  }
  get watcherCount(): number {
    return this.watchers.size;
  }
  /** Cross the mutation boundary, then let observed inputs decide whether acquisition is needed. */
  async reconcileAfterChange(): Promise<void> {
    if (this.pending) await this.pending.catch(() => undefined);
    await this.reconcile();
  }
  reconcile(fresh = false, useWatchHints = false): Promise<void> {
    if (this.closed) return Promise.resolve();
    if (this.pending) {
      if (!fresh) return this.pending;
      if (!this.queuedFresh) {
        const queued = this.pending
          .catch(() => undefined)
          .then(() => {
            if (this.queuedFresh === queued) this.queuedFresh = undefined;
            return this.reconcile(true);
          });
        this.queuedFresh = queued;
      }
      return this.queuedFresh;
    }
    const started = performance.now();
    this.metrics.count("refreshes");
    this.pending = new Promise<void>((resolve, reject) => {
      if (this.exited) {
        reject(new Error(this.problem || "workspace worker is unavailable"));
        return;
      }
      this.settle = { resolve, reject };
      const request =
        fresh || this.watchOverflow
          ? WorkspaceRequest.Fresh
          : useWatchHints && this.changedPaths.size
            ? { changed: [...this.changedPaths] }
            : WorkspaceRequest.Refresh;
      this.watchTriggered = typeof request === "object";
      this.changedPaths.clear();
      this.watchOverflow = false;
      this.worker?.postMessage(request);
    })
      .catch((error: unknown) => {
        this.metrics.count("refreshFailures");
        const message = error instanceof Error ? error.message : String(error);
        if (message !== this.problem)
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WorkspaceRefresh,
            DiagnosticOutcome.Failed,
            { root: this.root, hasSnapshot: this.index !== undefined },
            error,
            this.index ? "Could not refresh workspace. Kept the previous snapshot" : "Could not load workspace",
          );
        this.problem = message;
        throw error;
      })
      .finally(() => {
        const durationMs = performance.now() - started;
        this.metrics.duration("refresh", durationMs);
        diagnostic(
          LogLevel.Debug,
          DiagnosticOperation.WorkspaceRefresh,
          this.closed
            ? DiagnosticOutcome.Discarded
            : this.problem
              ? DiagnosticOutcome.Unavailable
              : DiagnosticOutcome.Completed,
          {
            durationMs,
            records: this.index?.references.size ?? 0,
            watchers: this.watchers.size,
          },
        );
        this.pending = undefined;
        if (this.changedPaths.size || this.watchOverflow) this.schedule(0, true);
        this.emit("freshness");
      });
    this.emit("freshness");
    return this.pending;
  }
  async search(revision: string, references: string[], query: string, signal?: AbortSignal): Promise<string[]> {
    if (!references.length) return [];
    const worker = this.worker;
    if (!worker || this.closed || this.activeSearches >= 4)
      throw new WebError(503, "Record search is busy. Try again shortly.");
    signal?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const unavailable = new WebError(503, "Record search is unavailable. Try again shortly.");
    return new Promise<string[]>((resolve, reject) => {
      const cancel = () => {
        port1.postMessage("cancel");
        reject(signal?.aborted ? new DOMException("Request closed", "AbortError") : unavailable);
      };
      const exited = () => {
        port1.close();
      };
      const timer = setTimeout(cancel, 10_000);
      this.activeSearches++;
      port1.once("close", () => {
        this.activeSearches--;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.searchShutdown.signal.removeEventListener("abort", cancel);
        worker.off("exit", exited);
        reject(unavailable);
      });
      port1.once("message", (message: unknown) => {
        if (
          message &&
          typeof message === "object" &&
          "matches" in message &&
          Array.isArray(message.matches) &&
          message.matches.every((id: unknown): id is string => typeof id === "string")
        )
          resolve(message.matches);
        else reject(decodeWorkerFailure(message));
        port1.close();
      });
      worker.once("exit", exited);
      signal?.addEventListener("abort", cancel, { once: true });
      this.searchShutdown.signal.addEventListener("abort", cancel, { once: true });
      try {
        worker.postMessage({ search: { revision, references, query, reply: port2 } } satisfies WorkspaceSearchRequest, [
          port2,
        ]);
      } catch (error) {
        port2.close();
        port1.close();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private watchDirectories(directories: string[]): void {
    if (!this.closed) this.watchers.update(directories);
  }
  private schedule(delay: number, useWatchHints = false): void {
    if (this.closed || this.debounce) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      void this.reconcile(false, useWatchHints).catch(() => undefined);
    }, delay);
  }
  close(): Promise<void> {
    if (this.closed) return this.finished;
    this.closed = true;
    this.searchShutdown.abort();
    clearInterval(this.timer);
    clearTimeout(this.restart);
    this.restart = undefined;
    this.emit("restart");
    clearTimeout(this.debounce);
    this.watchers.close();
    this.finished = (async () => {
      const worker = this.worker;
      if (worker && !this.exited) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const exit = new Promise<void>((resolve) => {
          worker.once("exit", () => {
            resolve();
          });
        });
        const deadline = new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            diagnostic(
              LogLevel.Warn,
              DiagnosticOperation.WorkspaceWorker,
              DiagnosticOutcome.Stopped,
              { timeoutMs: 5000 },
              undefined,
              "graceful shutdown timed out",
            );
            void worker.terminate().catch(() => undefined);
            worker.unref();
            resolve();
          }, 5000);
        });
        try {
          worker.postMessage(WorkspaceRequest.Close);
          await Promise.race([exit, deadline]);
        } finally {
          clearTimeout(timer);
        }
      }
      this.removeAllListeners();
    })();
    return this.finished;
  }
  private finished = Promise.resolve();
}
