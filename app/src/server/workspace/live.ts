import { watchWorker } from "./worker-events.js";
import type { taskCommits } from "../../core/git/history.js";
import { statfsSync } from "node:fs";
import { gitOperationMarkers } from "../../core/git/refs.js";
import { WebError } from "../http/errors.js";
import { decodeWorkerFailure } from "../http/error-response.js";
import { EventEmitter } from "node:events";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { MessageChannel, Worker } from "node:worker_threads";
import { distributionRoot } from "../../core/projects/project-context.js";
import { applicationWorkerFile } from "../../core/distribution/bundle-layout.mts";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { WorkspaceIndex } from "./workspace-service.js";
import { WebMetrics, type RequestTimings } from "../http/observability.js";
import { decodeWorkspaceSnapshot as readSnapshot } from "./workspace-codec.js";
import { DirectoryWatches } from "./directory-watches.js";
import { WorkspaceRequest, type WorkspaceQueryRequest, type WorkspaceQuery } from "./workspace-protocol.js";

// Local Linux filesystems deliver directory notifications for writes from other
// processes. Keep the short fallback on network mounts and unknown filesystems.
function localNotifications(root: string): boolean {
  if (process.platform !== "linux") return false;
  try {
    return [0xef53, 0x58465342, 0x9123683e, 0x1021994].includes(statfsSync(root).type);
  } catch {
    return false;
  }
}

/** Watch notifications are hints. A worker reconciles periodically; readers retain the last complete snapshot. */
export class WorkspaceMonitor extends EventEmitter {
  private readonly watchers = new DirectoryWatches(
    (directory, name) => {
      this.noteChange(name ? join(directory, name) : undefined);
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
  private suspended = false;
  private resuming: Promise<void> | undefined;
  private mutations = 0;
  private quietPolls = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private readonly observedPaths = new Set<string>();
  private readonly changedPaths = new Set<string>();
  private watchOverflow = false;
  private watchTriggered = false;
  private pending: Promise<void> | undefined;
  private queuedFresh: Promise<void> | undefined;
  private settle: { timing?: RequestTimings; resolve: () => void; reject: (error: Error) => void } | undefined;
  private closed = false;
  private readonly queries = new Set<() => void>();
  private readonly queryShutdown = new AbortController();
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
    const backoff = interval === 3000 && localNotifications(this.root);
    this.timer = setInterval(() => {
      if (this.suspended || this.mutations) return;
      // The watcher still wakes immediately. Probe every fourth tick in a quiet
      // local workspace and return to normal cadence as soon as anything changes.
      if (
        backoff &&
        this.index &&
        !this.problem &&
        !this.watchers.degraded &&
        ++this.quietPolls > 2 &&
        this.quietPolls % 4 !== 0
      )
        return;
      this.schedule(0, true);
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
    watchWorker(worker, () => generation === this.generation, {
      message: (response) => {
        const started = performance.now();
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
            pending.timing?.header("collect", Number(timings.collect));
            pending.timing?.header("formatting", Number(timings.formatting));
            this.metrics.phase("collect", Number(timings.collect));
            this.metrics.phase("formatting", Number(timings.formatting));
          }
          const published = () => {
            const elapsed = performance.now() - started;
            this.metrics.phase("workspacePublication", elapsed);
            pending.timing?.header("workspacePublication", elapsed);
            if ("gitOperationFinished" in response && response.gitOperationFinished === true)
              this.emit("gitOperationFinished");
            else if ("finalizationChanged" in response && response.finalizationChanged === true)
              this.emit("finalizationChanged");
            this.emit("reconciled");
            pending.resolve();
          };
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
            published();
            return;
          }
          const snapshot = readSnapshot("snapshot" in response ? response.snapshot : undefined);
          if (snapshot.root !== this.root) throw new Error("workspace worker returned another project");
          const previous = this.revision;
          this.quietPolls = 0;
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
          // A missing file may be watched through an existing ancestor.
          this.observedPaths.clear();
          for (const input of snapshot.inputs.keys()) {
            for (let path = input; !this.observedPaths.has(path); path = dirname(path)) this.observedPaths.add(path);
          }
          this.watchDirectories(snapshot.directories);
          if (this.revision !== previous) this.emit("change", this.revision);
          published();
        } catch (error) {
          pending.reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
      error: (error) => {
        diagnostic(LogLevel.Error, DiagnosticOperation.WorkspaceWorker, DiagnosticOutcome.Failed, {}, error);
        this.problem = error.message;
      },
      exit: (code) => {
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
      },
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
  suspend(): void {
    this.suspended = true;
    clearTimeout(this.debounce);
    this.debounce = undefined;
  }
  resume(): Promise<void> {
    if (this.resuming) return this.resuming;
    if (!this.suspended) return Promise.resolve();
    this.suspended = false;
    this.quietPolls = 0;
    // Always check for missed events before the first reader reuses a warm view.
    this.resuming = this.reconcileAfterChange()
      .catch(() => undefined)
      .finally(() => {
        this.resuming = undefined;
      });
    return this.resuming;
  }
  /** Retain watch hints during a write. The caller will request the post-write
   * snapshot as soon as the operation has committed its effects. */
  async duringMutation<T>(apply: () => Promise<T>): Promise<T> {
    this.mutations++;
    try {
      return await apply();
    } finally {
      this.mutations--;
      if (this.changedPaths.size || this.watchOverflow) this.schedule(120, true);
    }
  }

  /** A single return to the list can use the just-published snapshot. Never
   * reuse it for editing or decisions, or after a new input event. */
  canReusePublication(index: WorkspaceIndex): boolean {
    return (
      this.index === index &&
      !this.problem &&
      !this.pending &&
      !this.mutations &&
      !this.suspended &&
      !this.watchers.degraded &&
      !this.watchOverflow &&
      !this.changedPaths.size &&
      !this.debounce
    );
  }

  /** Cross the mutation boundary, then let observed inputs decide whether acquisition is needed. */
  async reconcileAfterChange(timing?: RequestTimings): Promise<void> {
    if (this.pending) await this.pending.catch(() => undefined);
    await this.reconcile(false, false, timing);
  }
  reconcile(fresh = false, useWatchHints = false, timing?: RequestTimings): Promise<void> {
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
    // An explicit acquisition also consumes any queued watcher/timer request.
    clearTimeout(this.debounce);
    this.debounce = undefined;
    const started = performance.now();
    this.metrics.count("refreshes");
    this.pending = new Promise<void>((resolve, reject) => {
      if (this.exited) {
        reject(new Error(this.problem || "workspace worker is unavailable"));
        return;
      }
      this.settle = { resolve, reject, ...(timing ? { timing } : {}) };
      const request =
        fresh || this.watchOverflow
          ? WorkspaceRequest.Fresh
          : useWatchHints && this.changedPaths.size
            ? { changed: [...this.changedPaths] }
            : useWatchHints && this.index && !this.problem && !this.watchers.degraded
              ? WorkspaceRequest.Idle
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
        // Events queued during collection can now be checked against the new snapshot.
        for (const path of this.changedPaths) if (!this.observes(path)) this.changedPaths.delete(path);
        if (this.changedPaths.size || this.watchOverflow) this.schedule(0, true);
        this.emit("freshness");
      });
    this.emit("freshness");
    return this.pending;
  }
  async search(revision: string, references: string[], query: string, signal?: AbortSignal): Promise<string[]> {
    if (!references.length) return [];
    return this.lookup(
      { kind: "search", revision, references, query },
      (message) => {
        if (
          message &&
          typeof message === "object" &&
          "matches" in message &&
          Array.isArray(message.matches) &&
          message.matches.every((id: unknown): id is string => typeof id === "string")
        )
          return message.matches;
        throw decodeWorkerFailure(message);
      },
      signal,
    );
  }

  taskHistory = (path: string, tip: string, offset: number) =>
    this.lookup({ kind: "history", path, tip, offset }, (message): ReturnType<typeof taskCommits> => {
      if (
        message &&
        typeof message === "object" &&
        "tip" in message &&
        typeof message.tip === "string" &&
        "commits" in message &&
        Array.isArray(message.commits) &&
        message.commits.length <= 50 &&
        message.commits.every(
          (item: unknown) =>
            !!item &&
            typeof item === "object" &&
            "revision" in item &&
            typeof item.revision === "string" &&
            "subject" in item &&
            typeof item.subject === "string",
        ) &&
        "next" in message &&
        (message.next === undefined || message.next === offset + 50)
      )
        return message as ReturnType<typeof taskCommits>;
      throw decodeWorkerFailure(message);
    });

  private async lookup<T>(request: WorkspaceQuery, decode: (message: unknown) => T, signal?: AbortSignal): Promise<T> {
    const label = request.kind === "search" ? "Record search" : "Task history";
    const worker = this.worker;
    if (!worker || this.closed || this.queries.size >= 4)
      throw new WebError(503, label + " is busy. Try again shortly.");
    signal?.throwIfAborted();
    const { port1, port2 } = new MessageChannel();
    const unavailable = new WebError(503, label + " is unavailable. Try again shortly.");
    return new Promise<T>((resolve, reject) => {
      let escalation: NodeJS.Timeout | undefined;
      const cancel = () => {
        if (escalation) return;
        port1.postMessage("cancel");
        // Cancellation is acknowledged by closing the reply port. Bound this
        // handshake independently of how long a real history walk takes.
        escalation = setTimeout(() => {
          if (this.worker !== worker || this.closed) return;
          this.generation++;
          this.worker = undefined;
          this.exited = true;
          this.problem = "Workspace query cancellation timed out";
          this.settle?.reject(new Error(this.problem));
          this.settle = undefined;
          for (const close of this.queries) close();
          void worker.terminate().catch(() => undefined);
          this.recover();
        }, 5000);
        escalation.unref();
        reject(signal?.aborted ? new DOMException("Request closed", "AbortError") : unavailable);
      };
      const exited = () => {
        port1.close();
      };
      // A cold task history may need a full rename walk. The short search
      // deadline must not make an otherwise valid task impossible to open.
      const timer = request.kind === "search" ? setTimeout(cancel, 10_000) : undefined;
      this.queries.add(exited);
      port1.once("close", () => {
        this.queries.delete(exited);
        clearTimeout(escalation);
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        this.queryShutdown.signal.removeEventListener("abort", cancel);
        worker.off("exit", exited);
        reject(unavailable);
      });
      port1.once("message", (message: unknown) => {
        if (escalation) {
          port1.close();
          return;
        }
        try {
          resolve(decode(message));
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
        port1.close();
      });
      worker.once("exit", exited);
      signal?.addEventListener("abort", cancel, { once: true });
      this.queryShutdown.signal.addEventListener("abort", cancel, { once: true });
      try {
        worker.postMessage({ lookup: { ...request, reply: port2 } } satisfies WorkspaceQueryRequest, [port2]);
      } catch (error) {
        port2.close();
        port1.close();
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
  private observes(path: string): boolean {
    return (
      !this.index ||
      !!this.problem ||
      this.watchers.degraded ||
      this.observedPaths.has(path) ||
      this.index.snapshot.inputs.has(dirname(path))
    );
  }

  /** An event without a path requires a full refresh. During collection, the
   * new set of inputs may include files the previous snapshot did not use. */
  noteChange(path?: string): void {
    if (path && !this.pending && !this.observes(path)) return;
    if (path && this.changedPaths.size < 256 && !this.watchOverflow) this.changedPaths.add(path);
    else this.watchOverflow = true;
    if (!this.pending) this.schedule(120, true);
  }

  private watchDirectories(directories: string[]): void {
    if (!this.closed) this.watchers.update(directories);
  }
  private schedule(delay: number, useWatchHints = false): void {
    if (this.closed || this.debounce || this.mutations) return;
    if (this.suspended && ![...this.changedPaths].some((path) => gitOperationMarkers.includes(basename(path)))) return;
    this.debounce = setTimeout(() => {
      this.debounce = undefined;
      if (this.mutations) return;
      void this.reconcile(false, useWatchHints).catch(() => undefined);
    }, delay);
  }
  close(): Promise<void> {
    if (this.closed) return this.finished;
    this.closed = true;
    this.queryShutdown.abort();
    for (const close of this.queries) close();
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
