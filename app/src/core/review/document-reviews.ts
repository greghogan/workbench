import { retargetReviewResource } from "./review-workflow.js";
import { checkoutRegistrationPath } from "../projects/checkout-identity.js";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { BoundedState } from "../storage/bounded-state.js";
import { withCacheLockSync } from "../storage/cache-lock.js";
import { checkoutStateId, ensureCheckoutStateId } from "../projects/project-registry.js";
import { userDirectory } from "../storage/storage.js";
import { InvalidInput, MissingResource, StateConflict } from "../runtime/input-errors.js";
import { isRecord } from "../runtime/values.mjs";
import { normalizedNumber, relativeRecordOwner } from "../records/record-identity.js";
import { inputStamp } from "../runtime/file-identity.js";
import { validReviewPassage, type ReviewPassage } from "./review-passage.js";

export const documentReviewLimit = 256 * 1024;
const maximumReviews = 2000;
const idPattern = /^[0-9a-f-]{36}$/;
const hashPattern = /^[a-f0-9]{64}$/;
export const reviewHash = (text: string) => createHash("sha256").update(text).digest("hex");

export function renamedReviewLocation(location: string, before: string, after: string): string {
  return retargetReviewResource(
    location,
    (identity) => (identity.startsWith(before + ":") ? after + identity.slice(before.length) : identity),
    [before, after],
  );
}

export interface ReviewDocumentVersion {
  unit: string;
  target: string;
  instance?: string;
  title: string;
  scope: string;
  collection: string;
  location: string;
  contents: string;
  previous?: string;
  attachments?: Record<string, string>;
  images?: Record<string, string>;
  previousOnly?: true;
  seen: number;
}
export interface DocumentComment {
  id?: string;
  text: string;
  version: string;
  passage?: ReviewPassage;
}
export const commentListVersion = (comments: readonly DocumentComment[]) => reviewHash(JSON.stringify(comments));
export const commentId = (comment: DocumentComment, index: number) => comment.id ?? `legacy-${String(index)}`;
export const displayedReviewContents = ({
  contents,
  previous,
  previousOnly,
}: {
  contents: string;
  previous?: string | undefined;
  previousOnly?: true | undefined;
}) => (previousOnly ? (previous ?? "") : contents);
interface DraftRevision {
  id: string;
  version: string;
  commentsVersion: string;
}
type DraftChange =
  | { action: "add"; comments: readonly DocumentComment[] }
  | { action: "submit"; pending?: readonly (string | null)[]; comments: readonly DocumentComment[] }
  | { action: "clear" }
  | { action: "remove"; comment: string }
  | { action: "edit"; comment: string; text: string };
export class DraftConflict extends StateConflict {
  constructor(
    readonly commentsVersion: string,
    readonly commentIds: string[],
  ) {
    super("The draft comments changed. Your text is still in the editor. Copy it before refreshing the document.");
  }
}
interface DocumentDraft {
  id: string;
  version: ReviewDocumentVersion;
  comments: DocumentComment[];
}
export interface SubmittedDocumentReview {
  submissionDigest?: string;
  id: string;
  version: Omit<ReviewDocumentVersion, "contents" | "previous" | "images"> & { digest: string };
  comments: DocumentComment[];
  submitted: string;
  closed?: string;
  destination?: { unit?: string; instance?: string; target: string; location: string; scope?: string };
}
/** A plan can keep its URL across approval. Use the current document identity to route its comments. */
export function reviewReference({
  unit,
  target,
  scope,
}: Pick<ReviewDocumentVersion, "unit" | "target" | "scope">): string {
  if (unit === "plan") return target.split("/").slice(0, 2).join("/");
  const path = target.split("/workbench/").at(-1) ?? target;
  const owner = relativeRecordOwner(path.replace(/^workbench\//, ""));
  const number = owner?.match(/\/TSK-([0-9A-Z]+)\.md$/)?.[1];
  return number ? scope + ":TSK-" + normalizedNumber(number) : "";
}

export interface OpenDocumentReview {
  reference: string;
  id: string;
  scope: string;
  collection: string;
  title: string;
  location: string;
  submitted: string;
  count: number;
}
function summaryStamp(summary: OpenDocumentReview) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        summary.id,
        summary.title,
        summary.scope,
        summary.collection,
        summary.location,
        summary.reference,
        summary.count,
        summary.submitted,
      ]),
    )
    .digest("hex");
}
function openSummary({ id, version, comments, submitted, destination }: SubmittedDocumentReview): OpenDocumentReview {
  return {
    id,
    title: version.title,
    reference: reviewReference({
      unit: destination?.unit ?? version.unit,
      target: destination?.target ?? version.target,
      scope: destination?.scope ?? version.scope,
    }),
    scope: destination?.scope ?? version.scope,
    collection: version.collection,
    location: destination?.location ?? version.location,
    count: comments.length,
    submitted,
  };
}
interface DocumentReviews {
  version: 1;
  drafts: Record<string, DocumentDraft>;
  baselines: Record<
    string,
    {
      contents: string;
      attachments?: Record<string, string>;
      images?: Record<string, string>;
      seen: number;
      submitted: number;
    }
  >;
  submitted: Record<string, SubmittedDocumentReview>;
}
type ReadingBaseline = DocumentReviews["baselines"][string];
interface DocumentReviewState {
  draft?: DocumentDraft;
  baseline?: ReadingBaseline;
}
interface ReviewLink {
  id: string;
  destination: NonNullable<SubmittedDocumentReview["destination"]>;
}
interface MoveTransaction {
  from: string;
  key: string;
  state: DocumentReviewState;
  links?: ReviewLink[];
}
interface SubmissionTransaction {
  key: string;
  state: DocumentReviewState;
  review: SubmittedDocumentReview;
}
type ReviewTransaction =
  SubmissionTransaction | MoveTransaction | { closed: SubmittedDocumentReview; replacement?: SubmittedDocumentReview };

export type ReviewTarget = Pick<ReviewDocumentVersion, "unit" | "target" | "instance">;
export const documentReviewKey = ({ unit, target, instance }: ReviewTarget) =>
  reviewHash(JSON.stringify(instance ? [unit, target, instance] : [unit, target]));
function reviewDestinationKey({ destination, version }: SubmittedDocumentReview) {
  return documentReviewKey(destination?.unit ? { ...destination, unit: destination.unit } : version);
}
export const readingVersion = (
  version: Pick<ReviewDocumentVersion, "contents" | "previous" | "attachments" | "previousOnly">,
) => reviewHash(JSON.stringify([version.contents, version.previous, version.attachments, version.previousOnly]));
function checkDraft(draft: DocumentDraft | undefined, expected: DraftRevision): asserts draft is DocumentDraft {
  if (draft?.id !== expected.id || readingVersion(draft.version) !== expected.version)
    throw new StateConflict("The document review draft changed. Refresh the document.");
  if (commentListVersion(draft.comments) !== expected.commentsVersion)
    throw new DraftConflict(commentListVersion(draft.comments), draft.comments.map(commentId));
}
const attachmentsValid = (value: unknown): boolean =>
  value === undefined ||
  (isRecord(value) &&
    Object.entries(value).every(([path, digest]) => validString(path, 4096) && validString(digest, 128)));
const validString = (value: unknown, max: number): value is string =>
  typeof value === "string" && Buffer.byteLength(value) <= max && !value.includes("\0");
const validTime = (value: unknown) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const imagesValid = (value: unknown) =>
  value === undefined || (isRecord(value) && Object.values(value).every((image) => validString(image, 512 * 1024)));
function versionMetadata(value: Record<string, unknown>): boolean {
  return (
    validString(value.unit, 2048) &&
    validString(value.target, 4096) &&
    (value.instance === undefined ||
      (typeof value.instance === "string" && /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(value.instance))) &&
    validString(value.title, 4096) &&
    validString(value.scope, 1024) &&
    validString(value.collection, 1024) &&
    validString(value.location, 8192) &&
    /^\/(?!\/)/.test(value.location) &&
    !value.location.includes("\\") &&
    validTime(value.seen) &&
    attachmentsValid(value.attachments) &&
    (value.previousOnly === undefined || value.previousOnly === true)
  );
}
function versionFields(value: unknown): value is ReviewDocumentVersion {
  return (
    isRecord(value) &&
    versionMetadata(value) &&
    validString(value.contents, documentReviewLimit) &&
    imagesValid(value.images) &&
    (value.previous === undefined || validString(value.previous, documentReviewLimit))
  );
}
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
function commentsFields(value: unknown): value is DocumentComment[] {
  return Array.isArray(value) && value.length <= 64 && value.every(commentFields);
}
/** A repeated POST may have lost only the reply. Compare the effect under
 * the store lock and never replay a write over another editor's changes. */
function alreadyApplied(comments: DocumentComment[], before: string, change: DraftChange) {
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

function decode(input: unknown): DocumentReviews {
  if (
    !isRecord(input) ||
    input.version !== 1 ||
    !isRecord(input.drafts) ||
    !isRecord(input.baselines) ||
    !isRecord(input.submitted) ||
    Object.keys(input.submitted).length > maximumReviews
  )
    throw new InvalidInput("Invalid document review state");
  const { drafts, baselines, submitted } = input;
  for (const key of new Set([...Object.keys(drafts), ...Object.keys(baselines)])) {
    draftState({ draft: drafts[key], baseline: baselines[key] }, key);
  }
  for (const [id, value] of Object.entries(submitted)) {
    if (submission(value).id !== id) throw new InvalidInput("Invalid submitted document review");
  }
  return input as unknown as DocumentReviews;
}

const reviewStatePath = (id: string) => join(userDirectory("state"), "document-reviews", id + ".json");
export function documentReviewStatePath(root: string): string | undefined {
  const id = checkoutStateId(root);
  return id ? reviewStatePath(id) : undefined;
}
export const ensureDocumentReviewStatePath = (root: string) => reviewStatePath(ensureCheckoutStateId(root));

function draftState(value: unknown, key: string): DocumentReviewState {
  if (!hashPattern.test(key) || !isRecord(value)) throw new InvalidInput("Invalid document review state");
  const draft = value.draft;
  if (
    draft !== undefined &&
    (!isRecord(draft) ||
      !validString(draft.id, 36) ||
      !idPattern.test(draft.id) ||
      !versionFields(draft.version) ||
      documentReviewKey(draft.version) !== key ||
      !commentsFields(draft.comments))
  )
    throw new InvalidInput("Invalid document review draft");
  const baseline = value.baseline;
  if (
    baseline !== undefined &&
    (!isRecord(baseline) ||
      !validString(baseline.contents, documentReviewLimit) ||
      !attachmentsValid(baseline.attachments) ||
      !validTime(baseline.seen) ||
      !validTime(baseline.submitted) ||
      !imagesValid(baseline.images))
  )
    throw new InvalidInput("Invalid document reading baseline");
  return value;
}

function validDestination(value: unknown): value is ReviewLink["destination"] {
  return (
    isRecord(value) &&
    validString(value.target, 4096) &&
    validString(value.location, 8192) &&
    (value.scope === undefined || validString(value.scope, 1024)) &&
    (value.unit === undefined || validString(value.unit, 4096)) &&
    (value.instance === undefined || validString(value.instance, 4096)) &&
    /^\/(?!\/)/.test(value.location) &&
    !value.location.includes("\\")
  );
}

function submission(value: unknown): SubmittedDocumentReview {
  if (
    !isRecord(value) ||
    !validString(value.id, 36) ||
    !idPattern.test(value.id) ||
    !isRecord(value.version) ||
    !versionMetadata(value.version) ||
    (value.submissionDigest !== undefined &&
      (!validString(value.submissionDigest, 64) || !hashPattern.test(value.submissionDigest))) ||
    !validString(value.version.digest, 64) ||
    !hashPattern.test(value.version.digest) ||
    !commentsFields(value.comments) ||
    !validString(value.submitted, 32) ||
    (value.closed !== undefined && !validString(value.closed, 32)) ||
    (value.destination !== undefined && !validDestination(value.destination))
  )
    throw new InvalidInput("Invalid submitted document review");
  return value as unknown as SubmittedDocumentReview;
}

function transaction(value: unknown): ReviewTransaction | undefined {
  if (value === undefined) return;
  if (!isRecord(value)) throw new InvalidInput("Invalid pending document review operation");
  if (value.closed !== undefined) {
    const closed = submission(value.closed);
    if (closed.closed === undefined) throw new InvalidInput("Pending review was not closed");
    if (value.replacement === undefined) return { closed };
    const replacement = submission(value.replacement);
    if (replacement.closed || replacement.id === closed.id || !replacement.comments.length)
      throw new InvalidInput("Invalid review revision");
    return { closed, replacement };
  }
  if (!validString(value.key, 64) || !hashPattern.test(value.key))
    throw new InvalidInput("Invalid pending document review submission");
  const state = draftState(value.state, value.key);
  if (typeof value.from === "string" && hashPattern.test(value.from) && value.from !== value.key) {
    const links = Array.isArray(value.links)
      ? (value.links as unknown[]).map((link): ReviewLink => {
          if (
            !isRecord(link) ||
            typeof link.id !== "string" ||
            !idPattern.test(link.id) ||
            !validDestination(link.destination)
          )
            throw new InvalidInput("Invalid review move");
          return { id: link.id, destination: link.destination };
        })
      : undefined;
    return { key: value.key, from: value.from, state, ...(links ? { links } : {}) };
  }
  const review = submission(value.review);
  if (documentReviewKey(review.version) !== value.key)
    throw new InvalidInput("The pending review belongs to a different document");
  return { key: value.key, state, review };
}

interface ReviewMove {
  before: ReviewTarget;
  after: ReviewTarget;
  location?: (previous: string, reviewId: string) => string;
}

export class DocumentReviewStore {
  private readonly journal = new BoundedState<ReviewTransaction | undefined>(
    () => this.journalPath,
    16 * 1024 * 1024,
    transaction,
    () => undefined,
  );
  private openSnapshot?: { revision: string; reviews: OpenDocumentReview[] };
  constructor(readonly root: string) {}

  private directoryPath?: string;
  private existingDirectory(): string | undefined {
    if (this.directoryPath) return this.directoryPath;
    const path = documentReviewStatePath(this.root)?.slice(0, -".json".length);
    if (path && existsSync(path)) this.directoryPath = path;
    return path;
  }
  private get directory(): string {
    const directory = this.existingDirectory();
    if (!directory) throw new InvalidInput("Local document review state is unavailable");
    return directory;
  }
  private get journalPath(): string {
    return join(this.directory, "pending.json");
  }
  private legacy(old: string) {
    return new BoundedState<DocumentReviews>(
      () => old,
      32 * 1024 * 1024,
      decode,
      () => ({ version: 1, drafts: {}, baselines: {}, submitted: {} }),
    ).read();
  }

  /** Updates may inspect a live checkout. Never migrate, replay or repair user
   * state just to check whether this executable understands its contents. */
  validateStoredReviews(): void {
    const directory = this.existingDirectory();
    if (!directory) return;
    if (existsSync(directory + ".json")) this.legacy(directory + ".json");
    this.journal.read();
    for (const kind of ["documents", "open", "history"]) {
      const path = join(directory, kind);
      if (!existsSync(path)) continue;
      for (const name of readdirSync(path)) {
        if (!name.endsWith(".json")) continue;
        const key = name.slice(0, -5);
        if (kind === "documents") this.document(key).read();
        else this.entry(key, kind === "open").read();
      }
    }
  }

  private migrateLegacy(): void {
    const old = this.directory + ".json";
    if (!existsSync(old)) return;
    const legacy = this.legacy(old);
    for (const key of new Set([...Object.keys(legacy.drafts), ...Object.keys(legacy.baselines)])) {
      const draft = legacy.drafts[key];
      const baseline = legacy.baselines[key];
      this.document(key).write({ ...(draft ? { draft } : {}), ...(baseline ? { baseline } : {}) });
    }
    for (const entry of Object.values(legacy.submitted)) this.writeSubmission(entry);
    renameSync(old, old + ".migrated");
  }
  private document(key: string): BoundedState<DocumentReviewState> {
    if (!hashPattern.test(key)) throw new InvalidInput("Invalid document review identity");
    return new BoundedState(
      () => this.documentPath(key),
      16 * 1024 * 1024,
      (value) => draftState(value, key),
      () => ({}),
    );
  }
  private documentPath(key: string): string {
    return join(this.directory, "documents", key + ".json");
  }
  private entry(id: string, open: boolean): BoundedState<SubmittedDocumentReview | undefined> {
    if (!idPattern.test(id)) throw new MissingResource("Document review not found");
    return new BoundedState(
      () => this.entryPath(id, open),
      16 * 1024 * 1024,
      (value) => {
        const review = submission(value);
        if (review.id !== id) throw new InvalidInput("The submission has a different review ID");
        return review;
      },
      () => undefined,
    );
  }
  private entryPath(id: string, open: boolean): string {
    return join(this.directory, open ? "open" : "history", id + ".json");
  }
  private writeSubmission(review: SubmittedDocumentReview): void {
    const open = review.comments.length > 0 && review.closed === undefined;
    this.entry(review.id, open).write(review);
    if (open) this.writeSummary(openSummary(review));
  }
  private summaryPath(id: string): string {
    return join(this.directory, "open", id + ".summary");
  }
  private writeSummary(summary: OpenDocumentReview) {
    this.summary(summary.id).write({ ...summary, stamp: summaryStamp(summary) });
  }
  private summary(id: string): BoundedState<(OpenDocumentReview & { stamp: string }) | undefined> {
    return new BoundedState(
      () => this.summaryPath(id),
      32 * 1024,
      (value) => {
        if (
          !isRecord(value) ||
          value.id !== id ||
          !validString(value.title, 4096) ||
          !validString(value.scope, 1024) ||
          !validString(value.collection, 1024) ||
          !validString(value.submitted, 32) ||
          !Number.isFinite(Date.parse(value.submitted)) ||
          !validString(value.reference, 8192) ||
          !validString(value.location, 8192) ||
          !/^\/(?!\/)/.test(value.location) ||
          value.location.includes("\\") ||
          typeof value.count !== "number" ||
          !Number.isInteger(value.count) ||
          value.count < 1 ||
          value.count > 64
        )
          throw new InvalidInput("Invalid open document review summary");
        const { title, scope, collection, submitted, location, count, reference } = value;
        const summary = { id, title, scope, collection, submitted, location, count, reference };
        if (value.stamp !== summaryStamp(summary)) throw new InvalidInput("Stale open document review summary");
        return { ...summary, stamp: value.stamp };
      },
      () => undefined,
    );
  }
  private change<T>(apply: () => T): T {
    const directory = (this.directoryPath ??= ensureDocumentReviewStatePath(this.root).slice(0, -".json".length));
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    return withCacheLockSync(join(directory, "store"), () => {
      const pending = this.journal.read();
      if (pending) this.finish(pending);
      this.migrateLegacy();
      return apply();
    });
  }
  private finish(pending: ReviewTransaction): void {
    if ("closed" in pending) {
      if (pending.replacement) this.writeSubmission(pending.replacement);
      this.writeSubmission(pending.closed);
      rmSync(this.entryPath(pending.closed.id, true), { force: true });
      rmSync(this.summaryPath(pending.closed.id), { force: true });
    } else {
      this.document(pending.key).write(pending.state);
      if ("from" in pending) {
        // Replay only the destination. The immutable submission stays in its own bounded file.
        for (const link of pending.links ?? []) {
          const review = this.lookup(link.id);
          if (!review || review.closed) throw new StateConflict("Missing open review during move");
          this.writeSubmission(submission({ ...review, destination: link.destination }));
        }
        rmSync(this.documentPath(pending.from), { force: true });
      } else this.writeSubmission(pending.review);
    }
    rmSync(this.journalPath);
  }
  private recover(): void {
    const directory = this.existingDirectory();
    if (directory && (existsSync(join(directory, "pending.json")) || existsSync(directory + ".json")))
      this.change(() => undefined);
  }
  draft(key: string): DocumentDraft | undefined {
    this.recover();
    return this.existingDirectory() && hashPattern.test(key) ? this.document(key).read().draft : undefined;
  }
  presentation(key: string, confirmedAt?: string) {
    this.recover();
    const { draft, baseline } = this.existingDirectory() ? this.document(key).read() : {};
    return {
      draft,
      baseline: baseline && (!confirmedAt || baseline.seen > Date.parse(confirmedAt)) ? baseline : undefined,
    };
  }
  checkRekeys(moves: readonly ReviewMove[]): void {
    this.recover();
    if (!this.existingDirectory()) return;
    for (const { before, after } of moves) {
      const oldKey = documentReviewKey(before);
      const newKey = documentReviewKey(after);
      if (oldKey === newKey) continue;
      const current = this.document(oldKey).read();
      const destination = this.document(newKey).read();
      if ((current.draft || current.baseline) && (destination.draft || destination.baseline))
        throw new StateConflict("The renamed plan already has separate review state.");
    }
  }

  planImpact(targets: readonly ReviewTarget[]) {
    this.recover();
    if (!this.existingDirectory()) return { documents: [], submitted: [] };
    const documents = targets.flatMap((identity) => {
      const state = this.document(documentReviewKey(identity)).read();
      if (!state.draft && !state.baseline) return [];
      return [
        {
          target: identity.target,
          draft: !!state.draft,
          baseline: !!state.baseline,
          revision: reviewHash(JSON.stringify(state)),
        },
      ];
    });
    const selected = new Set(targets.map(documentReviewKey));
    const submitted = this.openIds().flatMap((id) => {
      const review = this.lookup(id);
      return review && !review.closed && selected.has(reviewDestinationKey(review)) ? [id] : [];
    });
    return { documents, submitted };
  }

  rekeyAll(moves: readonly ReviewMove[]): void {
    this.recover();
    if (!moves.length || !this.existingDirectory()) return;
    this.change(() => {
      this.checkRekeys(moves);
      const byTarget = new Map(moves.map((move) => [documentReviewKey(move.before), move]));
      const links = new Map<string, ReviewLink[]>();
      for (const id of this.openIds()) {
        const review = this.lookup(id);
        if (!review || review.closed) continue;
        const key = reviewDestinationKey(review);
        const move = byTarget.get(key);
        if (!move?.location) continue;
        const updated = {
          id: review.id,
          destination: {
            ...review.destination,
            ...move.after,
            location: move.location(review.destination?.location ?? review.version.location, review.id),
          },
        };
        const list = links.get(key);
        if (list) list.push(updated);
        else links.set(key, [updated]);
      }
      for (const [oldKey, { after, location }] of byTarget) {
        const newKey = documentReviewKey(after);
        if (oldKey === newKey) continue;
        const state = this.document(oldKey).read();
        const submissions = links.get(oldKey);
        if (!state.draft && !state.baseline && !submissions?.length) continue;
        if (state.draft) {
          const version = state.draft.version;
          state.draft.version = {
            ...version,
            ...after,
            location: location?.(version.location, state.draft.id) ?? version.location,
          };
        }
        const destination = this.document(newKey).read();
        const pending = {
          key: newKey,
          from: oldKey,
          state: state.draft || state.baseline ? state : destination,
          ...(submissions ? { links: submissions } : {}),
        };
        this.journal.write(pending);
        this.finish(pending);
      }
    });
  }

  retireTargets(targets: readonly ReviewTarget[], archive: string): void {
    this.rekeyAll(
      targets.map((target) => ({
        before: target,
        after: { ...target, unit: archive, target: archive + "/" + target.target },
        location: (previous, id) => {
          const pathname = new URL(previous, "http://workbench.invalid").pathname;
          const route = /\/(?:plans|records)(?:\/|$)/.exec(pathname);
          const mount = route ? pathname.slice(0, route.index) : "";
          return mount + "/reviews#review-" + id;
        },
      })),
    );
  }

  /** Retarget open discussions while keeping their original review versions readable. */
  renameScope(before: string, after: string, location: (previous: string) => string, plansOnly = false): void {
    this.change(() => {
      for (const id of this.openIds()) {
        const review = this.lookup(id);
        if (!review || review.closed) continue;
        if (plansOnly && (review.destination?.unit ?? review.version.unit) !== "plan") continue;
        if ((review.destination?.scope ?? review.version.scope) !== before || review.version.collection) continue;
        this.writeSubmission({
          ...review,
          destination: {
            ...review.destination,
            target: review.destination?.target ?? review.version.target,
            location: location(review.destination?.location ?? review.version.location),
            scope: after,
          },
        });
      }
      const directory = join(this.directory, "documents");
      if (!existsSync(directory)) return;
      for (const file of readdirSync(directory)) {
        const key = file.slice(0, -5);
        if (!file.endsWith(".json") || !hashPattern.test(key)) continue;
        const document = this.document(key);
        const state = document.read();
        const draft = state.draft;
        if (
          !draft ||
          (plansOnly && draft.version.unit !== "plan") ||
          draft.version.collection ||
          draft.version.scope !== before
        )
          continue;
        const version = draft.version;
        document.write({
          ...state,
          draft: { ...draft, version: { ...version, scope: after, location: location(version.location) } },
        });
      }
    });
  }

  begin(
    version: ReviewDocumentVersion,
    expected?: DraftRevision,
    comments: readonly DocumentComment[] = [],
  ): DocumentDraft {
    return this.change(() => {
      const store = this.document(documentReviewKey(version));
      const state = store.read();
      const draft = state.draft;
      if (
        expected &&
        draft?.id === expected.id &&
        readingVersion(version) === readingVersion(draft.version) &&
        (comments.length
          ? alreadyApplied(draft.comments, expected.commentsVersion, { action: "add", comments: [...comments] })
          : commentListVersion(draft.comments) === expected.commentsVersion)
      )
        return draft;
      if (expected) checkDraft(draft, expected);
      if (!draft) {
        const created = { id: randomUUID(), version, comments: [] };
        store.write({ ...state, draft: created });
        return created;
      }
      if (expected) {
        draft.comments = changeComments(draft.comments, { action: "add", comments });
        draft.version = version;
        store.write(state);
      }
      return draft;
    });
  }
  update(
    key: string,
    expected: DraftRevision,
    change: DraftChange,
  ): SubmittedDocumentReview | { draftComments: DocumentComment[] } | undefined {
    const { id } = expected;
    if (!hashPattern.test(key) || !idPattern.test(id)) throw new InvalidInput("Invalid document review identity");
    return this.change(() => {
      // Compare the original input even when the draft and its presentation token are gone.
      const submissionDigest =
        change.action === "submit"
          ? reviewHash(
              JSON.stringify([key, id, expected.version, expected.commentsVersion, change.pending ?? change.comments]),
            )
          : undefined;
      const submitted = submissionDigest ? this.lookup(id) : undefined;
      if (submitted) {
        if (submitted.submissionDigest === submissionDigest && documentReviewKey(submitted.version) === key)
          return submitted;
        throw new StateConflict(
          "Another submission already used this draft. Your new text has not been saved. Copy it before starting a new review.",
        );
      }
      const store = this.document(key),
        state = store.read(),
        draft = state.draft;
      if (!draft && change.action === "clear" && !this.lookup(id)) return;
      if (
        draft?.id === id &&
        readingVersion(draft.version) === expected.version &&
        expected.commentsVersion !== commentListVersion(draft.comments) &&
        alreadyApplied(draft.comments, expected.commentsVersion, change)
      )
        return { draftComments: draft.comments };
      checkDraft(draft, expected);
      if (change.action === "clear") {
        Reflect.deleteProperty(state, "draft");
        store.write(state);
        return;
      }
      draft.comments = changeComments(draft.comments, change);
      if (change.action !== "submit") {
        store.write(state);
        return { draftComments: draft.comments };
      }
      const { contents, previous, images, ...version } = draft.version;
      const { seen, attachments, previousOnly } = version;
      const now = Date.now();
      const result = {
        id,
        version: { ...version, digest: reviewHash(displayedReviewContents({ contents, previous, previousOnly })) },
        submitted: new Date(now).toISOString(),
        ...(submissionDigest ? { submissionDigest } : {}),
        comments: draft.comments,
      };
      if (!previousOnly && seen >= (state.baseline?.seen ?? 0))
        state.baseline = {
          contents,
          ...(attachments ? { attachments } : {}),
          ...(images ? { images } : {}),
          seen,
          submitted: now,
        };
      Reflect.deleteProperty(state, "draft");
      const pending = { key, state, review: result };
      this.journal.write(pending);
      this.finish(pending);
      return result;
    });
  }
  get(id: string): SubmittedDocumentReview {
    this.recover();
    const review = this.lookup(id);
    if (!review) throw new MissingResource("Document review not found");
    return review;
  }
  private lookup(id: string): SubmittedDocumentReview | undefined {
    if (!this.existingDirectory()) return undefined;
    const history = this.entry(id, false);
    return history.read() ?? this.entry(id, true).read() ?? history.read();
  }
  /** The visitor stages one entry at a time. Never hold this lock while
   * a slow terminal or another process drains the output. */
  visit(
    ids: readonly string[],
    openOnly: boolean,
    read: (review: SubmittedDocumentReview, summary: OpenDocumentReview) => void,
  ) {
    if (!ids.length) return;
    this.change(() => {
      for (const id of ids) {
        const review = this.lookup(id);
        if (!review)
          throw new MissingResource(
            `Document review ${id} not found in checkout ${JSON.stringify(this.root)}. Check that you are in the checkout where the review was submitted.`,
          );
        if (!openOnly || !review.closed) read(review, openSummary(review));
      }
    });
  }
  open(): SubmittedDocumentReview[] {
    this.recover();
    return this.openIds()
      .flatMap((id) => {
        const review = this.lookup(id);
        return review && !review.closed && review.comments.length ? [review] : [];
      })
      .sort((a, b) => a.submitted.localeCompare(b.submitted) || a.id.localeCompare(b.id));
  }
  private openIds(): string[] {
    const directory = this.existingDirectory();
    if (!directory) return [];
    const path = join(directory, "open");
    if (!existsSync(path)) return [];
    return readdirSync(path)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5))
      .filter((id) => idPattern.test(id));
  }
  openInputs(): string[] {
    const directory = this.existingDirectory();
    const registration = checkoutRegistrationPath(this.root);
    return [
      ...(registration ? [registration] : []),
      ...(directory ? [join(directory, "open"), join(directory, "pending.json")] : []),
    ];
  }
  openRevision(): string {
    return JSON.stringify(this.openInputs().map((path) => inputStamp(path)));
  }
  private readSummary(id: string) {
    try {
      const entry = this.summary(id).read();
      if (!entry) return;
      const { id: reviewId, title, scope, collection, submitted, location, count, reference } = entry;
      return { id: reviewId, title, scope, collection, submitted, location, count, reference };
    } catch (error) {
      if (error instanceof InvalidInput || (error instanceof Error && error.cause instanceof SyntaxError)) return;
      throw error;
    }
  }
  private openSummaryFor(id: string, refresh: boolean) {
    const saved = refresh ? undefined : this.readSummary(id);
    if (saved) return saved;
    return this.change(() => {
      // A close may have moved the original while we waited for ownership.
      const review = this.lookup(id);
      if (!review || review.closed || !review.comments.length) return;
      const summary = openSummary(review);
      const existing = this.readSummary(id);
      if (!existing || summaryStamp(existing) !== summaryStamp(summary)) this.writeSummary(summary);
      return summary;
    });
  }
  openSummaries(refresh = false): { revision: string; reviews: OpenDocumentReview[] } {
    this.recover();
    for (let attempt = 0; attempt < 3; attempt++) {
      const revision = this.openRevision();
      if (!refresh && this.openSnapshot?.revision === revision) return this.openSnapshot;
      const reviews = this.openIds()
        .flatMap((id) => {
          const saved = this.openSummaryFor(id, refresh);
          return saved ? [saved] : [];
        })
        .sort((a, b) => a.submitted.localeCompare(b.submitted) || a.id.localeCompare(b.id));
      if (revision === this.openRevision()) {
        this.openSnapshot = { revision, reviews };
        return this.openSnapshot;
      }
    }
    throw new StateConflict("Open reviews changed while loading. Refresh the list.");
  }
  editable(id: string) {
    const review = this.get(id);
    if (review.closed || !review.comments.length)
      throw new StateConflict("This review is closed. Refresh the list to see open reviews.");
    return review;
  }
  revise(id: string, notes: string[]): SubmittedDocumentReview {
    return this.change(() => {
      const review = this.editable(id);
      if (notes.length !== review.comments.length || notes.some((note) => !note.trim() || !validString(note, 8192)))
        throw new InvalidInput("Each comment needs 1 to 8192 characters.");
      const comments = review.comments.map((comment, index) => ({ ...comment, text: (notes[index] ?? "").trim() }));
      if (commentListVersion(comments) === commentListVersion(review.comments)) return review;

      // A delayed acknowledgment of the old instructions must not close the revision.
      // Retain the original anchors without moving the document's reading baseline.
      const now = new Date().toISOString();
      const replacement: SubmittedDocumentReview = {
        id: randomUUID(),
        version: review.version,
        ...(review.destination ? { destination: review.destination } : {}),
        comments,
        submitted: now,
      };
      const pending = { closed: { ...review, closed: now }, replacement };
      this.journal.write(pending);
      this.finish(pending);
      return replacement;
    });
  }
  close(id: string): void {
    this.change(() => {
      const review = this.lookup(id);
      if (!review) throw new MissingResource("Document review not found");
      if (review.closed && !existsSync(this.entryPath(id, true))) return;
      const pending = { closed: { ...review, closed: review.closed ?? new Date().toISOString() } };
      this.journal.write(pending);
      this.finish(pending);
    });
  }
}
