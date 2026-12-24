import { partitionComments } from "../../core/review/review-workflow.js";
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
import { sourceQuery, sourceURL } from "../routes/sources.js";
import { currentDocument, immutableDocument } from "./document-freshness.js";
import { agentInstruction, type ReadingReviewResult, type ReadingReviews } from "../review/reading-reviews.js";
import { timeTag } from "./record-content.js";
import { submitButton } from "./components.js";
import { svgSize, type SvgSize } from "../documents/document-image.js";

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

export function reviewComparison(
  reading:
    { baseline?: string | undefined; baselineAttachments?: Readonly<Record<string, string>> | undefined } | undefined,
  contents: string | undefined,
  attachments: Readonly<Record<string, string>> = {},
): "unavailable" | "unchanged" | "changed" {
  if (reading?.baseline === undefined || contents === undefined) return "unavailable";
  const previous = reading.baselineAttachments ?? {};
  return reading.baseline === contents &&
    Object.keys(previous).length === Object.keys(attachments).length &&
    Object.entries(attachments).every(([path, digest]) => Object.hasOwn(previous, path) && previous[path] === digest)
    ? "unchanged"
    : "changed";
}

export function unchangedReview(document: ComponentChildren) {
  return (
    <>
      <p class="notice">No changes since the last review.</p>
      {document}
    </>
  );
}

export function readingReviewResponse(result: ReadingReviewResult) {
  if (result.kind === "inspect")
    return {
      kind: result.kind,
      editor: renderToString(
        <fieldset>
          <legend>Submitted comments</legend>
          {result.comments.map(({ text, passage }, index) => (
            <div>
              {passage && <blockquote>{passage.quote}</blockquote>}
              <label>
                {passage ? "Passage" : "Whole document"} · Comment {index + 1}
                <textarea name="note" rows={4} required maxLength={8192}>
                  {text}
                </textarea>
              </label>
            </div>
          ))}
          <p class="muted">Submitting changes replaces this review and copies a new instruction for the agent.</p>
          <div class="actions">
            <button type="reset" class="button secondary">
              Cancel
            </button>
            <button type="submit" name="operation" value="revise">
              Submit review
            </button>
          </div>
        </fieldset>,
      ),
    };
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
  {
    confirmedAt,
    state: capturedState,
    freshness = true,
    visible = "comparison",
  }: {
    confirmedAt?: string | undefined;
    state?: ReturnType<ReadingReviews["presentation"]> | undefined;
    freshness?: boolean;
    visible?: "comparison" | "fixed-comparison" | "current" | "previous";
  } = {},
) {
  const reviews = context.readingReviews;
  const key = documentReviewKey(document);
  const state = capturedState ?? reviews?.presentation(document, confirmedAt);
  const reading = visible === "comparison" ? state?.baseline : undefined;
  const displayed = {
    ...document,
    ...(reading === undefined ? {} : { previous: reading.contents }),
  };
  if (visible === "current") Reflect.deleteProperty(displayed, "previous");
  const presented = reviews?.present({
    ...displayed,
    location: projectPath(context.requestLocation ?? Route.Charters),
  });
  const token = presented?.token;
  const imageSizes = new Map<string, SvgSize>();
  for (const [attachments, images] of [
    [displayed.attachments, presented?.images],
    [reading?.attachments, reading?.images],
  ] as const) {
    if (!attachments || !images) continue;
    for (const [path, contents] of Object.entries(images)) {
      const version = attachments[path];
      if (!version || imageSizes.has(version)) continue;
      const size = svgSize(Buffer.from(contents, "base64"));
      if (size) imageSizes.set(version, size);
    }
  }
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
                disabled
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
            <button
              name="operation"
              value="submit"
              type="submit"
              class="button primary"
              disabled={!draft?.comments.length}
            >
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
    imageSizes,
    form,
    start,
    workingCopy: (href: string, checked: boolean) => (
      <label class="check-row">
        <input
          type="checkbox"
          role="switch"
          id={formId + "-working-copy"}
          checked={checked}
          disabled={!!draft}
          data-working-copy={href}
          form={formId}
        />
        Show working copy
      </label>
    ),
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
        {...(freshness
          ? currentDocument(
              context,
              storage,
              document.target,
              visible === "fixed-comparison" ? document.instance : undefined,
            )
          : immutableDocument)}
      >
        {contents}
      </div>
    ),
  };
}

export function openReadingReviews(
  context: Pick<ViewContext, "readingReviews" | "includesWorkflow" | "reviewInPlans">,
  workflow: ReadingWorkflow = Route.Reviews,
) {
  const snapshot = context.readingReviews?.store.openSummaries();
  const groups = partitionComments(snapshot?.reviews ?? [], context.includesWorkflow, (id) =>
    context.reviewInPlans(id),
  );
  const total = groups.plans.length + groups.reviews.length;
  return {
    revision: snapshot?.revision,
    reviews: workflow === Route.Plans ? groups.plans : groups.reviews,
    other: workflow === Route.Plans ? Route.Reviews : Route.Plans,
    total,
  };
}

export function awaitingAgent(
  context: ViewContext,
  windows: ReturnType<typeof workflowWindow>,
  feedback: ReturnType<typeof openReadingReviews>,
) {
  const { reviews: open, total, other } = feedback;
  if (!total) return null;
  const window = windows("agent", open, ({ id }) => id);
  const { scope, collection } = sourceQuery(context);
  const project = scope && scope !== context.projects[0]?.id ? scope : undefined;
  return (
    <section
      aria-label="Awaiting agent"
      data-task-window={window.key}
      data-task-through={window.through}
      data-list-revision={window.revision}
    >
      <div class="panel-heading reading-instructions">
        <h2>Awaiting agent</h2>
        <button
          type="button"
          class="button secondary"
          data-reading-copy={agentInstruction(
            {
              ...(project ? { project } : {}),
              ...(collection ? { collection } : {}),
            },
            context.root,
          )}
        >
          Copy all instructions
        </button>
      </div>
      <p class="muted">
        {total} {total === 1 ? "review" : "reviews"} awaiting a reply in{" "}
        {collection ?? (project ? project + " and descendants" : "this checkout")}.{" "}
        {([Route.Plans, Route.Reviews] as const).map((route, index) => {
          const label =
            String(route === other ? total - open.length : open.length) +
            (route === Route.Plans ? " in Plans" : " in Reviews");
          return (
            <>
              {index > 0 && " · "}
              {route === other && total > open.length ? <a href={sourceURL(context, route)}>{label}</a> : label}
            </>
          );
        })}
      </p>
      {window.previous}
      <div data-task-items="">
        {window.visible.map(({ id, location, title, count, submitted }) => (
          <article class="panel record-row" id={"review-" + id} key={id} data-task-node={id}>
            <h3>
              <a href={location}>{title}</a>
            </h3>
            <p class="muted">
              {count} {count === 1 ? "comment" : "comments"} · {timeTag(submitted)}
            </p>
            <div class="actions">
              <button type="button" class="button secondary" data-reading-copy={agentInstruction(id, context.root)}>
                Copy instruction
              </button>
              <button
                type="submit"
                form={"edit-" + id}
                class="button secondary"
                name="operation"
                value="inspect"
                aria-expanded="false"
                aria-controls={"edit-" + id}
              >
                Open review
              </button>
              <form method="post" action={projectPath(Route.DocumentReview)} data-reading-form="">
                <input type="hidden" name="csrf" value={context.csrf} />
                <input type="hidden" name="draft" value={id} />
                <input type="hidden" name="operation" value="close" />
                {submitButton("Withdraw review")}
              </form>
            </div>
            <output data-reading-status=""></output>
            <form
              id={"edit-" + id}
              method="post"
              action={projectPath(Route.DocumentReview)}
              data-reading-form=""
              data-submitted-review=""
              hidden
            >
              <input type="hidden" name="csrf" value={context.csrf} />
              <input type="hidden" name="draft" value={id} />
              <div data-submitted-editor=""></div>
            </form>
          </article>
        ))}
      </div>
      {window.loader}
    </section>
  );
}
