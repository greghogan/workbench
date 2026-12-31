import { experimentFiles } from "./experiment-files.js";
import { reviewFields } from "../review/review-request.js";
import { readingReview, reviewComparison } from "./reading-review.js";
import { currentDocument } from "./document-freshness.js";
import type { ComponentChildren, JSX } from "preact";
import { badge, panel, submitButton } from "./components.js";
import { diffLayout, tabs as viewTabs } from "./render-links.js";
import { reviewDifference, fileConfirmation, reviewPanel } from "./document-review.js";
import { fileModeChange } from "./diff-view.js";
import { mutationForm } from "./action-forms.js";
import { routeURL, withView } from "../routes/locations.js";
import { Route, type RouteQuery } from "../routes/routes.js";
import { markdown, supportingImages, supportingImageSizes } from "./markdown-view.js";
import { shell } from "./page-frame.js";
import { type ViewContext, type PageKey } from "../workspace/view-context.js";
import { confirmationTitle, prepareReviewPage, reviewPageModel, resolveReviewPage } from "../review/review-model.js";
import { commitLocation, pendingReviewNeighbors, reviewLocation } from "../review/review-navigation.js";
import { sourceQuery, sourceURL } from "../routes/sources.js";
import { recordPane } from "./record-pane.js";
import { basename } from "node:path";
import { PreparationState } from "../review/review-state.js";
import { taskWorkflowNavigation, tasksParent, workflowParent } from "./workflow-navigation.js";
import type { Breadcrumb } from "./breadcrumbs.js";

type PreparationForm = Pick<NonNullable<ReturnType<typeof resolveReviewPage>>, "owner"> & {
  origin?: { commit: string } | undefined;
  task?: { reference: string; expected: string };
  workflow?: "1";
  recordView?: "read" | "changes";
};

export function reviewPreparationForm(
  context: ViewContext,
  prepared: PreparationForm,
  label: string,
  view?: RouteQuery<typeof Route.Review>["view"],
): JSX.Element {
  return mutationForm({
    action: Route.ReviewPrepare,
    context,
    csrf: context.csrf,
    fields: {
      path: prepared.owner,
      ...reviewFields({ ...(prepared.origin ? { fromCommit: prepared.origin.commit } : {}) }),
      ...(view ? { review_view: view } : {}),
      expected: prepared.task?.expected ?? context.index.reviewChange(prepared.owner)?.digest ?? context.revision,
      ...(prepared.workflow ? { workflow: prepared.workflow } : {}),
      ...(prepared.recordView ? { record_view: prepared.recordView } : {}),
    },
    children: () => submitButton(label),
  });
}

export function reviewPreparationPage(
  context: ViewContext,
  prepared: PreparationForm & { heading: string },
  view?: RouteQuery<typeof Route.Review>["view"],
  active: PageKey = "review",
  parents: Breadcrumb[] = [workflowParent(context, Route.Reviews)],
): string {
  return shell(
    context,
    prepared.heading,
    active,
    panel(
      reviewPreparationForm(
        context,
        prepared,
        prepared.task ? (active === "review" ? "Review outcome" : "Review plan") : "Review file",
        view,
      ),
    ),
    { parents },
  );
}

/** Format only mutable plan/outcome presentation; edit forms and retained history keep their captured source. */
export function taskReviewPreparationPage(
  context: ViewContext,
  id: string,
  query: { view?: string; workflow?: "1" },
): string | undefined {
  if (query.view && !["read", "changes"].includes(query.view)) return;
  const record = context.index.references.exact(id);
  if (
    record?.type !== "TSK" ||
    record.local ||
    record.collection ||
    record.archive ||
    context.index.snapshot.reviewPreparation.files.get(record.path)?.state !== PreparationState.Required
  )
    return;
  const task = context.index.taskGraph.byReference.get(id),
    expected = task?.reviewDigest ?? task?.digest;
  if (!expected) return;
  const navigation = query.workflow === "1" ? taskWorkflowNavigation(context, id) : undefined;
  return reviewPreparationPage(
    context,
    {
      heading: record.title,
      owner: record.path,
      task: { reference: id, expected },
      ...(query.workflow ? { workflow: query.workflow } : {}),
      ...(query.view === "read" || query.view === "changes" ? { recordView: query.view } : {}),
    },
    undefined,
    navigation?.active ?? "TSK",
    navigation?.phase ? navigation.parents : [tasksParent(context)],
  );
}
export function reviewPage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Review>,
  prepared = prepareReviewPage(context, parameters),
  inspection?: Awaited<ReturnType<typeof import("./experiment-files.js").inspectAttachment>>,
): string {
  if (!prepared)
    return shell(
      context,
      "Review complete",
      "review",
      <p>
        No pending changes. <a href={sourceURL(context, Route.Reviews)}>Reviews</a>
      </p>,
      { parents: [workflowParent(context, Route.Reviews)] },
    );
  const { primary, supporting, unchanged, heading, owner, path, batch, grouped } = prepared;
  const origin = primary?.origin;
  const steps = pendingReviewNeighbors(context, `${origin?.commit ?? "working"}:${path}`);
  const batchForm =
    batch &&
    fileConfirmation(context, {
      path: batch.change.path,
      digest: batch.digest,
      charter: false,
      label: primary?.confirmation ?? "Confirm changes",
      selection: {},
      refresh: reviewLocation(context, { path: owner }),
    });
  return shell(
    context,
    heading,
    "review",
    <>
      {primary ? (
        fileReview(context, primary, { navigation: steps, supporting: path !== owner, groupForm: batchForm })
      ) : unchanged !== undefined ? (
        recordPane(
          panel(markdown(unchanged, { directory: context.root, path: owner }, context.index.references, heading)),
          steps,
        )
      ) : (
        <p class="notice">The current file is absent.</p>
      )}
      {!primary && batchForm}
      {!primary && grouped && supporting.length > 0 && (
        <p class="notice">
          {supporting.length} attachment{supporting.length === 1 ? "" : "s"} changed since the last confirmation.
        </p>
      )}
      {grouped
        ? experimentFiles(context, owner, prepared.files, parameters.attachment ?? parameters.path, inspection)
        : supporting.length > 0 && (
            <section aria-label="Supporting file reviews">
              <h2>Supporting files</h2>
              <ul>
                {supporting.map((change) => (
                  <li key={change.path}>
                    <a href={reviewLocation(context, change)}>{basename(change.path)}</a>{" "}
                    {badge(change.approved ? "Reviewed" : "Needs review", change.approved ? "approved" : "pending")}
                  </li>
                ))}
              </ul>
            </section>
          )}
    </>,
    { parents: [workflowParent(context, Route.Reviews)] },
  );
}

function fileReview(
  context: ViewContext,
  model: ReturnType<typeof reviewPageModel>,
  {
    supporting = false,
    groupForm,
    navigation,
  }: {
    supporting?: boolean;
    groupForm?: ComponentChildren;
    navigation?: Parameters<typeof recordPane>[1];
  } = {},
): JSX.Element {
  const {
    origin,
    path,
    change,
    base,
    beforeMode,
    afterMode,
    document,
    readingState,
    before,
    after,
    record: ownerRecord,
    presentation,
    heading,
    choices,
    view,
  } = model;
  const supportingFiles = "id" in ownerRecord ? context.document(ownerRecord.id).files : [];
  const attachments = Object.fromEntries(
    supportingFiles.flatMap(({ path, digest }) => (digest ? [[path, digest]] : [])),
  );
  const record = {
    ...ownerRecord,
    images: supportingImages(supportingFiles),
    imageSizes: supportingImageSizes(supportingFiles),
    fileSource: sourceQuery(context),
  };
  const previousText = model.committed?.contents ?? model.plan ?? document.baselineContents ?? before?.toString("utf8");
  const oldOnly = view === "previous";
  const owner = context.index.reviews.byOwner.get(context.index.reviewOwnerPath(path));
  const reading =
    !change.charter && presentation.kind !== "binary"
      ? readingReview(
          context,
          {
            ...model.readingTarget,
            title: heading,
            scope: owner?.scope ?? context.scope,
            collection: owner?.collection ?? "",
            contents: after?.toString("utf8") ?? previousText ?? "",
            attachments,
            ...(oldOnly && after !== undefined ? { previousOnly: true as const } : {}),
            ...(previousText === undefined ? {} : { previous: previousText }),
          },
          {
            state: readingState,
            visible: model.committed
              ? "fixed-comparison"
              : oldOnly
                ? "previous"
                : presentation.kind === "diff"
                  ? "comparison"
                  : "current",
          },
        )
      : undefined;
  const modeDescription = fileModeChange(beforeMode, afterMode);
  const modeChange = modeDescription && (
    <p class="file-path" data-file-mode="">
      {modeDescription}
    </p>
  );
  const tabs = viewTabs(
    choices.map((choice) => ({
      label: choice.label,
      href: withView(base, { view: choice.value }),
      current: view === choice.value,
    })),
    "Reviewed file views",
  );
  const unchanged =
    presentation.kind === "diff" &&
    after !== undefined &&
    reviewComparison(reading, after.toString("utf8"), attachments) === "unchanged";
  let body: ComponentChildren;
  switch (presentation.kind) {
    case "binary":
      body = <p>Binary supporting file. Download and inspect it before confirming review.</p>;
      break;
    case "markdown":
      body = markdown(
        presentation.text,
        record,
        context.index.references,
        heading,
        supporting ? `supporting-${change.digest}-` : undefined,
      );
      break;
    case "text":
      body = <pre class="source">{presentation.text}</pre>;
      break;
    case "diff": {
      const previousRecord = model.committed
        ? { ...ownerRecord, history: model.committed.history }
        : reading?.baseline !== undefined
          ? {
              ...record,
              images: new Map(Object.entries(reading.baselineAttachments ?? {})),
              imageSizes: reading.imageSizes,
            }
          : undefined;
      const source = model.committed?.contents ?? reading?.baseline;
      body = reviewDifference({
        before: source ?? previousText ?? "",
        after: after?.toString("utf8") ?? "",
        unchanged,
        ...(source === undefined && !model.plan ? { comparison: document.reviewed } : {}),
        context: {
          record,
          ...(previousRecord ? { previousRecord } : {}),
          records: context.index.references,
          pageTitle: heading,
        },
      });
      break;
    }
  }
  const fileQuery = { path, digest: change.digest };
  const files = (presentation.kind === "binary" || presentation.kind === "text") && (before ?? after) && (
    <div class="actions">
      {before && <a href={routeURL(Route.ReviewFile, { ...fileQuery, side: "before" })}>Download committed file</a>}
      {before && after && " "}
      {after && <a href={routeURL(Route.ReviewFile, { ...fileQuery, side: "after" })}>Download current file</a>}
    </div>
  );
  const form =
    groupForm ??
    (model.canApprove &&
      fileConfirmation(context, {
        path,
        digest: change.digest,
        charter: change.charter,
        label: model.confirmation,
        selection: { ...(origin ? { fromCommit: origin.commit } : {}) },
        refresh: base,
      }));
  const committedURL = origin && commitLocation(context, { commit: origin.commit, path }, origin.task);
  const documentPanel = reviewPanel(body, reading, {
    fallback: currentDocument(context, "working", path),
    files,
    ...(committedURL ? { alternate: committedURL, working: true } : {}),
    tabs: presentation.kind === "diff" || choices.length < 2 ? null : tabs,
    layout: presentation.kind === "diff" && !unchanged ? diffLayout() : null,
  });
  return (
    <section class="review-document" data-review-file={path} aria-label={path}>
      <p class="file-path">
        {path}{" "}
        {model.operation === "deletion"
          ? badge("Deleted file", "pending")
          : model.operation === "addition"
            ? badge("New file", "pending")
            : null}
        {origin && badge("Working copy", "pending")}
        {change.approved &&
          badge(change.charter ? "Authorship confirmed" : "Confirmed", "approved", confirmationTitle(change))}
      </p>
      {origin && (
        <p class="notice">
          {model.committed && (
            <>
              Compared with commit <code>{origin.commit.slice(0, 12)}</code>.{" "}
            </>
          )}
          {change.approved && committedURL ? (
            <a href={committedURL}>Review committed version</a>
          ) : (
            "Confirm the working copy to finish reviewing this edit. The agent must fold it into the commit before publication."
          )}
        </p>
      )}
      {model.plan && !readingState?.baseline && <p class="notice">Compared with the approved experiment plan.</p>}
      {!model.plan && owner?.record?.type === "EXP" && document.baseline.kind === "new" && !readingState?.baseline && (
        <p class="notice">No verified plan is available for comparison. Showing the full experiment.</p>
      )}
      {modeChange}
      {navigation ? recordPane(documentPanel, navigation) : documentPanel}
      {reading?.form}
      {form && (reading ? reading.whenNotReviewing(form) : form)}
    </section>
  );
}
