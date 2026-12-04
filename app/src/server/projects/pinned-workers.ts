import { bounded, shutdownMs, startupMs } from "../http/worker-lifetime.js";
import { diagnostic, LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../../core/diagnostics/diagnostics.mjs";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { declaredToolPin, executingToolPin } from "../../core/distribution/launcher-identity.js";
import { managedWorkbench, workbenchInstallation } from "../../core/distribution/managed-workbench.js";
import { pinMissing } from "../../core/distribution/workbench-pin-acquisition.js";
import type { RegisteredProject } from "../../core/projects/project-registry.js";
import { escalateChildTermination } from "../../core/runtime/owned-child.mjs";
import { ownedPath } from "../../core/runtime/paths.js";
import { withToolCacheUseAsync } from "../../core/toolchains/tool-cache-lock.js";
import { sameToolPin, toolPinIdentity, type ToolPin } from "../../core/toolchains/tool-pin.js";
import { WebError } from "../http/errors.js";
import { forwardAccountRequest } from "../http/worker-forwarding.js";
import { windowsAccountConnection } from "../http/windows-browser-relay.js";
import { projectHubEnvironment } from "./hub-environment.js";

export const protocol = 1;
export const workerToken = "WORKBENCH_PINNED_WORKER_TOKEN";

interface Worker {
  ready: Promise<{ socket: string; token: string }>;
  stopped: Promise<void>;
  stop: AbortController;
  active: number;
  idle?: ReturnType<typeof setTimeout>;
}

// Both the child handshake and the caller's readiness are settled by IPC,
// an early exit, a spawn error, or cancellation.
function workerPromise<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function startWorker(pin: ToolPin): Worker {
  const stop = new AbortController();
  const { promise: ready, resolve: open, reject } = workerPromise<{ socket: string; token: string }>();
  let running = false;
  const { directory } = workbenchInstallation(pin);
  const source = toolPinIdentity(pin);
  const stopped = withToolCacheUseAsync(async () => {
    const installation = managedWorkbench(pin);
    if (!installation) throw new WebError(409, pinMissing(pin));
    const token = randomBytes(32).toString("hex");
    const scratch = process.platform === "win32" ? undefined : await mkdtemp(join(tmpdir(), "wb-pin-"));
    const socket = scratch
      ? join(scratch, "hub.sock")
      : `\\\\.\\pipe\\workbench-pin-${randomBytes(16).toString("hex")}`;
    try {
      stop.signal.throwIfAborted();
      const env = projectHubEnvironment({
        ...process.env,
        [workerToken]: token,
        WORKBENCH_DISTRIBUTION_ROOT: directory,
      });
      for (const key of [
        "NODE_OPTIONS",
        "NODE_PATH",
        "WORKBENCH_PROJECT_ROOT",
        "WORKBENCH_EXECUTING_SPEC",
        "WORKBENCH_ARCHIVE_INSTALLATION",
      ])
        Reflect.deleteProperty(env, key);
      const child = spawn(process.execPath, [ownedPath(directory, "bundle/main.cjs"), "web-pinned", socket], {
        env,
        stdio: ["ignore", "ignore", "inherit", "ipc"],
      });
      const incompatible = () =>
        new WebError(
          409,
          `Workbench revision ${pin.revision} does not support the service's project worker protocol. Update the project pin or the installed service.`,
        );
      const stopWorker = (signal: NodeJS.Signals) => {
        if (child.exitCode === null && child.signalCode === null) child.kill(signal);
      };
      let cancelEscalation: (() => void) | undefined;
      const drain = () => {
        if (child.connected) child.disconnect();
        cancelEscalation ??= escalateChildTermination(stopWorker);
      };
      stop.signal.addEventListener("abort", drain, { once: true });
      if (stop.signal.aborted) drain();
      const started = workerPromise<undefined>();
      const exited = new Promise<void>((resolve) => {
        child.once(child.pid === undefined ? "close" : "exit", () => {
          started.reject(new WebError(503, "Pinned worker exited before startup"));
          resolve();
        });
      });
      child.on("error", (error) => {
        if (!running) started.reject(error);
        else
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WebService,
            DiagnosticOutcome.Failed,
            { operation: "pinned worker" },
            error,
          );
        stop.abort();
      });
      child.once("message", (message: unknown) => {
        if (
          !message ||
          typeof message !== "object" ||
          !("protocol" in message) ||
          message.protocol !== protocol ||
          !("source" in message) ||
          message.source !== source
        )
          started.reject(incompatible());
        else started.resolve(undefined);
      });
      try {
        try {
          await bounded(started.promise, startupMs, "startup", "pinned worker");
          stop.signal.throwIfAborted();
          running = true;
          open({ socket, token });
        } catch (error) {
          reject(error);
          stop.abort();
        }
        // Clients have a bounded wait for shutdown, but a live process must
        // never outlive its installation lease, even after escalation.
        await exited;
      } finally {
        cancelEscalation?.();
        stop.signal.removeEventListener("abort", drain);
      }
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }, [{ tool: "workbench", version: pin.revision, directory }]).catch((error: unknown) => {
    reject(error);
    if (running || stop.signal.aborted) throw error;
  });
  return { ready, stopped, stop, active: 0 };
}

/** Workers, private transports and use leases belong to the nonprivileged account hub. */
export class PinnedWorkers {
  private readonly workers = new Map<string, Worker>();
  private readonly projects = new Map<string, string>();
  private closed = false;
  private readonly own: ToolPin | undefined;
  constructor(
    distribution: string,
    private readonly idleMilliseconds: number,
  ) {
    this.own = executingToolPin(distribution);
  }

  selection(project: RegisteredProject) {
    const pin = declaredToolPin(project.path);
    const selected = pin && (!this.own || !sameToolPin(this.own, pin)) ? pin : undefined;
    const release = selected && workbenchInstallation(selected).identity;
    this.selectProject(project.id, release);
    return selected && release ? { pin: selected, release } : undefined;
  }

  forget(id: string) {
    this.selectProject(id);
  }

  private selectProject(id: string, release?: string) {
    const before = this.projects.get(id);
    if (release) this.projects.set(id, release);
    else this.projects.delete(id);
    const worker = before && before !== release ? this.workers.get(before) : undefined;
    if (before && worker && !worker.active && ![...this.projects.values()].includes(before)) worker.stop.abort();
  }

  async forward(pin: ToolPin, release: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (this.closed) throw new WebError(503, "Project workers are stopping");
    let worker = this.workers.get(release);
    if (worker?.stop.signal.aborted) {
      await bounded(worker.stopped, shutdownMs * 2, "shutdown", "pinned worker");
      return this.forward(pin, release, request, response);
    }
    if (!worker) {
      if (this.workers.size >= 16) throw new WebError(503, "Too many active Workbench revisions");
      worker = startWorker(pin);
      const started = worker;
      this.workers.set(release, started);
      const retire = () => {
        clearTimeout(started.idle);
        if (this.workers.get(release) === started) this.workers.delete(release);
      };
      void started.stopped.then(retire, (error: unknown) => {
        retire();
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Failed,
          { operation: "pinned worker cleanup", release },
          error,
        );
      });
    }
    clearTimeout(worker.idle);
    worker.active++;
    try {
      const { socket, token } = await worker.ready;
      const verified = process.platform === "win32" ? await windowsAccountConnection(socket, token) : undefined;
      if (response.destroyed) verified?.destroy();
      else await forwardAccountRequest(socket, token, request, response, verified);
    } finally {
      worker.active--;
      if (!worker.active && ![...this.projects.values()].includes(release)) worker.stop.abort();
      else if (!worker.active) {
        const idle = worker;
        worker.idle = setTimeout(() => {
          idle.stop.abort();
        }, this.idleMilliseconds);
        worker.idle.unref();
      }
    }
  }

  async close() {
    this.closed = true;
    const workers = [...this.workers.values()];
    for (const worker of workers) worker.stop.abort();
    await bounded(Promise.all(workers.map((worker) => worker.stopped)), shutdownMs * 2, "shutdown", "pinned workers");
  }
}
