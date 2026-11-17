import type { WorkspaceView } from "../workspace/workspace-service.js";
import { recordURL, routeURL } from "../routes/locations.js";
import { DifferenceLayout, type ReviewView } from "../routes/navigation-state.js";
import { Route } from "../routes/routes.js";
import { sourceURL } from "../routes/sources.js";
import { reviewScopes, type ReviewRow } from "./review-layout.js";
import { basename } from "node:path";

export interface TaskReviewFile {
  commit: string;
  path: string;
}

export function taskReviewFiles(context: WorkspaceView, task: string): TaskReviewFile[] {
  if (!context.workflowOutcomes.some((record) => record.id === task)) return [];
  return context
    .taskDocumentReviews(task)
    .flatMap((unit) => unit.groups.flatMap((group) => group.paths.map((path) => ({ commit: unit.revision, path }))));
}

export function taskReviewLocation(
  context: WorkspaceView,
  task: string,
  file: TaskReviewFile,
  layout?: DifferenceLayout,
): string {
  return sourceURL(context, routeURL(Route.History, { task, ...file, ...(layout ? { layout } : {}) }));
}

export function workflowRecordURL(
  context: Pick<WorkspaceView, "all" | "scope" | "selection">,
  id: string,
  layout?: DifferenceLayout,
): string {
  return sourceURL(
    context,
    id.includes(":plan/") ? recordURL(id) : recordURL(id, { workflow: "1", ...(layout ? { layout } : {}) }),
  );
}

function commitLocation(context: WorkspaceView, file: TaskReviewFile, layout?: DifferenceLayout, task?: string) {
  return task
    ? taskReviewLocation(context, task, file, layout)
    : sourceURL(context, routeURL(Route.History, { ...file, ...(layout ? { layout } : {}) }));
}

export function reviewRowLocation(context: WorkspaceView, row: ReviewRow): string {
  if (row.kind === "task") return workflowRecordURL(context, row.id);
  if (row.kind === "working") return reviewLocation(context, row.group);
  const { group, commit, task } = row;
  const path = group.paths.includes(group.path) ? group.path : (group.paths[0] ?? group.path);
  return commitLocation(context, { commit, path }, undefined, task);
}

function reviewSteps(context: WorkspaceView, layout?: DifferenceLayout) {
  const steps: { id: string; title: string; task?: string; href: () => string }[] = context.workflowApprovals.map(
    (record) => ({
      id: record.id,
      title: record.title,
      href: () => workflowRecordURL(context, record.id, layout),
    }),
  );
  if (context.compatibilityNeedsHumanReview)
    steps.push({
      id: "compatibility",
      title: "Policy compatibility",
      href: () => reviewLocation(context, { compatibility: true }),
    });
  for (const scope of reviewScopes(context))
    for (const { rows } of scope.panels)
      for (const row of rows) {
        if (row.kind === "task")
          steps.push({
            id: row.id,
            task: row.id,
            title: row.record.title,
            href: () => workflowRecordURL(context, row.id, layout),
          });
        else if (row.kind === "working") {
          const task = context.workingReviewOwner(row.group)?.reference;
          for (const change of row.group.changes.filter((change) => context.index.reviews.needsReview(change)))
            steps.push({
              id: `working:${change.path}`,
              title:
                change.path === row.group.path
                  ? (row.group.record?.title ?? basename(change.path))
                  : basename(change.path),
              ...(task ? { task } : {}),
              href: () => reviewLocation(context, change, layout),
            });
        } else
          for (const path of row.group.paths)
            steps.push({
              id: `${row.commit}:${path}`,
              ...(row.task ? { task: row.task } : {}),
              title: row.group.record?.title ?? basename(path),
              href: () => commitLocation(context, { commit: row.commit, path }, layout, row.task),
            });
      }
  return steps;
}

export function pendingReviewNeighbors(context: WorkspaceView, id: string, layout?: DifferenceLayout) {
  const steps = reviewSteps(context, layout);
  const position = steps.findIndex((step) => step.id === id);
  const owner = id.startsWith("working:") ? id.slice("working:".length) : undefined;
  const group = owner ? context.index.reviews.byOwner.get(owner) : undefined;
  const first =
    position === -1 && group?.pending
      ? steps.findIndex((step) => group.changes.some((change) => step.id === `working:${change.path}`))
      : -1;
  const step = (index: number) => {
    const neighbor = steps[index];
    return neighbor && { href: neighbor.href(), title: neighbor.title };
  };
  return {
    label: "review",
    position: position + 1,
    total: steps.length,
    previous: step(position >= 0 ? position - 1 : first - 1),
    next: step(position >= 0 ? position + 1 : first),
  };
}

export function afterReviewAcknowledgment(
  before: WorkspaceView,
  after: WorkspaceView,
  review:
    | { path: string; commit?: string; task?: string; layout: DifferenceLayout }
    | { reference: string; layout: DifferenceLayout },
): string {
  const id = "reference" in review ? review.reference : `${review.commit ?? "working"}:${review.path}`;
  const previous = reviewSteps(before, review.layout);
  const index = previous.findIndex((step) => step.id === id);
  // File confirmations stay within their delivery. Accepting the outcome closes that group.
  const task = "reference" in review ? undefined : (review.task ?? previous[index]?.task);
  const current = reviewSteps(after, review.layout).filter((step) => !task || step.task === task);
  const surviving = new Map(current.map((step) => [step.id, step]));
  const next =
    surviving.get(id) ??
    previous
      .slice(index + 1)
      .map((step) => surviving.get(step.id))
      .find((step) => step !== undefined) ??
    current[0];
  return next?.href() ?? sourceURL(after, Route.Reviews);
}

export function reviewLocation(
  context: WorkspaceView,
  item: { path: string } | { compatibility: true },
  layout: DifferenceLayout = DifferenceLayout.Inline,
  view?: ReviewView,
): string {
  if ("compatibility" in item) return sourceURL(context, routeURL(Route.Review, { compatibility: "1" }));
  const owner = context.index.reviewOwnerPath(item.path);
  const group = context.index.reviews.byOwner.get(owner);
  if (!group?.pending) {
    const unit = context.commitReviewFor(owner),
      prefix = owner.slice(0, -3) + "/",
      path = unit?.paths.find((path) => path === owner || path.startsWith(prefix));
    if (unit && path) {
      const file = { commit: unit.revision, path };
      const task = context.index.reviewTaskOwners.get(unit.revision)?.reference;
      if (task && context.workflowOutcomes.some((record) => record.id === task))
        return taskReviewLocation(context, task, file, layout);
      return sourceURL(context, routeURL(Route.History, { ...file, layout }));
    }
  }
  const task = group && context.workingReviewOwner(group);
  const selected =
    group && !context.includesReview(group)
      ? context.index.select(
          task
            ? { scope: task.reference.split(":")[0] ?? "" }
            : group.collection
              ? { collection: group.collection }
              : { scope: group.scope },
        )
      : context;
  return sourceURL(
    selected,
    routeURL(Route.Review, {
      ...(item.path === owner && group?.id ? { id: group.id } : { path: item.path }),
      layout,
      ...(view ? { view } : {}),
    }),
  );
}
