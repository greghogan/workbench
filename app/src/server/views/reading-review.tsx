import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import type { ReadingWorkflow } from "../review/reading-reviews.js";
import type { workflowWindow } from "./workflow-pages.js";
import type { ComponentChildren } from "preact";
import { renderToString } from "preact-render-to-string";
import {
  commentListVersion,
  commentId,
  documentReviewKey,
  reviewHash,
  readingVersion,
  type DocumentComment,
  type ReviewDocumentVersion,
} from "../../core/review/document-reviews.js";
import type { ViewContext } from "../workspace/view-context.js";
import { projectPath } from "../routes/project-paths.js";
import { Route } from "../routes/routes.js";
import { sourceQuery } from "../routes/sources.js";
import { liveReadingDigest } from "../review/reading-status.js";
import { readingWorkflow, agentInstruction, type ReadingReviewResult } from "../review/reading-reviews.js";
import { timeTag } from "./record-content.js";
import { submitButton } from "./components.js";

const readingFormId = (key: string) => "reading-form-" + key;

function draftComments(comments: readonly DocumentComment[], formId: string) {
  return (
    <section class="reading-draft-comments" data-reading-comments-list="" aria-label="Draft comments">
      {comments.map((comment, position) => (
        <div
          class="reading-comment"
          key={commentId(comment, position)}
          data-reading-note={comment.passage ? JSON.stringify(comment.passage) : undefined}
          data-reading-comment-id={commentId(comment, position)}
          data-reading-note-version={comment.passage ? comment.version : undefined}
        >
          <button
            form={formId}
            name="remove_comment"
            value={commentId(comment, position)}
            type="submit"
            class="secondary icon-button reading-comment-remove"
            aria-label={"Remove comment " + String(position + 1)}
            title="Remove comment"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path d="m4 4 8 8m0-8-8 8" fill="none" stroke="currentColor" stroke-width="1.5" />
            </svg>
          </button>
          {comment.passage && <blockquote data-reading-original-passage="">{comment.passage.quote}</blockquote>}
          <button
            type="button"
            form={formId}
            class="reading-comment-text"
            data-reading-edit={commentId(comment, position)}
            title="Edit comment"
          >
            <span class="sr-only">Edit comment: </span>
            <span data-reading-comment-text="">{comment.text}</span>
          </button>
        </div>
      ))}
    </section>
  );
}

export function readingReviewResponse(result: ReadingReviewResult) {
  return result.kind === "draft"
    ? {
        kind: result.kind,
        comments: renderToString(draftComments(result.comments, readingFormId(result.key))),
        version: commentListVersion(result.comments),
        mode: result.mode,
      }
    : result;
}

export function readingReview(
  context: ViewContext,
  document: Omit<ReviewDocumentVersion, "location" | "seen">,
  confirmedAt?: string,
  freshness = true,
  visible: "comparison" | "fixed-comparison" | "current" | "previous" = "comparison",
) {
  const reviews = context.readingReviews;
  const key = documentReviewKey(document);
  const state = reviews?.store.presentation(key, confirmedAt);
  const reading = visible === "comparison" ? state?.baseline : undefined;
  const displayed = {
    ...document,
    ...(reading === undefined ? {} : { previous: reading.contents }),
  };
  if (visible === "current") Reflect.deleteProperty(displayed, "previous");
  const token = reviews?.present({ ...displayed, location: projectPath(context.requestLocation ?? Route.Charters) });
  const version = reviewHash(document.contents);
  const selectionVersion = readingVersion(displayed);
  const draft = token ? state?.draft : undefined;
  const stale = draft && readingVersion(draft.version) !== selectionVersion;
  const formId = readingFormId(key);
  const start = token && (
    <button
      form={formId}
      name="operation"
      value="start"
      type="submit"
      class="button secondary"
      data-reading-inactive={formId}
      hidden={!!draft}
    >
      Start review
    </button>
  );
  const storage = document.unit === "plan" ? "plan" : "working";
  const liveVersion = freshness ? liveReadingDigest(context, storage, document.target) : undefined;
  const form = token && (
    <div class={draft ? "reading-review" : undefined} data-reading-review="" tabIndex={-1}>
      <form
        id={formId}
        data-reading-form=""
        data-reading-comments={draft?.comments.length ? "" : undefined}
        action={projectPath(Route.DocumentReview)}
        method="post"
      >
        <input type="hidden" name="csrf" value={context.csrf} />
        <input type="hidden" name="key" value={key} />
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="version" value={selectionVersion} />
        <input type="hidden" name="anchor_version" value={selectionVersion} />
        <input type="hidden" name="draft_version" value={draft ? readingVersion(draft.version) : ""} />
        <input type="hidden" name="draft" value={draft ? draft.id : ""} />
        <input type="hidden" name="comments_version" value={commentListVersion(draft?.comments ?? [])} />
        <input type="hidden" name="passage" value="" />
        <div data-reading-draft="" hidden={!draft}>
          <p class="notice" data-reading-stale="" hidden={!stale}>
            This draft covers an earlier presentation. Review this version to advance it.
          </p>
          {draftComments(draft?.comments ?? [], formId)}
          <template data-reading-comment-editor="">
            <div class="form-grid reading-comment-editor" id={formId + "-comment-editor"}>
              <textarea form={formId} aria-label="Edit comment" name="edited_comment" rows={2} maxLength={8192} />
              <div class="actions">
                <button form={formId} type="button" class="button secondary" data-reading-cancel-edit="">
                  Cancel
                </button>
                <button form={formId} name="edit_comment" type="submit" class="button primary">
                  Save comment
                </button>
              </div>
            </div>
          </template>
          <div class="form-grid reading-editor" id={formId + "-editor"} data-reading-editor="" hidden>
            <textarea
              form={formId}
              aria-label="Passage comment"
              name="passage_comment"
              rows={2}
              maxLength={8192}
              data-reading-anchor={draft && !stale ? "" : undefined}
            />
            <div class="actions">
              <button form={formId} type="button" class="button secondary" data-reading-cancel-passage="">
                Cancel
              </button>
              <button
                form={formId}
                name="operation"
                value="add-passage"
                type="submit"
                class="button primary"
                aria-keyshortcuts="Shift+Enter"
              >
                Add comment
              </button>
            </div>
          </div>
          <div class="form-grid">
            <label for={formId + "-document"}>Whole-document comments</label>
            <textarea id={formId + "-document"} name="comment" rows={2} maxLength={8192} />
          </div>
          <div class="actions document-actions">
            <button name="operation" value="clear" type="submit" class="button secondary">
              Clear review
            </button>
            <button
              name="operation"
              value="update"
              type="submit"
              class="button secondary"
              data-reading-stale=""
              hidden={!stale}
            >
              Review this version
            </button>
            <button name="operation" value="submit" type="submit" class="button primary">
              Submit review
            </button>
          </div>
        </div>
      </form>
      <output class="muted reading-status" data-reading-status=""></output>
    </div>
  );
  return {
    baseline: reading?.contents,
    baselineAttachments: reading?.attachments,
    form,
    start,
    whenNotReviewing: (controls: ComponentChildren) =>
      token && controls ? (
        <div data-reading-inactive={formId} hidden={!!draft}>
          {controls}
        </div>
      ) : (
        controls
      ),
    wrap: (contents: ComponentChildren) => (
      <div
        data-reading-content={key}
        data-reading-after={token ? version : undefined}
        data-reading-before={token && displayed.previous !== undefined ? reviewHash(displayed.previous) : undefined}
        data-reading-side={visible === "previous" ? "before" : undefined}
        data-live-document={liveVersion}
        data-reading-target={liveVersion ? document.target : undefined}
        data-reading-storage={liveVersion ? storage : undefined}
        data-static-document={freshness ? undefined : ""}
      >
        {contents}
      </div>
    ),
  };
}

export function openReadingReviews(
  context: Pick<ViewContext, "readingReviews" | "includesWorkflow" | "taskState">,
  workflow: ReadingWorkflow = Route.Reviews,
) {
  const snapshot = context.readingReviews?.store.openSummaries();
  return {
    revision: snapshot?.revision,
    reviews: (snapshot?.reviews ?? [])
      .filter(
        ({ scope, collection, location }) =>
          context.includesWorkflow(scope, collection) &&
          readingWorkflow(location, (id) => context.taskState(id) === TaskLifecycle.Planned) === workflow,
      )
      .reverse(),
  };
}

export function awaitingAgent(
  context: ViewContext,
  windows: ReturnType<typeof workflowWindow>,
  open: ReturnType<typeof openReadingReviews>["reviews"],
  revision?: string,
  workflow: ReadingWorkflow = Route.Reviews,
) {
  if (!open.length) return null;
  const window = windows("agent", open, ({ id }) => id);
  const { scope, collection, all } = sourceQuery(context);
  return (
    <section
      aria-label="Awaiting agent"
      data-task-window={window.key}
      data-task-through={window.through}
      data-list-revision={window.revision}
    >
      <div class="panel-heading reading-instructions">
        <h2>Awaiting agent</h2>
        {open.length > 128 ? (
          <form method="post" action={projectPath(Route.DocumentReview)} data-reading-form="">
            <input type="hidden" name="csrf" value={context.csrf} />
            <input type="hidden" name="operation" value="copy-all" />
            <input type="hidden" name="reading_revision" value={revision} />
            <input type="hidden" name="workflow" value={workflow} />
            {scope && <input type="hidden" name="scope" value={scope} />}
            {collection && <input type="hidden" name="collection" value={collection} />}
            {all && <input type="hidden" name="all" value={all} />}
            {submitButton("Copy all instructions", { secondary: true })}
          </form>
        ) : (
          <button type="button" class="button secondary" data-reading-copy={agentInstruction(open.map(({ id }) => id))}>
            Copy all instructions
          </button>
        )}
      </div>
      {window.previous}
      <div data-task-items="">
        {window.visible.map(({ id, location, title, count, submitted }) => (
          <article class="panel record-row" key={id} data-task-node={id}>
            <h3>
              <a href={location}>{title}</a>
            </h3>
            <p class="muted">
              {count} {count === 1 ? "comment" : "comments"} · {timeTag(submitted)}
            </p>
            <div class="actions">
              <button type="button" class="button secondary" data-reading-copy={agentInstruction([id])}>
                Copy instruction
              </button>
              <form method="post" action={projectPath(Route.DocumentReview)} data-reading-form="">
                <input type="hidden" name="csrf" value={context.csrf} />
                <input type="hidden" name="draft" value={id} />
                <input type="hidden" name="operation" value="close" />
                {submitButton("Close review")}
              </form>
            </div>
          </article>
        ))}
      </div>
      {window.loader}
    </section>
  );
}
