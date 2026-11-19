import type { ReleaseActivation } from "./installed-release.js";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
import { execFileSync } from "node:child_process";
import { closeSync, lstatSync, fsyncSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { writeAtomic, writeNew } from "../runtime/file-publication.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { isRecord } from "../runtime/values.mjs";
import { CacheLockState, inspectCacheMetadataLock, recoverCacheMetadataLock } from "../storage/cache-lock.js";

export const archiveDigest = /^[a-f0-9]{64}$/;
export const releaseTransitionFile = "update.json";
export const maximumTransitionBytes = 16 * 1024;

export interface ReleaseSelection {
  version: 1;
  sha256: string;
  previous?: string;
}

export interface ReleaseServiceRegistration {
  manager: "systemd" | "launchd" | "scm" | "task-scheduler";
  scope: "user" | "system";
  path: string;
  digest: string;
}

interface ReleaseTransition {
  version: 1;
  before: string;
  after: string;
  service?: ReleaseServiceRegistration;
  launchdMayStart?: true;
  windowsTaskMayStart?: true;
}

export function validArchiveDigest(value: unknown): value is string {
  return typeof value === "string" && archiveDigest.test(value);
}

export function parseReleaseSelection(contents: string): ReleaseSelection {
  const value: unknown = JSON.parse(contents);
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !validArchiveDigest(value.sha256) ||
    (value.previous !== undefined && (!validArchiveDigest(value.previous) || value.previous === value.sha256))
  )
    throw new Error("Invalid active Workbench release. Use the external installer to repair it.");
  const { sha256, previous } = value;
  return { version: 1, sha256, ...(previous ? { previous } : {}) };
}

export function readReleaseTransition(path: string): ReleaseTransition | undefined {
  let bytes: Buffer;
  try {
    bytes = readBoundedFile(path, maximumTransitionBytes, "Workbench release update receipt");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  return parseTransition(bytes);
}

function parseTransition(bytes: Buffer): ReleaseTransition {
  const value: unknown = JSON.parse(bytes.toString());
  if (!isRecord(value) || value.version !== 1 || typeof value.before !== "string" || typeof value.after !== "string")
    throw new Error("Invalid Workbench release update receipt");
  const before = parseReleaseSelection(value.before);
  const after = parseReleaseSelection(value.after);
  if (before.sha256 !== after.previous) throw new Error("Invalid replaceable Workbench release selection");
  let service: ReleaseServiceRegistration | undefined;
  if (value.service !== undefined) {
    const entry = value.service;
    if (
      !isRecord(entry) ||
      (entry.manager !== "systemd" &&
        entry.manager !== "launchd" &&
        entry.manager !== "scm" &&
        entry.manager !== "task-scheduler") ||
      (entry.scope !== "user" && entry.scope !== "system") ||
      (entry.manager === "scm" && entry.scope !== "system") ||
      (entry.manager === "task-scheduler" && entry.scope !== "user") ||
      typeof entry.path !== "string" ||
      !isAbsolute(entry.path) ||
      !validArchiveDigest(entry.digest)
    )
      throw new Error("Invalid Workbench service update receipt");
    service = { manager: entry.manager, scope: entry.scope, path: entry.path, digest: entry.digest };
  }
  if (
    value.launchdMayStart !== undefined &&
    (value.launchdMayStart !== true || service?.manager !== "launchd" || service.scope !== "system")
  )
    throw new Error("Invalid Workbench LaunchDaemon update receipt");
  if (
    value.windowsTaskMayStart !== undefined &&
    (value.windowsTaskMayStart !== true || service?.manager !== "task-scheduler")
  )
    throw new Error("Invalid Workbench Windows task update receipt");
  return {
    version: 1,
    before: value.before,
    after: value.after,
    ...(service ? { service } : {}),
    ...(value.launchdMayStart === true ? { launchdMayStart: true } : {}),
    ...(value.windowsTaskMayStart === true ? { windowsTaskMayStart: true } : {}),
  };
}

function syncParent(path: string): void {
  if (process.platform === "win32") return;
  const descriptor = openSync(dirname(path), "r");
  try {
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
}

export const windowsRegistration = "windows-service.json";

/** Elevated installers can create user-owned files. SCM accepts only machine-owned paths. */
export function assignWindowsServiceOwner(path: string, recursive = false): void {
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error("Windows service installation requires SystemRoot");
  execFileSync(
    join(system, "System32/icacls.exe"),
    [path, "/setowner", "*S-1-5-32-544", ...(recursive ? ["/T"] : []), "/L", "/Q"],
    {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    },
  );
}

export function hasWindowsRegistration(directory: string): boolean {
  return process.platform === "win32" && !!lstatSync(join(directory, windowsRegistration), { throwIfNoEntry: false });
}

/** Make the receipt or selected release durable before changing a service's state. */
export function publishReleaseState(path: string, contents: string, expected: Buffer | undefined, mode: number): void {
  const write = (descriptor: number) => {
    writeFileSync(descriptor, contents);
    fsyncSync(descriptor);
  };
  if (expected === undefined) writeNew(path, write, mode);
  else
    writeAtomic(
      path,
      write,
      mode,
      () => {
        if (!readBoundedFile(path, expected.byteLength, "previous Workbench release selection").equals(expected))
          throw new Error("The active Workbench release changed before replacement");
      },
      hasWindowsRegistration(dirname(path)) ? { prepare: assignWindowsServiceOwner } : {},
    );
  syncParent(path);
}

export function recordReleaseTransition(
  path: string,
  before: string,
  after: string,
  service?: ReleaseServiceRegistration,
): void {
  publishReleaseState(
    path,
    JSON.stringify({ version: 1, before, after, ...(service ? { service } : {}) }) + "\n",
    undefined,
    0o600,
  );
}

export function finishReleaseTransition(path: string): void {
  unlinkSync(path);
  syncParent(path);
}

/** Allow the registered supervisor to start the selected release during the update. */
export function permitManagedServiceStart(path: string, allowed: boolean): void {
  const existing = readBoundedFile(path, maximumTransitionBytes, "Workbench release update receipt");
  const transition = parseTransition(existing);
  const key =
    transition.service?.manager === "task-scheduler"
      ? "windowsTaskMayStart"
      : transition.service?.manager === "launchd" && transition.service.scope === "system"
        ? "launchdMayStart"
        : undefined;
  if (!key)
    throw new Error("The update receipt does not select a managed Workbench service that needs startup permission");
  if (Boolean(transition[key]) === allowed) return;
  const { version, before, after, service } = transition;
  const selected = { version, before, after, service, ...(allowed ? { [key]: true } : {}) };
  publishReleaseState(path, JSON.stringify(selected) + "\n", existing, 0o600);
}

/** Resume only a lock whose writer is known to have exited. */
export function recoverReleaseLock(path: string): void {
  const owner = inspectCacheMetadataLock(path);
  if (owner.state === CacheLockState.Unlocked) return;
  if (owner.state !== CacheLockState.Abandoned)
    throw new Error(`${path}: the Workbench update may still be running. Finish it before recovering.`);
  recoverCacheMetadataLock(path, { expected: owner.digest });
}

/** Switch a running native service and restore the previous release if activation fails. */
export async function switchServiceRelease(
  transition: ReleaseActivation,
  registration: ReleaseServiceRegistration,
  service: {
    stop: () => void | Promise<void>;
    start: (release: string, restoring: boolean) => void | Promise<void>;
    assertIdle: () => void;
    managedStart?: boolean;
    signal?: AbortSignal;
    restoredMessage?: string;
  },
): Promise<void> {
  transition.begin(registration);
  try {
    await service.stop();
    service.assertIdle();
    transition.select();
    if (service.managedStart) transition.permitManagedServiceStart(true);
    await service.start(transition.replacement, false);
  } catch (failure) {
    // Native operations that were canceled may still require inspection during explicit recovery.
    if (service.signal?.aborted) throw failure;
    try {
      if (service.managedStart) transition.permitManagedServiceStart(false);
      await service.stop();
      transition.restore();
      if (service.managedStart) transition.permitManagedServiceStart(true);
      await service.start(transition.previous, true);
      transition.finishRestoration();
    } catch (restoration) {
      throw combineFailures(
        failure,
        restoration,
        "Workbench service recovery is pending. Run 'workbench update --recover'.",
      );
    }
    if (service.restoredMessage) throw new Error(service.restoredMessage, { cause: failure });
    throw failure;
  }
}
