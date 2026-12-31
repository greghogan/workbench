import { createHash, randomUUID } from "node:crypto";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { isRecord } from "../runtime/values.mjs";
import { validReviewPassage, type ReviewPassage } from "./review-passage.js";
export const idPattern = /^[0-9a-f-]{36}$/;
export const hashPattern = /^[a-f0-9]{64}$/;
export const reviewHash = (text: string) => createHash("sha256").update(text).digest("hex");

export interface DocumentComment {
  id?: string;
  text: string;
  version: string;
  passage?: ReviewPassage;
}
export const commentListVersion = (comments: readonly DocumentComment[]) => reviewHash(JSON.stringify(comments));
export const commentId = (comment: DocumentComment, index: number) => comment.id ?? `legacy-${String(index)}`;
export type DraftChange =
  | { action: "add"; comments: readonly DocumentComment[] }
  | { action: "submit"; pending?: readonly (string | null)[]; comments: readonly DocumentComment[] }
  | { action: "clear" }
  | { action: "remove"; comment: string }
  | { action: "edit"; comment: string; text: string };
export const validString = (value: unknown, max: number): value is string =>
  typeof value === "string" && Buffer.byteLength(value) <= max && !value.includes("\0");
function commentFields(value: unknown): value is DocumentComment {
  return (
    isRecord(value) &&
    (value.id === undefined || (typeof value.id === "string" && idPattern.test(value.id))) &&
    validString(value.text, 8192) &&
    validString(value.version, 64) &&
    hashPattern.test(value.version) &&
    (value.passage === undefined || validReviewPassage(value.passage))
  );
}
export function commentsFields(value: unknown): value is DocumentComment[] {
  return Array.isArray(value) && value.length <= 64 && value.every(commentFields);
}
/** A repeated POST may have lost only the reply. Compare the effect under
 * the store lock and never replay a write over another editor's changes. */
export function alreadyApplied(comments: DocumentComment[], before: string, change: DraftChange) {
  if (change.action === "add" && change.comments.length > 0) {
    const offset = comments.length - change.comments.length;
    return (
      offset >= 0 &&
      commentListVersion(comments.slice(0, offset)) === before &&
      change.comments.every((added, index) => {
        const saved = comments[index + offset];
        return (
          saved?.text === added.text &&
          saved.version === added.version &&
          JSON.stringify(saved.passage) === JSON.stringify(added.passage)
        );
      })
    );
  }
  if (change.action === "edit" || change.action === "remove") {
    if (!idPattern.test(change.comment)) return false;
    const saved = comments.find((comment) => comment.id === change.comment);
    return change.action === "remove" ? !saved : saved?.text === change.text;
  }
  return false;
}

/** The store checks revisions and replays under the lock. A rejected edit must leave the draft intact. */
export function changeComments(
  comments: readonly DocumentComment[],
  change: Exclude<DraftChange, { action: "clear" }>,
  newId: () => string = randomUUID,
): DocumentComment[] {
  if (change.action === "add" || change.action === "submit") {
    if (change.action === "submit" && !comments.length && !change.comments.length)
      throw new InvalidInput("Add a comment before submitting a review");
    const combined = [...comments, ...change.comments.map((comment) => ({ ...comment, id: newId() }))];
    if (!commentsFields(combined)) throw new InvalidInput("Invalid document review comments (up to 64 per review)");
    return combined;
  }

  const index = comments.findIndex((comment, position) => commentId(comment, position) === change.comment);
  const comment = comments[index];
  if (!comment) throw new StateConflict("The draft comments changed. Refresh the document before changing a comment.");
  const result = [...comments];
  if (change.action === "remove") {
    result.splice(index, 1);
    return result;
  }
  if (!change.text.trim() || !validString(change.text, 8192)) throw new InvalidInput("Enter a valid comment");
  result[index] = { ...comment, text: change.text };
  return result;
}
