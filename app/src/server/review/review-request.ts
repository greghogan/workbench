import { classifyRecordPath, recordOwnerPath } from "../../core/records/staged-records.js";
import { WebError } from "../http/errors.js";
import { DifferenceLayout, type ReviewView } from "../routes/navigation-state.js";
import { decodeRouteQuery, Route } from "../routes/routes.js";
import type { WorkspaceIndex } from "../workspace/workspace-service.js";

export function reviewLayout(form: URLSearchParams): DifferenceLayout {
  const layout = form.get("review_layout") ?? DifferenceLayout.Inline;
  if (layout !== DifferenceLayout.Inline && layout !== DifferenceLayout.Split)
    throw new WebError(400, "Unknown comparison layout");
  return layout;
}

// A working comparison can refer to a commit without confirming that commit.
export type Confirmation = { layout: DifferenceLayout } & (
  { commit: string; task?: string; fromCommit?: never } | { commit?: never; task?: never; fromCommit?: string }
);

function selectedRevision(form: URLSearchParams, field: string) {
  const values = form.getAll(field);
  if (!values.length) return;
  const [revision] = values;
  if (values.length !== 1 || !revision || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision))
    throw new WebError(400, "Select one full review commit");
  return revision;
}
export function reviewFields({ layout, task, commit, fromCommit }: Confirmation) {
  return {
    review_layout: layout,
    ...(task ? { review_task: task } : {}),
    ...(commit ? { review_commit: commit } : {}),
    ...(fromCommit ? { review_from_commit: fromCommit } : {}),
  };
}

export function reviewConfirmation(form: URLSearchParams): Confirmation {
  const task = form.get("review_task");
  const commit = selectedRevision(form, "review_commit");
  const fromCommit = selectedRevision(form, "review_from_commit");
  const layout = reviewLayout(form);
  if ((task && !commit) || (commit && fromCommit) || form.getAll("review_task").length > 1)
    throw new WebError(400, "Choose one version to confirm");
  return commit ? { layout, commit, ...(task ? { task } : {}) } : { layout, ...(fromCommit ? { fromCommit } : {}) };
}

export function reviewSource(form: URLSearchParams) {
  const collection = form.get("record_source");
  const scope = form.get("record_scope");
  return {
    ...(collection ? { collection } : {}),
    ...(scope ? { scope } : {}),
    ...(form.get("record_all") === "1" ? { all: "1" as const } : {}),
  };
}

export interface ReviewTarget {
  path: string;
  layout: DifferenceLayout;
  view?: ReviewView;
  fromCommit?: string;
  task?: { reference: string; expected: string };
  workflow?: "1";
  recordView?: "read" | "changes";
}

/** Resolve the owned record once before any preparation side effects. */
export function decodeReviewTarget(form: URLSearchParams, index: WorkspaceIndex): ReviewTarget {
  const path = form.get("path");
  if (!path) throw new WebError(400, "select a record to review");
  const { layout, commit, fromCommit } = reviewConfirmation(form);
  if (commit) throw new WebError(400, "Only working files can be prepared");
  const record = index.recordAt(path);
  if (record?.type === "TSK" && !record.collection && !record.local && !record.archive) {
    const expected = form.get("expected") ?? "";
    if (!/^[a-f0-9]{64}$/.test(expected)) throw new WebError(400, "Supply the inspected plan version");
    const query = decodeRouteQuery(
      Route.Record,
      new URLSearchParams({
        id: record.id,
        ...(form.get("record_view") ? { view: form.get("record_view") ?? "" } : {}),
        ...(form.get("workflow") ? { workflow: form.get("workflow") ?? "" } : {}),
      }),
    );
    if (query.view && query.view !== "read" && query.view !== "changes")
      throw new WebError(400, "Prepare a plan for review");
    return {
      path,
      layout,
      task: { reference: record.id, expected },
      ...(query.view ? { recordView: query.view } : {}),
      ...(query.workflow ? { workflow: query.workflow } : {}),
    };
  }
  const view = form.get("review_view");
  const query = decodeRouteQuery(
    Route.Review,
    new URLSearchParams({
      path,
      ...(view ? { view } : {}),
    }),
  );
  const scopes = index.snapshot.projects.map((project) => project.path);
  const classification = classifyRecordPath(path, scopes, index.sources);
  const deleted = index.reviews.byPath.get(path)?.after.startsWith("000000:") === true;
  if (recordOwnerPath(path, scopes, index.sources) !== path || (!classification.protected && !deleted))
    throw new WebError(400, "select a protected record, not a supporting file or implementation path");
  if (!index.recordAt(path) && !deleted)
    throw new WebError(404, "protected record not found; refresh the review queue");
  if (fromCommit && record?.type !== "ADR") throw new WebError(400, "Select a working decision");
  return { path, layout, ...(fromCommit ? { fromCommit } : {}), ...(query.view ? { view: query.view } : {}) };
}
