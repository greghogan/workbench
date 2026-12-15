import { createHash } from "node:crypto";
import { extname, join, posix, relative, resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { readGitObjects, readGitPaths, readGitTree, type GitEntry } from "../git/git-snapshot.js";
import { gitAncestor, gitRevision } from "../git/refs.js";
import { recordProjectsFromData } from "../projects/project-configuration.js";
import { projectPaths } from "../projects/project-paths.js";
import { logicalRecordEntries } from "../records/archive-store.js";
import { baselineTaskDocument, recordDocument } from "../records/record-document.js";
import { renameScopeReferences, scopeTextExtensions, scopeTextLimit } from "../records/scope-references.js";
import { normalizedNumber, relativeRecordPath } from "../records/record-identity.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { retainedBytes } from "../runtime/retained-bytes.js";
import { WeightedCache } from "../storage/weighted-cache.js";
import { taskPlanSnapshotLimit, type TaskPlanApproval } from "./task-approval-store.js";
import type { TaskDecision } from "./task-decisions.js";
import { taskVerification, taskVerificationApplies, taskVerificationObservation } from "./task-implementations.js";
import type { TaskRecord } from "./task-model.js";
import type { TaskQueueEntry } from "./task-queue-state.js";
import { taskPlanApprovalDigest } from "./task-plan.js";

export const taskDigest = (contents: string): string => createHash("sha256").update(contents).digest("hex");

export function taskOutcomeDigest(contents: string, files: TaskPlanApproval["files"]): string {
  const sorted = [...files].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return taskDigest(sorted.length ? JSON.stringify([contents, sorted]) : contents);
}

function snapshotSupportingFiles(root: string, prefix: string, files: [string, GitEntry][]): TaskPlanApproval["files"] {
  const limit = taskPlanSnapshotLimit / 2;
  if (files.length > 1000) throw new InvalidInput("Task has too many supporting files");
  const objects = readGitObjects(
    root,
    files.map(([, entry]) => entry.oid),
    limit,
    { retainedBytes: limit },
  );
  let remaining = limit;
  return files.map(([name, entry]) => {
    const bytes = objects.get(entry.oid);
    if (!bytes || !["100644", "100755"].includes(entry.mode))
      throw new InvalidInput(`Invalid task supporting file: ${name}`);
    remaining -= bytes.length;
    if (remaining < 0) throw new InvalidInput("Task supporting files exceed the snapshot limit");
    return { name: name.slice(prefix.length), contents: bytes.toString("base64"), executable: entry.mode === "100755" };
  });
}

export interface SnapshotTask {
  path: string;
  contents: string;
  status: string;
  digest: string;
  workDigest: string;
  attachments: ReadonlyMap<string, GitEntry>;
  renamedWorkDigest: (scopes: ReadonlyMap<string, string>, next: SnapshotTask) => string;
  mode: string;
  files: () => TaskPlanApproval["files"];
  planScope: () => string;
  outcome: () => string;
}

/** Scope renames preserve the canonical record path in each logical tree, including archived records. */
export function tasksByLogicalPath<T extends { path: string }>(tasks: ReadonlyMap<string, T>) {
  return new Map([...tasks].map(([reference, task]) => [task.path, { reference, task }]));
}

const snapshotScopes = new WeightedCache<ReturnType<typeof recordProjectsFromData>>(2 * 1024 * 1024);

export function treeTasks(root: string, tree: string, reference?: string): Map<string, SnapshotTask> {
  return readTreeTasks(root, tree, reference, false);
}

export function baselineTasks(root: string, tree: string) {
  return readTreeTasks(root, tree, undefined, true);
}

function readTreeTasks(
  root: string,
  tree: string,
  reference: string | undefined,
  baseline: boolean,
): Map<string, SnapshotTask> {
  const source = reference
    ? readGitPaths(root, tree, [projectPaths.projects, projectPaths.state])
    : readGitTree(root, tree);
  const config = source.get(projectPaths.projects);
  if (!config) return new Map();
  const configuration = readGitObjects(root, [config.oid]).get(config.oid);
  if (!configuration) throw new InvalidInput("Missing committed project scopes");
  const text = configuration.toString();
  let projects = snapshotScopes.get(text);
  if (!projects) {
    projects = recordProjectsFromData(parseToml(text), projectPaths.projects);
    snapshotScopes.set(text, projects, text.length * 2 + retainedBytes(projects, 2 * 1024 * 1024));
  }
  const [scope, number] = reference?.split(":TSK-") ?? [];
  const selected = scope ? projects.filter((project) => project.id === scope) : projects;
  const taskPath = (project: (typeof projects)[number], digits: string) =>
    `${project.path === "." ? "" : project.path + "/"}workbench/${relativeRecordPath("TSK", digits)}`;
  const selectedPaths = number ? selected.map((project) => taskPath(project, number)) : undefined;
  const paths = selectedPaths?.flatMap((path) => [path, path.slice(0, -3)]);
  const entries = logicalRecordEntries(
    root,
    paths ? new Map([...source, ...readGitPaths(root, tree, paths, true)]) : source,
    paths,
  );
  const attachments = new Map<string, [string, GitEntry][]>();
  const taskPaths: string[] = [];
  for (const [path, entry] of entries) {
    const [, owner, ending] =
      /^((?:.*?\/)?workbench\/tasks\/(?:[0-9A-Z]{2}\/)*TSK-[0-9A-Z]+)(\.md$|\/)/.exec(path) ?? [];
    if (!owner) continue;
    if (ending === ".md") {
      if (!selectedPaths) taskPaths.push(path);
    } else {
      const record = owner + ".md";
      if (selectedPaths && !selectedPaths.includes(record)) continue;
      const files = attachments.get(record) ?? [];
      files.push([path, entry]);
      attachments.set(record, files);
    }
  }
  const records = selectedPaths?.filter((path) => entries.has(path)) ?? taskPaths;
  // A checkout can also contain demonstration projects and fixture records.
  // Resolve scope and canonical record names before asking Git for their contents.
  const scoped = new Map<string, string>();
  const result = new Map<string, SnapshotTask>();
  const byPath = new Map(selected.map((project) => [project.path, project]));
  for (const path of records) {
    const location = /^(?:(.*)\/)?workbench\/tasks\//.exec(path);
    const project = byPath.get(location?.[1] ?? ".");
    if (!project) continue;
    const digits = /TSK-([0-9A-Z]+)\.md$/.exec(path)?.[1];
    if (!digits || taskPath(project, digits) !== path) continue;
    const id = `${project.id}:TSK-${normalizedNumber(digits)}`;
    if (reference && reference !== id) continue;
    scoped.set(path, id);
  }
  const blobs = readGitObjects(
    root,
    Array.from(scoped.keys(), (path) => entries.get(path)?.oid ?? ""),
  );
  for (const [path, id] of scoped) {
    const contents = blobs.get(entries.get(path)?.oid ?? "")?.toString();
    if (contents === undefined) throw new InvalidInput(`Missing task: ${path}`);
    const parsed = baseline ? baselineTaskDocument(contents, path) : recordDocument("TSK", contents, path),
      prefix = path.slice(0, -3) + "/",
      files = attachments.get(path) ?? [],
      work = (supporting = files) =>
        JSON.stringify([
          Object.fromEntries(Object.entries(parsed.metadata).filter(([key]) => key !== "status")),
          parsed.body,
          supporting.map(([name, entry]) => [name, entry.mode, entry.oid]),
        ]);
    let supporting: TaskPlanApproval["files"] | undefined;
    const supportingFiles = () => {
      supporting ??= snapshotSupportingFiles(root, prefix, files);
      return supporting;
    };
    result.set(id, {
      path,
      contents,
      status: parsed.metadata.status,
      digest: taskDigest(contents),
      workDigest: taskDigest(work()),
      attachments: new Map(files),
      renamedWorkDigest: (scopes, next) => {
        const changed = files.filter(
          ([name, entry]) =>
            next.attachments.has(name) &&
            next.attachments.get(name)?.oid !== entry.oid &&
            scopeTextExtensions.has(extname(name).toLowerCase()),
        );
        const objects = readGitObjects(
          root,
          changed.map(([, entry]) => entry.oid),
          scopeTextLimit,
          { omitOversized: true },
        );
        const supporting = files.map(([name, entry]): [string, GitEntry] => {
          const previous = objects.get(entry.oid);
          if (!previous || !scopeTextExtensions.has(extname(name).toLowerCase())) return [name, entry];
          const text = previous.toString();
          if (!Buffer.from(text).equals(previous) || text.includes("\0")) return [name, entry];
          const renamed = Buffer.from(renameScopeReferences(text, scopes));
          const oid = createHash(entry.oid.length === 40 ? "sha1" : "sha256")
            .update(`blob ${String(renamed.length)}\0`)
            .update(renamed)
            .digest("hex");
          return [name, { ...entry, oid }];
        });
        return taskDigest(renameScopeReferences(work(supporting), scopes));
      },
      mode: entries.get(path)?.mode ?? "",
      files: supportingFiles,
      planScope: () => taskPlanApprovalDigest(contents, supportingFiles()),
      outcome: () => taskOutcomeDigest(contents, supportingFiles()),
    });
  }
  return result;
}

/** Share only within one verification pass. A new decision must observe HEAD again. */
function historicalVerification(root: string) {
  let headTree: string | undefined;
  let head: string | undefined;
  const ancestors = new Map<string, boolean>();
  const outcomes = new Map<string, string | undefined>();
  const outcome = (revision: string, task: TaskRecord) => {
    const path = relative(root, task.path).replaceAll("\\", "/");
    const key = revision + ":" + task.reference + ":" + path;
    if (!outcomes.has(key)) {
      const direct = treeTasks(root, revision, task.reference).get(task.reference);
      // A registered scope can change IDs. Historical evidence still has to describe the same record and bytes.
      const record = direct?.path === path ? direct : tasksByLogicalPath(treeTasks(root, revision)).get(path)?.task;
      outcomes.set(key, record?.outcome());
    }
    return outcomes.get(key);
  };
  return (task: TaskRecord, baseline: string, tree: string) => {
    head ??= gitRevision(root, "HEAD");
    if (!head) return "history";
    // Signing or amending metadata can replace a commit without changing a single delivered byte.
    if (head !== baseline) {
      headTree ??= gitRevision(root, head + "^{tree}");
      if (headTree !== tree) {
        if (!ancestors.has(baseline)) ancestors.set(baseline, gitAncestor(root, baseline, head));
        if (!ancestors.get(baseline)) return "history";
      }
    }
    const delivered = outcome(tree, task);
    // Later source changes are allowed only when the reviewed outcome survives.
    return !!delivered &&
      delivered === (task.reviewDigest ?? task.digest) &&
      (head === baseline || headTree === tree || outcome(head, task) === delivered)
      ? undefined
      : "record";
  };
}
export function taskVerificationProblem(
  root: string,
  task: TaskRecord,
  proof: NonNullable<TaskQueueEntry["verification"]>,
  verify = taskVerificationApplies.bind(undefined, root),
  history = historicalVerification(root),
): TaskRecord["verificationStale"] {
  const implementation = task.implementation;
  if (implementation?.tree !== proof.tree) return verify(proof) ? undefined : "source";
  try {
    return history(task, implementation.baseline, proof.tree);
  } catch {
    return "unavailable";
  }
}

export function observeTaskVerifications(
  root: string,
  tasks: readonly TaskRecord[],
  entries: readonly TaskQueueEntry[],
  observe?: (path: string) => void,
): void {
  const queue = new Map(entries.map((entry) => [entry.reference, entry]));
  const selected = tasks.flatMap((task) => {
    delete task.verificationStale;
    if (task.metadata.status !== "Approved" && !task.acceptanceNeedsReview) return [];
    const proof = taskVerification(task, queue.get(task.reference));
    if (!proof) return [];
    return [{ task, proof }];
  });
  if (observe) {
    const paths = new Set(selected.flatMap(({ proof }) => proof.paths));
    const directories = new Set<string>();
    for (const path of paths) {
      observe(join(root, path));
      for (let parent = posix.dirname(path); !directories.has(parent); parent = posix.dirname(parent)) {
        directories.add(parent);
        observe(join(root, parent, ".gitattributes"));
        if (parent === ".") break;
      }
    }
  }
  const verify = taskVerificationObservation(
    root,
    selected.flatMap(({ task, proof }) => (task.implementation?.tree !== proof.tree ? [proof] : [])),
  );
  const history = historicalVerification(root);
  for (const { task, proof } of selected) {
    const problem = taskVerificationProblem(root, task, proof, verify, history);
    if (problem) task.verificationStale = problem;
  }
}

const legacyOutcomes = new WeightedCache<string>(2 * 1024 * 1024);

/** Older receipts identify the accepted material through their immutable Git trees. */
export function acceptedTaskVersion(root: string, decision: TaskDecision): string | undefined {
  if (decision.status !== "Accepted") return;
  if (decision.outcome) return decision.outcome;
  if (!decision.tree) return;
  const reference = decision.recordedReference ?? decision.reference;
  const key = JSON.stringify([resolve(root), decision.tree, reference, decision.digest]);
  const cached = legacyOutcomes.get(key);
  if (cached) return cached;
  if (!gitRevision(root, `${decision.tree}^{tree}`)) return;
  const recorded = treeTasks(root, decision.tree, reference).get(reference);
  if (recorded?.status !== "Accepted" || recorded.digest !== decision.digest) return;
  const outcome = recorded.outcome();
  legacyOutcomes.set(key, outcome, key.length * 2 + 256);
  return outcome;
}
