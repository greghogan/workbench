import type { WorkspaceView } from "../workspace/workspace-service.js";
import { recordURL, routeURL } from "../routes/locations.js";
import { DifferenceLayout, type ReviewView } from "../routes/navigation-state.js";
import { Route } from "../routes/routes.js";
import { sourceURL } from "../routes/sources.js";
import { reviewScopes, type ReviewRow } from "./review-layout.js";
import type { Confirmation } from "./review-request.js";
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

export function commitLocation(context: WorkspaceView, file: TaskReviewFile, layout?: DifferenceLayout, task?: string) {
  return task
    ? taskReviewLocation(context, task, file, layout)
    : sourceURL(context, routeURL(Route.History, { ...file, ...(layout ? { layout } : {}) }));
}

interface ReviewStep {
  id: string;
  title: string;
  task?: string;
  href: (layout?: DifferenceLayout) => string;
}

function* rowSteps(context: WorkspaceView, row: ReviewRow): Generator<ReviewStep> {
  if (row.kind === "task")
    yield {
      id: row.id,
      task: row.id,
      title: row.record.title,
      href: (layout) => workflowRecordURL(context, row.id, layout),
    };
  else if (row.kind === "working") {
    const task = context.workingReviewOwner(row.group)?.reference;
    for (const change of row.group.changes) {
      if (!context.index.reviews.needsReview(change)) continue;
      yield {
        id: `working:${change.path}`,
        title:
          change.path === row.group.path ? (row.group.record?.title ?? basename(change.path)) : basename(change.path),
        ...(task ? { task } : {}),
        href: (layout) => reviewLocation(context, change, layout),
      };
    }
  } else {
    const primary = row.group.path;
    // Show the record before its attachments, even when Git sorts a supporting path first.
    const paths = row.group.paths;
    for (const path of paths[0] !== primary && paths.includes(primary)
      ? [primary, ...paths.filter((file) => file !== primary)]
      : paths)
      yield {
        id: `${row.commit}:${path}`,
        ...(row.task ? { task: row.task } : {}),
        title: row.group.record?.title ?? basename(path),
        href: (layout) =>
          row.workingCopy && path === row.group.path
            ? reviewLocation(context, { path, fromCommit: row.commit }, layout)
            : commitLocation(
                context,
                { commit: row.commit, path },
                layout === DifferenceLayout.Inline ? undefined : layout,
                row.task,
              ),
      };
    // One ADR may have several pending deliveries. List its working attachments
    // just once, following the default comparison.
    if (row.workingCopy && context.workingDecision(primary)?.commit === row.commit) {
      for (const change of context.index.reviews.byOwner.get(primary)?.changes ?? []) {
        if (change.path === primary || !context.index.reviews.needsReview(change)) continue;
        yield {
          id: "working:" + change.path,
          ...(row.task ? { task: row.task } : {}),
          title: basename(change.path),
          href: (layout) => reviewLocation(context, change, layout),
        };
      }
    }
  }
}

export function reviewRowLocation(context: WorkspaceView, row: ReviewRow): string {
  // A supporting-file edit still opens its owner for context. Only pending files count as steps.
  if (row.kind === "working") return reviewLocation(context, { path: row.group.path });
  const first = rowSteps(context, row).next();
  return first.done ? sourceURL(context, Route.Reviews) : first.value.href();
}

export function approvalURL(
  context: WorkspaceView,
  row: WorkspaceView["pendingApprovals"][number],
  layout?: DifferenceLayout,
) {
  switch (row.kind) {
    case "plan":
      return workflowRecordURL(context, row.id, layout);
    case "experiment":
      return sourceURL(context, routeURL(Route.Plan, { id: row.id }));
    case "compatibility":
      return reviewLocation(context, { compatibility: true });
  }
}

// A view owns one immutable queue. Only neighbors that are actually shown need URLs.
interface ReviewQueue {
  steps: ReviewStep[];
  positions: Map<string, number>;
  firstByTask: Map<string, ReviewStep>;
}
const navigation = new WeakMap<WorkspaceView, ReviewQueue>();
function reviewSteps(context: WorkspaceView) {
  const cached = navigation.get(context);
  if (cached) return cached;
  const steps: ReviewStep[] = context.pendingApprovals.map((row) => ({
    id: row.id,
    title: row.title,
    href: (layout) => approvalURL(context, row, layout),
  }));
  for (const scope of reviewScopes(context))
    for (const { rows } of scope.panels)
      for (const row of rows) for (const step of rowSteps(context, row)) steps.push(step);
  const positions = new Map<string, number>(),
    firstByTask = new Map<string, ReviewStep>();
  for (const [index, step] of steps.entries()) {
    if (!positions.has(step.id)) positions.set(step.id, index);
    if (step.task && !firstByTask.has(step.task)) firstByTask.set(step.task, step);
  }
  const result = { steps, positions, firstByTask };
  navigation.set(context, result);
  return result;
}

export function pendingReviewNeighbors(context: WorkspaceView, id: string, layout?: DifferenceLayout) {
  const { steps, positions } = reviewSteps(context);
  const position = positions.get(id) ?? -1;
  const owner = id.startsWith("working:") ? id.slice("working:".length) : undefined;
  const group = owner ? context.index.reviews.byOwner.get(owner) : undefined;
  const first =
    position === -1 && group?.pending
      ? group.changes.reduce((first, change) => {
          const index = positions.get("working:" + change.path);
          return index === undefined ? first : first === -1 ? index : Math.min(first, index);
        }, -1)
      : -1;
  const step = (index: number) => {
    const neighbor = steps[index];
    return neighbor && { href: neighbor.href(layout), title: neighbor.title };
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
  review: ({ path: string } & Confirmation) | { reference: string; layout: DifferenceLayout },
): string {
  // A paired working ADR occupies the retained commit's queue slot. The return
  // address is only for navigation; the receipt still covers the displayed bytes.
  const id =
    "reference" in review ? review.reference : `${review.commit ?? review.fromCommit ?? "working"}:${review.path}`;
  const previous = reviewSteps(before),
    current = reviewSteps(after);
  const index = previous.positions.get(id) ?? -1;
  // File confirmations stay within their delivery. Accepting the outcome closes that group.
  const task = "reference" in review ? undefined : (review.task ?? previous.steps[index]?.task);
  const surviving = (key: string) => {
    const position = current.positions.get(key);
    const step = position === undefined ? undefined : current.steps[position];
    return step && (!task || step.task === task) ? step : undefined;
  };
  // A fresh visit opens the comparison. After confirmation take the reader
  // straight to the remaining decision, unless a newer working edit arrived.
  let next = surviving(id);
  if (next && "fromCommit" in review && review.fromCommit && after.index.reviewChange(review.path)?.approved)
    return commitLocation(after, { commit: review.fromCommit, path: review.path }, review.layout, next.task);
  for (let position = index + 1; !next && position < previous.steps.length; position++) {
    const prior = previous.steps[position];
    if (prior) next = surviving(prior.id);
  }
  next ??= task ? current.firstByTask.get(task) : current.steps[0];
  return next?.href(review.layout) ?? sourceURL(after, Route.Reviews);
}

export function reviewLocation(
  context: WorkspaceView,
  item: { path: string; fromCommit?: string | undefined } | { compatibility: true },
  layout: DifferenceLayout = DifferenceLayout.Inline,
  view?: ReviewView,
): string {
  if ("compatibility" in item) return sourceURL(context, routeURL(Route.Review, { compatibility: "1" }));
  const owner = context.index.reviewOwnerPath(item.path);
  const group = context.index.reviews.byOwner.get(owner);
  const fromCommit = item.fromCommit ?? context.workingDecision(item.path)?.commit;
  if (!group?.pending && !fromCommit) {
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
      ...(fromCommit ? { fromCommit } : {}),
      ...(item.path === owner && group?.id ? { id: group.id } : { path: item.path }),
      layout,
      ...(view ? { view } : {}),
    }),
  );
}
