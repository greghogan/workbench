import { checkoutStateId } from "../../core/projects/project-registry.js";
import { workbenchCommand } from "../../core/distribution/launcher-identity.js";
import {
  reviewReference,
  DocumentReviewStore,
  displayedReviewContents,
  documentReviewKey,
  documentReviewLimit,
  reviewHash,
  readingVersion,
  type DocumentComment,
  type ReviewDocumentVersion,
} from "../../core/review/document-reviews.js";
import { InvalidInput, StateConflict } from "../../core/runtime/input-errors.js";
import { readReviewPassage } from "../../core/review/review-passage.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import { routeURL } from "../routes/locations.js";
import { contentDigest, previewLimit } from "../../core/records/record-service.js";
import { ownedFileBytes } from "../../core/collections/collection-files.js";
import { readGitObjects } from "../../core/git/git-snapshot.js";
import { isSvg } from "../documents/document-image.js";
import { posix } from "node:path";
import {
  commentArguments,
  reviewWorkflow,
  type ReviewWorkflow,
  type CommentScope,
} from "../../core/review/review-workflow.js";
import { markdownImages } from "../../core/records/markdown-links.js";

export type ReadingWorkflow = `/${ReviewWorkflow}`;

export function readingWorkflow(reference: string, isBacklog?: (id: string) => boolean | undefined): ReadingWorkflow {
  return `/${reviewWorkflow(reference, isBacklog)}`;
}

const inlineImageBudget = 512 * 1024;

export function agentInstruction(selection: string | CommentScope, root: string): string {
  const launcher = workbenchCommand(root);
  const command = launcher + " review comments ";
  if (typeof selection === "string")
    return `Read my comments with \`${command}${selection}\`, reply in chat, then run \`${launcher} review addressed ${selection}\`.`;
  const checkout = checkoutStateId(root);
  if (!checkout) throw new StateConflict("The checkout containing these reviews is no longer registered");
  const args = commentArguments({ ...selection, checkout }).join(" ");
  return `Read all comments from Plans and Reviews with \`${command}${args}\`, reply in chat for each review, and run \`${launcher} review addressed REVIEW-ID\` for each one you resolve. Tell me which reviews remain open and why.`;
}

export type ReadingReviewResult =
  | { kind: "draft"; key: string; comments: DocumentComment[]; mode?: { id: string; version: string } | null }
  | { kind: "submitted"; instruction?: string; redirect: string }
  | { kind: "inspect"; comments: DocumentComment[] }
  | { kind: "closed" };

export class ReadingReviews {
  readonly store: DocumentReviewStore;
  private readonly versions = new WeightedCache<ReviewDocumentVersion>(8 * 1024 * 1024, 128);
  private readonly images = new WeightedCache<string>(4 * 1024 * 1024);
  private lastPresentation = 0;
  constructor(private readonly root: string) {
    this.store = new DocumentReviewStore(root);
  }
  presentation(document: Pick<ReviewDocumentVersion, "unit" | "target">, confirmedAt?: string) {
    return this.store.presentation(documentReviewKey(document), confirmedAt);
  }
  retainedImage(unit: string, target: string, path: string, digest: string, instance?: string): Buffer | undefined {
    const key = documentReviewKey({ unit, target, ...(instance ? { instance } : {}) });
    const { baseline, draft } = this.store.presentation(key);
    for (const saved of [baseline, draft?.version]) {
      if (saved?.attachments?.[path] !== digest) continue;
      const contents = saved.images?.[path];
      if (contents !== undefined) return Buffer.from(contents, "base64");
      if (unit === "plan") return readGitObjects(this.root, [digest], previewLimit).get(digest);
    }
    const contents = this.images.get(JSON.stringify([key, path, digest]));
    return contents === undefined ? undefined : Buffer.from(contents, "base64");
  }
  private capturedImages(version: Omit<ReviewDocumentVersion, "seen">): Record<string, string> | undefined {
    if (!version.attachments || !version.contents.includes("![")) return;
    const images: Record<string, string> = {};
    let remaining = inlineImageBudget;
    const key = documentReviewKey(version);
    const previews = new Map<string, { digest: string; image: string; cached: string | undefined }>();
    for (const source of markdownImages(version.contents)) {
      let path: string;
      try {
        const relative = decodeURIComponent(source);
        if (/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(relative)) continue;
        path =
          version.unit === "plan"
            ? posix.normalize(relative).replace(/^files\//, "")
            : posix.normalize(posix.join(posix.dirname(version.target), relative));
      } catch {
        continue;
      }
      const digest = version.attachments[path];
      if (!digest || !isSvg(path) || previews.has(path)) continue;
      const image = JSON.stringify([key, path, digest]);
      previews.set(path, { digest, image, cached: this.images.get(image) });
    }

    let planImages: Map<string, Buffer | undefined> | undefined;
    if (version.unit === "plan") {
      const missing = new Set<string>();
      for (const { cached, digest } of previews.values())
        if (cached === undefined && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(digest)) missing.add(digest);
      try {
        const maximum = Math.floor(inlineImageBudget / 4) * 3;
        // Reserve encoded bytes in display order, including each use of a shared
        // blob. Missing and oversized files consume none of the document budget.
        planImages = readGitObjects(
          this.root,
          [...missing],
          maximum,
          missing.size <= 1
            ? {}
            : {
                omitOversized: true,
                retainedBytes: maximum,
                selectBySize: (sizes) => {
                  let budget = inlineImageBudget;
                  const selected = new Set<string>();
                  for (const { cached, digest } of previews.values()) {
                    const size = sizes.get(digest);
                    const length = cached?.length ?? (size === undefined ? Infinity : 4 * Math.ceil(size / 3));
                    if (length > budget) continue;
                    budget -= length;
                    if (cached === undefined) selected.add(digest);
                  }
                  return selected;
                },
              },
        );
      } catch {
        // A lost object store must not discard already captured images.
      }
    }
    for (const [path, { digest, image, cached }] of previews) {
      let contents = cached;
      if (contents === undefined) {
        try {
          const bytes =
            version.unit === "plan"
              ? planImages?.get(digest)
              : ownedFileBytes(this.root, path, Math.floor((remaining * 3) / 4));
          if (!bytes || (version.unit !== "plan" && contentDigest(bytes) !== digest)) continue;
          contents = bytes.toString("base64");
          this.images.set(image, contents, retainedBytes(contents));
        } catch {
          // The exact preview may have changed, disappeared, or exceeded the retained size limit.
          continue;
        }
      }
      if (contents.length > remaining) continue;
      images[path] = contents;
      remaining -= contents.length;
      if (!remaining) break;
    }
    return Object.keys(images).length ? images : undefined;
  }
  present(
    version: Omit<ReviewDocumentVersion, "seen">,
  ): { token: string; images?: Record<string, string> } | undefined {
    if (
      Buffer.byteLength(version.contents) > documentReviewLimit ||
      Buffer.byteLength(version.previous ?? "") > documentReviewLimit
    )
      return;
    const seen = Math.max(Date.now(), this.lastPresentation + 0.001);
    this.lastPresentation = seen;
    const token = reviewHash(JSON.stringify([seen, version]));
    const images = this.capturedImages(version);
    const captured = { ...version, seen, ...(images ? { images } : {}) };
    if (!this.versions.set(token, captured, retainedBytes(captured) + 4096)) return;
    return { token, ...(images ? { images } : {}) };
  }
  private version(token: string, key: string): ReviewDocumentVersion {
    const version = this.versions.get(token);
    if (!version || documentReviewKey(version) !== key)
      throw new StateConflict("The displayed document version expired. Refresh the page before reviewing it.");
    return version;
  }
  action(form: URLSearchParams, workflow = readingWorkflow): ReadingReviewResult {
    const action = form.get("operation"),
      key = form.get("key") ?? "",
      draftId = form.get("draft") ?? "",
      token = form.get("token") ?? "";
    if (action === "inspect") return { kind: "inspect", comments: this.store.editable(draftId).comments };
    if (action === "revise") {
      const revised = this.store.revise(draftId, form.getAll("note"));
      return this.submitted(revised, revised.destination?.location ?? revised.version.location, workflow);
    }
    if (action === "close") {
      this.store.close(draftId);
      return { kind: "closed" };
    }
    if (action === "start") {
      const draft = this.store.begin(this.version(token, key));
      return this.draftResult(key, draft);
    }
    const expected = {
      id: draftId,
      version: form.get("draft_version") ?? "",
      commentsVersion: form.get("comments_version") ?? "",
    };
    const removed = form.get("remove_comment"),
      edited = form.get("edit_comment");
    const selected = removed ?? edited;
    if (selected !== null) {
      const result = this.store.update(
        key,
        expected,
        removed !== null
          ? { comment: selected, action: "remove" }
          : { comment: selected, action: "edit", text: form.get("edited_comment")?.trim() ?? "" },
      );
      if (!result || !("draftComments" in result)) throw new Error("Draft mutation returned no comments");
      return { kind: "draft", key, comments: result.draftComments };
    }
    if (action === "clear") {
      this.store.update(key, expected, { action });
      return { kind: "draft", key, comments: [], mode: null };
    }
    if (action !== "update" && action !== "add-passage" && action !== "submit")
      throw new InvalidInput("Unknown document review action");
    const whole = action === "submit" ? form.get("comment")?.trim() : undefined;
    const anchored = form.get("passage_comment")?.trim();
    if (action === "add-passage" && !anchored) throw new InvalidInput("Enter a comment");
    const draft = this.store.draft(key);
    const comments: DocumentComment[] = [];
    if (draft?.id === draftId) {
      if (whole) comments.push({ text: whole, version: reviewHash(displayedReviewContents(draft.version)) });
      if (anchored) comments.push(this.passageComment(form, anchored, token, key, draft.version));
    }
    if (action === "update") {
      return this.draftResult(key, this.store.begin(this.version(token, key), expected, comments));
    }
    const result = this.store.update(
      key,
      expected,
      action === "submit"
        ? {
            action,
            comments,
            pending: [
              whole ?? "",
              anchored ?? "",
              anchored ? form.get("passage") : null,
              anchored ? form.get("anchor_version") : null,
            ],
          }
        : { action: "add", comments },
    );
    if (!result) throw new Error("Review mutation returned no result");
    if ("draftComments" in result) return { kind: "draft", key, comments: result.draftComments };
    const presented = this.versions.get(token);
    const location = presented && documentReviewKey(presented) === key ? presented.location : result.version.location;
    return this.submitted(result, location, workflow);
  }
  private submitted(
    result: ReturnType<DocumentReviewStore["get"]>,
    location: string,
    workflow: typeof readingWorkflow,
  ): ReadingReviewResult {
    const source = new URL(location, "http://workbench.invalid").searchParams;
    const scope = source.get("scope");
    const collection = source.get("collection") ?? result.version.collection;
    const redirect = routeURL(
      workflow(reviewReference(result.version)),
      source.get("all") === "1" ? { all: "1" } : collection ? { collection } : scope ? { scope } : {},
    );
    return {
      kind: "submitted",
      redirect,
      ...(result.comments.length ? { instruction: agentInstruction(result.id, this.root) } : {}),
    };
  }
  private draftResult(key: string, draft: ReturnType<DocumentReviewStore["begin"]>): ReadingReviewResult {
    return {
      kind: "draft",
      key,
      comments: draft.comments,
      mode: { id: draft.id, version: readingVersion(draft.version) },
    };
  }
  private passageComment(
    form: URLSearchParams,
    text: string,
    token: string,
    key: string,
    draft: ReviewDocumentVersion,
  ): DocumentComment {
    const passage = readReviewPassage(form.get("passage") ?? "");
    if (!passage) throw new InvalidInput("Select a passage before adding a passage comment");
    const displayed = form.get("anchor_version");
    const version = displayed === readingVersion(draft) ? draft : this.version(token, key);
    if (displayed !== readingVersion(version)) throw new StateConflict("The passage changed. Select the text again.");
    const source = passage.side === "before" ? version.previous : version.contents;
    if (source === undefined) throw new InvalidInput("This comparison side is unavailable");
    return {
      text,
      version: reviewHash(source),
      passage,
    };
  }
}
