import type { BrowserRecord } from "../../core/records/record-service.js";
import type { ReviewGroup, WorkspaceView } from "../workspace/workspace-service.js";
import { reviewCollection } from "./review-queue.js";

type CommitUnit = WorkspaceView["standaloneCommitReviews"][number];
type CommitGroup = CommitUnit["groups"][number];
export type ReviewRow =
  | { kind: "task"; id: string; record: BrowserRecord }
  | { kind: "working"; id: string; group: ReviewGroup }
  | { kind: "commit"; id: string; group: CommitGroup; commit: string; task?: string; workingCopy?: boolean };

interface ReviewPanel {
  id: string;
  task?: BrowserRecord;
  commit?: Pick<CommitUnit, "revision" | "subject" | "taskPaths">;
  rows: ReviewRow[];
}

export interface ReviewScope {
  key: string;
  title: string;
  panels: ReviewPanel[];
}

function commitRow(commit: string, group: CommitGroup, task?: string): Extract<ReviewRow, { kind: "commit" }> {
  return { kind: "commit", id: `${commit}:${group.path}`, group, commit, ...(task ? { task } : {}) };
}
const scopedReviews = new WeakMap<WorkspaceView, ReviewScope[]>();

/** Shared by the Reviews listing and the arrows on its documents. */
export function reviewScopes(context: WorkspaceView): ReviewScope[] {
  const cached = scopedReviews.get(context);
  if (cached) return cached;
  const { hierarchy } = context.index;
  const scopes = new Map<string, ReviewScope>();
  for (const project of hierarchy.ordered()) {
    const key = `project:${project.id}`;
    scopes.set(key, { key, title: hierarchy.breadcrumb(project), panels: [] });
  }
  const collections = new Map<string, ReviewScope>();
  const collectionScope = (collection: string) => {
    const key = `collection:${collection}`;
    const scope = collections.get(key) ?? { key, title: `Collection: ${collection}`, panels: [] };
    collections.set(key, scope);
    return scope;
  };
  const paired = (path: string, commit?: string) => !!context.workingDecision(path, commit);
  for (const task of context.workflowOutcomes)
    scopes.get(`project:${task.scope}`)?.panels.push({
      id: `task:${task.id}`,
      task,
      rows: [
        ...context.taskDocumentReviews(task.id).flatMap(({ revision, groups }) =>
          groups.map((group) => ({
            ...commitRow(revision, group, task.id),
            workingCopy: paired(group.path, revision),
          })),
        ),
        ...context
          .workingTaskReviews(task.id)
          .filter((group) => !paired(group.path))
          .map((group) => ({
            kind: "working" as const,
            id: `working:${group.path}`,
            group,
          })),
        { kind: "task", id: task.id, record: task },
      ],
    });
  const rootKey = `project:${context.projects[0]?.id ?? ""}`;
  for (const unit of context.standaloneCommitReviews) {
    const byScope = new Map<ReviewScope, ReviewRow[]>();
    for (const group of unit.groups) {
      const collection = reviewCollection(group.path);
      const project = collection ? undefined : context.index.projectForPath(group.path);
      const scope = collection ? collectionScope(collection) : scopes.get(project ? `project:${project.id}` : rootKey);
      if (!scope) continue;
      const rows = byScope.get(scope) ?? [];
      rows.push({
        ...commitRow(unit.revision, group),
        workingCopy: paired(group.path, unit.revision),
      });
      byScope.set(scope, rows);
    }
    for (const [scope, rows] of byScope) scope.panels.push({ id: `commit:${unit.revision}`, commit: unit, rows });
  }
  for (const section of context.reviewSections) {
    const collection = section.groups[0]?.collection;
    const scope = collection ? collectionScope(collection) : scopes.get(section.key);
    const groups = section.groups.filter((group) => !paired(group.path));
    if (!groups.length) continue;
    scope?.panels.push({
      id: `working:${section.key}`,
      rows: groups.map((group) => ({ kind: "working", id: `working:${group.path}`, group })),
    });
  }
  const result = [...scopes.values(), ...[...collections.values()].sort((a, b) => a.title.localeCompare(b.title))];
  scopedReviews.set(context, result);
  return result;
}
