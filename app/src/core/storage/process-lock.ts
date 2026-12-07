import { readBoundedFile } from "../runtime/file-reads.js";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";

interface ProcessOwner {
  version: 1;
  pid: number;
  host: string;
  token: string;
  launching: boolean;
  uncertain?: true;
  dockerPreparation?: true;
  children: { pid: number; group: boolean; confirmation?: true }[];
}

export interface ProcessLock {
  readonly resourceToken?: string;
  /** Persist uncertainty before spawning: a crash in the registration gap must not release active work. */
  beforeSpawn(): void;
  /** Return a completion receipt to call after this child closes and its owned group drains. */
  spawned(pid: number | undefined, group: boolean, requireConfirmation?: boolean): () => void;
  /** Permanently retain ownership when complete process drainage cannot be established. */
  markUncertain(): void;
  assertIdle(): void;
  release(): void;
}

const validPid = (pid: unknown): pid is number => Number.isSafeInteger(pid) && Number(pid) > 0;
export function processGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

interface ProcessLockStatus {
  pid?: number;
  abandoned: boolean;
  requiresRecovery?: true;
  resourceToken?: string;
}

export function inspectProcessOwner(value: unknown): (ProcessLockStatus & { pid: number; token: string }) | undefined {
  if (!value || typeof value !== "object") return undefined;
  const owner = value as Partial<Omit<ProcessOwner, "uncertain" | "dockerPreparation">> & {
    uncertain?: unknown;
    dockerPreparation?: unknown;
  };
  if (
    owner.version !== 1 ||
    owner.host !== hostname() ||
    !validPid(owner.pid) ||
    typeof owner.token !== "string" ||
    !owner.token ||
    typeof owner.launching !== "boolean" ||
    (owner.uncertain !== undefined && owner.uncertain !== true) ||
    (owner.dockerPreparation !== undefined && owner.dockerPreparation !== true) ||
    !Array.isArray(owner.children) ||
    owner.children.length > 4096 ||
    !owner.children.every(
      (child: unknown) =>
        child &&
        typeof child === "object" &&
        "pid" in child &&
        validPid(child.pid) &&
        "group" in child &&
        typeof child.group === "boolean" &&
        (!("confirmation" in child) || child.confirmation === true),
    )
  )
    return undefined;
  const dead = processGone(owner.pid);
  const missingProof =
    owner.uncertain === true || owner.launching || owner.children.some((child) => child.confirmation === true);
  return {
    ...(dead && missingProof ? { requiresRecovery: true as const } : {}),
    pid: owner.pid,
    token: owner.token,
    ...(owner.dockerPreparation && /^[0-9a-f-]{36}$/.test(owner.token) ? { resourceToken: owner.token } : {}),
    abandoned:
      dead &&
      !missingProof &&
      owner.children.every((child) =>
        child.group ? process.platform !== "win32" && processGone(-child.pid) : processGone(child.pid),
      ),
  };
}

/** Read-only inspection. Unknown hosts, incomplete launches and surviving descendants retain ownership. */
export function inspectProcessLock(directory: string): ProcessLockStatus {
  try {
    if (!lstatSync(directory).isDirectory()) return { abandoned: false };
    const entries = readdirSync(directory);
    if (entries.length !== 1 || entries[0] !== "owner.json") return { abandoned: false };
    const file = join(directory, "owner.json"),
      stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 256 * 1024) return { abandoned: false };
    const owner = inspectProcessOwner(
      JSON.parse(readBoundedFile(file, 256 * 1024, "process lock owner").toString("utf8")),
    );
    if (!owner) return { abandoned: false };
    return {
      pid: owner.pid,
      abandoned: owner.abandoned,
      ...(owner.requiresRecovery ? { requiresRecovery: true } : {}),
      ...(owner.resourceToken ? { resourceToken: owner.resourceToken } : {}),
    };
  } catch {
    return { abandoned: false };
  }
}

/** Caller serializes acquisition/recovery with tool-cache admission; active or uncertain owners are never stolen. */
export function acquireProcessLock(
  directory: string,
  tracking = false,
  dockerPreparation = false,
): ProcessLock | undefined {
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(directory, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    if (!inspectProcessLock(directory).abandoned) return undefined;
    rmSync(directory, { recursive: true });
    mkdirSync(directory, { mode: 0o700 });
  }
  const identity = lstatSync(directory);
  const path = join(directory, "owner.json");
  const owner: ProcessOwner = {
    version: 1,
    pid: process.pid,
    host: hostname(),
    token: randomUUID(),
    launching: !tracking,
    children: [],
    ...(dockerPreparation ? { dockerPreparation: true } : {}),
  };
  let pendingSpawns = 0;
  let body = JSON.stringify(owner);
  try {
    writeFileSync(path, body, { flag: "wx", mode: 0o600 });
  } catch (error) {
    rmSync(directory, { recursive: true });
    throw error;
  }
  const verify = () => {
    const current = lstatSync(directory);
    const entries = readdirSync(directory);
    if (
      !current.isDirectory() ||
      current.ino !== identity.ino ||
      current.dev !== identity.dev ||
      entries.length !== 1 ||
      entries[0] !== "owner.json" ||
      !lstatSync(path).isFile() ||
      readBoundedFile(path, 256 * 1024, "process lock owner").toString("utf8") !== body
    )
      throw new Error(`Process lock ownership changed; preserving ${directory}`);
  };
  const save = () => {
    verify();
    const next = join(directory, "owner-next.json");
    const value = JSON.stringify(owner);
    writeFileSync(next, value, { flag: "wx", mode: 0o600 });
    renameSync(next, path);
    body = value;
  };
  const assertIdle = () => {
    verify();
    if (owner.uncertain) throw new Error(`Owned process termination is uncertain; preserving ${directory}`);
    if (
      (tracking && owner.launching) ||
      owner.children.some(
        (child) =>
          child.confirmation === true ||
          !processGone(child.group && process.platform !== "win32" ? -child.pid : child.pid),
      )
    )
      throw new Error(`Owned processes may still be active; preserving ${directory}`);
  };
  return {
    ...(dockerPreparation ? { resourceToken: owner.token } : {}),
    assertIdle,
    markUncertain() {
      owner.uncertain = true;
      save();
    },
    beforeSpawn() {
      if (owner.children.length + pendingSpawns >= 4096) throw new Error(`Too many owned processes: ${directory}`);
      pendingSpawns++;
      owner.launching = true;
      save();
    },
    spawned(pid, group, requireConfirmation = false) {
      let registered: ProcessOwner["children"][number] | undefined;
      if (pid !== undefined) {
        if (!validPid(pid)) throw new Error("Invalid child process identity");
        registered = { pid, group, ...(requireConfirmation ? { confirmation: true as const } : {}) };
        owner.children.push(registered);
      }

      // Keep the on-disk launch marker set until every concurrent start has registered or failed.
      if (pendingSpawns > 0) pendingSpawns--;
      owner.launching = pendingSpawns > 0;
      save();
      let completed = false;
      return () => {
        if (completed || !registered) return;
        if (registered.group && (process.platform === "win32" || !processGone(-registered.pid))) return;
        // Object identity distinguishes this closed handle from another child reusing its PID.
        owner.children = owner.children.filter((child) => child !== registered);
        save();
        completed = true;
      };
    },
    release() {
      assertIdle();
      rmSync(directory, { recursive: true });
    },
  };
}
