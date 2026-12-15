import { watchWorker } from "../workspace/worker-events.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { parentPort, Worker } from "node:worker_threads";
import {
  inspectRegisteredCheckout,
  projectRegistryPath,
  registeredProjects,
  decodeProjectRegistry,
  type RegisteredProject,
} from "../../core/projects/project-registry.js";
import { registeredProjectGroups, registeredProjectName } from "../../core/projects/project-registration.js";
import { inputStamp } from "../../core/runtime/file-identity.js";
import { decodeWorkerFailure, workerFailure } from "../http/error-response.js";

export interface ProjectDirectoryView {
  projects: RegisteredProject[];
  groups: { project: RegisteredProject; worktrees: RegisteredProject[] }[];
  available: string[];
}
export function availableProjects(view: ProjectDirectoryView): RegisteredProject[] {
  const available = new Set(view.available);
  return view.projects.filter((project) => available.has(project.path));
}
export function serveProjectDirectoryWorker(): void {
  const port = parentPort;
  if (!port) throw new Error("Project directory requires a worker port");
  // A missing or inaccessible checkout must not hide other projects in the selector.
  const observed = (path: string) => {
    try {
      return inputStamp(path);
    } catch {
      return "unavailable";
    }
  };
  let cached: { value: ProjectDirectoryView; inputs: Map<string, string> } | undefined;
  port.on("message", () => {
    try {
      if (!cached || ![...cached.inputs].every(([path, stamp]) => observed(path) === stamp)) {
        const projects = registeredProjects().map((project) => ({ ...project, name: registeredProjectName(project) }));
        const registry = projectRegistryPath();
        const paths = new Set([registry, ...projects.map((project) => join(project.path, projectPaths.projects))]);
        const groups = registeredProjectGroups(projects, (path) => {
          paths.add(path);
        });
        const available = projects.filter(
          (project) =>
            existsSync(join(project.path, projectPaths.projects)) &&
            !("error" in inspectRegisteredCheckout(project.path, project, (path) => paths.add(path))),
        );
        const inputs = new Map([...paths].map((path) => [path, observed(path)]));
        cached = {
          value: {
            projects,
            groups,
            available: available.map((project) => project.path),
          },
          inputs,
        };
      }
      port.postMessage(cached.value);
    } catch (error) {
      port.postMessage(workerFailure(error));
    }
  });
}
function decode(input: unknown): ProjectDirectoryView {
  if (
    !input ||
    typeof input !== "object" ||
    !("projects" in input) ||
    !("groups" in input) ||
    !Array.isArray(input.groups) ||
    !("available" in input) ||
    !Array.isArray(input.available) ||
    !input.available.every((path: unknown) => typeof path === "string")
  )
    throw new Error("Invalid project directory response");
  const projects = decodeProjectRegistry({ version: 1, projects: input.projects, kept: [] }).projects;
  const byId = new Map(projects.map((project) => [project.id, project]));
  const resolve = (value: unknown): RegisteredProject => {
    if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string")
      throw new Error("Invalid project directory group");
    const project = byId.get(value.id);
    if (!project) throw new Error("Unknown project directory member");
    return project;
  };
  const groups = input.groups.map((group: unknown) => {
    if (
      !group ||
      typeof group !== "object" ||
      !("project" in group) ||
      !("worktrees" in group) ||
      !Array.isArray(group.worktrees)
    )
      throw new Error("Invalid project directory group");
    return { project: resolve(group.project), worktrees: group.worktrees.map(resolve) };
  });
  const members = groups.flatMap((group) => [group.project, ...group.worktrees]).map((project) => project.id);
  const registeredPaths = new Set(projects.map((project) => project.path));
  if (
    members.length !== projects.length ||
    new Set(members).size !== projects.length ||
    input.available.some((path: string) => !registeredPaths.has(path))
  )
    throw new Error("Invalid project directory membership");
  return { projects, groups, available: input.available };
}
/** Names and worktree grouping are acquired off the HTTP thread and coalesced across concurrent requests. */
export class ProjectDirectory {
  private worker: Worker | undefined;
  private pending: Promise<ProjectDirectoryView> | undefined;
  private pendingRevision = 0;
  private settle: { resolve: (value: ProjectDirectoryView) => void; reject: (error: Error) => void } | undefined;
  private closed = false;
  constructor(private readonly bundle: string) {}
  private start(): Worker {
    const worker = new Worker(this.bundle, { workerData: { workbenchProjectDirectory: true } });
    watchWorker(worker, () => worker === this.worker, {
      message: (input) => {
        if (this.closed) return;
        try {
          if (input && typeof input === "object" && "error" in input) throw decodeWorkerFailure(input);
          this.settle?.resolve(decode(input));
        } catch (error) {
          this.settle?.reject(error instanceof Error ? error : new Error(String(error)));
        }
      },
      error: (error) => this.settle?.reject(error),
      exit: () => {
        this.worker = undefined;
        this.settle?.reject(new Error("Project directory worker exited"));
      },
    });
    return worker;
  }
  private revision = 0;
  private snapshot?: { at: number; view: ProjectDirectoryView } | undefined;

  invalidate() {
    this.revision++;
    this.snapshot = undefined;
  }

  read(mode: "fresh" | "page" | "subscription" = "fresh"): Promise<ProjectDirectoryView> {
    const maxAge = mode === "subscription" ? 30_000 : mode === "page" ? 1000 : 0;
    if (this.closed) return Promise.reject(new Error("Project directory is stopping"));
    if (this.pending) {
      if (this.pendingRevision === this.revision) return this.pending;
      // A registration changed during discovery. Wait for the worker's reply before
      // issuing another request so the old reply cannot settle the new request.
      return this.pending.then(() => this.read(mode));
    }
    // Request handlers can force discovery. A clock correction must never extend the snapshot lifetime.
    const age = this.snapshot ? Date.now() - this.snapshot.at : -1;
    if (this.snapshot && age >= 0 && age < maxAge) return Promise.resolve(this.snapshot.view);
    const worker = (this.worker ??= this.start());
    const revision = this.revision;
    const pending = new Promise<ProjectDirectoryView>((resolve, reject) => {
      this.settle = {
        resolve: (view) => {
          if (this.revision === revision) this.snapshot = { at: Date.now(), view };
          resolve(view);
        },
        reject,
      };
      worker.postMessage(true);
    });
    this.pendingRevision = revision;
    this.pending = pending;
    void pending
      .finally(() => {
        if (this.pending === pending) {
          this.pending = undefined;
          this.settle = undefined;
        }
      })
      .catch(() => undefined);
    return pending;
  }
  async close(): Promise<void> {
    this.closed = true;
    this.settle?.reject(new Error("Project directory is stopping"));
    await this.worker?.terminate();
    this.worker = undefined;
  }
}
