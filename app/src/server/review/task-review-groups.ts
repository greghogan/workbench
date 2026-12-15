import { relative } from "node:path";
import { gitBytes } from "../../core/git/git-snapshot.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import type { TaskRecord } from "../../core/tasks/task-model.js";
import { normalizedNumber } from "../../core/records/record-identity.js";
import { pendingCommitReviews } from "../../core/review/review-units.js";
import { redact } from "../../core/diagnostics/diagnostics.mjs";
import type { ReviewChange } from "../../core/review/review-service.js";

/** A backlog plan has a reading view but contributes no pending decision. */
export function taskReviewDecision(state: TaskLifecycle | undefined) {
  if (state === TaskLifecycle.Planned) return "plan" as const;
  if (state === TaskLifecycle.AwaitingApproval) return "reapproval" as const;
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

export function pendingCommitPaths(changes: readonly (ReviewChange & { approved: boolean })[]): string[] {
  return changes.filter((change) => !change.approved).map((change) => change.path);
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

/** Attribute a working record only when one outcome explicitly claims it. */
export function workingReviewTaskOwners(tasks: readonly TaskRecord[]): ReadonlyMap<string, TaskRecord> {
  const owners = new Map<string, TaskRecord>();
  const ambiguous = new Set<string>();
  for (const task of tasks)
    for (const record of new Set(
      task.metadata.review_records?.map((id) =>
        id.replace(/-([0-9A-Z]+)$/, (_, number: string) => "-" + normalizedNumber(number)),
      ),
    )) {
      if (ambiguous.has(record)) continue;
      if (owners.has(record)) {
        owners.delete(record);
        ambiguous.add(record);
      } else owners.set(record, task);
    }
  return owners;
}
