import { projectArchive, readProjectRecordFile } from "../records/archive-store.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { resolve } from "node:path";
import { GitSnapshot, type GitEntry } from "../git/git-snapshot.js";
import { repositoryLocation } from "../git/repository-reads.js";
import { readConfig, readProjects } from "../projects/project-configuration.js";
import { recordDocument } from "../records/record-document.js";
import {
  classifyRecordPath,
  proposedRecordTrees,
  protectedRecordPaths,
  recordOwnerPath,
  RecordTree,
} from "../records/staged-records.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { ownedPath } from "../runtime/paths.js";
import { reviewFileLimit } from "./review-snapshot.js";

export interface ReviewChange {
  path: string;
  before: string;
  after: string;
  charter: boolean;
  merge?: { tree: string; parents: readonly { tree: string; file: string }[] };
}
export function experimentOwner(path: string) {
  const owner = recordOwnerPath(path, [], []);
  return owner && /\/experiments\/EXP-[0-9A-Z]+\.md$/.test(owner) ? owner : undefined;
}
export const changesDigest = (changes: unknown[]): string =>
  createHash("sha256").update(JSON.stringify(changes)).digest("hex");
export function reviewGit(root: string, args: string[], input?: string): string {
  const result = spawnSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  });
  if (result.error || result.status !== 0)
    throw new Error(`cannot inspect proposed review: ${String(result.stderr || result.error)}`);
  return result.stdout;
}
export const ReviewSource = { Staged: "staged", Working: "working" } as const;
export type ReviewSource = (typeof ReviewSource)[keyof typeof ReviewSource];
export function reviewHead(root: string): string {
  const result = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", "HEAD"], { encoding: "utf8" });
  if (result.error || (result.status !== 0 && result.status !== 1)) throw new Error("cannot inspect review HEAD");
  return result.stdout.trim();
}
/** Hash raw bytes in bounded memory; reading a workspace must never run Git clean filters. */
export function workingBlob(file: string, algorithm: string, observe?: (chunk: Buffer) => void): string {
  const descriptor = openSync(file, "r");
  try {
    const before = fstatSync(descriptor);
    const hash = createHash(algorithm).update(`blob ${String(before.size)}\0`);
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let offset = 0;
    while (offset < before.size) {
      const count = readSync(descriptor, buffer, 0, Math.min(buffer.length, before.size - offset), offset);
      if (!count) throw new StateConflict("working file changed while reading; refresh the review");
      const chunk = buffer.subarray(0, count);
      hash.update(chunk);
      observe?.(chunk);
      offset += count;
    }
    const after = fstatSync(descriptor);
    if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs)
      throw new StateConflict("working file changed while reading; refresh the review");
    return hash.digest("hex");
  } finally {
    closeSync(descriptor);
  }
}
export type HashWorkspaceFile = (
  path: string,
  algorithm: string,
  read: (observe?: (chunk: Buffer) => void) => string,
) => string;
export function proposedReview(
  root: string,
  source: ReviewSource = ReviewSource.Staged,
  snapshot = new GitSnapshot(root, { staged: source === ReviewSource.Staged }),
  hashWorking: HashWorkspaceFile = (_file, _algorithm, read) => read(),
) {
  return inspectReview(root, source, snapshot, hashWorking);
}

export function proposedMergeReview(root: string, snapshot: GitSnapshot, tree: string, parents: readonly string[]) {
  if (parents.length < 2 || parents.length > 256 || parents[0] !== snapshot.head)
    throw new InvalidInput("Invalid parent set for merge review");
  return inspectReview(root, ReviewSource.Staged, snapshot, (_file, _algorithm, read) => read(), { tree, parents });
}

export function inspectReview(
  root: string,
  source: ReviewSource,
  snapshot: GitSnapshot,
  hashWorking: HashWorkspaceFile,
  merge?: { tree: string; parents: readonly string[] },
  paths?: readonly string[],
) {
  const changes: ReviewChange[] = [];
  const working = source === ReviewSource.Working;
  const trees = working
    ? snapshot.head
      ? [new RecordTree(root, snapshot.head, snapshot, paths)]
      : []
    : proposedRecordTrees(root, snapshot);
  const parentTrees = merge?.parents.map((parent) => reviewGit(root, ["rev-parse", `${parent}^{tree}`]).trim());
  for (const parent of merge?.parents.slice(1) ?? [])
    trees.push(new RecordTree(root, parent, new GitSnapshot(root, { base: parent, staged: false })));
  const scopes = working ? readProjects(root).map((project) => project.path) : [];
  const collections = working ? (readConfig(root).collections?.sources ?? []).map((pin) => pin.id) : [];
  const allScopes = [...new Set([...scopes, ...trees.flatMap((tree) => tree.scopes)])];
  const allCollections = [...new Set([...collections, ...trees.flatMap((tree) => tree.collections)])];
  const currentArchive = working ? projectArchive(root) : undefined;
  const experiments = new Map<string, boolean>();
  const reviewRequired = (path: string): boolean => {
    const owner = recordOwnerPath(path, allScopes, allCollections);
    if (!owner || !/(?:^|\/)EXP-[0-9A-Z]+\.md$/.test(owner)) return true;
    const cached = experiments.get(owner);
    if (cached !== undefined) return cached;
    const versions = trees.flatMap((tree) => {
      const bytes = tree.bytes(owner);
      return bytes ? [bytes.toString("utf8")] : [];
    });
    if (working && (currentArchive?.files.has(owner) || existsSync(ownedPath(root, owner))))
      versions.push(readProjectRecordFile(root, ownedPath(root, owner), reviewFileLimit).toString("utf8"));
    // Drafts need no human decision. A prior completed conclusion or malformed record stays protected.
    const required =
      !versions.length ||
      versions.some((contents) => {
        try {
          const { status } = recordDocument("EXP", contents, owner).metadata;
          return status !== "Planned" && status !== "Running";
        } catch {
          return true;
        }
      });
    experiments.set(owner, required);
    return required;
  };
  const sha256 = snapshot.head
    ? snapshot.head.length === 64
    : reviewGit(root, ["rev-parse", "--show-object-format"]).trim() === "sha256";
  if (working) {
    const algorithm = sha256 ? "sha256" : "sha1";
    const zero = "0".repeat(algorithm === "sha256" ? 64 : 40);
    const headTree = trees[0];
    const roots = paths ?? protectedRecordPaths(allScopes, allCollections);
    const included = (path: string) =>
      !paths || paths.some((prefix) => path === prefix || path.startsWith(prefix + "/"));
    const archivedPaths = [...(currentArchive?.files.keys() ?? [])].filter(included);
    for (const path of archivedPaths) {
      if (!allScopes.some((scope) => path.startsWith(`${scope === "." ? "" : scope + "/"}workbench/`)))
        throw new InvalidInput(`Archived scope is not registered: ${path}`);
    }
    const candidates = new Set([
      ...trees.flatMap((tree) => [...tree.entries.keys()]),
      ...archivedPaths,
      ...(roots.length
        ? reviewGit(root, [
            "--literal-pathspecs",
            "ls-files",
            "--cached",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ...roots,
          ])
            .split("\0")
            .filter(Boolean)
        : []),
    ]);
    const modeConfig = spawnSync("git", ["-C", root, "config", "--get", "--bool", "core.filemode"], {
      encoding: "utf8",
    });
    if (modeConfig.error || (modeConfig.status !== 0 && modeConfig.status !== 1))
      throw new Error("cannot inspect Git file mode policy");
    const fileMode = modeConfig.status === 0 ? modeConfig.stdout.trim() === "true" : process.platform !== "win32";
    for (const path of candidates) {
      if (!included(path)) continue;
      const locations = [...trees.map((tree) => tree.classify(path)), classifyRecordPath(path, scopes, collections)];
      if (!locations.some((location) => location.protected)) continue;
      if (!reviewRequired(path)) continue;
      const previous = headTree?.entries.get(path);
      const before = previous ? `${previous.mode}:${previous.oid}` : `000000:${zero}`;
      const file = ownedPath(root, path);
      let after = `000000:${zero}`;
      if (existsSync(file)) {
        const stat = lstatSync(file);
        if (!stat.isFile()) throw new InvalidInput(`${path}: review requires a regular file`);
        const mode = fileMode
          ? stat.mode & 0o100
            ? "100755"
            : "100644"
          : (trees[0]?.entries.get(path)?.mode ?? previous?.mode ?? "100644");
        after = `${mode}:${hashWorking(file, algorithm, (observer) => workingBlob(file, algorithm, observer))}`;
      }
      const archived = currentArchive?.files.get(path);
      if (archived) {
        const identity = `${archived.mode}:${archived.oid}`;
        if (existsSync(file) && after !== identity)
          throw new StateConflict(`Live and archived contents differ: ${path}`);
        after = identity;
      }
      if (before !== after)
        changes.push({ path, before, after, charter: locations.some((location) => location.charter) });
    }
  } else {
    const after = trees[0],
      parents = trees.slice(1);
    const zero = "0".repeat(sha256 ? 64 : 40);
    const identity = (entry: GitEntry | undefined) => (entry ? `${entry.mode}:${entry.oid}` : `000000:${zero}`);
    for (const path of new Set(trees.flatMap((tree) => [...tree.entries.keys()]))) {
      const prior = identity(parents[0]?.entries.get(path)),
        next = identity(after?.entries.get(path)),
        comparisons = parentTrees?.map((tree, index) => ({ tree, file: identity(parents[index]?.entries.get(path)) }));
      if (comparisons ? comparisons.every(({ file }) => file === next) : prior === next) continue;
      const locations = trees.map((tree) => tree.classify(path));
      if (!locations.some((location) => location.protected) || !reviewRequired(path)) continue;
      changes.push({
        path,
        before: prior,
        after: next,
        charter: locations.some((location) => location.charter),
        ...(merge && comparisons ? { merge: { tree: merge.tree, parents: comparisons } } : {}),
      });
    }
  }
  changes.sort((a, b) => a.path.localeCompare(b.path));
  const digest = changesDigest(changes);
  const receipt = reviewReceipt(root);
  return { changes, digest, receipt };
}

export function reviewReceipt(root: string): string {
  const path = "workbench/review.json";
  return repositoryLocation(root, path, () => resolve(root, reviewGit(root, ["rev-parse", "--git-path", path]).trim()));
}
