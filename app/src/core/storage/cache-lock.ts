import { readBoundedFile } from "../runtime/file-reads.js";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
import { performance } from "node:perf_hooks";
import { LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../diagnostics/diagnostic-contract.mjs";
/** Busy caches have a distinct retry/recovery outcome. */
export class CacheBusy extends Error {}
import { lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, renameSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { diagnostic } from "../diagnostics/diagnostics.mjs";
import { invalidateCacheSize } from "./cache-generation.mjs";

const activity = new AsyncLocalStorage<string>();
export const withCacheActivity = <T>(path: string, action: () => T): T => activity.run(path, action);

const deadlineMilliseconds = 30 * 60 * 1000;

export function releaseAfterFailure(
  release: () => void,
  failure: unknown,
  message = "Cache installation and lock release both failed",
): never {
  try {
    release();
  } catch (cleanup) {
    throw combineFailures(failure, cleanup, `${message}: ${String(failure)}; ${String(cleanup)}`);
  }
  throw failure;
}

/** A synchronous acquisition may guard asynchronous work; retain ownership until it settles. */
export function withOwnedLock<T>(action: () => T, release: () => void, message?: string): T {
  let result: T;
  try {
    result = action();
  } catch (error) {
    releaseAfterFailure(release, error, message);
  }

  if (result instanceof Promise)
    return result.then(
      (value: unknown) => {
        release();
        return value;
      },
      (failure: unknown) => releaseAfterFailure(release, failure, message),
    ) as T;
  release();
  return result;
}

/** Diagnostics only. A PID can belong to an entirely different process after a reboot. */
function processInstance(pid: number) {
  if (process.platform !== "linux") return;
  try {
    // These kernel records report a file length of zero; their bytes are generated on read.
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    const stat = readFileSync("/proc/" + String(pid) + "/stat", "utf8");
    // Fields after the command name start at 3. Field 22 is start time in ticks.
    const ticks = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];
    if (/^[0-9a-f-]{36}$/.test(boot) && ticks && /^\d+$/.test(ticks)) return boot + ":" + ticks;
  } catch {
    // A restricted procfs provides no extra evidence. Preserve existing ownership rules.
  }
  return undefined;
}
const localInstance = processInstance(process.pid);
function acquire(directory: string, mutable = true, beforeRelease?: () => void): (() => void) | undefined {
  const lock = `${directory}.lock`;
  if (lstatSync(lock, { throwIfNoEntry: false })) return undefined;
  mkdirSync(dirname(lock), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    // Empty-group pruning can remove the parent between the two mkdir calls; retry acquisition.
    if (["EEXIST", "ENOENT"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
    throw error;
  }
  const owner = JSON.stringify({
    pid: process.pid,
    ...(localInstance ? { instance: localInstance } : {}),
    host: hostname(),
    token: randomUUID(),
    started: new Date().toISOString(),
    ...(activity.getStore() ? { activity: activity.getStore() } : {}),
  });
  const identity = lstatSync(lock);
  try {
    // codeql[js/insecure-temporary-file] Exclusive creation inside the newly acquired mode-0700 lock directory; no shared temporary filename is used.
    writeFileSync(`${lock}/owner.json`, owner, {
      flag: "wx",
    });
    if (mutable) invalidateCacheSize(directory);
  } catch (error) {
    rmSync(lock, { recursive: true });
    throw error;
  }
  return () => {
    beforeRelease?.();
    const current = lstatSync(lock);
    if (!current.isDirectory() || current.ino !== identity.ino || readFileSync(`${lock}/owner.json`, "utf8") !== owner)
      throw new Error(`Cache lock ownership changed; preserving ${lock}`);
    try {
      if (mutable) invalidateCacheSize(directory);
    } finally {
      rmSync(lock, { recursive: true });
    }
  };
}

/** Explicit metadata recovery preserves old/foreign owners and every owner whose death cannot be proven. */
export function recoverCacheMetadataLock(
  directory: string,
  options: { expected?: string; guard?: () => void } = {},
): void {
  withCacheLockSync(
    `${directory}.recovery`,
    () => {
      const lock = `${directory}.lock`,
        stat = lstatSync(lock),
        file = `${lock}/owner.json`;
      if (!stat.isDirectory() || stat.isSymbolicLink() || readdirSync(lock).join() !== "owner.json")
        throw new CacheBusy("Metadata lock ownership is uncertain; preserving it");
      const metadata = lstatSync(file);
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 4096)
        throw new CacheBusy("Metadata lock ownership is uncertain; preserving it");
      const body = readBoundedFile(file, 4096, "cache lock owner").toString("utf8"),
        owner: unknown = JSON.parse(body);
      if (
        !owner ||
        typeof owner !== "object" ||
        !("host" in owner) ||
        owner.host !== hostname() ||
        !("pid" in owner) ||
        typeof owner.pid !== "number" ||
        !Number.isSafeInteger(owner.pid) ||
        owner.pid <= 0 ||
        !("token" in owner) ||
        typeof owner.token !== "string" ||
        !/^[a-f0-9-]{36}$/.test(owner.token)
      )
        throw new CacheBusy("Metadata lock ownership is uncertain; preserving it");
      try {
        process.kill(owner.pid, 0);
        throw new CacheBusy("Metadata writer is still active; preserving its lock");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
      }
      if (options.expected !== undefined && inspectCacheMetadataLock(directory).digest !== options.expected)
        throw new CacheBusy("Lock changed since inspection; inspect again");
      options.guard?.();
      const current = lstatSync(lock);
      if (
        current.ino !== stat.ino ||
        current.dev !== stat.dev ||
        readBoundedFile(file, 4096, "cache lock owner").toString("utf8") !== body
      )
        throw new CacheBusy("Metadata lock changed during recovery; preserving it");
      const retired = `${lock}.recovered-${randomUUID()}`;
      renameSync(lock, retired);
      rmSync(retired, { recursive: true });
    },
    0,
  );
}

export const CacheLockState = {
  Unlocked: "unlocked",
  Active: "active",
  Abandoned: "abandoned",
  Uncertain: "uncertain",
} as const;
export type CacheLockState = (typeof CacheLockState)[keyof typeof CacheLockState];
/** Bounded read-only observation; incomplete owners and foreign hosts remain uncertain. */
export function inspectCacheMetadataLock(directory: string) {
  const path = `${directory}.lock`;
  const identity = lstatSync(path, { throwIfNoEntry: false });
  if (!identity)
    return { path, state: CacheLockState.Unlocked, reason: undefined, digest: undefined, owner: undefined };
  try {
    const file = `${path}/owner.json`;
    if (!identity.isDirectory() || identity.isSymbolicLink() || readdirSync(path).join() !== "owner.json")
      throw new Error("Unknown lock layout");
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw new Error("Invalid owner file");
    const body = readBoundedFile(file, 4096, "cache lock owner").toString("utf8");
    const owner: unknown = JSON.parse(body);
    if (
      !owner ||
      typeof owner !== "object" ||
      !("pid" in owner) ||
      !Number.isSafeInteger(owner.pid) ||
      Number(owner.pid) <= 0 ||
      !("host" in owner) ||
      typeof owner.host !== "string" ||
      !("token" in owner) ||
      typeof owner.token !== "string" ||
      !/^[a-f0-9-]{36}$/.test(owner.token)
    )
      throw new Error("Unknown lock owner");
    const digest = createHash("sha256")
      .update(JSON.stringify([identity.dev, identity.ino, body]))
      .digest("hex");
    let state: CacheLockState = CacheLockState.Uncertain;
    if (owner.host === hostname()) {
      try {
        process.kill(Number(owner.pid), 0);
        state = CacheLockState.Active;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") state = CacheLockState.Abandoned;
      }
    }
    const observed =
      state === CacheLockState.Active && "instance" in owner ? processInstance(Number(owner.pid)) : undefined;
    const reused = Boolean(
      observed && "instance" in owner && typeof owner.instance === "string" && owner.instance !== observed,
    );
    if (reused) state = CacheLockState.Uncertain;
    const issue = reused
      ? "PID belongs to a different process or boot. Preserve the lock and inspect its owner."
      : owner.host !== hostname()
        ? "Cache writer belongs to another host. Check its activity there before recovering."
        : state === CacheLockState.Uncertain
          ? "Unable to confirm the local owner's status. Inspect the writer before recovery."
          : undefined;
    return {
      path,
      state,
      reason: issue,
      digest,
      owner: {
        pid: Number(owner.pid),
        host: owner.host,
        started: "started" in owner && typeof owner.started === "string" ? owner.started : undefined,
        activity: "activity" in owner && typeof owner.activity === "string" ? owner.activity : undefined,
      },
    };
  } catch {
    return {
      path,
      state: CacheLockState.Uncertain,
      reason: "Incomplete or unreadable lock metadata at " + path + ". Check for a writer before recovery.",
      digest: undefined,
      owner: undefined,
    };
  }
}

/** Reclaim a proven-dead owner, tolerating a concurrent recovery or release. */
export function recoverAbandonedCacheLock(directory: string, expected: string): void {
  try {
    recoverCacheMetadataLock(directory, { expected });
  } catch (error) {
    if (!(error instanceof CacheBusy) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const current = inspectCacheMetadataLock(directory);
    if (
      current.state === CacheLockState.Uncertain ||
      (current.digest === expected && inspectCacheMetadataLock(`${directory}.recovery`).state !== CacheLockState.Active)
    )
      throw error;
  }
}

function lockOwner(directory: string): Record<string, string | number> {
  try {
    const path = `${directory}.lock/owner.json`,
      stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) return { owner: "unavailable" };
    const value: unknown = JSON.parse(readBoundedFile(path, 4096, "cache lock owner").toString("utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      !("pid" in value) ||
      typeof value.pid !== "number" ||
      !Number.isSafeInteger(value.pid)
    )
      return { owner: "unavailable" };
    return {
      ownerPid: value.pid,
      ...("started" in value && typeof value.started === "string" ? { ownerStarted: value.started.slice(0, 64) } : {}),
    };
  } catch {
    return { owner: "unavailable" };
  }
}
/** Both waiting mechanisms share observations and a monotonic deadline. */
class LockWait {
  private readonly started = performance.now();
  private attempts = 0;
  private waiting = false;
  private nextHeartbeat = 0;
  private nextInspection = 0;
  private readonly directory: string;
  private readonly timeout: number;
  constructor(directory: string, timeout: number) {
    this.directory = directory;
    this.timeout = timeout;
  }
  attempt(): void {
    this.attempts++;
  }
  recover(onAbandoned?: (digest: string) => void): boolean {
    if (!onAbandoned || performance.now() < this.nextInspection) return false;
    this.nextInspection = performance.now() + 1000;
    const lock = inspectCacheMetadataLock(this.directory);
    if (lock.state !== CacheLockState.Abandoned || !lock.digest) return false;
    onAbandoned(lock.digest);
    return true;
  }
  fields() {
    return {
      directory: this.directory,
      elapsedMs: Math.max(0, performance.now() - this.started),
      attempts: this.attempts,
    };
  }
  acquired(): void {
    if (this.waiting)
      diagnostic(
        LogLevel.Info,
        DiagnosticOperation.CacheLock,
        DiagnosticOutcome.Acquired,
        this.fields(),
        undefined,
        "acquired after waiting",
      );
  }
  // Favor fast handoff on short leases, then reduce polling of slow or network stores.
  blocked(waitForLiveOwner = false): number {
    if (!this.waiting) {
      this.waiting = true;
      diagnostic(LogLevel.Info, DiagnosticOperation.CacheLock, DiagnosticOutcome.Waiting, {
        directory: this.directory,
        timeoutMs: this.timeout,
        ...lockOwner(this.directory),
      });
    }
    const fields = this.fields();
    if (fields.elapsedMs >= this.timeout) {
      // Long image builds can legitimately outlive the installation timeout. Extend a wait only
      // while we can prove the local owner is alive. Do not grant the same grace to a stale lock.
      const inspection = inspectCacheMetadataLock(this.directory);
      if (waitForLiveOwner && inspection.state === CacheLockState.Active) {
        if (performance.now() >= this.nextHeartbeat) {
          this.nextHeartbeat = performance.now() + 60000;
          diagnostic(
            LogLevel.Info,
            DiagnosticOperation.CacheLock,
            DiagnosticOutcome.Waiting,
            { ...fields, ...lockOwner(this.directory) },
            undefined,
            "builder still active",
          );
        }
        return 250;
      }
      const error = new CacheBusy(
        `Cache installation is busy or needs recovery: ${this.directory}.lock; waited ${String(Math.round(fields.elapsedMs))} ms (${String(fields.attempts)} attempts). ` +
          (inspection.reason ?? "Owner state: " + inspection.state + ".") +
          " Inspect with workbench cache recover " +
          JSON.stringify(this.directory),
      );
      diagnostic(LogLevel.Warn, DiagnosticOperation.CacheLock, DiagnosticOutcome.Exhausted, fields, error);
      throw error;
    }
    const backoff = fields.elapsedMs < 1000 ? Math.min(100, this.attempts * 25) : 250;
    return Math.min(backoff, this.timeout - fields.elapsedMs);
  }
  cancelled(error: unknown): void {
    if (this.waiting)
      diagnostic(LogLevel.Info, DiagnosticOperation.CacheLock, DiagnosticOutcome.Cancelled, this.fields(), error);
  }
}
/** Recover proven-dead owners only when the caller supplies a recovery policy. */
export async function withCacheLock<T>(
  directory: string,
  action: () => Promise<T>,
  timeout = deadlineMilliseconds,
  signal?: AbortSignal,
  options: {
    waitForLiveOwner?: boolean;
    mutable?: boolean;
    beforeRelease?: () => void;
    onAbandoned?: (digest: string) => void;
  } = {},
): Promise<T> {
  const observation = new LockWait(directory, timeout);
  for (;;) {
    observation.attempt();
    if (signal?.aborted) {
      observation.cancelled(signal.reason);
      signal.throwIfAborted();
    }
    const release = acquire(directory, options.mutable ?? true, options.beforeRelease);
    if (release) {
      observation.acquired();
      return withOwnedLock(action, release);
    }
    if (observation.recover(options.onAbandoned)) continue;
    const pause = observation.blocked(options.waitForLiveOwner);
    try {
      await delay(pause, undefined, { signal });
    } catch (error) {
      observation.cancelled(error);
      throw error;
    }
  }
}

export function withCacheLockSync<T>(
  directory: string,
  action: () => T,
  timeout = deadlineMilliseconds,
  onAbandoned?: (digest: string) => void,
): T {
  const observation = new LockWait(directory, timeout);
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    observation.attempt();
    const release = acquire(directory);
    if (release) {
      observation.acquired();
      return withOwnedLock(action, release);
    }
    if (observation.recover(onAbandoned)) continue;
    Atomics.wait(sleeper, 0, 0, observation.blocked());
  }
}

/** Callers take any shared maintenance admission before entering this set.
 * Acquire each destination once in stable order, never wait on a partial set,
 * and unwind in reverse order (including interruption and asynchronous failure). */
export function withCacheLocksSync<T>(
  directories: readonly string[],
  action: () => T,
  options: { mutable?: boolean } = {},
): T {
  const releases: (() => void)[] = [];
  const releaseAll = () => {
    const errors: unknown[] = [];
    for (const release of releases.reverse()) {
      try {
        release();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Cache lock release failed");
  };
  return withOwnedLock(() => {
    for (const directory of [...new Set(directories)].sort()) {
      const release = acquire(directory, options.mutable ?? true);
      if (!release) throw new CacheBusy(`Cache is busy or needs recovery: ${directory}.lock`);
      releases.push(release);
    }
    return action();
  }, releaseAll);
}
