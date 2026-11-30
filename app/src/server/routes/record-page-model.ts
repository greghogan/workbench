import { comparisonChanged, hasReviewBaseline } from "../review/comparison-result.js";
import type { RecordLookup } from "../../core/records/record-lookup.js";
import type { BrowserRecord } from "../../core/records/record-service.js";
import { terminalTask } from "../../core/records/record-document.js";
import { WebError } from "../http/errors.js";
import { recordURL } from "./locations.js";
import { differenceLayout, DifferenceLayout, type ComparisonBaseline, type DocumentView } from "./navigation-state.js";
import type { ViewContext } from "../workspace/view-context.js";

export function referencedRecords(contents: string, records: RecordLookup): BrowserRecord[] {
  return [...new Set(contents.match(/[a-z][a-z0-9_-]*:(?:ADR|TSK|EXP|ENV|CIT|REL)-[0-9A-Z]+/gi) ?? [])].flatMap(
    (id) => records.record(id) ?? [],
  );
}

type RecordView = DocumentView;
function removedDecisionModel(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Record>,
  layout: DifferenceLayout,
) {
  const decision =
    context.comparison?.state === "compared"
      ? context.comparison.decisions.find((item) => item.id === parameters.id && item.status === "removed")
      : undefined;
  if (decision?.status !== "removed") throw new WebError(404, "record not found");
  const requested = parameters.view ?? "read";
  const view = (["read", "changes"] as const).find((view) => view === requested);
  if (!view) throw new WebError(400, "removed decisions are read only");
  const requestedBaseline = parameters.baseline ?? "upstream";
  const baseline = (["reviewed", "upstream"] as const).find((value) => value === requestedBaseline);
  if (!baseline) throw new WebError(400, "unknown comparison baseline");
  return {
    kind: "removed" as const,
    decision,
    view,
    baseline,
    split: layout === DifferenceLayout.Split,
    path: "workbench/collections/" + context.selection + "/" + decision.path,
    base: recordURL(decision.id, { collection: context.selection }),
  };
}
export type RemovedDecisionModel = ReturnType<typeof removedDecisionModel>;

/** Validate capability and comparison choices before composing any record markup. */
export function recordPageModel(context: ViewContext, parameters: RouteQuery<typeof Route.Record>) {
  const layout = differenceLayout(parameters);
  const record = context.index.references.exact(parameters.id ?? "");
  if (!record) return removedDecisionModel(context, parameters, layout);
  const document = context.document(record.id);
  const compared =
    context.comparison?.state === "compared"
      ? context.comparison.decisions.find((item) => item.id === record.id)
      : undefined;
  const reviewed =
    document.reviewed.state === "unavailable" ||
    (hasReviewBaseline(document.baseline) && comparisonChanged(document.reviewed)) ||
    !!document.modeChange;
  const upstream = record.collection && (context.comparison?.state !== "compared" || compared?.status !== "unchanged");
  const task = record.type === "TSK" ? context.index.taskGraph.byReference.get(record.id) : undefined;
  const taskComparison =
    !!task &&
    !record.local &&
    document.reviewed.state === "available" &&
    (reviewed || !!document.taskFiles?.length) &&
    (!terminalTask.has(task.metadata.status) || task.acceptanceNeedsReview);
  const views: { value: RecordView; label: string }[] = taskComparison
    ? [{ value: "changes", label: "Diff" }]
    : [{ value: "read", label: "Read" }];
  const reviewableRecord = !record.local && (record.type === "ADR" || record.type === "EXP");
  if (reviewableRecord && (reviewed || upstream)) views.push({ value: "changes", label: "Changes" });
  if (record.editable) views.push({ value: "edit", label: "Edit" });
  const requested = parameters.view ?? (taskComparison ? "changes" : "read");
  if (requested === "edit" && !record.editable) throw new WebError(400, "this record is read only");
  if (requested === "changes" && !(reviewableRecord || (task && !record.local)))
    throw new WebError(400, "source differences are available for ADRs and project tasks and experiments");
  const view = requested === "changes" ? "changes" : views.find((choice) => choice.value === requested)?.value;
  if (!view) throw new WebError(400, "unknown record view");
  const state = recordViewState(record, view, parameters, upstream);
  return {
    kind: "record" as const,
    record,
    document,
    views,
    state,
    compared,
    reviewed:
      comparisonChanged(document.reviewed) || document.taskFiles?.length
        ? document.reviewed
        : { state: "available" as const, difference: null },
    upstream: compared ? { before: compared.before ?? "", after: compared.after ?? "" } : undefined,
    related: referencedRecords(document.contents, context.index.references),
    split: layout === DifferenceLayout.Split,
  };
}
type RecordViewState =
  | { view: Exclude<RecordView, "changes"> }
  | {
      view: "changes";
      baseline: ComparisonBaseline;
      baselines: { value: ComparisonBaseline; label: string }[];
    };
function recordViewState(
  record: BrowserRecord,
  view: RecordView,
  parameters: RouteQuery<typeof Route.Record>,
  upstream: boolean,
): RecordViewState {
  if (view !== "changes") return { view };
  const baselines: { value: ComparisonBaseline; label: string }[] = [
    { value: "reviewed", label: "Compare with reviewed record" },
  ];
  if (record.collection) baselines.push({ value: "upstream", label: "Compare with pinned upstream" });
  const requested = parameters.baseline ?? (upstream ? "upstream" : "reviewed");
  const baseline = baselines.find((choice) => choice.value === requested)?.value;
  if (!baseline) throw new WebError(400, "unknown comparison baseline");
  return { view, baseline, baselines };
}

import type { Route, RouteQuery } from "./routes.js";
