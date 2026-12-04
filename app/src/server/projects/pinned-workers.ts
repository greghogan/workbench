import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readDistributionSource } from "../../core/distribution/distribution-identity.js";
import { declaredToolPin, executingToolPin } from "../../core/distribution/launcher-identity.js";
import { managedWorkbench, workbenchInstallation } from "../../core/distribution/managed-workbench.js";
import { pinMissing } from "../../core/distribution/workbench-pin-acquisition.js";
import type { RegisteredProject } from "../../core/projects/project-registry.js";
import { escalateChildTermination, processCancellation } from "../../core/runtime/owned-child.mjs";
import { ownedPath } from "../../core/runtime/paths.js";
import { withToolCacheUseAsync } from "../../core/toolchains/tool-cache-lock.js";
import { sameToolPin, toolPinIdentity, type ToolPin } from "../../core/toolchains/tool-pin.js";
import { WebError } from "../http/errors.js";
import { forwardAccountRequest } from "../http/system-workers.js";
import { createWindowsAccountTransport, windowsAccountConnection } from "../http/windows-browser-relay.js";
import { projectHubEnvironment, startProjectHub } from "./project-hub.js";

const protocol = 1;
const workerToken = "WORKBENCH_PINNED_WORKER_TOKEN";

export async function servePinnedWorker(distribution: string, socket: string): Promise<void> {
  const token = process.env[workerToken];
  Reflect.deleteProperty(process.env, workerToken);
  const source = readDistributionSource(distribution);
  if (!source || !token || !/^[a-f0-9]{64}$/.test(token) || !process.connected || !process.send)
    throw new Error("Missing authorized pinned Workbench worker launch");
  const cancellation = processCancellation();
  const disconnected = new AbortController();
  const stopping = AbortSignal.any([cancellation.signal, disconnected.signal]);
  const stop = () => {
    disconnected.abort();
  };
  process.once("disconnect", stop);
  try {
    const hub = await startProjectHub(distribution, {
      worker: {
        socket,
        token,
        ...(process.platform === "win32"
          ? { transport: (server) => createWindowsAccountTransport(server, token) }
          : {}),
      },
      pinned: source,
    });
    try {
      await new Promise<void>((done, fail) => {
        if (stopping.aborted) {
          done();
          return;
        }
        stopping.addEventListener(
          "abort",
          () => {
            done();
          },
          { once: true },
        );
        hub.server.once("error", fail);
        process.send?.({ protocol, source: toolPinIdentity(source) }, (error: Error | null) => {
          if (error) fail(error);
        });
      });
    } finally {
      await hub.close();
    }
  } finally {
    process.off("disconnect", stop);
    cancellation.close();
  }
}

interface Worker {
  ready: Promise<{ socket: string; token: string }>;
  stopped: Promise<void>;
  stop: AbortController;
  active: number;
  idle?: ReturnType<typeof setTimeout>;
}

function startWorker(pin: ToolPin): Worker {
  const stop = new AbortController();
  let open!: (value: { socket: string; token: string }) => void;
  let reject!: (reason: unknown) => void;
  const ready = new Promise<{ socket: string; token: string }>((resolve, fail) => {
    open = resolve;
    reject = fail;
  });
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
      const readyTimer = setTimeout(() => {
        reject(incompatible());
        child.kill();
      }, 15_000);
      readyTimer.unref();
      child.once("message", (message: unknown) => {
        clearTimeout(readyTimer);
        if (
          !message ||
          typeof message !== "object" ||
          !("protocol" in message) ||
          message.protocol !== protocol ||
          !("source" in message) ||
          message.source !== source
        ) {
          reject(incompatible());
          child.kill();
        } else open({ socket, token });
      });
      try {
        await new Promise<void>((done, fail) => {
          child.once("error", fail);
          child.once("exit", () => {
            reject(incompatible());
            done();
          });
        });
      } finally {
        clearTimeout(readyTimer);
        cancelEscalation?.();
        stop.signal.removeEventListener("abort", drain);
      }
    } finally {
      if (scratch) await rm(scratch, { recursive: true, force: true });
    }
  }, [{ tool: "workbench", version: pin.revision, directory }]).catch(reject);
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
      await worker.stopped;
      return this.forward(pin, release, request, response);
    }
    if (!worker) {
      if (this.workers.size >= 16) throw new WebError(503, "Too many active Workbench revisions");
      worker = startWorker(pin);
      const started = worker;
      this.workers.set(release, started);
      void started.stopped.then(() => {
        clearTimeout(started.idle);
        if (this.workers.get(release) === started) this.workers.delete(release);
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
    await Promise.all(workers.map((worker) => worker.stopped));
  }
}
