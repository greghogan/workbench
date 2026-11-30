import type { JSX } from "preact";
import type { BrowserRecord } from "../../core/records/record-service.js";
import type { ViewContext } from "../workspace/view-context.js";
import { experimentIsResult } from "../../core/experiments/experiment-workflow.js";
import { linkButton } from "./render-links.js";
import { pendingReviewNeighbors, reviewLocation } from "../review/review-navigation.js";
import {
  protocolPhase,
  ProtocolState,
  readExperimentProtocol,
  type ExperimentProtocolSummary,
} from "../../core/experiments/experiment-plans.js";
import { taskDigest } from "../../core/tasks/task-model.js";
import { MissingResource } from "../../core/runtime/input-errors.js";
import { routeURL } from "../routes/locations.js";
import { Route, type RouteQuery } from "../routes/routes.js";
import { sourceURL } from "../routes/sources.js";
import { shell } from "./page-frame.js";
import { markdown } from "./markdown-view.js";
import { mutationForm } from "./action-forms.js";
import { badge, confirmationActions, panel } from "./components.js";
import { readingReview } from "./reading-review.js";
import { recordPane } from "./record-pane.js";
import { workflowParent } from "./workflow-navigation.js";

function protocolHeading({ draft, title, reference, scope }: ExperimentProtocolSummary) {
  return draft ? title : reference.slice(scope.length + 1) + ": " + title;
}
export function experimentPlanRow(context: ViewContext, experiment: ExperimentProtocolSummary): JSX.Element {
  const link = sourceURL(context, routeURL(Route.Plan, { id: experiment.reference }));
  return (
    <article class="record-row" data-card="" data-record-id={experiment.reference} tabIndex={-1}>
      {badge("Experiment protocol")}
      <h3>
        <a data-card-link="" href={link}>
          {protocolHeading(experiment)}
        </a>
      </h3>
    </article>
  );
}

export function experimentPlanPage(
  context: ViewContext,
  { id, view }: RouteQuery<typeof Route.Plan>,
  unsaved?: { contents: string; expected: string; error: string },
): string {
  if (!id) throw new MissingResource("Experiment protocol is missing");
  const plan = readExperimentProtocol(context.root, id);
  if (!context.includesWorkflow(plan.scope) || context.selection)
    throw new MissingResource("Experiment protocol is outside the selected project");
  const link = (edit?: "edit" | "delete") =>
    sourceURL(context, routeURL(Route.Plan, { id, ...(edit ? { view: edit } : {}) }));
  const editing = plan.draft && view === "edit";
  const title = protocolHeading(plan);
  const review = protocolPhase(plan) === ProtocolState.AwaitingApproval;
  // Protocol comments cover the proposed comparison. Evidence belongs to the outcome review.
  const reading =
    !editing && view !== "delete" && !plan.approved
      ? readingReview(context, {
          unit: "plan",
          target: plan.reference,
          title: plan.title,
          scope: plan.scope,
          collection: "",
          contents: plan.presented,
          attachments: {},
        })
      : undefined;
  const body = (
    <>
      {plan.draft && view === "delete" ? (
        mutationForm({
          action: Route.PlanDelete,
          context,
          csrf: context.csrf,
          fields: { reference: id, expected: taskDigest(plan.contents) },
          children: () => confirmationActions("Confirm deletion", link()),
        })
      ) : editing ? (
        <>
          {unsaved && <p class="notice">{unsaved.error}</p>}
          {mutationForm({
            action: Route.PlanSave,
            context,
            csrf: context.csrf,
            fields: { reference: id, expected: unsaved?.expected ?? taskDigest(plan.contents) },
            children: ({ area }) => (
              <>
                {area("contents", {
                  id: "experiment-protocol",
                  label: "Experiment protocol",
                  value: unsaved?.contents ?? plan.contents,
                  rows: 20,
                })}
                <p class="actions">
                  <a class="button secondary" href={link()}>
                    Cancel
                  </a>
                  <button type="submit">Save protocol</button>
                </p>
              </>
            ),
          })}
        </>
      ) : (
        <>
          {markdown(
            plan.presented,
            context.records.find((record) => record.id === id),
            context.index.references,
            title,
          )}
          {plan.environmentMissing && <p class="notice">The referenced environment record is unavailable.</p>}
          {!plan.ready && plan.missing.length > 0 && (
            <p class="notice">Complete {plan.missing.join(", ")} before approval.</p>
          )}
          {reading?.whenNotReviewing(
            <div class="actions document-actions">
              {plan.draft && linkButton("Delete draft", link("delete"), true)}
              {!plan.draft && !plan.ready && <p>Update the numbered experiment record to complete its protocol.</p>}
              {plan.draft && (
                <a class="button secondary" href={link("edit")}>
                  Edit protocol
                </a>
              )}
              {review &&
                mutationForm({
                  action: Route.PlanApprove,
                  context,
                  csrf: context.csrf,
                  fields: { reference: id, expected: plan.digest },
                  children: () => (
                    <button type="submit" data-approve="">
                      Approve protocol
                    </button>
                  ),
                })}
            </div>,
          )}
        </>
      )}
    </>
  );
  const content = panel(reading ? reading.wrap(body) : body, { center: reading?.start });
  const parent = workflowParent(context, review ? Route.Reviews : Route.Plans);
  return shell(
    context,
    title,
    review ? "review" : "plans",
    <>
      {review ? recordPane(content, pendingReviewNeighbors(context, id)) : content}
      {reading?.form}
    </>,
    {
      parents: [parent],
      scope: plan.scope,
    },
  );
}

export function measurementControls(context: ViewContext, record: BrowserRecord): JSX.Element | null {
  if (record.local || record.collection || record.archive) return null;
  if (record.type === "ENV")
    return context.hasPendingReview(record.path) ? (
      <p class="actions document-actions">{linkButton("Review environment", reviewLocation(context, record))}</p>
    ) : null;
  if (record.type !== "EXP") return null;
  const protocol = context.experimentProtocols.find((experiment) => experiment.reference === record.id);
  if (protocol) {
    switch (protocolPhase(protocol)) {
      case ProtocolState.Approved:
        return <p>{badge("Protocol approved")}</p>;
      case ProtocolState.AwaitingApproval:
        return (
          <p class="actions document-actions">
            {linkButton("Review protocol", sourceURL(context, routeURL(Route.Plan, { id: record.id })))}
          </p>
        );
      case ProtocolState.Draft:
        return null;
    }
  }
  if (!experimentIsResult(record.status) || !context.hasPendingReview(record.path)) return null;
  return <p class="actions document-actions">{linkButton("Review outcome", reviewLocation(context, record))}</p>;
}
