import { codeDifference } from "./code-difference.js";
import { readingReview, reviewComparison, unchangedReview } from "./reading-review.js";
import { currentDocument, immutableDocument } from "./document-freshness.js";
import type { ComponentChildren, JSX } from "preact";
import { basename, extname } from "node:path";
import type { BrowserRecord } from "../../core/records/record-service.js";
import { citationMetadata, recordPresentations, yamlMetadata } from "../../core/records/record-metadata.js";
import { adaptationsPanel } from "./collection-summary.js";
import { badge, panel, submitButton } from "./components.js";
import { WebError } from "../http/errors.js";
import { recordSearch, viewLocation } from "../routes/navigation-state.js";
import { projectPath } from "../routes/project-paths.js";
import { recordWindow } from "../routes/record-listing.js";
import { diffLayout, linkButton, tabs as viewTabs } from "./render-links.js";
import { comparisonView, sourceDiffView, fileModeChange, showsImageChange } from "./diff-view.js";
import { mutationForm } from "./action-forms.js";
import { Route, type RouteQuery } from "../routes/routes.js";
import { markdown, supportingImages, supportingImageSizes, type RenderedImages } from "./markdown-view.js";
import { metadataSections, recordList, recordReviewLink, recordStatus } from "./record-content.js";
import { recordURL, routeURL, withView } from "../routes/locations.js";
import { recordPageModel, type RemovedDecisionModel } from "../routes/record-page-model.js";
import { shell } from "./page-frame.js";
import { type ViewContext, type RecordViewContext } from "../workspace/view-context.js";
import { sourceQuery, sourceURL } from "../routes/sources.js";
import { experimentControls } from "./experiment-pages.js";
import { taskControls, taskChildren, taskNavigation, tasksPage } from "./task-pages.js";
import { recordPane, recordNeighbors } from "./record-pane.js";
import { recordWorkflowNavigation } from "./workflow-navigation.js";
import { workflowRecordURL } from "../review/review-navigation.js";
import { taskHistoryPanel } from "./task-history.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";

export function recordsPage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Records>,
  matching: Awaited<ReturnType<ViewContext["searchRecords"]>>,
): string {
  const { type, query } = recordSearch(parameters);
  const status = parameters.status;
  if (parameters.attention && type !== "TSK") throw new WebError(400, "Task attention requires the TSK record type");
  if (status && type !== "TSK") throw new WebError(400, "Task status requires the TSK record type");
  if (type === "TSK" && !query && parameters.attention !== "1") return tasksPage(context, matching, parameters);
  const found = matching.filter(
    (record) =>
      (!status || context.taskState(record.id) === status) &&
      (parameters.attention !== "1" || context.index.snapshot.tasks.errors.has(record.id)),
  );
  if (parameters.after !== undefined && parameters.cursor_revision && parameters.cursor_revision !== context.revision)
    throw new WebError(409, "record list changed; refresh the list before loading more records");
  const { visible, more, previous, startAfter } = recordWindow(
    found,
    context.index.recordKeys,
    parameters.after ?? null,
    parameters.through ?? null,
    parameters.before ?? null,
  );
  const queryParameters = new URLSearchParams(Object.entries(parameters));
  queryParameters.delete("through");
  queryParameters.delete("before");
  queryParameters.delete("page");
  const last = visible.at(-1);
  if (last) queryParameters.set("after", last.id);
  queryParameters.set("cursor_revision", context.revision);
  if (context.selection) queryParameters.set("collection", context.selection);
  else if (!context.all) queryParameters.set("scope", context.scope);
  const previousParameters = new URLSearchParams(queryParameters);
  previousParameters.delete("after");
  previousParameters.delete("cursor_revision");
  if (visible[0]) previousParameters.set("before", visible[0].id);
  const previousLink = previous
    ? linkButton("Load previous records", "/records?" + previousParameters.toString(), true)
    : null;
  return shell(
    context,
    status
      ? status + " tasks"
      : type
        ? (type === "CHARTER" ? "Charter" : type) + " records"
        : query
          ? "Search results"
          : "Records",
    type || "records",
    <>
      {status && taskNavigation(context, status)}
      <div id="record-previous">{previousLink}</div>
      <div id="record-list" data-list-revision={context.revision} data-window-after={startAfter}>
        {recordList(visible, context)}
      </div>
      <div id="record-loader">
        {more && (
          <a
            class="button secondary"
            data-load-more=""
            href={projectPath("/records") + "?" + queryParameters.toString()}
          >
            Load more
          </a>
        )}
      </div>
      <output id="record-loading-status" class="sr-only"></output>
      {type === "ADR" && adaptationsPanel(context)}
    </>,
    {
      search: { query, type },
      ...(status
        ? { taskStatus: status, parents: [{ label: "Tasks", href: sourceURL(context, "/records?type=TSK") }] }
        : {}),
    },
  );
}
function removedDecisionPage(
  context: ViewContext,
  parameters: RouteQuery<typeof Route.Record>,
  model: RemovedDecisionModel,
): string {
  const { decision, view, path, split, base } = model;
  const upstream = model.baseline === "upstream";
  const controls = (
    <div class="actions">
      {linkButton(
        "Compare with " + (upstream ? "reviewed record" : "pinned upstream"),
        viewLocation(context, base, parameters, { view: "changes", baseline: upstream ? "reviewed" : "upstream" }),
        true,
      )}
    </div>
  );
  const previous = context.index.snapshot.removedReviews.get(decision.id);
  const difference = upstream
    ? sourceDiffView(
        { before: decision.before, after: "" },
        { record: { directory: context.root, path }, records: context.index.references },
        split,
      )
    : comparisonView(
        previous ?? { state: "available", difference: null },
        { record: { directory: context.root, path }, records: context.index.references },
        split,
      );
  const body =
    view === "read" ? (
      markdown(decision.before, { directory: context.root, path }, context.index.references)
    ) : (
      <>
        <p class="muted">
          {upstream
            ? "Pinned upstream → project copy (working file). This includes committed adaptations."
            : "Reviewed record → current file."}
        </p>
        {controls}
        {difference}
      </>
    );
  return shell(
    context,
    /^#\s+(.+)$/m.exec(decision.before)?.[1] ?? decision.id,
    "ADR",
    <>
      <p class="record-location">
        <span class="file-path">{path}</span>
        {badge(decision.id)}
        {badge("Removed from collection", "pending")}
      </p>
      <p class="notice">This ADR exists in the pinned collection and has been removed from the project copy.</p>
      {recordPane(
        panel(body, {
          tabs: viewTabs(
            (["read", "changes"] as const).map((value) => ({
              label: value === "read" ? "Read" : "Changes",
              href: viewLocation(context, base, parameters, { view: value }),
              current: view === value,
            })),
            "Record views",
          ),
          layout:
            view === "changes"
              ? diffLayout(withView(base, { view: "changes", baseline: model.baseline }), split)
              : null,
        }),
        recordNeighbors(context, {
          id: decision.id,
          type: "ADR",
          scope: decision.id.split(":")[0] ?? context.selection,
        }),
      )}
    </>,
    { parents: [{ label: "Decisions", href: sourceURL(context, "/records?type=ADR") }] },
  );
}
function citationDocumentsPanel(context: ViewContext, id: string): JSX.Element {
  const citation = context.document(id).citation;
  if (!citation || citation.error)
    return panel(
      <p class="notice">Document status unavailable: {citation?.error ?? "acquisition metadata is unavailable"}</p>,
      { heading: "Source documents" },
    );
  return panel(
    <>
      {citation.sources.map((source) => {
        const url = routeURL(Route.CitationDocument, { id, source: source.kind });
        return (
          <section class="citation-source">
            <h3>{source.kind === "arxiv" ? "arXiv" : source.kind}</h3>
            <p>
              {badge(
                source.format === "html"
                  ? source.present
                    ? "Reader present locally"
                    : "Reader missing locally"
                  : source.present
                    ? "File present locally"
                    : "File missing locally",
                source.present ? "approved" : "pending",
              )}
              {source.format === "html" &&
                badge(
                  source.originalPresent ? "Original present locally" : "Original missing locally",
                  source.originalPresent ? "approved" : "pending",
                )}
              {badge("Acquisition: " + source.state)}
            </p>
            {source.reason && <p>{source.reason}</p>}
            {!source.present && source.state === "acquired" && (
              <p class="muted">Acquisition is recorded, but this checkout has no local copy.</p>
            )}
            <div class="actions">
              {source.present && (
                <>
                  {linkButton("Read", url)}
                  {linkButton(
                    "Download",
                    routeURL(Route.CitationDocument, { id, source: source.kind, download: "1" }),
                    true,
                  )}
                </>
              )}
              {source.format === "html" &&
                source.originalPresent &&
                linkButton("Original", routeURL(Route.CitationOriginal, { id, source: source.kind }), true)}
              <a class="button secondary" href={source.landingUrl} rel="noreferrer noopener">
                Source
              </a>
            </div>
          </section>
        );
      })}
    </>,
    { heading: "Source documents" },
  );
}
function recordPresentation(
  context: RecordViewContext,
  parameters: RouteQuery<typeof Route.Record>,
  model: Exclude<ReturnType<typeof recordPageModel>, { kind: "removed" }>,
) {
  const { record: owner, document, compared, views, related, split, state } = model;
  const { taskImages } = document;
  if (parameters.status && owner.type !== "TSK") throw new WebError(400, "Task status requires a task record");
  const filter = parameters.status ? { status: parameters.status } : {};
  const workflow = recordWorkflowNavigation(context, owner, parameters.layout);
  const record = {
    ...owner,
    images: supportingImages(document.files),
    imageSizes: supportingImageSizes(document.files),
    fileSource: {
      ...sourceQuery(context),
      ...(workflow?.phase ? { workflow: "1" as const } : {}),
    },
  };
  const contents = document.contents;
  const upstream = state.view === "changes" && state.baseline === "upstream" ? model.upstream : undefined;
  const attachmentsVersion = Object.fromEntries(
    document.files.flatMap(({ path, digest }) => (digest ? [[path, digest] as const] : [])),
  );
  const pendingReview = recordReviewLink(record, context);
  const charterNeedsAttestation =
    record.type === "CHARTER" &&
    record.editable &&
    context.review.changes.some((change) => change.path === record.path && change.charter && !change.approved);

  return {
    document,
    compared,
    views,
    related,
    split,
    state,
    taskImages,
    filter,
    workflow,
    record,
    contents,
    upstream,
    attachmentsVersion,
    pendingReview,
    charterNeedsAttestation,
  };
}
function recordActions(
  context: ViewContext,
  { document, record }: Exclude<ReturnType<typeof recordPageModel>, { kind: "removed" }>,
  supportingPath: string,
  renderedImages: RenderedImages | undefined,
  layout: RouteQuery<typeof Route.Record>["layout"],
) {
  const { taskImages } = document;
  const fileChanges =
    renderedImages?.size && taskImages
      ? document.taskFiles?.filter(({ name, change }) => {
          const path = `${supportingPath}/${name}`;
          return !showsImageChange(
            renderedImages,
            path,
            change,
            taskImages.previous.get(path)?.digest,
            taskImages.current.get(path),
          );
        })
      : document.taskFiles;
  return record.type === "TSK"
    ? taskControls(context, record, fileChanges, layout)
    : record.type === "EXP"
      ? experimentControls(context, record)
      : null;
}

export async function recordPage(
  context: RecordViewContext,
  parameters: RouteQuery<typeof Route.Record>,
  draft?: { contents: string; expected: string; error: string },
): Promise<string> {
  const model = recordPageModel(context, parameters);
  if (model.kind === "removed") return removedDecisionPage(context, parameters, model);
  const {
    document,
    compared,
    views,
    related,
    split,
    state,
    taskImages,
    filter,
    workflow,
    record,
    contents,
    upstream,
    attachmentsVersion,
    pendingReview,
    charterNeedsAttestation,
  } = recordPresentation(context, parameters, model);
  const reading =
    !pendingReview && record.type !== "CHARTER" && !record.archive && !record.local && !record.collection
      ? readingReview(
          context,
          {
            unit: context.workingReadingUnit,
            target: record.path,
            title: record.title,
            scope: record.scope,
            collection: "",
            contents,
            attachments: attachmentsVersion,
            ...(upstream
              ? { previous: upstream.before }
              : document.reviewed.difference
                ? { previous: document.reviewed.difference.before }
                : {}),
          },
          {
            confirmedAt:
              document.baseline.kind === "review"
                ? document.baseline.approvedAt
                : context.index.taskGraph.byReference.get(record.id)?.approval?.at,
            visible: upstream ? "fixed-comparison" : parameters.view === "read" ? "current" : "comparison",
          },
        )
      : undefined;
  const view = parameters.view ?? (reading?.baseline === undefined ? state.view : "changes");
  const renderedImages: RenderedImages | undefined = document.taskFiles?.length ? new Map() : undefined;
  let body: ComponentChildren,
    layout: JSX.Element | null = null;
  if (view === "edit") {
    body = mutationForm({
      action: Route.Save,
      csrf: context.csrf,
      context,
      class: "form-grid",
      fields: { id: record.id, expected: draft?.expected ?? context.document(record.id).digest },
      children: (controls) => (
        <>
          <span hidden {...currentDocument(context, "working", record.path)} />
          {draft && (
            <p class="notice error" role="alert">
              {draft.error} Your draft is preserved below.
            </p>
          )}
          {record.type === "CHARTER" ? (
            <p class="muted">Saving records your authorship for the submitted text.</p>
          ) : (
            <p class="muted">Save changes to the current file, then review them.</p>
          )}
          {controls.area("contents", {
            id: "record-editor",
            label: record.type === "CHARTER" ? "Charter text" : "ADR source",
            value: draft?.contents ?? contents,
          })}
          {record.type === "CHARTER" && controls.confirmation("human_written", "I wrote this charter text myself.")}
          <div class="actions">
            {linkButton("Cancel", recordURL(record.id), true)}
            {submitButton(record.type === "CHARTER" ? "Save charter" : "Save draft")}
          </div>
        </>
      ),
    });
  } else if (view === "changes") {
    const { baseline, baselines } = state.view === "changes" ? state : { baseline: "reviewed" as const, baselines: [] };
    const base = sourceURL(
      context,
      recordURL(record.id, { ...filter, view: "changes", ...(workflow ? { workflow: "1" } : {}) }),
    );
    const unchanged =
      baseline !== "upstream" && reviewComparison(reading, contents, attachmentsVersion) === "unchanged";
    layout = unchanged ? null : diffLayout(withView(base, { baseline }), split);
    const controls =
      baselines.length > 1 || record.type !== "TSK" ? (
        <div class="actions">
          {baselines
            .filter(({ value }) => value !== baseline)
            .map(({ value, label }) =>
              linkButton(label, viewLocation(context, base, parameters, { baseline: value }), true),
            )}
          {record.type !== "TSK" && <a href={sourceURL(context, Route.Reviews)}>Review files</a>}
        </div>
      ) : null;
    body =
      baseline === "upstream" ? (
        context.comparison?.state === "compared" && compared ? (
          <>
            <p class="muted">Pinned upstream → project copy (working file). This includes committed adaptations.</p>
            <p class="file-path">Upstream revision: {context.comparison.revision}</p>
            {controls}
            {sourceDiffView(
              model.upstream && model.upstream.before !== model.upstream.after ? model.upstream : null,
              { record, records: context.index.references, pageTitle: record.title },
              split,
            )}
          </>
        ) : (
          <>
            <p class="notice">
              {context.comparison && context.comparison.state !== "compared"
                ? context.comparison.message
                : "Upstream comparison unavailable."}
            </p>
            {controls}
          </>
        )
      ) : (
        <>
          {controls}
          {document.modeChange && (
            <p class="notice">{fileModeChange(document.modeChange.before, document.modeChange.after)}</p>
          )}
          {unchanged
            ? unchangedReview(markdown(contents, record, context.index.references, record.title))
            : comparisonView(
                reading?.baseline === undefined
                  ? model.reviewed
                  : {
                      state: "available",
                      difference: { before: reading.baseline, after: contents },
                    },
                {
                  record: taskImages ? { ...record, images: taskImages.current } : record,
                  ...(reading?.baseline !== undefined
                    ? {
                        previousRecord: {
                          ...record,
                          images: new Map(Object.entries(reading.baselineAttachments ?? {})),
                          imageSizes: reading.imageSizes,
                        },
                      }
                    : taskImages
                      ? {
                          previousRecord: {
                            ...record,
                            images: new Map([...taskImages.previous].map(([path, { digest }]) => [path, digest])),
                            imageSizes: supportingImageSizes([...taskImages.previous.values()]),
                          },
                        }
                      : {}),
                  records: context.index.references,
                  pageTitle: record.title,
                  ...(renderedImages ? { renderedImages } : {}),
                },
                split,
              )}
        </>
      );
  } else if (recordPresentations[record.type].format !== "markdown") {
    try {
      body = metadataSections(
        record.type === "CIT" ? citationMetadata(contents).fields : yamlMetadata(contents),
        context.index.references,
      );
    } catch (error) {
      body = (
        <>
          <p class="notice">{String(error)}</p>
          <pre class="source">{contents}</pre>
        </>
      );
    }
  } else if (
    record.type === "TSK" &&
    parameters.view === undefined &&
    workflow &&
    document.baseline.kind === "review" &&
    model.reviewed.state === "available" &&
    model.reviewed.difference === null &&
    context.taskState(record.id) === TaskLifecycle.AwaitingAcceptance
  ) {
    body = unchangedReview(markdown(contents, record, context.index.references, record.title));
  } else body = markdown(contents, record, context.index.references, record.title);
  const attachments = document.files;
  const supportingPath = record.path.slice(0, -extname(record.path).length);
  const decisions = recordActions(context, model, supportingPath, renderedImages, parameters.layout);
  const presented =
    view === "edit" ? (
      body
    ) : reading ? (
      reading.wrap(body)
    ) : (
      <div {...(record.archive || record.local ? immutableDocument : currentDocument(context, "working", record.path))}>
        {body}
      </div>
    );
  return shell(
    context,
    record.title,
    workflow?.active ?? record.type,
    <>
      <p class="record-location">
        <span class="file-path">{record.path}</span>
        {badge(record.id)}
        {compared &&
          compared.status !== "unchanged" &&
          badge(
            compared.status === "modified"
              ? "Adapted"
              : compared.status === "removed"
                ? "Removed from collection"
                : "Added to collection",
            "pending",
          )}
        {recordStatus(record, context)}
        {pendingReview}
        {record.archive && badge("Archived · read only")}
        {record.local && badge("Local collection · read only")}
      </p>
      {record.type === "CHARTER" && record.collection && (
        <p class="notice">
          This collection charter describes its published purpose and boundaries. The consuming project’s charter
          governs adapted decisions.
        </p>
      )}
      {charterNeedsAttestation && view !== "edit" && (
        <p class="notice">
          <a href={sourceURL(context, recordURL(record.id, { view: "edit" }))}>
            Open the editor to confirm authorship.
          </a>
        </p>
      )}
      {record.type === "TSK" && view === "read" && document.reviewed.state === "unavailable" && (
        <p class="notice">{document.reviewed.problem}</p>
      )}
      {parameters.saved === "1" && (
        <output class="notice">
          {record.type === "CHARTER"
            ? "Charter saved. Run workbench sync to update the project maps and agent context."
            : "Saved to the working file. Run workbench sync and review the intended changes before committing."}
        </output>
      )}
      {taskChildren(context, record)}
      {recordPane(
        panel(presented, {
          center: view !== "edit" && reading?.start,
          layout,
          tabs:
            views.length > 1
              ? viewTabs(
                  views.map(({ value: tab, label }) => ({
                    label,
                    href: viewLocation(context, recordURL(record.id, workflow ? { workflow: "1" } : {}), parameters, {
                      view: tab,
                    }),
                    current: view === tab,
                  })),
                  "Record views",
                )
              : null,
        }),
        workflow?.phase ? workflow : recordNeighbors(context, record, parameters.status),
      )}
      {view !== "edit" && reading?.form}
      {reading ? reading.whenNotReviewing(decisions) : decisions}
      {record.type === "CIT" && citationDocumentsPanel(context, record.id)}
      {await taskHistoryPanel(context, record)}
      {attachments.length > 0 && (
        <section class="panel">
          <div class="panel-heading">
            <h2>
              <a href={supportingURL(context, record, supportingPath)}>Supporting files</a>
            </h2>
          </div>
          {attachments.map((file) => (
            <a class="record-row" href={supportingURL(context, record, file.path)}>
              {file.path.slice(supportingPath.length + 1)} <span class="muted">{String(file.size)} bytes</span>
            </a>
          ))}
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
      ...(record.type === "TSK" &&
      decisions &&
      [TaskLifecycle.Planned, TaskLifecycle.AwaitingApproval, TaskLifecycle.AwaitingAcceptance].some(
        (state) => state === context.taskState(record.id),
      )
        ? { decision: record.id }
        : {}),
      ...(parameters.status ? { taskStatus: parameters.status } : {}),
      parents: [
        ...(workflow?.phase
          ? workflow.parents
          : [
              {
                label: recordPresentations[record.type].label,
                href: sourceURL(
                  context,
                  record.type === "CHARTER"
                    ? Route.Charters
                    : routeURL(Route.Records, { type: record.type, ...filter }),
                ),
              },
            ]),
      ],
    },
  );
}
function supportingURL(context: ViewContext, record: BrowserRecord, path: string, download?: "1") {
  return routeURL(Route.File, {
    ...sourceQuery(context),
    id: record.id,
    path,
    ...(download ? { download } : {}),
    ...(context.workflow ? { workflow: "1" } : {}),
  });
}
function supportingBreadcrumbs(
  context: ViewContext,
  record: BrowserRecord,
  path: string,
  workflow: ReturnType<typeof recordWorkflowNavigation>,
) {
  const base = record.path.slice(0, -extname(record.path).length);
  const parents = [
    ...(workflow?.phase
      ? workflow.parents
      : [{ label: recordPresentations[record.type].label, href: sourceURL(context, "/records?type=" + record.type) }]),
    {
      label: record.title,
      href: workflow ? workflowRecordURL(context, record.id) : sourceURL(context, recordURL(record.id)),
    },
  ];
  if (path !== base) parents.push({ label: "Supporting files", href: supportingURL(context, record, base) });
  let directory = base;
  for (const name of path
    .slice(base.length + 1)
    .split("/")
    .slice(0, -1)) {
    directory += "/" + name;
    parents.push({ label: name, href: supportingURL(context, record, directory) });
  }
  return parents;
}

export function supportingDirectoryPage(
  context: ViewContext,
  record: BrowserRecord,
  path: string,
  files: { path: string; size: number }[],
): string {
  const entries = new Map<string, { path: string; directory: boolean; size: number }>();
  for (const file of files) {
    if (!file.path.startsWith(path + "/")) continue;
    const name = file.path.slice(path.length + 1).split("/")[0];
    if (!name) continue;
    const target = path + "/" + name;
    entries.set(name, { path: target, directory: target !== file.path, size: file.size });
  }
  const ordered = [...entries].sort(
    ([a, left], [b, right]) =>
      Number(right.directory) - Number(left.directory) || a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  const base = record.path.slice(0, -extname(record.path).length);
  const workflow = recordWorkflowNavigation(context, record);
  return shell(
    context,
    path === base ? "Supporting files" : basename(path),
    workflow?.active ?? record.type,
    <section class="panel">
      {ordered.length ? (
        ordered.map(([name, entry]) => (
          <a class="record-row" href={supportingURL(context, record, entry.path)}>
            {name}
            {entry.directory ? (
              "/"
            ) : (
              <>
                {" "}
                <span class="muted">{String(entry.size)} bytes</span>
              </>
            )}
          </a>
        ))
      ) : (
        <p class="panel-body">No supporting files.</p>
      )}
    </section>,
    { parents: supportingBreadcrumbs(context, record, path, workflow) },
  );
}

export function supportingFilePage(
  context: ViewContext,
  record: BrowserRecord,
  path: string,
  contents: string | undefined,
): string {
  const files = context.document(record.id).files;
  const workflow = recordWorkflowNavigation(context, record);
  const index = files.findIndex((file) => file.path === path);
  const step = (file: (typeof files)[number] | undefined) =>
    file ? { href: supportingURL(context, record, file.path), title: basename(file.path) } : undefined;
  const reading =
    contents !== undefined && !record.archive && !record.local && !record.collection
      ? readingReview(context, {
          unit: context.workingReadingUnit,
          target: path,
          title: basename(path),
          scope: record.scope,
          collection: "",
          contents,
        })
      : undefined;
  const plain =
    contents === undefined ? (
      <p>This file requires download for inspection.</p>
    ) : [".md", ".markdown"].includes(extname(path).toLowerCase()) ? (
      markdown(
        contents,
        {
          directory: record.directory,
          path,
          scope: record.scope,
          fileSource: {
            ...sourceQuery(context),
            ...(workflow?.phase ? { workflow: "1" as const } : {}),
          },
        },
        context.index.references,
      )
    ) : (
      <pre class="source">{contents}</pre>
    );
  const contentsView =
    reading?.baseline === undefined
      ? plain
      : reviewComparison(reading, contents) === "unchanged"
        ? unchangedReview(plain)
        : codeDifference(reading.baseline, contents, false, path);
  return shell(
    context,
    basename(path),
    workflow?.active ?? record.type,
    <>
      <p class="file-path">{path}</p>
      {recordPane(
        panel(
          reading ? (
            reading.wrap(contentsView)
          ) : (
            <div {...(record.archive || record.local ? immutableDocument : currentDocument(context, "working", path))}>
              {contentsView}
            </div>
          ),
          { center: reading?.start },
        ),
        {
          previous: index > 0 ? step(files[index - 1]) : undefined,
          next: index >= 0 ? step(files[index + 1]) : undefined,
          label: "supporting file",
        },
      )}
      {reading?.form}
      <p class="actions document-actions">
        {linkButton("Download file", supportingURL(context, record, path, "1"), true)}
      </p>
    </>,
    { parents: supportingBreadcrumbs(context, record, path, workflow) },
  );
}
