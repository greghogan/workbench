import type { ServerResponse } from "node:http";
import { diagnostic, LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../../core/diagnostics/diagnostics.mjs";
import type { RegisteredProject } from "../../core/projects/project-registry.js";
import { pinnedProjectBase, projectBase } from "./project-mounts.js";
import { WebError } from "../http/errors.js";
import { startWebServer } from "../http/server.js";
import type { RuntimeBundles } from "../workspace/worker-generation.js";
import type { WorkspaceIndex } from "../workspace/workspace-service.js";

interface Admission {
  done: Promise<void>;
  release: () => void;
}
/** Admission, resource ownership, and shutdown share one owner and one drain barrier. */
export class HubLifecycle {
  private phase: "open" | "closing" = "open";
  private readonly handlers = new Set<Admission>();
  private readonly resources = new Set<string>();
  get closing(): boolean {
    return this.phase === "closing";
  }
  get mutations(): number {
    return this.resources.size;
  }
  admit(): Admission {
    if (this.phase !== "open") throw new WebError(503, "Service is stopping");
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const admission = {
      done,
      release: () => {
        this.handlers.delete(admission);
        finish();
      },
    };
    this.handlers.add(admission);
    return admission;
  }
  claim(resource: string): () => void {
    if (this.resources.has(resource))
      throw new WebError(409, "This resource is being changed; retry when the operation completes");
    this.resources.add(resource);
    return () => this.resources.delete(resource);
  }
  stop(): void {
    this.phase = "closing";
  }
  async drain(): Promise<void> {
    await Promise.all([...this.handlers].map((entry) => entry.done));
  }
}
interface ProjectView {
  path: string;
  application: Promise<Awaited<ReturnType<typeof startWebServer>>>;
  active: number;
  used: number;
  idleAt?: number;
  expiry?: ReturnType<typeof setTimeout>;
  pause?: ReturnType<typeof setTimeout>;
  suspended?: boolean;
  unsubscribe?: () => void;
}
/** Evict idle views only; a response stream owns its view until the connection finishes. */
export class ProjectViews {
  private readonly entries = new Map<string, ProjectView>();
  private readonly blocked = new Set<string>();
  private sequence = 0;
  private closed = false;
  private readonly transitions = new Map<string, Promise<unknown>>();
  private readonly retiring = new Map<string, { entry: ProjectView; closing?: Promise<void> }>();
  constructor(
    private readonly capacity = 16,
    private readonly bundles?: RuntimeBundles,
    private readonly observe: (project: RegisteredProject, index?: WorkspaceIndex) => void = () => undefined,
    private readonly idleMilliseconds = 30 * 60 * 1000,
    private readonly release?: string,
  ) {}
  private async transition<T>(id: string, action: () => T | Promise<T>): Promise<T> {
    const previous = this.transitions.get(id) ?? Promise.resolve();
    const work = previous.catch(() => undefined).then(action);
    this.transitions.set(id, work);
    try {
      return await work;
    } finally {
      if (this.transitions.get(id) === work) this.transitions.delete(id);
    }
  }
  private expire(project: RegisteredProject, entry: ProjectView): void {
    // Bridge brief gaps between a page navigation and its new event stream.
    if (!entry.pause && !entry.suspended && this.idleMilliseconds > 1500) {
      entry.pause = setTimeout(() => {
        void entry.application
          .then(({ monitor }) => {
            if (this.entries.get(project.id) !== entry || entry.active || this.closed) return;
            entry.suspended = true;
            monitor.suspend();
            this.observe(project);
          })
          .catch(() => undefined);
      }, 1500);
      entry.pause.unref();
    }
    const remaining = Math.max(0, this.idleMilliseconds - (Date.now() - (entry.idleAt ?? Date.now())));
    entry.expiry = setTimeout(
      () => {
        void this.transition(project.id, async () => {
          if (this.entries.get(project.id) !== entry || entry.active) return;
          if (Date.now() - (entry.idleAt ?? Date.now()) < this.idleMilliseconds) {
            this.expire(project, entry);
            return;
          }
          this.entries.delete(project.id);
          await this.dispose(project.id, entry);
        }).catch((error: unknown) => {
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WorkspaceRefresh,
            DiagnosticOutcome.Failed,
            { operation: "idle project cleanup", project: project.id },
            error,
          );
        });
      },
      Math.min(2_147_483_647, remaining),
    );
    entry.expiry.unref();
  }
  private dispose(id: string, entry: ProjectView): Promise<void> {
    clearTimeout(entry.expiry);
    clearTimeout(entry.pause);
    const retirement = { entry };
    this.retiring.set(id, retirement);
    try {
      entry.unsubscribe?.();
    } catch (error) {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WorkspaceRefresh,
        DiagnosticOutcome.Failed,
        {
          operation: "unsubscribe retired project",
          project: id,
        },
        error,
      );
    }
    delete entry.unsubscribe;
    return this.finishRetirement(id, retirement);
  }
  private finishRetirement(id: string, retirement: { entry: ProjectView; closing?: Promise<void> }): Promise<void> {
    retirement.closing ??= retirement.entry.application
      .then(
        (application) => application.close(),
        () => undefined,
      )
      .then(
        () => {
          this.retiring.delete(id);
        },
        (error: unknown) => {
          delete retirement.closing;
          throw error;
        },
      );
    return retirement.closing;
  }
  private acquire(project: RegisteredProject, cancelled: () => boolean): Promise<ProjectView> {
    if (this.closed) return Promise.reject(new WebError(503, "Project views are stopping"));
    if (this.blocked.has(project.id)) return Promise.reject(new WebError(409, "Project removal is in progress"));
    const checkAdmission = () => {
      if (cancelled()) throw new DOMException("Request closed", "AbortError");
      if (this.closed) throw new WebError(503, "Project views are stopping");
      if (this.blocked.has(project.id)) throw new WebError(409, "Project removal is in progress");
    };
    return this.transition(project.id, async () => {
      checkAdmission();
      const retiring = this.retiring.get(project.id);
      if (retiring) {
        await this.finishRetirement(project.id, retiring);
        checkAdmission();
      }
      while (this.entries.get(project.id)?.path !== project.path && this.retiring.size >= this.capacity) {
        const failed = [...this.retiring].find(([, view]) => !view.closing);
        if (!failed) throw new WebError(503, "Project views are being released; retry after cleanup completes");
        await this.finishRetirement(...failed);
        checkAdmission();
      }
      let entry = this.entries.get(project.id);
      const cleanup: Promise<void>[] = [];
      if (entry && entry.path !== project.path) {
        this.entries.delete(project.id);
        cleanup.push(this.dispose(project.id, entry));
        entry = undefined;
      }
      if (!entry) {
        if (this.entries.size >= this.capacity) {
          const idle = [...this.entries]
            .filter(([, value]) => value.active === 0)
            .sort((a, b) => a[1].used - b[1].used)[0];
          if (!idle) throw new WebError(503, "All project views are active; close an idle browser tab and retry");
          this.entries.delete(idle[0]);
          cleanup.push(this.dispose(idle[0], idle[1]));
        }
        entry = {
          path: project.path,
          application: Promise.all(cleanup).then(() => {
            if (this.closed || this.blocked.has(project.id)) throw new WebError(503, "Project view is stopping");
            return startWebServer(project.path, {
              listen: false,
              ...(this.bundles ? { bundles: this.bundles } : {}),
              basePath: this.release ? pinnedProjectBase(project.id, this.release) : projectBase(project.id),
              projectName: project.name,
            });
          }),
          active: 0,
          used: ++this.sequence,
        };
        this.entries.set(project.id, entry);
        const created = entry;
        void entry.application
          .then((application) => {
            if (this.closed || this.entries.get(project.id) !== created) return;
            const publish = () => {
              if (!created.suspended) this.observe(project, application.monitor.index);
            };
            application.monitor.on("change", publish);
            created.unsubscribe = () => {
              application.monitor.off("change", publish);
              this.observe(project);
            };
            publish();
          })
          .catch(() => undefined);
        void entry.application.catch(() => {
          if (this.entries.get(project.id) === created) this.entries.delete(project.id);
        });
      }
      entry.active++;
      clearTimeout(entry.pause);
      delete entry.pause;
      clearTimeout(entry.expiry);
      entry.used = ++this.sequence;
      return entry;
    });
  }
  async use(project: RegisteredProject, response: ServerResponse) {
    let entry: ProjectView | undefined,
      ended = response.destroyed || response.writableFinished;
    let disconnect!: () => void;
    const disconnected = new Promise<void>((resolve) => {
      disconnect = resolve;
    });
    const release = () => {
      ended = true;
      if (entry) {
        entry.active--;
        entry.used = ++this.sequence;
        if (entry.active === 0) {
          entry.idleAt = Date.now();
          this.expire(project, entry);
        }
        entry = undefined;
      }
      response.off("finish", release).off("close", release);
      disconnect();
    };
    response.once("finish", release).once("close", release);
    try {
      entry = await this.acquire(project, () => ended);
      if (ended) {
        release();
        throw new DOMException("Request closed", "AbortError");
      }
      const selected = entry;
      return await Promise.race([
        selected.application.then(async (application) => {
          if (selected.suspended) {
            await application.monitor.resume();
            if (!selected.active) application.monitor.suspend();
            else if (this.entries.get(project.id) === selected) {
              selected.suspended = false;
              this.observe(project, application.monitor.index);
            }
          }
          return application;
        }),
        disconnected.then(() => {
          throw new DOMException("Request closed", "AbortError");
        }),
      ]);
    } catch (error) {
      release();
      throw error;
    }
  }
  async remove(id: string): Promise<() => void> {
    if (this.blocked.has(id)) throw new WebError(409, "Project removal is in progress");
    this.blocked.add(id);
    try {
      await this.transition(id, async () => {
        const entry = this.entries.get(id);
        this.entries.delete(id);
        if (entry) await this.dispose(id, entry);
        else {
          const retirement = this.retiring.get(id);
          if (retirement) await this.finishRetirement(id, retirement);
        }
      });
    } catch (error) {
      this.blocked.delete(id);
      throw error;
    }
    return () => this.blocked.delete(id);
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.transitions.values()]);
    const entries = [...this.entries];
    this.entries.clear();
    const cleanup = [
      ...[...this.retiring].map(
        ([id, retirement]) =>
          () =>
            this.finishRetirement(id, retirement),
      ),
      ...entries.map(
        ([id, entry]) =>
          () =>
            this.dispose(id, entry),
      ),
    ];
    const settled = await Promise.allSettled(cleanup.map((action) => action()));
    const failures = settled.flatMap((result): unknown[] => (result.status === "rejected" ? [result.reason] : []));
    if (failures.length) throw new AggregateError(failures, "Could not close all project views");
  }
  get size(): number {
    return this.entries.size;
  }
  async watchers(): Promise<number> {
    const values = await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => (await entry.application).monitor.watcherCount),
    );
    return values.reduce((sum, value) => sum + (value.status === "fulfilled" ? value.value : 0), 0);
  }
  async activeCollections(): Promise<number> {
    const values = await Promise.allSettled(
      [...this.entries.values()].map(async (entry) => (await entry.application).activeCollections()),
    );
    return values.reduce((sum, value) => sum + (value.status === "fulfilled" ? value.value : 0), 0);
  }
}
