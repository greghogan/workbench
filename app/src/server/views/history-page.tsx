import { immutableDocument } from "./document-freshness.js";
import { confirmationTitle } from "../review/review-model.js";
import { fileConfirmation, reviewPanel } from "./document-review.js";
import { withRepositoryReads } from "../../core/git/repository-reads.js";
import { readingReview, reviewComparison, unchangedReview } from "./reading-review.js";
import { reviewCollection } from "../review/review-queue.js";
import { RecordLookup } from "../../core/records/record-lookup.js";
import { renderToString } from "preact-render-to-string";
import {
  historyBlobSizes,
  historyFiles,
  historyFile,
  historyFilePreviews,
  historyPreviewBlobs,
} from "../../core/git/history.js";
import { reviewEntry } from "../../core/git/git-snapshot.js";
import { historicalRecords } from "../review/historical-records.js";
import { recordPane } from "./record-pane.js";
import { committedReview } from "../../core/review/review-units.js";
import { presentedReviewDigest, reviewedBaselines, type ReviewChange } from "../../core/review/review-service.js";
import { reviewFileLimit, reviewText } from "../../core/review/review-snapshot.js";
import { fileModeChange } from "./diff-view.js";
import { badge } from "./components.js";
import { shell } from "./page-frame.js";
import { routeURL } from "../routes/locations.js";
import { sourceURL } from "../routes/sources.js";
import { diffLayout } from "./render-links.js";
import { Route, type RouteQuery } from "../routes/routes.js";
import type { ViewContext } from "../workspace/view-context.js";
import type { ReviewVersions } from "../review/review-versions.js";
import { commitReviewContext } from "./commit-review-context.js";
import { WebError } from "../http/errors.js";
import { historyComparison } from "./history-comparison.js";
import { commitFileDiff } from "./commit-file-diff.js";
import { commitFileId, commitNavigation } from "./commit-navigation.js";
import { commitFileActions } from "./commit-file-actions.js";
import { filePreviewByteLimit } from "../review/file-comparison.js";
import { inlineCommitFiles } from "./commit-files.js";
import {
  pendingReviewNeighbors,
  reviewLocation,
  taskReviewFiles,
  workflowRecordURL,
} from "../review/review-navigation.js";
import { workflowParent } from "./workflow-navigation.js";
import type { Breadcrumb } from "./breadcrumbs.js";

interface TaskHistoryContext {
  location: (values: RouteQuery<typeof Route.History>) => string;
  parents: Breadcrumb[];
  active: "plans" | "work" | "review" | "TSK";
}

function recordedFile(identity: string) {
  return identity.startsWith("000000:") ? undefined : reviewEntry(identity);
}

function mergeHistoryFile(change: ReviewChange) {
  const before = recordedFile(change.before),
    after = recordedFile(change.after);
  return { path: change.path, ...(before ? { before } : {}), ...(after ? { after } : {}) };
}

function mergePreviews(root: string, change: ReviewChange, merge: NonNullable<ReviewChange["merge"]>) {
  const result = recordedFile(change.after),
    parents = merge.parents.map(({ file }) => recordedFile(file)),
    ids = [...new Set([result, ...parents].flatMap((entry) => (entry ? [entry.oid] : [])))],
    capacity = reviewFileLimit * 8,
    sizes = historyBlobSizes(root, ids),
    size = (entry: ReturnType<typeof recordedFile>) => (entry ? (sizes.get(entry.oid) ?? 0) : 0),
    renderedBytes = parents.reduce(
      (sum, entry, index) => sum + (merge.parents[index]?.file === change.after ? 0 : size(entry) + size(result)),
      0,
    ),
    tooLarge = [...sizes.values()].some((bytes) => bytes > reviewFileLimit) || renderedBytes > capacity,
    blobs = tooLarge ? undefined : historyPreviewBlobs(root, ids, reviewFileLimit, capacity);
  return {
    tooLarge,
    after: result && blobs?.get(result.oid),
    parents: parents.map((entry) => entry && blobs?.get(entry.oid)),
  };
}

export function historyPage(...args: Parameters<typeof renderHistoryPage>): string {
  return withRepositoryReads(() => renderHistoryPage(...args));
}

function historyPageModel(context: ViewContext, query: RouteQuery<typeof Route.History>, task?: TaskHistoryContext) {
  const location =
    task?.location ??
    ((values: RouteQuery<typeof Route.History>) =>
      sourceURL(
        context,
        routeURL(Route.History, {
          ...(query.view ? { view: query.view } : {}),
          ...(query.task ? { task: query.task } : {}),
          ...values,
        }),
      ));
  if (!query.commit) throw new WebError(400, "Select a commit from its task or document review");
  const reviews = workflowParent(context, Route.Reviews);
  const taskRecord = query.task ? context.index.references.exact(query.task) : undefined;
  const trail = task?.parents ?? [
    reviews,
    ...(taskRecord ? [{ label: taskRecord.title, href: workflowRecordURL(context, taskRecord.id, query.layout) }] : []),
  ];
  const taskFiles = query.task ? taskReviewFiles(context, query.task) : undefined;
  const taskFile = taskFiles?.find((file) => file.commit === query.commit && (!query.path || file.path === query.path));
  if (query.task) {
    if (query.view || query.batch || query.context || query.load) throw new WebError(400, "Select a file to review");
    if (!taskFile)
      throw new WebError(404, "This file is no longer pending review for the selected task", {
        recovery: { href: reviews.href, label: "Return to Reviews" },
      });
  }
  const files = historyFiles(context.root, query.commit);
  if (query.batch !== undefined) {
    if (query.path || query.context || query.load) throw new WebError(400, "Invalid file diff continuation");
    return { kind: "batch" as const, files, location };
  }
  const unit = files.unit,
    review = task || query.view === "files" ? undefined : committedReview(context.root, unit.revision),
    split = query.layout === "split",
    pendingPaths = new Set(
      taskFiles
        ? taskFiles.filter((file) => file.commit === unit.revision).map((file) => file.path)
        : review &&
            context.commitReviews
              .find((item) => item.revision === unit.revision)
              ?.groups.flatMap((group) => group.paths),
    ),
    unacknowledged = new Set(review?.changes.filter((change) => !change.approved).map((change) => change.path)),
    candidates = review?.provisional
      ? [...pendingPaths].filter((path) => unacknowledged.has(path)).map((path) => ({ path }))
      : [],
    selectedPath = taskFile?.path ?? query.path ?? candidates[0]?.path,
    title = unit.message.split("\n")[0] ?? unit.revision.slice(0, 12),
    messageBody = unit.message
      .replace(/^.*\n?/, "")
      .replace(/^Workbench-Provisional: true\s*$/m, "")
      .trim();
  return {
    kind: "commit" as const,
    location,
    trail,
    files,
    unit,
    review,
    split,
    pendingPaths,
    selectedPath,
    title,
    messageBody,
    taskRecord,
    taskFiles,
    candidates,
  };
}
function historyHeading(unit: { revision: string; author: string }, messageBody: string) {
  return (
    <section class="panel">
      <div class="panel-body">
        <p class="muted">
          <code>{unit.revision.slice(0, 12)}</code>
          {" · "}
          {unit.author.replace(/ \d+ [+-]\d{4}$/, "")}
        </p>
        {messageBody && (
          <pre class="source" aria-label="Commit message">
            {messageBody}
          </pre>
        )}
      </div>
    </section>
  );
}

function renderHistoryPage(
  context: ViewContext,
  query: RouteQuery<typeof Route.History>,
  versions: ReviewVersions,
  task?: TaskHistoryContext,
): string {
  const model = historyPageModel(context, query, task);
  if (model.kind === "batch")
    return renderToString(
      inlineCommitFiles(context, query, model.files.changes, model.files.unit.revision, model.location),
    );
  const {
    location,
    trail,
    files,
    unit,
    review,
    split,
    pendingPaths,
    selectedPath,
    title,
    messageBody,
    taskRecord,
    taskFiles,
    candidates,
  } = model;
  const commitHeading = historyHeading(unit, messageBody);
  const filesPage = selectedPath
    ? location({ commit: unit.revision, layout: split ? "split" : "unified", ...(task ? {} : { view: "files" }) })
    : "";
  const workspace = (children: import("preact").ComponentChildren) =>
    commitNavigation(files.changes, selectedPath, (path) => `${filesPage}#${commitFileId(path)}`, children);
  if (!selectedPath)
    return shell(
      context,
      title,
      task?.active ?? "review",
      <>
        {commitHeading}
        {workspace(inlineCommitFiles(context, query, files.changes, unit.revision, location))}
      </>,
      { parents: trail },
    );
  const change = review?.changes.find((change) => change.path === selectedPath),
    merge = change?.merge,
    file = change && merge ? mergeHistoryFile(change) : historyFile(context.root, unit.revision, selectedPath, files),
    protectedReview = !!change,
    maximum = protectedReview || query.load === "1" ? reviewFileLimit : filePreviewByteLimit,
    mergeFiles = change && merge ? mergePreviews(context.root, change, merge) : undefined,
    { before, after } = mergeFiles
      ? { before: mergeFiles.parents[0], after: mergeFiles.after }
      : historyFilePreviews(context.root, file, maximum),
    tooLarge =
      mergeFiles?.tooLarge ?? ((!!file.before && before === undefined) || (!!file.after && after === undefined)),
    binary = [...(mergeFiles?.parents ?? [before]), after].some((bytes) => bytes !== undefined && !reviewText(bytes)),
    markdownFile = selectedPath.endsWith(".md") && !binary && !tooLarge,
    historical = protectedReview
      ? historicalRecords(context.root, after ? unit.revision : (unit.parents[0] ?? unit.revision), () =>
          after ? files.logicalAfter : files.logicalBefore,
        )
      : { paths: new Set<string>(), references: new RecordLookup([]) },
    owner =
      historical.references.path(`${context.root}/${selectedPath}`) ??
      historical.references.owner(`${context.root}/${selectedPath}`),
    record = {
      directory: context.root,
      path: selectedPath,
      ...(owner ? { scope: owner.scope, type: owner.type } : {}),
      history: {
        commit: after ? unit.revision : (unit.parents[0] ?? unit.revision),
        paths: historical.paths,
        imageId: (path: string) => (after ? files.logicalAfter : files.logicalBefore).get(path)?.oid,
        ...(task ? { location: (path: string) => location({ commit: unit.revision, path }) } : {}),
      },
    },
    base = location({
      commit: unit.revision,
      path: selectedPath,
      ...(query.context ? { context: query.context } : {}),
      ...(query.load ? { load: query.load } : {}),
    }),
    reviewing = protectedReview && unit.provisional && !change.approved && pendingPaths.has(selectedPath) && !tooLarge,
    reviewed =
      review && change && !merge
        ? reviewedBaselines(context.root, review.head, selectedPath).get(selectedPath)
        : undefined;
  const reading =
    protectedReview && !change.charter && markdownFile && !merge
      ? readingReview(
          context,
          {
            unit: "commit:" + unit.revision,
            target: selectedPath,
            title: context.index.recordAt(selectedPath)?.title ?? selectedPath,
            scope: taskRecord?.scope ?? context.index.recordAt(selectedPath)?.scope ?? context.scope,
            collection: reviewCollection(selectedPath),
            contents: after?.toString("utf8") ?? before?.toString("utf8") ?? "",
            ...((reviewed?.contents ?? before?.toString("utf8")) !== undefined
              ? { previous: reviewed?.contents ?? before?.toString("utf8") ?? "" }
              : {}),
          },
          {
            confirmedAt: reviewed?.approvedAt,
            freshness: false,
            visible: after === undefined ? "previous" : "comparison",
          },
        )
      : undefined;
  const digest = review && change ? presentedReviewDigest(change, review.head) : "";
  if (reviewing && review)
    versions.retainBatch(
      [
        {
          change,
          document: { error: "", before: before?.toString("base64") ?? null, after: after?.toString("base64") ?? null },
          downloadBefore: !markdownFile,
        },
      ],
      review.head,
    );
  const list =
      taskFiles ?? (reviewing ? candidates : files.changes).map(({ path }) => ({ commit: unit.revision, path })),
    selected = list.findIndex((item) => item.commit === unit.revision && item.path === selectedPath),
    previous = list[selected - 1],
    next = list[selected + 1],
    mode = fileModeChange(file.before?.mode ?? "000000", file.after?.mode ?? "000000"),
    same = file.before?.oid === file.after?.oid && file.before?.mode === file.after?.mode;
  const layout = split ? "split" : "unified";
  const commitHref = sourceURL(
    context,
    taskRecord && files.after.has(taskRecord.path)
      ? routeURL(Route.TaskHistory, {
          id: taskRecord.id,
          commit: unit.revision,
          tip: unit.revision,
          workflow: "1",
          layout,
        })
      : routeURL(Route.History, { commit: unit.revision, view: "files", layout }),
  );
  const recordTitle = owner?.title.startsWith(`${owner.id.slice(owner.scope.length + 1)}: `)
    ? `${owner.scope}:${owner.title}`
    : (owner?.title ?? selectedPath);
  const navigation =
    (query.task && taskFiles) || (reviewing && !task)
      ? pendingReviewNeighbors(context, `${unit.revision}:${selectedPath}`, layout)
      : {
          previous: previous ? { href: location({ ...previous, layout }) } : undefined,
          next: next ? { href: location({ ...next, layout }) } : undefined,
          label: "changed file",
        };
  const unchanged = !merge && after !== undefined && reviewComparison(reading, after.toString("utf8")) === "unchanged";
  const comparison = protectedReview ? (
    merge && mergeFiles ? (
      tooLarge ? (
        <p class="notice">
          Review the complete comparison with <code>workbench review --commit {unit.revision.slice(0, 12)}</code>.
        </p>
      ) : (
        <>
          {merge.parents.every(({ file }) => file !== change.after) && (
            <p>The merge result differs from every parent.</p>
          )}
          {merge.parents.map(({ file }, index) => {
            const parent = unit.parents[index] ?? "";
            const mode = fileModeChange(reviewEntry(file).mode, reviewEntry(change.after).mode);
            return (
              <section key={index}>
                <h2>
                  Parent {index + 1} <code>{parent.slice(0, 12)}</code>
                </h2>
                {file === change.after ? (
                  <p>Matches the merge result.</p>
                ) : (
                  <>
                    {mode && <p>{mode}</p>}
                    {historyComparison(mergeFiles.parents[index], after, {
                      purpose: "record",
                      path: selectedPath,
                      record,
                      references: historical.references,
                      split,
                    })}
                  </>
                )}
              </section>
            );
          })}
        </>
      )
    ) : unchanged ? (
      unchangedReview(
        selectedPath.endsWith(".md") ? (
          historyComparison(undefined, after, {
            purpose: "record",
            path: selectedPath,
            record,
            references: historical.references,
            ...(owner?.path === selectedPath ? { pageTitle: owner.title } : {}),
            split: false,
          })
        ) : (
          <pre class="source">{after.toString("utf8")}</pre>
        ),
      )
    ) : (
      historyComparison(
        reading?.baseline !== undefined
          ? Buffer.from(reading.baseline)
          : reviewed
            ? Buffer.from(reviewed.contents)
            : before,
        after,
        {
          purpose: "record",
          path: selectedPath,
          record,
          ...(owner?.path === selectedPath ? { pageTitle: owner.title } : {}),
          ...(unit.parents[0] && !reading?.baseline && !reviewed
            ? {
                previousRecord: {
                  ...record,
                  history: {
                    ...record.history,
                    commit: unit.parents[0],
                    paths: files.logicalBefore,
                    imageId: (path: string) => files.logicalBefore.get(path)?.oid,
                  },
                },
              }
            : {}),
          references: historical.references,
          split,
          tooLarge,
        },
      )
    )
  ) : null;
  const workingCopy =
    reviewing && reading && context.workingDecision(selectedPath, unit.revision)
      ? context.index.reviewChange(selectedPath)
      : undefined;
  const confirmation =
    reviewing &&
    fileConfirmation(context, {
      path: selectedPath,
      digest,
      charter: change.charter,
      selection: { layout, commit: unit.revision, ...(query.task ? { task: query.task } : {}) },
      label: change.charter
        ? "Confirm authorship"
        : merge
          ? "Confirm merge changes"
          : !file.after
            ? "Confirm deletion"
            : !file.before
              ? "Confirm new file"
              : "Confirm changes",
    });
  return shell(
    context,
    reviewing ? recordTitle : title,
    task?.active ?? "review",
    <>
      {reviewing
        ? commitReviewContext(
            context.root,
            unit.revision,
            title,
            `File ${String(selected + 1)} of ${String(list.length)}`,
            {
              taskPaths: taskRecord
                ? []
                : (context.commitReviews.find((item) => item.revision === unit.revision)?.taskPaths ?? []),
              commitHref,
            },
          )
        : commitHeading}
      {protectedReview && (
        <>
          <p class="file-path">
            {selectedPath}{" "}
            {workingCopy &&
              (workingCopy.approved
                ? badge("Working copy confirmed", "approved", confirmationTitle(workingCopy))
                : badge("Unstaged", "pending"))}
            {!merge &&
              (!file.before ? badge("New file", "pending") : !file.after ? badge("Deleted file", "pending") : null)}
          </p>
          {change.previouslyConfirmedResult && (
            <p class="notice">
              You confirmed the same final contents from a different starting version. This comparison needs
              confirmation.
            </p>
          )}
          {!merge && mode && <p>{mode}</p>}
        </>
      )}
      {protectedReview ? (
        <div class="review-document" {...immutableDocument}>
          {recordPane(
            reviewPanel(comparison, reading, {
              ...(workingCopy
                ? { alternate: reviewLocation(context, { path: selectedPath, fromCommit: unit.revision }, layout) }
                : {}),
              layout:
                !tooLarge && !binary && !unchanged && (merge || (before && after && !same))
                  ? diffLayout(base, split)
                  : null,
            }),
            navigation,
          )}
        </div>
      ) : (
        workspace(
          <>
            <div class="actions">{diffLayout(base, split)}</div>
            <section class="panel commit-file" data-commit-file={selectedPath}>
              <div class="panel-heading">
                <h2>{selectedPath}</h2>
                {!file.before ? badge("New file", "pending") : !file.after ? badge("Deleted file", "pending") : null}
              </div>
              {commitFileActions(file, unit.revision)}
              {mode && <p class="file-path">{mode}</p>}
              <div class="commit-file-body">
                {commitFileDiff(file, before, after, {
                  commit: unit.revision,
                  split,
                  ...(query.context ? { context: query.context } : {}),
                  loaded: query.load === "1",
                  location,
                })}
              </div>
            </section>
          </>,
        )
      )}
      {protectedReview && !markdownFile && (
        <div class="actions">
          {merge
            ? merge.parents.map(({ file }, index) => {
                const parent = unit.parents[index];
                return parent && recordedFile(file) ? (
                  <a
                    key={index}
                    href={routeURL(Route.HistoryFile, { commit: parent, path: selectedPath, side: "after" })}
                  >
                    Download parent {index + 1}
                  </a>
                ) : null;
              })
            : file.before &&
              file.before.mode !== "160000" && (
                <a href={routeURL(Route.HistoryFile, { commit: unit.revision, path: selectedPath, side: "before" })}>
                  Download previous file
                </a>
              )}
          {file.after && file.after.mode !== "160000" && (
            <a href={routeURL(Route.HistoryFile, { commit: unit.revision, path: selectedPath, side: "after" })}>
              Download current file
            </a>
          )}
        </div>
      )}
      {reading?.form}
      {reading ? reading.whenNotReviewing(confirmation) : confirmation}
    </>,
    { parents: trail },
  );
}
