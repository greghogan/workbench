import { relative } from "node:path";
import { gitBytes } from "../../core/git/git-snapshot.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import type { TaskRecord } from "../../core/tasks/task-model.js";
import { canonicalRecordKind } from "../../core/records/record-identity.js";
import { pendingCommitReviews } from "../../core/review/review-units.js";
import { redact } from "../../core/diagnostics/diagnostics.mjs";
import type { ReviewChange } from "../../core/review/review-service.js";

/** A backlog plan has a reading view but contributes no pending decision. */
export function taskReviewDecision(state: TaskLifecycle | undefined) {
  if (state === TaskLifecycle.Planned) return "plan" as const;
  if (state === TaskLifecycle.AwaitingApproval) return "approval" as const;
  if (state === TaskLifecycle.AwaitingAcceptance) return "outcome" as const;
  return undefined;
}

export function checkoutReviewUnits(root: string, head: string) {
  const problems: { revision: string; message: string }[] = [];
  const unavailable = (revision: string, error: unknown) => {
    problems.push({ revision, message: redact(error instanceof Error ? error.message : String(error)).slice(0, 2048) });
  };
  const commits = pendingCommitReviews(root, head, unavailable).flatMap((unit) => {
    try {
      return [
        {
          revision: unit.revision,
          subject: unit.message.split("\n")[0] ?? "",
          changes: unit.changes,
          taskPaths: reviewTaskPaths(root, unit),
        },
      ];
    } catch (error) {
      unavailable(unit.revision, error);
      return [];
    }
  });
  return { commits, problems };
}

type ReviewFile = ReviewChange & { approved: boolean };

/** Retained units arrive oldest first. Only the newest delivery of the working
 * baseline leaves the human queue. Never transfer a receipt into committed history. */
export function pendingDeliveries(
  history: ReturnType<typeof checkoutReviewUnits>,
  working: readonly ReviewFile[],
  status?: (changes: readonly ReviewChange[]) => { changes: readonly ReviewFile[] },
) {
  const bases = new Map<string, string>();
  for (const file of working) {
    if (!file.approved || file.merge || file.after.startsWith("000000:")) continue;
    if (isDecision(file.path)) bases.set(file.path, file.before);
  }
  // Walk newest first so even A → B → A consumes a baseline exactly once.
  // Approval stays with its own path and delivery, including when the same object recurs.
  const deliveries = [];
  for (let index = history.commits.length - 1; index >= 0; index--) {
    const unit = history.commits[index];
    if (!unit) continue;
    const files = status ? status(unit.changes).changes : unit.changes;
    const paths: string[] = [];
    const documents = new Map<string, string>();
    for (const file of files) {
      const basis = bases.get(file.path);
      if (basis !== undefined) {
        bases.delete(file.path);
        if (!file.merge && basis === file.after) continue;
      }
      if (file.approved) continue;
      paths.push(file.path);
      if (isDecision(file.path) && !file.after.startsWith("000000:")) documents.set(file.path, file.after);
    }
    deliveries.push({
      revision: unit.revision,
      subject: unit.subject,
      taskPaths: unit.taskPaths,
      paths,
      files: paths.length,
      documents,
    });
  }
  return deliveries.reverse();
}

export function isDecision(path: string) {
  if (!path.endsWith(".md") || !path.includes("/ADR-")) return false;
  const start = path.lastIndexOf("/decisions/");
  return start >= 0 && canonicalRecordKind(path.slice(start + 1)) === "ADR";
}

export function reviewTaskPaths(
  root: string,
  {
    revision,
    parents,
    changedPaths,
  }: { revision: string; parents: readonly string[]; changedPaths: readonly string[] },
): string[] {
  const taskPaths = (paths: readonly string[]) =>
    new Set(
      paths.flatMap((path) => {
        const task = /^((?:.*\/)?workbench\/tasks\/(?:[0-9A-Z]{2}\/)*TSK-[0-9A-Z]+)(?:\.md$|\/)/.exec(path)?.[1];
        return task ? [task + ".md"] : [];
      }),
    );
  if (parents.length < 2) return [...taskPaths(changedPaths)];
  const paths = (parent?: string) =>
    taskPaths(
      gitBytes(root, [
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        "-z",
        "--no-renames",
        ...(parent ? [parent, revision] : ["--root", revision]),
        "--",
        ":(glob)**/workbench/tasks/**",
      ])
        .toString()
        .split("\0"),
    );
  const [first, ...rest] = parents;
  const candidates = paths(first);
  for (const parent of rest) {
    const common = paths(parent);
    for (const candidate of candidates) if (!common.has(candidate)) candidates.delete(candidate);
  }
  return [...candidates];
}

export function reviewTasksByPath(root: string, tasks: readonly TaskRecord[]): Map<string, TaskRecord> {
  return new Map(
    tasks
      .filter((task) => !task.archived && !task.planning)
      .map((task) => [relative(root, task.path).replaceAll("\\", "/"), task]),
  );
}

/** A commit carrying several task records has no single owner for its protected files. */
export function reviewTaskOwner(
  paths: readonly string[],
  tasks: ReadonlyMap<string, TaskRecord>,
): TaskRecord | undefined {
  if (paths.length !== 1) return;
  const task = tasks.get(paths[0] ?? "");
  return task?.metadata.status === "Canceled" ? undefined : task;
}

/** Only a pending outcome takes over the delivery's individual queue entries. */
export function groupedDelivery(
  owner: Pick<TaskRecord, "reference"> | undefined,
  outcomes: ReadonlySet<string>,
): boolean {
  return !!owner && outcomes.has(owner.reference);
}

// The selector counts the same standalone deliveries and paired working records
// as the workspace. Keep this projection independent of document rendering.
export function deliveryQueue<T extends { revision: string; documents: ReadonlyMap<string, string> }>(
  units: readonly T[],
  owners: ReadonlyMap<string, Pick<TaskRecord, "reference">>,
  outcomes: ReadonlySet<string>,
  working: ReadonlySet<string>,
) {
  const pairs = new Map<string, { commit: string; after: string; task?: string }[]>();
  const standalone: T[] = [];
  const add = (unit: T, task: string | undefined) => {
    if (!task) return;
    for (const [path, after] of unit.documents) {
      if (!working.has(path)) continue;
      const versions = pairs.get(path) ?? [];
      versions.push({ commit: unit.revision, after, ...(outcomes.has(task) ? { task } : {}) });
      pairs.set(path, versions);
    }
  };
  // Preserve the outcome panel order and the original ordering within a task.
  const byTask = new Map<string, T[]>();
  for (const unit of units) {
    const owner = owners.get(unit.revision);
    if (owner && groupedDelivery(owner, outcomes)) {
      const deliveries = byTask.get(owner.reference) ?? [];
      deliveries.push(unit);
      byTask.set(owner.reference, deliveries);
    } else standalone.push(unit);
  }
  for (const ref of outcomes) for (const unit of byTask.get(ref) ?? []) add(unit, ref);
  for (const unit of standalone) add(unit, owners.get(unit.revision)?.reference);
  return { standalone, pairs };
}
