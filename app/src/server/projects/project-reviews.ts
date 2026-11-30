import { isAbsolute } from "node:path";
import { parentPort, Worker } from "node:worker_threads";
import type { RegisteredProject } from "../../core/projects/project-registry.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { validation, type Validation } from "../../core/runtime/validation.js";
import { decodeWorkerFailure, workerFailure } from "../http/error-response.js";
import { ReviewInventory, summaryObservations } from "./review-inventory.js";
import { performance } from "node:perf_hooks";
import { WebMetrics } from "../http/observability.js";
import type { WorkspaceIndex } from "../workspace/workspace-service.js";

export interface ProjectReviewCount {
  count?: number;
  problem?: string;
  revision?: number;
}
type ProjectLocation = Pick<RegisteredProject, "id" | "path">;
const check: Validation = validation("Invalid project review summary");
function locations(input: unknown): ProjectLocation[] {
  check(Array.isArray(input), "projects", "must be an array");
  const ids = new Set<string>();
  return input.map((value: unknown) => {
    check(value && typeof value === "object", "project", "must be an object");
    check("id" in value && typeof value.id === "string" && /^[a-f0-9]{24}$/.test(value.id), "id", "is invalid");
    check("path" in value && typeof value.path === "string" && isAbsolute(value.path), "path", "must be absolute");
    check(!ids.has(value.id), "id", "must be unique");
    ids.add(value.id);
    return { id: value.id, path: value.path };
  });
}

interface ReviewJob extends ProjectLocation {
  sweep?: number;
  generation: number;
}
interface Summary extends ProjectReviewCount {
  path: string;
  generation: number;
  at: number;
  delegated: boolean;
  dirty: boolean;
  worker?: number;
  stalls?: number;
  quiet?: number;
}
function job(input: unknown): ReviewJob {
  const [project] = locations([input]);
  check(
    project &&
      input &&
      typeof input === "object" &&
      "generation" in input &&
      Number.isSafeInteger(input.generation) &&
      Number(input.generation) >= 0,
    "generation",
    "is invalid",
  );
  return {
    ...project,
    generation: Number(input.generation),
    ...("sweep" in input && Number.isSafeInteger(input.sweep) ? { sweep: Number(input.sweep) } : {}),
  };
}

export function serveProjectReviewWorker(): void {
  const port = parentPort;
  if (!port) throw new Error("Project review summaries require a worker port");
  const observations = summaryObservations();
  const readers = new Map<string, { path: string; reader: ReviewInventory }>();
  const shared = new Map<string, string>();
  let sweep: number | undefined;
  let pending = Promise.resolve();
  port.on("message", (input: unknown) => {
    pending = pending.then(async () => {
      if (input && typeof input === "object" && "retain" in input) {
        check(
          Array.isArray(input.retain) && input.retain.every((id: unknown) => typeof id === "string"),
          "retain",
          "must list project IDs",
        );
        const ids = new Set(input.retain);
        const paths = new Set(
          "paths" in input && Array.isArray(input.paths)
            ? input.paths.filter((path): path is string => typeof path === "string")
            : [],
        );
        observations.retain(paths);
        shared.clear();
        for (const [id, reader] of readers) if (!ids.has(id) || !paths.has(reader.path)) readers.delete(id);
        return;
      }
      const project = job(input);
      const started = performance.now();
      try {
        let saved = readers.get(project.id);
        if (saved?.path !== project.path) {
          saved = { path: project.path, reader: new ReviewInventory(project.path, observations) };
        }
        readers.delete(project.id);
        if (readers.size >= 4) {
          const oldest = readers.keys().next().value;
          if (oldest !== undefined) readers.delete(oldest);
        }
        readers.set(project.id, saved);
        if (project.sweep === undefined || project.sweep !== sweep) shared.clear();
        sweep = project.sweep;
        let observation: string | undefined;
        let progressAt = started;
        const result = await saved.reader.collect(
          shared,
          (reason) => {
            observation = reason;
          },
          () => {
            if (performance.now() - progressAt >= 10000) {
              progressAt = performance.now();
              port.postMessage({ ...project, progress: true });
            }
          },
        );
        port.postMessage({ ...project, observation, count: result.count, durationMs: performance.now() - started });
      } catch (error) {
        port.postMessage({ ...project, ...workerFailure(error) });
      }
    });
    void pending.catch((error: unknown) => {
      port.postMessage(workerFailure(error));
      port.close();
    });
  });
}

/** A bounded processing queue lets independent projects finish and keeps only complete counts. */
export class ProjectReviews {
  private readonly workers = new Map<Worker, ReviewJob | undefined>();
  private readonly deadlines = new Map<Worker, NodeJS.Timeout>();
  private clearDeadline(worker: Worker) {
    clearTimeout(this.deadlines.get(worker));
    this.deadlines.delete(worker);
  }
  private watch(worker: Worker, request: ReviewJob) {
    this.clearDeadline(worker);
    const deadline = setTimeout(() => {
      if (this.closed || this.workers.get(worker) !== request) return;
      this.deadlines.delete(worker);
      this.workers.delete(worker);
      const value = this.values.get(request.id);
      if (value?.generation === request.generation) value.stalls = Math.min((value.stalls ?? 0) + 1, 6);
      this.failed(request, new Error("Review inventory made no progress for 60 seconds. Retrying after a delay."));
      void worker.terminate();
      this.dispatch();
    }, 60000);
    deadline.unref();
    this.deadlines.set(worker, deadline);
  }
  private readonly values = new Map<string, Summary>();
  private projects: ProjectLocation[] = [];
  private closed = false;
  private sequence = 0;
  private sweep = 0;
  constructor(
    private readonly bundle: string,
    private readonly changed: (id: string, value: ProjectReviewCount) => void,
    private readonly createWorker: () => Worker = () =>
      new Worker(this.bundle, { workerData: { workbenchProjectReviews: true } }),
    private readonly metrics = new WebMetrics(),
  ) {}
  read(projects: readonly ProjectLocation[], refresh = false): ReadonlyMap<string, ProjectReviewCount> {
    this.sweep++;
    const membershipChanged =
      projects.length !== this.projects.length ||
      projects.some(({ id, path }, i) => id !== this.projects[i]?.id || path !== this.projects[i].path);
    if (membershipChanged) this.projects = projects.map(({ id, path }) => ({ id, path }));
    if (membershipChanged)
      for (const worker of this.workers.keys())
        worker.postMessage({
          retain: projects.map((project) => project.id),
          paths: projects.map((project) => project.path),
        });
    const paths = new Map(projects.map((project) => [project.id, project.path]));
    const active = new Set([...this.workers.values()].flatMap((value) => (value ? [value.id] : [])));
    for (const [id, value] of this.values) if (paths.get(id) !== value.path) this.values.delete(id);
    for (const project of projects) {
      let value = this.values.get(project.id);
      if (!value) {
        value = {
          path: project.path,
          generation: ++this.sequence,
          at: 0,
          revision: 0,
          delegated: false,
          dirty: true,
        };
        this.values.set(project.id, value);
      }
      // Promptly confirm an observed change (including an acknowledgment on another
      // page). Only a subsequent unchanged observation may stretch the polling interval.
      const delay = value.stalls ? 3000 * 2 ** value.stalls : value.quiet ? 15000 * 2 ** value.quiet : 3000;
      if (!value.delegated && !value.dirty && !active.has(project.id) && (refresh || Date.now() - value.at >= delay)) {
        if (refresh) delete value.quiet;
        value.at = Date.now();
        value.dirty = true;
        value.generation = ++this.sequence;
      }
    }
    this.dispatch();
    return this.values;
  }
  /** Open project monitors already own acquisition; their published queue is authoritative. */
  observe(project: ProjectLocation, index?: WorkspaceIndex): void {
    const previous = this.values.get(project.id);
    if (!index) {
      if (previous?.path === project.path && previous.delegated) {
        previous.delegated = false;
        // A monitor can go idle between a filesystem edit and its next snapshot.
        previous.dirty = true;
        previous.generation = ++this.sequence;
      }
      return;
    }
    const problem = index.snapshot.tasks.problem;
    const count = problem
      ? previous?.path === project.path
        ? previous.count
        : undefined
      : index.select({}).pendingReviews;
    const changed = previous?.count !== count || previous?.problem !== (problem || undefined);
    const result = {
      ...(count === undefined ? {} : { count }),
      ...(problem ? { problem } : {}),
      revision: changed ? ++this.sequence : (previous?.revision ?? 0),
    };
    this.metrics.count("reviewSummaryReuses");
    this.values.set(project.id, {
      path: project.path,
      ...result,
      generation: ++this.sequence,
      at: Date.now(),
      delegated: true,
      dirty: false,
    });
    if (changed) this.changed(project.id, result);
    this.dispatch();
  }
  invalidate(id?: string): void {
    for (const [key, value] of this.values)
      if (id === undefined || id === key) {
        value.generation = ++this.sequence;
        value.dirty = true;
        delete value.quiet;
      }
    this.dispatch();
  }
  private dispatch(): void {
    if (this.closed) return;
    const unmonitored = this.projects.filter((project) => !this.values.get(project.id)?.delegated);
    if (!unmonitored.length) {
      const workers = [...this.workers.keys()];
      this.workers.clear();
      for (const worker of workers) {
        this.clearDeadline(worker);
        void worker.terminate();
      }
      return;
    }
    const active = new Set([...this.workers.values()].flatMap((value) => (value ? [value.id] : [])));
    const queued = unmonitored.filter((project) => {
      const value = this.values.get(project.id);
      return value?.dirty && !active.has(project.id);
    });
    while (queued.length) {
      let worker = [...this.workers].find(([, value]) => !value)?.[0];
      if (!worker && this.workers.size >= 2) break;
      // Prefer a warm reader but allow work stealing when its owner is busy.
      const preferred = worker
        ? queued.findIndex((project) => this.values.get(project.id)?.worker === worker?.threadId)
        : -1;
      const [project] = queued.splice(Math.max(0, preferred), 1);
      if (!project) break;
      if (!worker) {
        try {
          worker = this.start();
        } catch (error) {
          this.failed(project, error);
          continue;
        }
      }
      const value = this.values.get(project.id);
      if (!value) continue;
      value.worker = worker.threadId;
      const request = { ...project, generation: value.generation, sweep: this.sweep };
      this.metrics.count("reviewSummaryJobs");
      this.workers.set(worker, request);
      value.dirty = false;
      try {
        this.watch(worker, request);
        worker.postMessage(request);
      } catch (error) {
        this.clearDeadline(worker);
        this.failed(request, error);
        this.workers.delete(worker);
        void worker.terminate();
      }
    }
  }
  private failed(project: ProjectLocation, error: unknown): void {
    const value = this.values.get(project.id);
    if (
      value?.path !== project.path ||
      value.delegated ||
      ("generation" in project && project.generation !== value.generation)
    )
      return;
    const problem = error instanceof Error ? error.message : String(error);
    const changed = value.problem !== problem;
    value.problem = problem;
    value.at = Date.now();
    value.dirty = false;
    this.metrics.count("reviewSummaryFailures");
    if (!changed) return;
    value.revision = ++this.sequence;
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.WorkspaceRefresh,
      DiagnosticOutcome.Failed,
      { operation: "project review summary", project: project.id },
      error,
    );
    if (!this.closed) this.changed(project.id, value);
  }
  private start(): Worker {
    const worker = this.createWorker();
    this.workers.set(worker, undefined);
    worker.on("message", (input: unknown) => {
      const request = this.workers.get(worker);
      if (this.closed || !request) return;
      try {
        const response = job(input);
        check(
          response.id === request.id && response.path === request.path && response.generation === request.generation,
          "response",
          "does not match its request",
        );
        if (input && typeof input === "object" && "progress" in input && input.progress === true) {
          this.watch(worker, request);
          return;
        }
        this.clearDeadline(worker);
        const previous = this.values.get(response.id);
        if (previous?.generation === response.generation && !previous.delegated) {
          if ("error" in (input as object)) this.failed(request, decodeWorkerFailure(input));
          else {
            check(
              input &&
                typeof input === "object" &&
                "count" in input &&
                Number.isSafeInteger(input.count) &&
                Number(input.count) >= 0,
              "response",
              "is invalid",
            );
            if ("observation" in input) {
              if (input.observation === "hit") this.metrics.count("reviewSummaryHits");
              else {
                this.metrics.count("reviewSummaryBuilds");
                if (input.observation === "changed") this.metrics.count("reviewSummaryChanges");
                if (input.observation === "reconcile") this.metrics.count("reviewSummaryReconciliations");
              }
            }
            const count = Number(input.count),
              changed = previous.count !== count || !!previous.problem;
            if ("durationMs" in input && typeof input.durationMs === "number")
              this.metrics.phase("reviews", input.durationMs);
            const value = {
              ...previous,
              count,
              at: Date.now(),
              revision: changed ? ++this.sequence : (previous.revision ?? 0),
            };
            delete value.problem;
            // Back off only proven hits. A changed plan can preserve the count.
            value.quiet =
              !changed && "observation" in input && input.observation === "hit"
                ? Math.min(2, (previous.quiet ?? 0) + 1)
                : 0;
            delete value.stalls;
            this.values.set(response.id, value);
            if (changed) this.changed(response.id, { count, revision: value.revision });
          }
        } else this.metrics.count("reviewSummaryDiscards");
        this.workers.set(worker, undefined);
        this.dispatch();
      } catch (error) {
        this.clearDeadline(worker);
        this.failed(request, error);
        this.workers.delete(worker);
        void worker.terminate();
        this.dispatch();
      }
    });
    worker.once("error", (error: Error) => {
      this.clearDeadline(worker);
      const request = this.workers.get(worker);
      if (request) this.failed(request, error);
      this.workers.delete(worker);
      void worker.terminate();
      this.dispatch();
    });
    worker.once("exit", (code) => {
      this.clearDeadline(worker);
      const request = this.workers.get(worker);
      this.workers.delete(worker);
      if (!this.closed && request) this.failed(request, new Error(`Project review worker exited (${String(code)})`));
      this.dispatch();
    });
    return worker;
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const worker of this.workers.keys()) this.clearDeadline(worker);
    await Promise.all([...this.workers.keys()].map(async (worker) => worker.terminate()));
    this.workers.clear();
    this.values.clear();
  }
}
