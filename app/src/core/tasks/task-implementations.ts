import { isDeepStrictEqual } from "node:util";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute, posix } from "node:path";
import { spawnSync } from "node:child_process";
import { parse } from "smol-toml";
import { BoundedState } from "../storage/bounded-state.js";
import { taskProjectStateFile, taskRepositoryDirectory } from "./task-project-state.js";
import {
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLocksSync,
} from "../storage/cache-lock.js";
import {
  gitBytes,
  readGitTree,
  refreshedReviewEntries,
  refreshReviewPaths,
  workingReviewTree,
  type GitEntry,
} from "../git/git-snapshot.js";
import { ensureRepositoryStateId, repositoryStateId } from "../git/local-identity.js";
import { gitRevision } from "../git/refs.js";
import { sameGitEntry } from "../git/tree-publication.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, records, string } from "../runtime/values.mjs";
import type { TaskRecord } from "./task-model.js";
import { decodeTaskVerification, type TaskQueueEntry } from "./task-queue-state.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { projectPaths } from "../projects/project-paths.js";
import { coverageSummaryPath } from "../execution/checks/coverage-summary.mjs";
import { required } from "../runtime/invariants.js";

export interface TaskImplementation {
  reference: string;
  planDigest: string;
  tree: string;
  checkout: string;
  verified: string;
  evidence: string;
  paths?: string[];
  checks?: TaskCheckEvidence;
}
export interface TaskCheckEvidence {
  sourceTree: string;
  inputs: string;
  platform: string;
  reports: {
    id: string;
    finished: string;
    reused?: string;
    checks: { name: string; role: string; root: string; environment: string }[];
  }[];
}

export interface ApplicableTaskImplementation extends TaskImplementation {
  baseline: string;
}
const oid = (value: unknown): string => {
  const result = string(value, "Missing implementation snapshot");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(result)) throw new InvalidInput("Invalid implementation snapshot");
  return result;
};
export function taskImplementationPath(root: string): string | undefined {
  const repository = taskRepositoryDirectory(root);
  const id = repository && repositoryStateId(repository);
  return id ? taskProjectStateFile(id, "task-implementations") : undefined;
}
interface ImplementationCatalogue {
  version: 1;
  entries: TaskImplementation[];
}
function decodeTaskCheckEvidence(input: unknown): TaskCheckEvidence {
  const evidence = record(input, "Invalid task check evidence");
  const platform = string(evidence.platform, "Missing check platform");
  const inputs = string(evidence.inputs, "Missing check inputs");
  if (!/^[0-9a-f]{64}$/.test(inputs)) throw new InvalidInput("Invalid check inputs");
  const identifier = (value: unknown) => {
    const text = string(value, "Missing check identity");
    if (!text || text.length > 4096 || text.includes("\0")) throw new InvalidInput("Invalid check identity");
    return text;
  };
  const time = (value: unknown) => {
    const text = string(value, "Missing check completion");
    if (!Number.isFinite(Date.parse(text))) throw new InvalidInput("Invalid check completion");
    return text;
  };
  const results = records(evidence.reports, "Missing check results");
  if (!/^[a-z][a-z0-9]*-[a-z0-9]+$/.test(platform) || !results.length || results.length > 512)
    throw new InvalidInput("Invalid task check evidence");
  let count = 0;
  const reports = results.map(({ id, finished, reused, checks }) => {
    const entries = records(checks, "Missing passed checks");
    count += entries.length;
    if (!entries.length || count > 4096) throw new InvalidInput("Invalid task check selection");
    return {
      id: identifier(id),
      finished: time(finished),
      ...(reused === undefined ? {} : { reused: time(reused) }),
      checks: entries.map(({ name, role, root, environment }) => ({
        name: identifier(name),
        role: identifier(role),
        root: identifier(root),
        environment: identifier(environment),
      })),
    };
  });
  return { sourceTree: oid(evidence.sourceTree), inputs, platform, reports };
}

export function decodeTaskImplementation(input: unknown): TaskImplementation {
  const entry = record(input, "Invalid implementation evidence");
  if (
    Object.keys(entry).some(
      (key) =>
        !["reference", "planDigest", "tree", "checkout", "verified", "evidence", "paths", "checks"].includes(key),
    )
  )
    throw new InvalidInput("Unknown implementation evidence field");
  const reference = string(entry.reference, "Missing implemented task"),
    planDigest = string(entry.planDigest, "Missing implementation plan"),
    checkout = string(entry.checkout, "Missing source checkout"),
    evidence = string(entry.evidence, "Missing verification evidence"),
    verified = string(entry.verified, "Missing verification time");
  if (
    !/^[a-z][a-z0-9_-]*:TSK-[0-9A-Z]+$/.test(reference) ||
    !/^[a-f0-9]{64}$/.test(planDigest) ||
    !isAbsolute(checkout) ||
    checkout.includes("\0") ||
    !evidence.trim() ||
    evidence.length > 16384 ||
    evidence.includes("\0") ||
    !Number.isFinite(Date.parse(verified))
  )
    throw new InvalidInput("Invalid implementation evidence");
  const tree = oid(entry.tree);
  const paths = entry.paths === undefined ? undefined : decodeTaskVerification({ tree, paths: entry.paths }).paths;
  const checks = entry.checks === undefined ? undefined : decodeTaskCheckEvidence(entry.checks);
  return {
    reference,
    planDigest,
    checkout,
    evidence,
    verified,
    tree,
    ...(paths ? { paths } : {}),
    ...(checks ? { checks } : {}),
  };
}
export function decodeApplicableTaskImplementation(input: unknown): ApplicableTaskImplementation {
  const { baseline, ...entry } = record(input, "Invalid applicable implementation evidence");
  return { ...decodeTaskImplementation(entry), baseline: oid(baseline) };
}
function store(path: string) {
  return new BoundedState<ImplementationCatalogue>(
    () => path,
    16 * 1024 * 1024,
    (input) => {
      const data = record(input, "Invalid implementation catalogue");
      if (Object.keys(data).some((key) => !["version", "entries"].includes(key)))
        throw new InvalidInput("Unknown implementation catalogue field");
      if (data.version !== 1) throw new InvalidInput("Unsupported implementation catalogue");
      const entries = records(data.entries, "Invalid implementation entries").map(decodeTaskImplementation);
      if (entries.length > 10000) throw new InvalidInput("Implementation evidence catalogue exceeds its limit");
      return { version: 1, entries };
    },
    () => ({ version: 1, entries: [] }),
  );
}

/** Inspect the same exact evidence that publication copies under the implementation lock. */
export function renamedTaskImplementations(root: string, mapping: ReadonlyMap<string, string>, publish = false) {
  const path = taskImplementationPath(root);
  if (!path || !mapping.size || !existsSync(path)) return [];
  const inspect = () => {
    const target = store(path);
    const data = target.read();
    const identity = (entry: TaskImplementation) => JSON.stringify([entry.reference, entry.planDigest, entry.tree]);
    const existing = new Map(data.entries.map((entry) => [identity(entry), entry]));
    const additions: TaskImplementation[] = [];
    for (const entry of data.entries) {
      const reference = mapping.get(entry.reference);
      if (!reference) continue;
      const next = { ...entry, reference };
      const key = identity(next);
      const prior = existing.get(key);
      if (prior) {
        if (!isDeepStrictEqual(prior, next))
          throw new StateConflict(`${reference}: conflicting implementation evidence for the new scope`);
      } else {
        additions.push(next);
        existing.set(key, next);
      }
    }
    if (publish && additions.length) target.write({ ...data, entries: [...data.entries, ...additions] });
    return additions;
  };
  return publish ? withCacheLocksSync([path], inspect, { mutable: false }) : inspect();
}

export function recordTaskImplementation(
  root: string,
  task: TaskRecord,
  evidence: string,
  startedFrom?: string,
  previous?: TaskQueueEntry["verification"],
  checks?: TaskCheckEvidence,
): TaskQueueEntry["verification"] {
  const repository = taskRepositoryDirectory(root);
  if (!repository) {
    if (checks) throw new InvalidInput("Recording check results requires a Git repository");
    return undefined;
  }
  const verifiedTree = checks && workingReviewTree(root);
  if (
    checks &&
    verifiedTree !== checks.sourceTree &&
    gitBytes(root, [
      "diff-tree",
      "--no-commit-id",
      "--name-only",
      "-r",
      "-z",
      checks.sourceTree,
      verifiedTree ?? "",
      "--",
      ".",
      ":(exclude,glob)**/" + coverageSummaryPath,
    ]).length
  )
    throw new StateConflict("Check inputs changed before task verification was recorded; rerun the checks");
  const path = taskProjectStateFile(ensureRepositoryStateId(repository), "task-implementations");
  const head = gitRevision(root, "HEAD");
  const taskPath = relative(root, task.path).replaceAll("\\", "/");
  const readPaths = (args: string[]) => gitBytes(root, args).toString().split("\0").filter(Boolean);
  const claim = startedFrom && gitRevision(root, `${startedFrom}^{commit}`);
  const delivered = head
    ? readPaths([
        "log",
        "--format=",
        "--full-history",
        "--full-diff",
        "--name-only",
        "-z",
        head,
        ...(claim ? ["^" + claim] : ["--min-parents=1"]),
        "--",
        taskPath,
        taskPath.slice(0, -3),
      ])
    : [];
  // After delivery, retained commits identify the task's files even if an earlier receipt captured unrelated edits.
  const retained = task.acceptanceNeedsReview && delivered.length > 0;
  const scope =
    head && (retained || previous)
      ? new Set([...(retained ? [] : (previous?.paths ?? [])), ...delivered, taskPath])
      : undefined;
  const tip = scope && head ? readGitTree(root, head) : undefined;
  const tree =
    verifiedTree ??
    (scope && head && tip
      ? refreshReviewPaths(root, head, snapshotPaths(root, [...scope], tip))
      : workingReviewTree(root));
  const entry: TaskImplementation = {
    reference: task.reference,
    planDigest: task.planDigest,
    checkout: realpathSync.native(root),
    tree,
    verified: new Date().toISOString(),
    evidence,
    ...(checks ? { checks: decodeTaskCheckEvidence(checks) } : {}),
  };
  const expected = gitBytes(root, ["hash-object", "--path", taskPath, "--stdin"], task.contents).toString().trim(),
    captured = gitBytes(root, ["rev-parse", `${entry.tree}:${taskPath}`])
      .toString()
      .trim();
  if (
    expected !== captured ||
    readBoundedFile(task.path, 2 * 1024 * 1024, "task record").toString("utf8") !== task.contents
  )
    throw new StateConflict("Task changed while recording its implementation; refresh and retry");
  // Rechecking a retained delivery refreshes its owned paths and commits, even while another task is in progress.
  const edited = scope
    ? [...scope]
    : head
      ? readPaths(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", head, entry.tree])
      : [...readGitTree(root, entry.tree).keys()];
  const paths = [...new Set([...edited, ...delivered])].filter(
    (path) =>
      path !== "AGENTS.md" &&
      !projectRelativePath(path, coverageSummaryPath) &&
      !/(?:^|\/)workbench\/tasks\//.test(path) &&
      !/(?:^|\/)workbench\/(?:task-map|decision-map|experiment-map|environment-map|citation-map)\.md$/.test(path),
  );
  entry.paths = paths;
  const lock = inspectCacheMetadataLock(path);
  if (lock.state === CacheLockState.Abandoned) recoverCacheMetadataLock(path, { expected: lock.digest });
  withCacheLocksSync(
    [path],
    () => {
      const state = store(path).read();
      state.entries = state.entries.filter(
        (previous) =>
          previous.reference !== entry.reference ||
          previous.planDigest !== entry.planDigest ||
          previous.tree !== entry.tree,
      );
      state.entries.push(entry);
      store(path).write(state);
    },
    { mutable: false },
  );
  return { tree: entry.tree, paths };
}

function projectRelativePath(path: string, file: string): boolean {
  return path === file || path.endsWith("/" + file);
}

function retainedProjectState(root: string, entry: GitEntry | undefined): string {
  if (!entry) return "{}";
  if (entry.mode !== "100644") throw new Error("Unexpected project state file mode");
  const state = parse(gitBytes(root, ["cat-file", "blob", entry.oid]).toString("utf8"));
  delete state.next;
  return JSON.stringify(state);
}

type TaskVerification = NonNullable<TaskQueueEntry["verification"]>;

function snapshotPaths(root: string, paths: readonly string[], baseline: ReadonlyMap<string, GitEntry>): string[] {
  const existing = paths.filter((path) => baseline.has(path) || lstatSync(join(root, path), { throwIfNoEntry: false }));
  // A historical delivery can name a file now generated locally and ignored.
  const untracked = existing.filter((path) => !baseline.has(path));
  if (!untracked.length) return existing;
  const result = spawnSync("git", ["-C", root, "check-ignore", "--no-index", "-z", "--stdin"], {
    input: untracked.join("\0") + "\0",
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error || (result.status !== 0 && result.status !== 1))
    throw new Error(`Cannot check ignored verification paths: ${result.error?.message ?? result.stderr.trim()}`, {
      cause: result.error,
    });
  if (result.status === 1) return existing;
  const ignored = new Set(result.stdout.split("\0"));
  return existing.filter((path) => !ignored.has(path));
}

function verifiedPaths(root: string, proof: TaskVerification, baseline: ReadonlyMap<string, GitEntry>): string[] {
  return snapshotPaths(
    root,
    proof.paths.filter((path) => !projectRelativePath(path, coverageSummaryPath)),
    baseline,
  );
}

function verificationMatches(
  root: string,
  baseline: ReadonlyMap<string, GitEntry>,
  current: ReadonlyMap<string, GitEntry>,
  paths: Iterable<string>,
): boolean {
  for (const path of paths) {
    const before = baseline.get(path),
      after = current.get(path);
    if (sameGitEntry(before, after)) continue;
    // Allocating another record only advances the sequence. Archive metadata remains part of the delivery.
    if (
      !projectRelativePath(path, projectPaths.state) ||
      retainedProjectState(root, before) !== retainedProjectState(root, after)
    )
      return false;
  }
  return true;
}

export function taskVerificationApplies(root: string, proof: TaskVerification): boolean {
  try {
    const baseline = readGitTree(root, proof.tree);
    const paths = verifiedPaths(root, proof, baseline);
    if (!paths.length) return true;
    const updated = refreshedReviewEntries(root, proof.tree, paths);
    return verificationMatches(root, baseline, updated, new Set([...baseline.keys(), ...updated.keys()]));
  } catch {
    return false;
  }
}

/** Share Git normalization for working regular files tracked with the same mode in compatible proof trees. */
export function taskVerificationObservation(root: string, proofs: readonly TaskVerification[]) {
  const results = new Map<TaskVerification, boolean>();
  const verify = (proof: TaskVerification) => results.get(proof) ?? taskVerificationApplies(root, proof);
  if (process.platform === "linux" && proofs.length > 1) {
    try {
      const configured = spawnSync("git", ["-C", root, "config", "--bool", "--get", "core.ignorecase"], {
        encoding: "utf8",
      });
      if (configured.error || (configured.status !== 1 && configured.stdout.trim() !== "false")) return verify;
      const selected = required(proofs[0], "Missing verification proof");
      const trees = new Map<string, ReadonlyMap<string, GitEntry>>();
      const tree = (revision: string) => {
        let entries = trees.get(revision);
        if (!entries) {
          entries = readGitTree(root, revision);
          trees.set(revision, entries);
        }
        return entries;
      };
      const base = tree(selected.tree);
      const regularOrMissing = new Map<string, boolean>();
      const workingAttributes = new Map<string, boolean>();
      const matchingAttributes = (path: string, baseline: ReadonlyMap<string, GitEntry>) => {
        for (let parent = posix.dirname(path); ; parent = posix.dirname(parent)) {
          const attribute = posix.join(parent, ".gitattributes");
          if (!sameGitEntry(base.get(attribute), baseline.get(attribute))) {
            if (!workingAttributes.has(attribute))
              workingAttributes.set(
                attribute,
                lstatSync(join(root, attribute), { throwIfNoEntry: false })?.isFile() ?? false,
              );
            if (!workingAttributes.get(attribute)) return false;
          }
          if (parent === ".") return true;
        }
      };
      const compatible = proofs.flatMap((proof) => {
        const baseline = tree(proof.tree);
        const shared: string[] = [],
          remaining: string[] = [];
        for (const path of verifiedPaths(root, proof, baseline)) {
          const mode = base.get(path)?.mode;
          if (!regularOrMissing.has(path)) {
            const info = lstatSync(join(root, path), { throwIfNoEntry: false });
            regularOrMissing.set(path, !info || info.isFile());
          }
          if (
            (mode === "100644" || mode === "100755") &&
            baseline.get(path)?.mode === mode &&
            regularOrMissing.get(path) &&
            matchingAttributes(path, baseline)
          )
            shared.push(path);
          else remaining.push(path);
        }
        return shared.length ? [{ proof, baseline, shared, remaining }] : [];
      });
      if (compatible.length > 1) {
        const paths = [...new Set(compatible.flatMap(({ shared }) => shared))];
        const current = refreshedReviewEntries(root, selected.tree, paths, true);
        for (const { proof, baseline, shared, remaining } of compatible)
          results.set(
            proof,
            verificationMatches(root, baseline, current, shared) &&
              (!remaining.length || taskVerificationApplies(root, { tree: proof.tree, paths: remaining })),
          );
      }
    } catch {
      // Individual verification retains its own conservative fallback for unavailable or unusual inputs.
      results.clear();
    }
  }
  return verify;
}

export function taskVerification(task: TaskRecord, entry?: TaskQueueEntry): TaskQueueEntry["verification"] {
  if (entry) return entry.state === "Implemented" ? entry.verification : undefined;
  const implementation = task.implementation;
  return implementation?.paths ? { tree: implementation.tree, paths: implementation.paths } : undefined;
}

function implementationBaselines(root: string, head: string, trees: Set<string>): Map<string, string> {
  const baselines = new Map<string, string>();
  // Page the same traversal so Git preserves its order across merges. Look for
  // recent deliveries first, then use large bounded pages because Git must
  // walk past the skipped commits again for each request.
  let offset = 0,
    limit = 1024;
  while (baselines.size < trees.size) {
    const output = gitBytes(root, [
      "log",
      "--no-show-signature",
      "--format=%H %T",
      "--skip=" + String(offset),
      "--max-count=" + String(limit),
      head,
      "--",
    ]);
    const rows = output.toString("ascii").trimEnd().split("\n");
    for (const row of rows) {
      if (!row) break;
      const [commit, tree] = row.split(" "),
        snapshot = oid(tree);
      if (trees.has(snapshot) && !baselines.has(snapshot)) baselines.set(snapshot, oid(commit));
      if (baselines.size === trees.size) return baselines;
    }
    if (rows.length < limit) break;
    offset += limit;
    limit = 65536;
  }
  return baselines;
}
/** Evidence establishes implementation at a named historical baseline, never current checks or human acceptance. */
export function attachTaskImplementations(root: string, tasks: TaskRecord[]): void {
  for (const task of tasks) delete task.implementation;
  const plans = new Map(
    tasks.filter((task) => task.metadata.status === "Approved").map((task) => [task.reference, task.planDigest]),
  );
  if (!plans.size) return;
  const path = taskImplementationPath(root);
  if (!path) return;
  const entries = store(path)
    .read()
    .entries.filter((entry) => plans.get(entry.reference) === entry.planDigest);
  if (!entries.length) return;
  const head = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", "HEAD"], { encoding: "utf8" });
  if (head.status !== 0) return;
  const baselines = implementationBaselines(root, oid(head.stdout.trim()), new Set(entries.map((entry) => entry.tree)));
  const applicable = new Map<string, ApplicableTaskImplementation>();
  for (const entry of entries.reverse()) {
    const baseline = baselines.get(entry.tree);
    if (baseline && !applicable.has(entry.reference)) applicable.set(entry.reference, { ...entry, baseline });
  }
  for (const task of tasks) {
    if (task.metadata.status !== "Approved") continue;
    const implementation = applicable.get(task.reference);
    if (implementation) task.implementation = implementation;
  }
}
