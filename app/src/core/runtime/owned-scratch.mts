import { readBoundedFile } from "./file-reads.js";
import { randomUUID } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { rm } from "node:fs/promises";
import { acquireProcessLock, inspectProcessLock, type ProcessLock } from "../storage/process-lock.js";

import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
export { windowsWorkingDirectoryBudget } from "./windows-arguments.mjs";

const marker = ".workbench-scratch.json";
interface ScratchRecord {
  version: 1;
  kind: string;
  token: string;
}

const removal = { recursive: true, force: true, maxRetries: 3, retryDelay: 50 };

function enableOwnedTreeRemoval(directory: string, error: unknown): void {
  if (!["EACCES", "EPERM", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  const info = lstatSync(directory, { throwIfNoEntry: false });
  if (!info?.isDirectory()) return;
  if ((info.mode & 0o700) !== 0o700) chmodSync(directory, info.mode | 0o700);
  for (const entry of readdirSync(directory, { withFileTypes: true }))
    if (entry.isDirectory()) enableOwnedTreeRemoval(join(directory, entry.name), error);
}

/** Clean an already-owned tree, including read-only package-manager directories. */
export function removeOwnedTree(directory: string): void {
  try {
    rmSync(directory, removal);
  } catch (error) {
    enableOwnedTreeRemoval(directory, error);
    rmSync(directory, removal);
  }
}

export async function removeOwnedTreeAsync(directory: string): Promise<void> {
  try {
    await rm(directory, removal);
  } catch (error) {
    enableOwnedTreeRemoval(directory, error);
    await rm(directory, removal);
  }
}
function record(directory: string): ScratchRecord | undefined {
  try {
    const info = lstatSync(directory),
      path = join(directory, marker),
      file = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink() || !file.isFile() || file.isSymbolicLink() || file.size > 4096)
      return;
    const value = JSON.parse(readBoundedFile(path, 4096, "scratch marker").toString("utf8")) as Partial<ScratchRecord>;
    return value.version === 1 &&
      typeof value.kind === "string" &&
      typeof value.token === "string" &&
      /^[a-f0-9-]{36}$/.test(value.token)
      ? (value as ScratchRecord)
      : undefined;
  } catch {
    return;
  }
}

/** Reclaim only marked directories whose local owner and all registered child groups are confirmed gone. */
export function recoverScratch(parent: string, kind: string): string[] {
  mkdirSync(parent, { recursive: true });
  const reclaimed: string[] = [];
  for (const name of readdirSync(parent)) {
    if (!name.startsWith(`${kind}-`) && !name.startsWith(".workbench-reclaim-")) continue;
    const directory = join(parent, name),
      saved = record(directory);
    if (saved?.kind !== kind || !inspectProcessLock(join(directory, "owner")).abandoned) continue;
    let original;
    try {
      original = lstatSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const quarantine = join(parent, `.workbench-reclaim-${randomUUID()}`);
    // Renaming uniquely named, never-reused scratch claims it atomically against other reclaimers.
    try {
      renameSync(directory, quarantine);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    const claimed = lstatSync(quarantine);
    if (
      claimed.ino !== original.ino ||
      claimed.dev !== original.dev ||
      record(quarantine)?.token !== saved.token ||
      !inspectProcessLock(join(quarantine, "owner")).abandoned
    ) {
      throw new Error(`Scratch ownership changed; preserving ${quarantine}`);
    }
    removeOwnedTree(quarantine);
    reclaimed.push(name);
  }
  return reclaimed;
}
export interface OwnedScratch {
  directory: string;
  owner: ProcessLock;
  release: () => void;
}

export function shortWindowsScratchParent(parent: string): string {
  return process.platform === "win32" ? physicalScratchParent(parent) : parent;
}

/** Keep a physical workspace on the destination volume when nested tool paths have room. */
export function createCacheScratch(destinationParent: string, kind: string, preferred?: string): OwnedScratch {
  // Reserve most of the Win32 path budget for nested compiler and package-manager paths.
  return createOwnedScratch(physicalScratchParent(destinationParent, preferred, 96), kind);
}

function physicalScratchParent(parent: string, preferred?: string, sameVolumeBudget?: number): string {
  mkdirSync(parent, { recursive: true });
  const destination = realpathSync.native(parent);
  const candidates = [destination, ...(preferred ? [realpathSync.native(preferred)] : [])];
  if (process.platform === "win32") candidates.push(realpathSync.native(tmpdir()));
  if (sameVolumeBudget !== undefined) {
    const device = statSync(destination).dev;
    const sameVolume = [...new Set(candidates)].filter((path) => statSync(path).dev === device);
    if (process.platform !== "win32") return sameVolume.at(-1) ?? destination;
    const eligible = sameVolume.filter((path) => path.length <= sameVolumeBudget);
    if (eligible.length) return eligible.reduce(shorter);
  }
  return candidates.reduce(shorter);
}

function shorter(first: string, second: string): string {
  return second.length < first.length ? second : first;
}

export function createOwnedScratch(parent: string, kind: string): OwnedScratch {
  recoverScratch(parent, kind);
  // Expand Windows short names as well as symlinks before tools derive source identities.
  const directory = mkdtempSync(join(realpathSync.native(parent), `${kind}-`)),
    token = randomUUID();
  writeFileSync(join(directory, marker), JSON.stringify({ version: 1, kind, token }), { flag: "wx", mode: 0o600 });
  const owner = acquireProcessLock(join(directory, "owner"), true);
  if (!owner) throw new Error(`Cannot own new scratch directory ${directory}`);
  return {
    directory,
    owner,
    release: () => {
      if (record(directory)?.token !== token) throw new Error(`Scratch ownership changed; preserving ${directory}`);
      owner.assertIdle();
      for (const name of readdirSync(directory))
        if (name !== "owner" && name !== marker) removeOwnedTree(join(directory, name));
      owner.release();
      rmSync(directory, { recursive: true });
    },
  };
}

/** Use a junction for a qualified Windows tool only when it gives the directory a shorter spelling. */
export async function createWindowsDirectoryAlias(target: string, pathBudget: number) {
  const original = resolve(target);
  if (process.platform !== "win32" || original.length <= pathBudget) return;
  const scratch = createOwnedScratch(tmpdir(), "wbj");
  const path = join(scratch.directory, "d");
  if (path.length > pathBudget) {
    await settleCleanup(
      [scratch.release],
      new Error(
        `Cannot give the Windows tool a working directory within ${String(pathBudget)} characters: ${original}`,
      ),
    );
    return;
  }
  try {
    // A junction can point to a missing build root, but mkdir cannot traverse it.
    mkdirSync(original, { recursive: true });
    symlinkSync(original, path, "junction");
    diagnostic(
      LogLevel.Debug,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Prepared,
      { source: original, junction: path, sourceLength: original.length, junctionLength: path.length },
      undefined,
      "Shortened Windows tool directory",
    );
    return { ...scratch, path };
  } catch (error) {
    await settleCleanup([scratch.release], error);
    throw error;
  }
}

/** Only temporary, relocatable tool paths may use a junction. A persistent prefix must stay physical. */
export async function withWindowsToolDirectory<T>(
  target: string,
  budget: number,
  run: (directory: string) => Promise<T>,
) {
  const alias = await createWindowsDirectoryAlias(target, budget);
  if (!alias) return run(target);
  let failure: unknown;
  try {
    return await run(alias.path);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([alias.release], failure);
  }
}
