import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { cp, opendir, readlink, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ChildDrainUnconfirmed } from "../runtime/owned-child.mjs";
import { removeOwnedTree, removeOwnedTreeAsync } from "../runtime/owned-scratch.mjs";
import { ownedPath } from "../runtime/paths.js";
import {
  CacheBusy,
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLocksSync,
  withCacheLock,
  releaseAfterFailure,
} from "./cache-lock.js";
import { cachedAmount, withCacheMeasurementLocks } from "./cache-size.js";
import { cacheOperationActions, type CacheOperation, type CacheOperationAction } from "./cache-operation-contract.js";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
import { cacheDeletionIdentity } from "./cache-plan-identity.js";
import { isCacheBookkeeping } from "./cache-generation.mjs";
import { diagnostic, LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../diagnostics/diagnostics.mjs";
import { StateConflict } from "../runtime/input-errors.js";

export const cacheOperationsDirectory = ".workbench-cache-operations";

function filesystemDevice(path: string): number | null {
  try {
    return statSync(path).dev;
  } catch {
    // Diagnostic metadata is best effort after a failed rename.
    return null;
  }
}

/** Transfer a completed private tree into a fresh staging path. */
export function stageOwnedCacheTree(
  source: string,
  target: string,
  cache: string,
  signal?: AbortSignal,
): Promise<"rename" | "copy"> {
  signal?.throwIfAborted();
  return moveOwnedCacheTree(source, target, cache, true, signal);
}

async function verifyCopiedLinks(directory: string, signal?: AbortSignal): Promise<void> {
  const root = await realpath(directory);
  const visit = async (parent: string): Promise<void> => {
    for await (const entry of await opendir(parent)) {
      signal?.throwIfAborted();
      const path = join(parent, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isSymbolicLink()) {
        const link = await readlink(path);
        const target = relative(root, await realpath(path));
        if (isAbsolute(link) || isAbsolute(target) || target === ".." || target.startsWith(`..${sep}`))
          throw new Error(`${path}: cache copy requires a relative link contained in the installation`);
      }
    }
  };
  await visit(root);
}

async function moveOwnedCacheTree(
  source: string,
  target: string,
  cache: string,
  allowCopy: boolean,
  signal?: AbortSignal,
) {
  const rename = () => {
    if (lstatSync(target, { throwIfNoEntry: false })) throw new StateConflict(`${target}: cache move target exists`);
    renameSync(source, target);
  };
  try {
    rename();
    return "rename" as const;
  } catch (firstFailure) {
    let error = firstFailure;
    const denied = (failure: unknown) => {
      const code = (failure as NodeJS.ErrnoException).code;
      return process.platform === "win32" && (code === "EPERM" || code === "EACCES");
    };
    if (denied(firstFailure)) {
      diagnostic(
        LogLevel.Debug,
        DiagnosticOperation.CacheInstall,
        DiagnosticOutcome.Retrying,
        { cache, source, target },
        firstFailure,
      );
      // A same-volume Windows move can succeed shortly after the first denial.
      await delay(50, undefined, { signal });
      try {
        rename();
        return "rename" as const;
      } catch (retry) {
        error = retry;
      }
    }

    const { code, errno, syscall } = error as NodeJS.ErrnoException;
    const failure =
      error === firstFailure ? error : combineFailures(firstFailure, error, "Cache tree rename failed after retry");
    if (!allowCopy || (code !== "EXDEV" && !denied(error))) throw failure;
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.CacheInstall,
      DiagnosticOutcome.Fallback,
      {
        cache,
        source,
        target,
        code: code ?? null,
        errno: errno ?? null,
        syscall: syscall ?? null,
        sourceLength: source.length,
        targetLength: target.length,
        sourceDevice: filesystemDevice(source),
        targetDevice: filesystemDevice(dirname(target)),
        targetExists: existsSync(target),
      },
      failure,
      "Could not move prepared dependencies into cache staging. Copying instead.",
    );
    signal?.throwIfAborted();
    try {
      await cp(source, target, {
        recursive: true,
        errorOnExist: true,
        force: false,
        verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE,
        filter: () => {
          signal?.throwIfAborted();
          return true;
        },
      });
    } catch (copy) {
      signal?.throwIfAborted();
      throw combineFailures(failure, copy, "Cache tree rename and copy failed");
    }
    signal?.throwIfAborted();
    await verifyCopiedLinks(target, signal);
    return "copy" as const;
  }
}

const marker = "operation.json";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
function operationNames(directory: string): string[] {
  try {
    return readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
function lockVersion(lock: ReturnType<typeof inspectCacheMetadataLock>): unknown {
  if (lock.digest || lock.state !== CacheLockState.Uncertain) return lock.digest ?? lock.state;
  const stat = lstatSync(lock.path, { throwIfNoEntry: false });
  let owner = "";
  if (stat?.isDirectory() && !stat.isSymbolicLink()) {
    try {
      owner = readBoundedFile(ownedPath(lock.path, "owner.json"), 4096, "uncertain cache owner").toString("utf8");
    } catch {
      /* Filesystem identity still detects replacement of unreadable ownership evidence. */
    }
  }
  return [stat?.dev, stat?.ino, stat?.birthtimeMs, stat?.mtimeMs, stat?.size, owner];
}
interface Receipt {
  version: 1;
  target: string;
  action: CacheOperationAction;
  externalWriters: boolean;
  identity: string | null;
}
export function inspectUnownedCache(directory: string, problem: string, measure = true): CacheOperation | undefined {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return;
  const lock = inspectCacheMetadataLock(directory);
  const ordinary = stat.isDirectory() && !stat.isSymbolicLink();
  const contents = ordinary
    ? operationNames(directory)
        .sort()
        .filter((name) => !isCacheBookkeeping(name))
        .map((name) => {
          const value = lstatSync(join(directory, name), { throwIfNoEntry: false });
          return [name, value?.dev, value?.ino, value?.birthtimeMs, value?.mtimeMs, value?.size];
        })
    : [];
  return {
    directory,
    location: "unowned",
    action: "unknown",
    state: lock.state === CacheLockState.Active ? "active" : "uncertain",
    problem,
    ...(measure && ordinary ? cachedAmount(directory) : { bytes: stat.size }),
    digest: createHash("sha256")
      .update(
        JSON.stringify([
          ordinary ? cacheDeletionIdentity(directory) : [stat.dev, stat.ino, stat.birthtimeMs, stat.mtimeMs, stat.size],
          contents,
          lock.digest ?? lock.state,
        ]),
      )
      .digest("hex"),
  };
}
function identity(directory: string): string | null {
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`${directory}: expected an owned directory`);
  return JSON.stringify([stat.dev, stat.ino, stat.birthtimeMs]);
}
function syncDirectory(directory: string): void {
  // Windows does not expose directory fsync through Node. File contents are synchronized on every platform.
  if (process.platform === "win32") return;
  const fd = openSync(directory, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
function readReceipt(directory: string, body: string): Receipt {
  const value: unknown = JSON.parse(body);
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1 ||
    !("target" in value) ||
    typeof value.target !== "string" ||
    !value.target ||
    value.target === "." ||
    value.target === ".." ||
    /[/\\]/.test(value.target) ||
    !("action" in value) ||
    !cacheOperationActions.some((action) => action === value.action) ||
    !("externalWriters" in value) ||
    typeof value.externalWriters !== "boolean" ||
    !("identity" in value) ||
    (value.identity !== null && typeof value.identity !== "string")
  )
    throw new Error(`${directory}: invalid cache operation receipt`);
  const names = readdirSync(directory);
  if (names.some((name) => name !== marker && name !== "payload"))
    throw new Error(`${directory}: unexpected cache operation contents`);
  const receipt = value as Receipt;
  const payload = join(directory, "payload");
  if (lstatSync(payload, { throwIfNoEntry: false }) && identity(payload) !== receipt.identity)
    throw new Error(`${directory}: cache operation payload identity changed`);
  return receipt;
}
export function inspectCacheOperations(parent: string): CacheOperation[] {
  return cacheOperations(parent, true);
}

function cacheOperations(parent: string, measure: boolean): CacheOperation[] {
  const root = join(ownedPath(parent, "."), cacheOperationsDirectory);
  const rootStat = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat) return [];
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    const entry = inspectUnownedCache(root, "Operation namespace is not an ordinary directory", measure);
    return entry ? [entry] : [];
  }
  const names = operationNames(root);
  const present = new Set(names);
  const candidates = new Set(names.filter((name) => !name.endsWith(".lock")));
  for (const name of names)
    if (name.endsWith(".lock") && !present.has(name.slice(0, -5))) candidates.add(name.slice(0, -5));
  return [...candidates].map((name) => inspectCacheOperation(join(root, name), measure).entry);
}

function inspectCacheOperation(directory: string, measure = false): { entry: CacheOperation; receipt?: Receipt } {
  const name = basename(directory);
  const parent = dirname(dirname(directory));
  const lock = inspectCacheMetadataLock(directory);
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  const ordinary = stat?.isDirectory() && !stat.isSymbolicLink();
  let receipt: Receipt | undefined, problem: string | undefined;
  let body = "";
  try {
    if (!uuid.test(name)) throw new Error("Unknown cache operation name");
    if (!ordinary) throw new Error("Cache operation is not an ordinary directory");
    body = readBoundedFile(ownedPath(directory, marker), 4096, "cache operation").toString("utf8");
    receipt = readReceipt(directory, body);
    if (receipt.action === "install" && receipt.externalWriters && lock.state !== CacheLockState.Active)
      problem = "Interrupted installer may have external writers; inspect before deleting temporary files";
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  if (lock.state === CacheLockState.Uncertain) problem = `Cache operation lock ownership is uncertain: ${lock.path}`;
  const empty = uuid.test(name) && (!stat || (ordinary && operationNames(directory).length === 0));
  if (empty && lock.state !== CacheLockState.Uncertain) problem = undefined;
  if (lock.state === CacheLockState.Active) problem = undefined;
  const payload = ordinary ? lstatSync(join(directory, "payload"), { throwIfNoEntry: false }) : undefined;
  const entry: CacheOperation = {
    directory,
    location: "operation",
    ...(receipt ? { target: join(parent, receipt.target) } : {}),
    action: receipt?.action ?? "unknown",
    state: lock.state === CacheLockState.Active ? "active" : problem ? "uncertain" : "pending",
    digest: createHash("sha256")
      .update(JSON.stringify([stat?.dev, stat?.ino, stat?.birthtimeMs, stat?.mtimeMs, body, lockVersion(lock)]))
      .digest("hex"),
    ...(measure && payload?.isDirectory() && !payload.isSymbolicLink()
      ? cachedAmount(join(directory, "payload"))
      : { bytes: payload?.size ?? (stat?.isFile() || stat?.isSymbolicLink() ? stat.size : 0) }),
    ...(problem ? { problem } : {}),
  };
  return { entry, ...(receipt ? { receipt } : {}) };
}
function operationLock<T>(directory: string, action: () => T): T {
  const lock = inspectCacheMetadataLock(directory);
  if (lock.state === CacheLockState.Abandoned) recoverCacheMetadataLock(directory, { expected: lock.digest });
  if (lock.state === CacheLockState.Uncertain)
    throw new CacheBusy(`${lock.path}: cache operation ownership is uncertain`);
  const cleanup = () => {
    try {
      rmdirSync(dirname(directory));
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) return;
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.CacheRecovery,
        DiagnosticOutcome.Preserved,
        { directory: dirname(directory) },
        error,
        "Could not remove the empty cache journal",
      );
    }
  };
  let result: T;
  try {
    result = withCacheLocksSync([directory], action, { mutable: false });
  } catch (error) {
    cleanup();
    throw error;
  }
  if (result instanceof Promise) return result.finally(cleanup) as T;
  cleanup();
  return result;
}
function complete(directory: string): void {
  if (existsSync(join(directory, "payload"))) throw new Error(`${directory}: cache operation still has a payload`);
  rmSync(join(directory, marker), { force: true });
  rmdirSync(directory);
  syncDirectory(dirname(directory));
}
function restoreCacheReplacement(previous: string, target: string): void {
  if (!lstatSync(previous, { throwIfNoEntry: false }) || lstatSync(target, { throwIfNoEntry: false })) return;
  renameSync(previous, target);
  syncDirectory(dirname(target));
  syncDirectory(dirname(previous));
}

/** Only operation-owned payloads are resumed. The current target is never removed by recovery. */
function recoverOperation(
  entry: CacheOperation,
  confirmedDigest: string | undefined,
  asynchronous: true,
): Promise<void>;
function recoverOperation(entry: CacheOperation, confirmedDigest: string | undefined, asynchronous: false): void;
function recoverOperation(
  entry: CacheOperation,
  confirmedDigest: string | undefined,
  asynchronous: boolean,
): void | Promise<void> {
  if (entry.location === "unowned") {
    const current = inspectUnownedCache(entry.directory, entry.problem ?? "Uncertain cache ownership", false);
    if (current?.state === "active") throw new CacheBusy(`${entry.directory}: cache writer is active`);
    if (confirmedDigest !== current?.digest || entry.digest !== current?.digest)
      throw new StateConflict("Unowned cache changed; inspect and confirm its deletion again");
    const stat = lstatSync(entry.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      rmSync(entry.directory);
      return asynchronous ? Promise.resolve() : undefined;
    }
    if (asynchronous) return removeOwnedCache(entry.directory);
    removeOwnedCacheSync(entry.directory);
    return;
  }
  const recover = () => recoverJournalEntry(entry, confirmedDigest, asynchronous);
  return entry.action === "replace" && entry.target ? withPublicationLock(entry.target, recover) : recover();
}

function withPublicationLock<T>(directory: string, action: () => T): T {
  // The publication lock can be acquired by recovery without taking an installer's preparation lock.
  const key = `${directory}.publication`;
  recoverCacheAssetLock(key);
  return withCacheLocksSync([key], action, { mutable: false });
}

function recoverJournalEntry(
  entry: CacheOperation,
  confirmedDigest: string | undefined,
  asynchronous: boolean,
): void | Promise<void> {
  const parent = dirname(dirname(entry.directory));
  ownedPath(parent, cacheOperationsDirectory);
  const { entry: current, receipt } = inspectCacheOperation(entry.directory);
  if (current.digest !== entry.digest || (confirmedDigest !== undefined && confirmedDigest !== current.digest))
    throw new StateConflict("Cache operation changed; inspect again before cleanup");
  if (current.state === "active") throw new CacheBusy(`${entry.directory}: cache operation is active`);
  if (current.state === "uncertain" && confirmedDigest === undefined)
    throw new Error(
      `${entry.directory}: explicit confirmation is required: ${current.problem ?? "uncertain ownership"}`,
    );
  if (current.state === "uncertain" && inspectCacheMetadataLock(entry.directory).state === CacheLockState.Uncertain)
    rmSync(`${entry.directory}.lock`, { recursive: true });
  return operationLock(entry.directory, () => {
    if (current.action === "unknown" && current.state === "pending") {
      return withCacheMeasurementLocks([join(entry.directory, "payload")], () => {
        if (existsSync(entry.directory)) rmdirSync(entry.directory);
        return asynchronous ? Promise.resolve() : undefined;
      });
    }
    const path = current.state === "uncertain" ? entry.directory : join(entry.directory, "payload");
    const finished = () => {
      if (current.state !== "uncertain") complete(entry.directory);
    };
    const restore = () => {
      if (current.state !== "uncertain" && receipt?.action === "replace")
        restoreCacheReplacement(path, join(parent, receipt.target));
    };
    if (asynchronous)
      return withCacheMeasurementLocks([path], async () => {
        restore();
        await removeOwnedTreeAsync(path);
        finished();
      });
    withCacheMeasurementLocks([path], () => {
      restore();
      removeOwnedTree(path);
    });
    finished();
    return;
  });
}
export async function recoverCacheOperation(entry: CacheOperation, confirmedDigest?: string): Promise<void> {
  await recoverOperation(entry, confirmedDigest, true);
  if (entry.target) recoverCacheAssetLock(entry.target);
  reportRecovery(entry, confirmedDigest !== undefined);
}
/** Proven dead local installation owners cannot keep the next installer waiting behind an abandoned mutex. */
export function recoverCacheAssetLock(directory: string): void {
  const lock = inspectCacheMetadataLock(directory);
  if (lock.state === CacheLockState.Abandoned && lock.digest) recoverAbandonedCacheLock(directory, lock.digest);
}

function recoverAbandonedCacheLock(directory: string, expected: string): void {
  try {
    recoverCacheMetadataLock(directory, { expected });
  } catch (error) {
    if (!(error instanceof CacheBusy) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const current = inspectCacheMetadataLock(directory);
    if (current.state === CacheLockState.Uncertain) throw error;
    if (
      current.digest === expected &&
      inspectCacheMetadataLock(`${directory}.recovery`).state !== CacheLockState.Active
    )
      throw error;
  }
}
function reportRecovery(entry: CacheOperation, confirmed: boolean): void {
  diagnostic(LogLevel.Info, DiagnosticOperation.CacheRecovery, DiagnosticOutcome.Recovered, {
    directory: entry.directory,
    action: entry.action,
    confirmedUncertain: confirmed && entry.state === "uncertain",
  });
}
/** A receiptless operation may still be starting. Recover it here only when its owner is known to have exited. */
function destinationOperations(parent: string, directories: ReadonlySet<string>): CacheOperation[] {
  return cacheOperations(parent, false).filter((entry) => {
    if (!entry.target && entry.state === "uncertain")
      throw new Error(
        `${entry.directory}: uncertain cache operation in this group requires inspection and explicit confirmation before reuse`,
      );
    return (
      (entry.target !== undefined && directories.has(entry.target)) ||
      (entry.action === "unknown" &&
        entry.state === "pending" &&
        inspectCacheMetadataLock(entry.directory).state === CacheLockState.Abandoned)
    );
  });
}
export async function recoverCacheDestination(directory: string): Promise<void> {
  for (const entry of destinationOperations(dirname(directory), new Set([directory])))
    await recoverCacheOperation(entry);
}
export function recoverCacheDestinationSync(directory: string): void {
  for (const entry of destinationOperations(dirname(directory), new Set([directory]))) {
    recoverOperation(entry, undefined, false);
    if (entry.target) recoverCacheAssetLock(entry.target);
    reportRecovery(entry, false);
  }
}
function begin(directory: string): string {
  const root = ownedPath(dirname(directory), cacheOperationsDirectory);
  const operation = join(root, randomUUID());
  for (let attempt = 0; ; ++attempt) {
    mkdirSync(root, { recursive: true, mode: 0o700 });
    try {
      mkdirSync(operation, { mode: 0o700 });
      return operation;
    } catch (error) {
      // A concurrent operation may have removed the still-empty journal.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || attempt === 4) throw error;
    }
  }
}
function publishReceipt(
  operation: string,
  directory: string,
  action: Receipt["action"],
  externalWriters: boolean,
): void {
  const receipt: Receipt = {
    version: 1,
    target: basename(directory),
    action,
    externalWriters,
    identity: identity(action === "install" ? join(operation, "payload") : directory),
  };
  const fd = openSync(join(operation, marker), "wx", 0o600);
  try {
    writeFileSync(fd, JSON.stringify(receipt) + "\n");
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  syncDirectory(operation);
  syncDirectory(dirname(operation));
}
function retire(operation: string, directory: string): void {
  try {
    publishReceipt(operation, directory, "delete", false);
    renameSync(directory, join(operation, "payload"));
    syncDirectory(dirname(directory));
    syncDirectory(operation);
  } catch (failure) {
    if (!lstatSync(join(operation, "payload"), { throwIfNoEntry: false }))
      releaseAfterFailure(
        () => {
          complete(operation);
        },
        failure,
        "Cache retirement and receipt cleanup failed",
      );
    throw failure;
  }
}
/** Ownership/activity validation and the destination's measurement lock belong to the caller. */
export async function removeOwnedCache(directory: string): Promise<void> {
  await recoverCacheDestination(directory);
  await retireOwnedCache(directory);
}

async function retireOwnedCache(directory: string): Promise<void> {
  const operation = begin(directory);
  await operationLock(operation, async () => {
    await withCacheMeasurementLocks([join(operation, "payload")], async () => {
      retire(operation, directory);
      await removeOwnedTreeAsync(join(operation, "payload"));
      complete(operation);
    });
  });
}
export function removeOwnedCacheSync(directory: string): void {
  recoverCacheDestinationSync(directory);
  const operation = begin(directory);
  operationLock(operation, () => {
    withCacheMeasurementLocks([join(operation, "payload")], () => {
      retire(operation, directory);
      removeOwnedTree(join(operation, "payload"));
      complete(operation);
    });
  });
}
/** The installer verifies staging and owns the destination lock through activation. */
async function withRecoveredCacheInstallation(
  directory: string,
  externalWriters: boolean,
  action: (staging: string) => void | Promise<void>,
): Promise<void> {
  const operation = begin(directory);
  await operationLock(operation, async () => {
    const staging = join(operation, "payload");
    await withCacheMeasurementLocks([staging], async () => {
      let failure: unknown;
      let failed = false;
      try {
        mkdirSync(staging, { mode: 0o700 });
        publishReceipt(operation, directory, "install", externalWriters);
        await action(staging);
      } catch (error) {
        if (error instanceof ChildDrainUnconfirmed) throw error;
        failure = error;
        failed = true;
      }
      try {
        await removeOwnedTreeAsync(staging);
        complete(operation);
      } catch (cleanup) {
        if (failed) throw combineFailures(failure, cleanup, "Installation and temporary cache cleanup failed");
        throw cleanup;
      }
      if (failed) throw failure;
    });
  });
}

export function withCacheWriter<T>(
  directory: string,
  action: (publish: CachePublisher) => Promise<T>,
  { signal, mutable }: { signal?: AbortSignal; mutable?: boolean } = {},
): Promise<T> {
  return withCacheLock(
    directory,
    async () => {
      await recoverCacheDestination(directory);
      return action((prepare, options) =>
        publishPreparedCache(directory, prepare, { ...options, signal: options?.signal ?? signal }),
      );
    },
    undefined,
    signal,
    {
      ...(mutable === undefined ? {} : { mutable }),
      onAbandoned: (expected) => {
        recoverAbandonedCacheLock(directory, expected);
      },
    },
  );
}

/** Group imports recover once per journal, before comparing any destination with the incoming data. */
export function withCacheWriters<T>(
  directories: readonly string[],
  action: (publishers: ReadonlyMap<string, CachePublisher>) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  const groups = new Map<string, Set<string>>();
  const destinations = [...new Set(directories)].sort();
  for (const directory of destinations) {
    recoverCacheAssetLock(directory);
    const parent = dirname(directory);
    const group = groups.get(parent) ?? new Set<string>();
    group.add(directory);
    groups.set(parent, group);
  }
  const recoverAndUse = async () => {
    for (const [parent, group] of groups)
      for (const entry of destinationOperations(parent, group)) {
        signal.throwIfAborted();
        await recoverCacheOperation(entry);
      }
    const publishers = new Map<string, CachePublisher>();
    for (const directory of destinations)
      publishers.set(directory, (prepare, options) => publishPreparedCache(directory, prepare, { ...options, signal }));
    return action(publishers);
  };
  return withCacheLocksSync(destinations, recoverAndUse, { mutable: false });
}

type CachePreparation = (
  staging: string,
  method?: "rename" | "copy",
) => string | undefined | Promise<string | undefined> | Promise<void>;
interface CachePublication {
  mode?: "create" | "replace-owned";
  source?: string;
  cache?: string;
  signal?: AbortSignal | undefined;
  externalWriters?: boolean;
}
export type CachePublisher = (prepare?: CachePreparation, options?: CachePublication) => Promise<void>;

/** Publish under an existing build or multi-cache lease. Cache writers use their bound publisher. */
export async function publishCacheInstallation(
  directory: string,
  prepare?: CachePreparation,
  options: CachePublication = {},
): Promise<void> {
  await recoverCacheDestination(directory);
  await publishPreparedCache(directory, prepare, options);
}

async function publishPreparedCache(
  directory: string,
  prepare: CachePreparation | undefined,
  options: CachePublication,
) {
  options.signal?.throwIfAborted();
  await withRecoveredCacheInstallation(directory, options.externalWriters ?? false, async (staging) => {
    const prepared = options.source === undefined ? staging : join(staging, "content");
    const method =
      options.source === undefined
        ? undefined
        : await stageOwnedCacheTree(options.source, prepared, options.cache ?? "installation", options.signal);
    const candidate = await prepare?.(prepared, method);
    const selected = candidate === undefined ? prepared : ownedPath(prepared, candidate);
    options.signal?.throwIfAborted();
    if (identity(selected) === null) throw new StateConflict(`${selected}: missing prepared installation`);
    await withPublicationLock(directory, () => activateCacheTree(selected, directory, options.mode ?? "create"));
  });
}

async function activateCacheTree(prepared: string, directory: string, mode: "create" | "replace-owned"): Promise<void> {
  const publish = async () => {
    await moveOwnedCacheTree(prepared, directory, "installation", false);
    syncDirectory(dirname(directory));
  };
  if (identity(directory) === null) return publish();
  if (mode === "create") throw new StateConflict(`${directory}: cache installation already exists`);
  const operation = begin(directory);
  const previous = join(operation, "payload");
  await operationLock(operation, () =>
    withCacheMeasurementLocks([previous], async () => {
      publishReceipt(operation, directory, "replace", false);
      try {
        await moveOwnedCacheTree(directory, previous, "installation", false);
        syncDirectory(dirname(directory));
        syncDirectory(operation);
        await publish();
      } catch (error) {
        // Keep the backup and its receipt if restoration itself fails.
        try {
          restoreCacheReplacement(previous, directory);
          if (!existsSync(previous)) complete(operation);
        } catch (cleanup) {
          throw combineFailures(error, cleanup, "Cache activation and restoration failed");
        }
        throw error;
      }
      try {
        await removeOwnedTreeAsync(previous);
        complete(operation);
      } catch (error) {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.CacheRecovery,
          DiagnosticOutcome.Preserved,
          { directory: operation, action: "replace" },
          error,
          "Replacement published; previous cache cleanup remains pending",
        );
      }
    }),
  );
}

/** Staging callers acquire the destination lease before recovering its journal. */
export async function withCacheInstallation(
  directory: string,
  externalWriters: boolean,
  action: (staging: string) => void | Promise<void>,
): Promise<void> {
  await recoverCacheDestination(directory);
  await withRecoveredCacheInstallation(directory, externalWriters, action);
}
