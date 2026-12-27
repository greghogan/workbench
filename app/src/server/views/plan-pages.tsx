import { codeDifference } from "./code-difference.js";
import { readingReview, reviewComparison, unchangedReview } from "./reading-review.js";
import { currentDocument, immutableDocument } from "./document-freshness.js";
import { recordPane } from "./record-pane.js";
import { taskWorkflowNavigation, workflowParent } from "./workflow-navigation.js";
import { sourceQuery, sourceURL } from "../routes/sources.js";
import { planDeletion } from "../../core/tasks/planning/plan-disposition.js";
import { historyBlobSizes } from "../../core/git/history.js";
import { previewLimit } from "../../core/records/record-service.js";
import type { ComponentChildren } from "preact";
import { planningPaths, parsePlanReference } from "../../core/tasks/planning/plan-model.js";
import { WebError } from "../http/errors.js";
import { Route, type RouteQuery } from "../routes/routes.js";
import { routeURL } from "../routes/locations.js";
import { DifferenceLayout, differenceLayout } from "../routes/navigation-state.js";
import { shell } from "./page-frame.js";
import { badge, panel, submitButton, confirmationActions } from "./components.js";
import { mutationForm } from "./action-forms.js";
import { linkButton, diffLayout } from "./render-links.js";
import { markdown, type RenderedImages } from "./markdown-view.js";
import { showsImageChange, sourceDiffView } from "./diff-view.js";
import { referencedRecords } from "../routes/record-page-model.js";
import { addedAtTag, recordList, recordStatus } from "./record-content.js";
import { taskDecisionActions } from "./task-decision-actions.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import { reviewPreparationForm } from "./review-page.js";
import { PreparationState } from "../review/review-state.js";
import type { ViewContext } from "../workspace/view-context.js";
import { isSvg } from "../documents/document-image.js";
import type { PlanningRecord } from "../../core/tasks/planning/planning-read-model.js";

const attachmentBlobs = (files: PlanningRecord["files"]) => new Map(files.map(({ name, oid }) => [name, oid]));

function planPageModel(context: ViewContext, parameters: RouteQuery<typeof Route.Plan>) {
  const plan = context.index.snapshot.tasks.plans.find((plan) => plan.reference === parameters.id);
  if (!plan) throw new WebError(404, "Plan not found");
  if (plan.implementation && parameters.view === "edit")
    throw new WebError(409, "Edit the implementation task; this saved plan is read only");
  const location = (values: Omit<RouteQuery<typeof Route.Plan>, "id"> = {}) =>
    sourceURL(context, routeURL(Route.Plan, { id: plan.reference, ...values }));
  const back = location();
  const navigation = taskWorkflowNavigation(context, plan.reference);
  const state = context.taskState(plan.reference);
  const problem =
    plan.problem ??
    (plan.conflict ? undefined : context.index.taskGraph.byReference.get(plan.reference)?.planning?.problem);
  const active = navigation.active ?? "plans";
  const planActions = !plan.approval;
  const cancelLabel = planActions ? "Cancel plan" : "Cancel task";
  const workflow = navigation.phase ? navigation.parents : [workflowParent(context, Route.Plans)];
  const parents = [...workflow, { label: plan.title, href: back }];

  return { plan, location, back, navigation, state, problem, active, planActions, cancelLabel, parents, workflow };
}
function cancelPlanPage(
  context: ViewContext,
  { plan, parents, cancelLabel, active, back }: ReturnType<typeof planPageModel>,
) {
  if (plan.implementation || plan.status === "Canceled" || plan.problem || plan.conflict)
    throw new WebError(409, "This plan cannot be canceled in its current state");
  return shell(
    context,
    cancelLabel,
    active,
    <>
      <p>{plan.title}</p>
      {mutationForm({
        action: Route.PlanCancel,
        context,
        csrf: context.csrf,
        class: "form-grid task-cancel",
        fields: { reference: plan.reference, expected: plan.digest },
        children: (controls) => (
          <>
            {controls.area("reason", {
              id: "plan-cancellation",
              label: "Reason (optional)",
              value: "",
              required: false,
              maxLength: 16384,
            })}
            {confirmationActions("Confirm cancellation", back)}
          </>
        ),
      })}
    </>,
    { parents },
  );
}

function deletePlanPage(context: ViewContext, { plan, parents, active, back }: ReturnType<typeof planPageModel>) {
  const proposal = planDeletion(context.root, parsePlanReference(plan.reference));
  return shell(
    context,
    "Delete plan",
    active,
    <>
      <p>{proposal.title}</p>
      <ul>
        {proposal.files
          .filter((path) => path === planningPaths.document || path.startsWith(planningPaths.files))
          .map((path) => (
            <li key={path}>{path}</li>
          ))}
      </ul>
      {proposal.reviews.length > 0 && (
        <>
          <h2>Review history retained</h2>
          <ul>
            {proposal.reviews.map(({ checkout, drafts, comparisons, submitted }) => (
              <li key={checkout}>
                {checkout} · {drafts.length} {drafts.length === 1 ? "draft" : "drafts"}, {comparisons.length}{" "}
                {comparisons.length === 1 ? "comparison" : "comparisons"}, {submitted.length}{" "}
                {submitted.length === 1 ? "open submission" : "open submissions"}
              </li>
            ))}
          </ul>
        </>
      )}
      {proposal.problems.length ? (
        <ul>
          {proposal.problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : (
        mutationForm({
          action: Route.PlanDelete,
          context,
          csrf: context.csrf,
          class: "task-cancel",
          fields: { reference: plan.reference, expected: proposal.digest },
          children: () => confirmationActions("Confirm deletion", back),
        })
      )}
      {proposal.problems.length > 0 && linkButton("Back", back, true)}
    </>,
    { parents },
  );
}

function remainingPlanFiles(
  root: string,
  plan: PlanningRecord,
  fileBlobs: Map<string, string>,
  approvedBlobs: Map<string, string>,
  renderedImages: RenderedImages,
) {
  const shownChanges = new Map<string, string[]>();
  for (const { name, change } of plan.changedFiles) {
    const before = approvedBlobs.get(name),
      after = fileBlobs.get(name);
    if (showsImageChange(renderedImages, name, change, before, after))
      shownChanges.set(
        name,
        [before, after].filter((oid) => oid !== undefined),
      );
  }
  if (shownChanges.size) {
    try {
      const sizes = historyBlobSizes(root, [...new Set([...shownChanges.values()].flat())]);
      for (const [name, oids] of shownChanges)
        if (oids.some((oid) => (sizes.get(oid) ?? Infinity) > previewLimit)) shownChanges.delete(name);
    } catch {
      // Keep the download links if an inline preview could not be verified.
      shownChanges.clear();
    }
  }
  return plan.changedFiles.filter(({ name }) => !shownChanges.has(name));
}

export function planPage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Plan>,
  draft?: { contents: string; expected: string; error: string },
): string {
  const model = planPageModel(context, parameters);
  if (parameters.view === "cancel") return cancelPlanPage(context, model);
  if (parameters.view === "delete") return deletePlanPage(context, model);
  const { plan, location, back, navigation, state, problem, active, planActions, cancelLabel, workflow } = model;
  const related = referencedRecords(plan.contents, context.index.references);
  const fileBlobs = attachmentBlobs(plan.files);
  const attachments = Object.fromEntries(fileBlobs);
  const reading = readingReview(
    context,
    {
      unit: "plan",
      target: plan.reference,
      ...(plan.instance ? { instance: plan.instance } : {}),
      title: plan.title,
      scope: plan.scope,
      collection: "",
      contents: plan.contents,
      attachments,
      ...(plan.approval ? { previous: plan.approval.contents } : {}),
    },
    { confirmedAt: plan.approval?.at },
  );
  const changed =
    reading.baseline !== undefined ||
    (!!plan.approval && (plan.approval.contents !== plan.contents || plan.changedFiles.length > 0));
  const indexedPath = context.index.references.exact(plan.reference)?.path;
  const needsPreparation =
    indexedPath !== undefined &&
    context.index.snapshot.reviewPreparation.files.get(indexedPath)?.state === PreparationState.Required;
  const view = parameters.view ?? (changed ? "changes" : "read"),
    split = parameters.layout === DifferenceLayout.Split,
    url = (view: "changes" | "edit") =>
      location({
        view,
        ...(view === "changes" ? { layout: split ? DifferenceLayout.Split : DifferenceLayout.Inline } : {}),
      }),
    record = {
      directory: context.root,
      path: `plans/${plan.scope}/${plan.name}/plan.md`,
      title: plan.title,
      type: "TSK" as const,
      scope: plan.scope,
      fileSource: sourceQuery(context),
      planFiles: { reference: plan.reference, files: fileBlobs },
      imageSizes: reading.imageSizes,
    };
  const approvedBlobs = attachmentBlobs(plan.approval?.files ?? []);
  const renderedImages: RenderedImages = new Map();
  const fileLink = (name: string, version?: "approved", image?: string) =>
    sourceURL(
      context,
      routeURL(Route.PlanFile, {
        id: plan.reference,
        path: name,
        ...(version ? { version } : {}),
        ...(image ? { image } : {}),
      }),
    );
  let body: ComponentChildren;
  if (view === "edit")
    body = mutationForm({
      action: Route.PlanSave,
      context,
      csrf: context.csrf,
      class: "form-grid",
      fields: { reference: plan.reference, expected: draft?.expected ?? plan.digest },
      children: (controls) => (
        <>
          <span hidden {...currentDocument(context, "plan", plan.reference)} />
          {draft && (
            <p class="notice error" role="alert">
              {draft.error} Your draft is preserved below.
            </p>
          )}
          {controls.area("contents", { id: "plan-editor", label: "Plan", value: draft?.contents ?? plan.contents })}
          <div class="actions">
            {linkButton("Cancel", back, true)}
            {submitButton("Save draft")}
          </div>
        </>
      ),
    });
  else if (view === "changes") {
    const previous = reading.baseline ?? plan.approval?.contents;
    if (previous === undefined) throw new WebError(400, "This plan has no comparison baseline");
    body =
      reviewComparison(reading, plan.contents, attachments) === "unchanged"
        ? unchangedReview(markdown(plan.contents, record, context.index.references, plan.title))
        : sourceDiffView(
            { before: previous, after: plan.contents, patch: "" },
            {
              record,
              previousRecord: {
                ...record,
                planFiles:
                  reading.baseline !== undefined
                    ? { reference: plan.reference, files: new Map(Object.entries(reading.baselineAttachments ?? {})) }
                    : { reference: plan.reference, files: approvedBlobs, version: "approved" },
              },
              records: context.index.references,
              pageTitle: plan.title,
              renderedImages,
            },
            split,
          );
  } else body = markdown(plan.contents, record, context.index.references, plan.title);
  const fileChanges = remainingPlanFiles(context.root, plan, fileBlobs, approvedBlobs, renderedImages);
  return shell(
    context,
    plan.title,
    active,
    <>
      <p class="record-location">
        <span class="file-path">{plan.name}</span>
        {recordStatus({ id: plan.reference, type: "TSK", status: plan.status }, context)}
        {addedAtTag(plan.addedAt)}
        {plan.draft && badge("Draft")}
      </p>
      {plan.implementation && (
        <p class="notice">
          {plan.implementation.missing ? "Historical transfer to " : "Implementation continues as "}
          {!plan.implementation.missing && context.index.references.exact(plan.implementation.task) ? (
            <a href={routeURL(Route.Record, { id: plan.implementation.task })}>{plan.implementation.task}</a>
          ) : (
            <code>{plan.implementation.task}</code>
          )}{" "}
          in <code>{plan.implementation.checkout}</code>.
          {plan.implementation.missing && " The task is missing from that checkout."}
        </p>
      )}
      {problem && (
        <p class="notice error" role="alert">
          {problem}
        </p>
      )}
      {plan.conflict && (
        <p class="notice error" role="alert">
          The draft and planning branch changed independently. Reconcile both versions before approval.
        </p>
      )}
      {recordPane(
        panel(view === "edit" ? body : reading.wrap(body), {
          center: view !== "edit" && reading.start,
          layout:
            view === "changes" && reviewComparison(reading, plan.contents, attachments) !== "unchanged"
              ? diffLayout(url("changes"), split)
              : null,
          tools: view !== "edit" && !plan.implementation ? linkButton("Edit", url("edit"), true) : null,
        }),
        navigation,
      )}
      {view !== "edit" && reading.form}
      {fileChanges.length > 0 && plan.approval && (
        <ul aria-label="Supporting file changes">
          {fileChanges.map((file) => (
            <li key={file.name}>
              {file.name}: {file.change}{" "}
              {file.change !== "added" && (
                <a
                  href={sourceURL(
                    context,
                    routeURL(Route.PlanFile, { id: plan.reference, path: file.name, version: "approved" }),
                  )}
                >
                  Previous
                </a>
              )}{" "}
              {file.change !== "removed" && (
                <a href={sourceURL(context, routeURL(Route.PlanFile, { id: plan.reference, path: file.name }))}>
                  Current
                </a>
              )}
              {view === "changes" && isSvg(file.name) && (
                <div class="document">
                  {[approvedBlobs.get(file.name), record.planFiles.files.get(file.name)].map((oid, index) => {
                    if (!oid) return null;
                    const caption = index === 0 ? "Previous" : "Current";
                    return (
                      <figure key={caption}>
                        <figcaption>{caption}</figcaption>
                        <img
                          src={fileLink(file.name, index === 0 ? "approved" : undefined, oid)}
                          alt={`${caption} ${file.name}`}
                          loading="lazy"
                        />
                      </figure>
                    );
                  })}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {view === "edit" && !plan.implementation && (
        <details>
          <summary>Rename plan</summary>
          {mutationForm({
            action: Route.PlanRename,
            context,
            csrf: context.csrf,
            fields: { reference: plan.reference, expected: plan.digest },
            children: (controls) => (
              <>
                {controls.text("name", {
                  id: "new-plan-name",
                  label: "New name",
                  value: plan.name,
                  required: true,
                  pattern: "[a-z][a-z0-9_-]{0,119}",
                  maxLength: 120,
                })}
                {submitButton("Rename plan", { secondary: true })}
              </>
            ),
          })}
        </details>
      )}
      {view !== "edit" && !plan.implementation && (
        <section aria-label="Plan actions" class="task-workflow">
          {reading.whenNotReviewing(
            taskDecisionActions(
              planActions ? "plan" : "task",
              !problem &&
                !plan.conflict &&
                (state === TaskLifecycle.Planned || state === TaskLifecycle.AwaitingApproval)
                ? needsPreparation
                  ? reviewPreparationForm(
                      context,
                      {
                        owner: indexedPath,
                        layout: differenceLayout(parameters),
                        task: { reference: plan.reference, expected: plan.digest },
                        ...(parameters.view === "read" || parameters.view === "changes"
                          ? { recordView: parameters.view }
                          : {}),
                      },
                      "Review plan",
                    )
                  : mutationForm({
                      action: Route.PlanApprove,
                      context,
                      csrf: context.csrf,
                      fields: { reference: plan.reference, expected: plan.digest },
                      children: () => submitButton("Approve plan"),
                    })
                : null,
              [
                planActions && linkButton("Delete plan", location({ view: "delete" }), true),
                !plan.problem &&
                  !plan.conflict &&
                  state !== TaskLifecycle.Canceled &&
                  linkButton(cancelLabel, location({ view: "cancel" }), true),
                !plan.problem &&
                  !plan.conflict &&
                  (state === TaskLifecycle.Canceled || state === TaskLifecycle.AwaitingImplementation) &&
                  mutationForm({
                    action: Route.PlanApprove,
                    context,
                    csrf: context.csrf,
                    fields: { reference: plan.reference, expected: plan.digest, intent: "revise" },
                    children: () =>
                      submitButton(
                        state === TaskLifecycle.Canceled
                          ? planActions
                            ? "Reopen plan"
                            : "Reopen task"
                          : "Revise plan",
                        { secondary: true },
                      ),
                  }),
              ],
            ),
          )}
        </section>
      )}
      {plan.files.length > 0 && (
        <section aria-label="Supporting files">
          <h2>Supporting files</h2>
          <ul>
            {plan.files.map((file) => (
              <li key={file.name}>
                <a href={sourceURL(context, routeURL(Route.PlanFile, { id: plan.reference, path: file.name }))}>
                  {planningPaths.files + file.name}
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
      {related.length > 0 && (
        <>
          <h2>Referenced records</h2>
          {recordList(related, context)}
        </>
      )}
    </>,
    {
      parents: workflow,
      ...(view !== "edit" &&
      !plan.implementation &&
      !problem &&
      !plan.conflict &&
      (state === TaskLifecycle.Planned || state === TaskLifecycle.AwaitingApproval)
        ? { decision: plan.reference }
        : {}),
    },
  );
}

export function planFilePage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.PlanFile>,
  contents: string | undefined,
): string {
  const id = parameters.id ?? "",
    path = parameters.path ?? "";
  const plan = context.index.snapshot.tasks.plans.find((plan) => plan.reference === id);
  const navigation = taskWorkflowNavigation(context, id);
  const record = {
    fileSource: sourceQuery(context),
    directory: context.root,
    path,
    ...(plan ? { scope: plan.scope } : {}),
    ...(plan
      ? {
          planFiles: {
            reference: id,
            files: attachmentBlobs(parameters.version === "approved" ? (plan.approval?.files ?? []) : plan.files),
            ...(parameters.version ? { version: parameters.version } : {}),
            base: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "",
          },
        }
      : {}),
  };
  const reading =
    contents !== undefined && !parameters.version
      ? readingReview(context, {
          unit: "plan",
          target: id + "/" + path,
          ...(plan?.instance ? { instance: plan.instance } : {}),
          title: path,
          scope: plan?.scope ?? context.scope,
          collection: "",
          contents,
        })
      : undefined;
  const plain =
    contents === undefined ? (
      <p>This file requires download for inspection.</p>
    ) : /\.(?:md|markdown)$/i.test(path) ? (
      markdown(contents, record, context.index.references)
    ) : (
      <pre class="source">{contents}</pre>
    );
  const rendered =
    reading?.baseline === undefined
      ? plain
      : reviewComparison(reading, contents) === "unchanged"
        ? unchangedReview(plain)
        : codeDifference(reading.baseline, contents, false, path);
  return shell(
    context,
    path,
    navigation.active ?? "plans",
    <>
      {panel(
        reading ? (
          reading.wrap(rendered)
        ) : (
          <div {...(parameters.version ? immutableDocument : currentDocument(context, "plan", id + "/" + path))}>
            {rendered}
          </div>
        ),
        { center: reading?.start },
      )}
      {reading?.form}
      <p class="actions document-actions">
        {linkButton("Download file", routeURL(Route.PlanFile, { ...parameters, id, path, download: "1" }), true)}
      </p>
    </>,
    {
      parents: [
        ...(navigation.phase ? navigation.parents : [workflowParent(context, Route.Plans)]),
        { label: plan?.title ?? id, href: sourceURL(context, routeURL(Route.Plan, { id })) },
      ],
    },
  );
}
