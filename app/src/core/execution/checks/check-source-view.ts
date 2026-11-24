import { constants, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, symlinkSync } from "node:fs";
import { chmod, copyFile, link } from "node:fs/promises";
import { verifyStagedSource } from "../../../../../.githooks/verify-staged.mjs";
import { dirname, isAbsolute, join, posix } from "node:path";
import { ownedPath } from "../../runtime/paths.js";
import type { CheckSourceEntry } from "./check-inputs.js";
import { copyFileDigest, hashFile } from "../../runtime/file-reads.js";
import { workQueue } from "./work-admission.mjs";

// Bound open descriptors during both input fingerprinting and capture.
export const sourceFileConcurrency = 16;

function capturedPath(root: string, name: string): string {
  ownedPath(root, posix.dirname(name));
  return join(root, name);
}

function matchesMode(mode: number, kind: "file" | "executable"): boolean {
  return !!(mode & 0o111) === (kind === "executable");
}

/** Materialize only the entries that supplied the check's source fingerprint. */
export async function materializeCheckSource(
  root: string,
  view: string,
  entries: readonly CheckSourceEntry[],
  sharedReadOnlyFiles?: Map<string, string>,
): Promise<void> {
  const files: Extract<CheckSourceEntry, [string, "file" | "executable", string, "staged"?]>[] = [];
  const directories = new Set<string>();
  function ensureDirectory(directory: string): void {
    if (directories.has(directory)) return;
    mkdirSync(directory, { recursive: true });
    directories.add(directory);
  }

  for (const entry of entries) {
    const [name, kind] = entry;
    if (kind === "directory") {
      if (!lstatSync(ownedPath(root, name)).isDirectory())
        throw new Error("Scoped input changed during capture: " + name);
      ensureDirectory(ownedPath(view, name));
    } else if (kind === "gitlink") throw new Error(`Cannot materialize a submodule as a scoped input: ${name}`);
    else if (kind !== "link") files.push(entry);
  }
  await workQueue(files, { capacity: sourceFileConcurrency }, async ([name, kind, captured]) => {
    const target = ownedPath(view, name);
    ensureDirectory(dirname(target));
    const key = JSON.stringify([name, kind, captured]);
    const previous = sharedReadOnlyFiles?.get(key);
    if (previous) {
      // Both aliases live in Workbench-owned source views and are mounted read-only.
      try {
        await link(previous, target);
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        if (!code || !["EXDEV", "EPERM", "EOPNOTSUPP", "ENOSYS", "EMLINK"].includes(code)) throw error;
        await copyFile(previous, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      }
      return;
    }
    const { digest, mode } = await copyFileDigest(ownedPath(root, name), target);
    if (digest !== captured || (process.platform !== "win32" && !matchesMode(mode, kind)))
      throw new Error("Scoped input changed during capture: " + name);
    if (process.platform !== "win32") await chmod(target, kind === "executable" ? 0o755 : 0o644);
    sharedReadOnlyFiles?.set(key, target);
  });
  // Copy links after their captured targets to avoid traversing user-provided links when creating files.
  for (const [name, kind, captured] of entries) {
    if (kind !== "link") continue;
    if (readlinkSync(capturedPath(root, name)) !== captured)
      throw new Error("Scoped input changed during capture: " + name);
    const target = ownedPath(view, name);
    ensureDirectory(dirname(target));
    symlinkSync(captured, target, "file");
  }
}

/** Check that preparation and execution preserved the hook's tracked files before saving evidence. */
export function checkStagedSourceUnchanged(root: string): void {
  const { WORKBENCH_STAGED_INDEX, WORKBENCH_REVIEW_TREE, WORKBENCH_LOCAL_CONFIG_ROOT } = process.env;
  if (!WORKBENCH_STAGED_INDEX || !WORKBENCH_REVIEW_TREE || !WORKBENCH_LOCAL_CONFIG_ROOT) return;
  verifyStagedSource(WORKBENCH_LOCAL_CONFIG_ROOT, root, WORKBENCH_STAGED_INDEX, WORKBENCH_REVIEW_TREE);
}

/** The hook exposes its private backing tree read-only. Other checkout paths use verified capture. */
export function stagedCheckSource(project: string, source: string | undefined): string | undefined {
  if (process.platform !== "linux" || !source || !isAbsolute(source) || source === project) return;
  const mounts = readFileSync("/proc/self/mountinfo", "utf8");
  const readOnly = (path: string) =>
    mounts.split("\n").some((line) => {
      const [, , , , mount, flags] = line.split(" ", 6);
      return (
        mount?.replace(/\\([0-7]{3})/g, (_escape, octal: string) => String.fromCharCode(parseInt(octal, 8))) === path &&
        flags?.split(",").includes("ro")
      );
    });
  return readOnly(source) ? source : undefined;
}

/** Project the verified staged allowlist, merging only directories whose entire tree is declared. */
export async function stagedCheckMounts(
  staged: string,
  project: string,
  view: string,
  entries: readonly CheckSourceEntry[],
  privatePaths: readonly string[],
  sharedReadOnlyFiles?: Map<string, string>,
): Promise<string[]> {
  interface Node {
    children: Map<string, Node>;
    entry?: CheckSourceEntry;
    complete?: boolean;
  }
  const root: Node = { children: new Map() };
  for (const entry of entries) {
    let tree = root;
    for (const part of entry[0] === "." ? [] : entry[0].split("/")) {
      let child = tree.children.get(part);
      if (!child) tree.children.set(part, (child = { children: new Map() }));
      tree = child;
    }
    tree.entry = entry;
  }
  const changed: CheckSourceEntry[] = [];
  const inspect = (tree: Node, name: string, stagedParent: boolean): boolean => {
    const source = join(staged, name);
    const metadata = stagedParent ? lstatSync(source, { throwIfNoEntry: false }) : undefined;
    if (tree.entry && tree.entry[1] !== "directory") {
      const [, kind, expected] = tree.entry;
      if (kind === "gitlink") throw new Error("Cannot mount a staged submodule as a scoped input: " + name);
      const complete =
        kind === "link"
          ? !!metadata?.isSymbolicLink() && readlinkSync(source) === expected
          : !!metadata?.isFile() &&
            matchesMode(metadata.mode, kind) &&
            (tree.entry[3] === "staged" ||
              hashFile(source, undefined, "scoped input", { algorithm: "sha256" }) === expected);
      // Tracked files are fingerprinted from the read-only checkout. Generated files can differ in the overlay.
      if (!complete) {
        if (kind !== "link" && tree.entry[3] === "staged") throw new Error("Staged input changed: " + name);
        changed.push(tree.entry);
      }
      tree.complete = complete;
      return complete;
    }
    const stagedDirectory = !!metadata?.isDirectory();
    if (!stagedDirectory && tree.entry) changed.push(tree.entry);
    let complete = stagedDirectory;
    for (const [part, child] of tree.children)
      if (!inspect(child, posix.join(name, part), stagedDirectory)) complete = false;
    const destination = join(project, name);
    tree.complete =
      name !== "." &&
      complete &&
      !privatePaths.some((path) => path === destination || path.startsWith(destination + "/")) &&
      readdirSync(source).every((part) => tree.children.has(part));
    return tree.complete;
  };
  inspect(root, ".", true);

  const mounts: string[] = [];
  const emit = (tree: Node, name: string): void => {
    const destination = join(project, name);
    const entry = tree.entry;
    if (entry?.[1] === "link") mounts.push("--symlink", entry[2], destination);
    else if (tree.complete) mounts.push("--ro-bind", join(staged, name), destination);
    else if (entry?.[1] === "file" || entry?.[1] === "executable")
      mounts.push("--ro-bind", join(view, name), destination);
    else {
      mounts.push("--dir", destination);
      for (const [part, child] of tree.children) emit(child, posix.join(name, part));
    }
  };
  emit(root, ".");
  // Generated inputs can be newer than the original checkout. Copy only those entries from the overlay.
  await materializeCheckSource(project, view, changed, sharedReadOnlyFiles);
  return mounts;
}
