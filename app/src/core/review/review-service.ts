import { projectPaths } from "../projects/project-paths.js";
import { acceptedComparisonDigests } from "./review-authority.js";
import { projectArchive, readProjectRecordFile } from "../records/archive-store.js";
import { retainedAcknowledgments, withReceiptRetention } from "./review-retention.js";
import { createHash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { storageReviewContext } from "../records/archive-transfer-proof.js";
import {
  GitSnapshot,
  readGitObjects,
  readCommitTrees,
  reviewEntry,
  writeRawReviewObjects,
} from "../git/git-snapshot.js";
import { withRepositoryReads } from "../git/repository-reads.js";
import { retainedReviewHeads } from "../git/commit-history.js";
import { inputStamp } from "../runtime/file-identity.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { ownedPath } from "../runtime/paths.js";
import { withCacheLockSync } from "../storage/cache-lock.js";
import {
  decodePresentedReview,
  decodeReviewChange,
  reviewBuffer,
  reviewContents,
  reviewFileLimit,
  reviewIdentity,
  reviewChangeDigest,
  reviewReceiptLimit,
} from "./review-snapshot.js";
import {
  inspectReview,
  experimentOwner,
  changesDigest,
  proposedReview,
  reviewHead,
  reviewReceipt,
  type HashWorkspaceFile,
  type ReviewChange,
  ReviewSource,
} from "./proposed-review.js";
export {
  proposedReview,
  proposedMergeReview,
  reviewGit,
  reviewHead,
  reviewReceipt,
  type ReviewChange,
  ReviewSource,
} from "./proposed-review.js";
export { reviewChangeDigest } from "./review-snapshot.js";
export function experimentChanges<T extends ReviewChange>(changes: readonly T[], owner: string) {
  return changes.filter((change) => experimentOwner(change.path) === owner);
}
export const experimentDigest = (changes: readonly ReviewChange[], head: string) =>
  changesDigest([head, ...changes.map(reviewChangeDigest).sort()]);
export const presentedReviewDigest = (change: ReviewChange, head: string, experiment?: string): string =>
  createHash("sha256")
    .update(JSON.stringify([reviewChangeDigest(change), head, ...(experiment ? [experiment] : [])]))
    .digest("hex");
interface Approval {
  approved_at: string;
  head?: string;
  contents?: string;
  human_written_charter: boolean;
}

interface Acknowledgment {
  change: ReviewChange;
  approval: Approval;
  latest?: boolean;
}

function table(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function readApproval(value: unknown, change: ReviewChange): Approval | undefined {
  if (
    !table(value) ||
    typeof value.approved_at !== "string" ||
    !Number.isFinite(Date.parse(value.approved_at)) ||
    typeof value.human_written_charter !== "boolean" ||
    (change.charter && !value.human_written_charter)
  )
    return undefined;
  if (
    value.head !== undefined &&
    (typeof value.head !== "string" || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})?$/.test(value.head))
  )
    return undefined;
  if (value.contents !== undefined) {
    if (typeof value.contents !== "string" || !reviewContents(change, value.contents)) return undefined;
  }
  return {
    approved_at: value.approved_at,
    human_written_charter: value.human_written_charter,
    ...(typeof value.head === "string" ? { head: value.head } : {}),
    ...(typeof value.contents === "string" ? { contents: value.contents } : {}),
  };
}
export type ReviewReceiptState =
  | { state: "missing" }
  | { state: "invalid"; problem: unknown }
  | { state: "ready"; approvals: Map<string, Acknowledgment> };
export function readReviewReceipt(receipt: string): ReviewReceiptState {
  if (!existsSync(receipt)) return { state: "missing" };
  try {
    return {
      state: "ready",
      approvals: decodeReviewReceipt(
        JSON.parse(readBoundedFile(receipt, reviewReceiptLimit, "review receipt").toString("utf8")) as unknown,
      ),
    };
  } catch (problem) {
    return { state: "invalid", problem };
  }
}
export function validateDocumentReviewState(root: string): void {
  const receipt = reviewReceipt(root),
    saved = readReviewReceipt(receipt);
  if (saved.state === "invalid")
    throw new InvalidInput(`Cannot read document review state: ${receipt}`, { cause: saved.problem });
}
const maximumAlternateReviews = 4096;
class ReviewReceiptCapacity extends InvalidInput {}

export function readReviewApprovals(receipt: string, writable = false): Map<string, Acknowledgment> {
  const saved = readReviewReceipt(receipt);
  if (saved.state === "invalid" && writable)
    throw new InvalidInput(`Cannot update document review state: ${receipt}`, { cause: saved.problem });
  if (saved.state === "invalid")
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Unavailable,
      { receipt },
      saved.problem,
      "Review receipt is invalid; no files are acknowledged",
    );
  return saved.state === "ready" ? saved.approvals : new Map<string, Acknowledgment>();
}
function decodeReviewReceipt(value: unknown): Map<string, Acknowledgment> {
  if (!table(value) || !Array.isArray(value.changes) || typeof value.digest !== "string" || !table(value.files))
    throw new InvalidInput("Invalid review receipt");
  const changes: ReviewChange[] = [];
  const paths = new Set<string>();
  for (const entry of value.changes as unknown[]) {
    const change = decodeReviewChange(entry);
    if (!change || paths.has(change.path)) throw new InvalidInput("Invalid review receipt");
    paths.add(change.path);
    changes.push(change);
  }
  if (value.digest !== changesDigest(changes)) throw new InvalidInput("Invalid review receipt");
  const result = new Map<string, Acknowledgment>();
  if (value.alternatives !== undefined) {
    if (!Array.isArray(value.alternatives) || value.alternatives.length > maximumAlternateReviews)
      throw new InvalidInput("Invalid review receipt");
    for (const alternate of value.alternatives as unknown[]) {
      if (!table(alternate)) throw new InvalidInput("Invalid review receipt");
      const change = decodeReviewChange(alternate.change);
      const approval = change ? readApproval(alternate.approval, change) : undefined;
      if (!change || !approval || !paths.has(change.path)) throw new InvalidInput("Invalid review receipt");
      result.set(reviewChangeDigest(change), { change, approval });
    }
  }
  for (const change of changes) {
    const approval = Object.hasOwn(value.files, change.path)
      ? readApproval(value.files[change.path], change)
      : undefined;
    if (!approval) throw new InvalidInput("Invalid review receipt");
    result.set(reviewChangeDigest(change), { change, approval, latest: true });
  }
  return result;
}

export function reviewStatus(
  root: string,
  source: ReviewSource,
  snapshot = new GitSnapshot(root, { staged: source === ReviewSource.Staged }),
  hashWorking?: HashWorkspaceFile,
  statusFor?: ReturnType<typeof reviewChangeStatus>,
) {
  return withRepositoryReads(() => {
    const pending = proposedReview(root, source, snapshot, hashWorking);
    return {
      ...pending,
      head: snapshot.head,
      source,
      ...(statusFor ?? reviewChangeStatus(root, pending.receipt))(pending.changes),
    };
  });
}

/** Project Status only needs the working charter and configured collection review comparisons. */
export function selectedWorkingReviews(root: string, paths: readonly string[]) {
  return withRepositoryReads(() => {
    const snapshot = new GitSnapshot(root, {
      staged: false,
      committedPaths: [...paths, projectPaths.projects, projectPaths.config, projectPaths.state],
    });
    if (!paths.length) return { head: snapshot.head, changes: [] };
    const pending = inspectReview(
      root,
      ReviewSource.Working,
      snapshot,
      (_file, _algorithm, read) => read(),
      undefined,
      paths,
    );
    const changes = pending.changes.length ? reviewChangeStatus(root, pending.receipt)(pending.changes).changes : [];
    return { head: snapshot.head, changes };
  });
}

/** Consent and accepted-history authority stay live even when comparison contents are immutable. */
export function reviewedChanges(root: string, changes: readonly ReviewChange[], receipt = reviewReceipt(root)) {
  return reviewChangeStatus(root, receipt)(changes);
}

/** One authority read covers all immutable comparisons in a workspace refresh. */
export function reviewChangeStatus(
  root: string,
  receipt = reviewReceipt(root),
  approved: ReadonlyMap<string, Acknowledgment> = readReviewApprovals(receipt),
) {
  const history = acceptedComparisonDigests(root);
  // Identical results with a different starting point help explain a repeat
  // review. Only the full comparison digest can confer authority.
  const confirmedResults = new Map<string, Set<string>>();
  for (const { change } of approved.values()) {
    if (change.merge || change.charter || !change.after) continue;
    const versions = confirmedResults.get(change.path) ?? new Set<string>();
    versions.add(change.after);
    confirmedResults.set(change.path, versions);
  }
  return (changes: readonly ReviewChange[]) => ({
    receipt,
    changes: changes.map((change) => {
      const digest = reviewChangeDigest(change);
      const receipt = approved.get(digest);
      const evidence = receipt
        ? { source: "confirmation" as const, time: receipt.approval.approved_at }
        : history.has(digest)
          ? { source: "accepted history" as const }
          : undefined;
      // Refreshes can pass a previously annotated change. Never carry stale authority forward.
      const priorResult =
        !evidence && !change.merge && !change.charter && confirmedResults.get(change.path)?.has(change.after);
      return {
        ...reviewIdentity(change),
        digest,
        approved: !!evidence,
        ...(evidence ? { evidence } : {}),
        ...(priorResult ? { previouslyConfirmedResult: true as const } : {}),
      };
    }),
  });
}

/** All review adapters acknowledge the same byte and authorship contract; eligibility remains with the adapter. */
function acknowledgment(
  change: ReviewChange,
  contents: string | undefined,
  head: string,
  humanWritten: boolean,
): Acknowledgment {
  if (change.charter && !humanWritten)
    throw new InvalidInput("charter changes require confirmation of human authorship");
  if (contents !== undefined && !reviewContents(change, contents))
    throw new StateConflict("Invalid captured review bytes");
  return {
    change: reviewIdentity(change),
    approval: {
      approved_at: new Date().toISOString(),
      head,
      human_written_charter: change.charter && humanWritten,
      ...(contents === undefined ? {} : { contents }),
    },
  };
}

/** A cooperative human acknowledgment; never an authenticated identity or an agent approval. */
export function approveReviewFiles(
  root: string,
  selected: { path: string; digest: string }[],
  humanWrittenCharters: boolean,
  source: ReviewSource = ReviewSource.Staged,
  experiment?: string,
): void {
  withRepositoryReads(() => {
    if (!selected.length || new Set(selected.map((file) => file.path)).size !== selected.length)
      throw new InvalidInput("select distinct protected files to approve");
    const receipt = reviewReceipt(root);
    withCacheLockSync(
      receipt,
      () => {
        const snapshot = new GitSnapshot(root, { staged: source === ReviewSource.Staged });
        const pending = proposedReview(root, source, snapshot);
        const head = reviewHead(root);
        const byPath = new Map(pending.changes.map((change) => [change.path, change]));
        const selectedChanges = selected.map((file) => {
          const change = byPath.get(file.path);
          if (!change || reviewChangeDigest(change) !== file.digest)
            throw new StateConflict("review digest changed; inspect 'workbench review' again");
          if (change.charter && !humanWrittenCharters)
            throw new InvalidInput("charter changes require confirmation of human authorship");
          return change;
        });
        if (experiment) {
          const owner = experimentOwner(selectedChanges[0]?.path ?? "");
          if (!owner || source !== ReviewSource.Working) throw new InvalidInput("Invalid experiment owner");
          const files = experimentChanges(pending.changes, owner);
          if (files.some((file) => file.charter) || experimentDigest(files, head) !== experiment)
            throw new StateConflict("Experiment or attachments changed. Refresh the review before confirming.");
          selectedChanges.splice(0, selectedChanges.length, ...files);
        }
        const staged = source === ReviewSource.Staged;
        if (staged)
          snapshot.prefetch(
            selectedChanges
              .filter((change) => change.path.endsWith(".md") && !change.after.startsWith("000000:"))
              .map((change) => reviewEntry(change.after).oid),
            reviewFileLimit,
          );
        const archived =
          !staged &&
          selectedChanges.some((change) => change.path.endsWith(".md") && !change.after.startsWith("000000:"))
            ? projectArchive(root)
            : undefined;
        const acknowledgments: Acknowledgment[] = [];
        for (const change of selectedChanges) {
          let contents: string | undefined;
          if (change.path.endsWith(".md")) {
            const size = change.after.startsWith("000000:")
              ? 0
              : staged
                ? snapshot.blobSize(reviewEntry(change.after).oid)
                : (archived?.sizes.get(change.path) ?? lstatSync(ownedPath(root, change.path)).size);
            if (size <= reviewFileLimit)
              contents =
                (source === ReviewSource.Working
                  ? workingReviewContents(root, change)
                  : reviewFileContents(root, change.after, snapshot)
                )?.toString("base64") ?? "";
          }
          acknowledgments.push(acknowledgment(change, contents, head, humanWrittenCharters));
        }
        if (reviewHead(root) !== head || proposedReview(root, source).digest !== pending.digest)
          throw new StateConflict("review contents changed during confirmation; refresh the review");
        publishAcknowledgments(root, receipt, acknowledgments);
      },
      0,
    );
  });
}

export interface CapturedReview {
  change: ReviewChange;
  contents?: string;
}
/** Store exact raw objects without clean filters or index writes; approval remains bound to presented bytes. */
export interface CapturedReviews {
  head: string;
  source: ReviewSource;
  files: CapturedReview[];
}
export function captureReviews(
  root: string,
  changes: ReviewChange[],
  source: ReviewSource,
  snapshot: GitSnapshot,
): CapturedReviews {
  const present = changes.filter((change) => !change.after.startsWith("000000:"));
  if (source === ReviewSource.Working) {
    const archived = projectArchive(root);
    const physical = present.filter((change) => {
      const entry = archived?.files.get(change.path);
      if (!entry) return true;
      if (`${entry.mode}:${entry.oid}` !== change.after)
        throw new StateConflict("Archive changed while capturing review; refresh the review");
      return false;
    });
    const ids = writeRawReviewObjects(
      root,
      physical.map((change) => ownedPath(root, change.path)),
    );
    if (physical.some((change, index) => ids[index] !== change.after.split(":")[1]))
      throw new StateConflict("Working file changed while capturing review; refresh the review");
  }
  snapshot.prefetch(
    present.filter((change) => change.path.endsWith(".md")).map((change) => change.after.split(":")[1] ?? ""),
    reviewFileLimit,
  );
  let retained = 0;
  const files = changes.map((change) => {
    let contents: string | undefined;
    if (change.path.endsWith(".md")) {
      const oid = change.after.split(":")[1] ?? "",
        deleted = change.after.startsWith("000000:");
      if (deleted || snapshot.blobSize(oid) <= reviewFileLimit) {
        contents = deleted ? "" : snapshot.blob(oid, reviewFileLimit).toString("base64");
        retained += contents.length;
        if (retained > reviewReceiptLimit) throw new InvalidInput("review selection exceeds retained capacity");
      }
    }
    return { change: reviewIdentity(change), ...(contents === undefined ? {} : { contents }) };
  });
  return { head: snapshot.head, source, files };
}
export function approveCapturedReviews(root: string, captured: CapturedReviews, humanWritten: boolean): void {
  const versions = captured.files;
  if (!versions.length || new Set(versions.map((version) => version.change.path)).size !== versions.length)
    throw new InvalidInput("select distinct protected files to approve");
  const selected = versions.map(({ change, contents }) =>
    acknowledgment(change, contents, captured.head, humanWritten),
  );
  const receipt = reviewReceipt(root);
  withCacheLockSync(
    receipt,
    () => {
      publishAcknowledgments(root, receipt, selected);
    },
    0,
  );
}

/** A charter editor attests to its submitted text, irrespective of later working-tree edits. */
export function attestWorkingCharter(root: string, path: string, contents: string): void {
  withRepositoryReads(() => {
    const snapshot = new GitSnapshot(root, { staged: false });
    const change = proposedReview(root, ReviewSource.Working, snapshot).changes.find((entry) => entry.path === path);
    if (!change) return;
    const bytes = Buffer.from(contents);
    if (!change.charter || !reviewBuffer(change, bytes))
      throw new StateConflict("The charter changed before authorship could be recorded. Reopen the charter.");
    approveCapturedReviews(
      root,
      { head: snapshot.head, source: ReviewSource.Working, files: [{ change, contents: bytes.toString("base64") }] },
      true,
    );
  });
}

export interface PresentedReview {
  experiment?: string;
  head: string;
  change: ReviewChange;
  contents: string | null;
}
export interface ReviewReceiptTiming {
  receipt: number;
}

/** Confirm retained, server-presented bytes without substituting the current disk file. */
export function approvePresentedReview(
  root: string,
  value: unknown,
  digest: string,
  humanWritten: boolean,
): ReviewReceiptTiming {
  const started = performance.now();
  const version = decodePresentedReview(value),
    change = version.change;
  if (presentedReviewDigest(change, version.head, version.experiment) !== digest)
    throw new StateConflict("presented review digest is invalid; reload the review");
  if (version.experiment) {
    approveReviewFiles(
      root,
      [{ path: change.path, digest: reviewChangeDigest(change) }],
      false,
      ReviewSource.Working,
      version.experiment,
    );
    return { receipt: performance.now() - started };
  }
  const selected = acknowledgment(
    change,
    change.path.endsWith(".md") ? (version.contents ?? "") : undefined,
    version.head,
    humanWritten,
  );
  const receipt = reviewReceipt(root);
  withCacheLockSync(
    receipt,
    () => {
      publishAcknowledgments(root, receipt, [selected]);
    },
    0,
  );
  return { receipt: performance.now() - started };
}

/** Pure bounded history merge. Map insertion order records acknowledgment order independently of clocks. */
export function mergeAcknowledgments(
  existing: ReadonlyMap<string, Acknowledgment>,
  selected: Acknowledgment[],
  retention?: { head: string; retained: ReadonlySet<string> },
): string {
  const approved = new Map(existing);
  const latestByPath = new Map(
    [...approved].filter(([, ack]) => ack.latest).map(([digest, ack]) => [ack.change.path, digest]),
  );
  for (const acknowledgment of selected) {
    const path = acknowledgment.change.path;
    const previousDigest = latestByPath.get(path);
    const previous = previousDigest && approved.get(previousDigest);
    if (previousDigest && previous) approved.set(previousDigest, { ...previous, latest: false });
    const digest = reviewChangeDigest(acknowledgment.change);
    // A rewrite or a retried form can present an identical comparison again.
    // Preserve the original human decision, including its date and any retained bytes.
    const original = approved.get(digest);
    approved.delete(digest);
    const approval = original
      ? { ...original.approval, ...acknowledgment.approval, approved_at: original.approval.approved_at }
      : acknowledgment.approval;
    approved.set(digest, { change: acknowledgment.change, approval, latest: true });
    latestByPath.set(path, digest);
  }
  const acknowledgments = [...approved.values()]
    .filter((ack) => ack.latest)
    .sort((a, b) => a.change.path.localeCompare(b.change.path));
  const changes = acknowledgments.map((ack) => ack.change);
  const files = Object.fromEntries(acknowledgments.map(({ change, approval }) => [change.path, approval]));
  const counts = new Map<string, number>();
  const prior = [...approved.values()].filter((ack) => !ack.latest);
  const alternatives = retention
    ? prior
        .reverse()
        .filter(({ change, approval }) => {
          const live = retention.retained.has(reviewChangeDigest(change));
          if (!live && approval.head !== retention.head) return false;
          const count = counts.get(change.path) ?? 0;
          counts.set(change.path, count + 1);
          return live || count < 2;
        })
        .reverse()
        .map(({ change, approval }) => {
          if (retention.retained.has(reviewChangeDigest(change))) return { change, approval };
          const identity = { ...approval };
          delete identity.contents;
          return { change, approval: identity };
        })
    : prior.map(({ change, approval }) => ({ change, approval }));
  const serialized = JSON.stringify({ digest: changesDigest(changes), changes, files, alternatives }, null, 2) + "\n";
  if (alternatives.length > maximumAlternateReviews)
    throw new ReviewReceiptCapacity(
      `Review receipt exceeds ${String(maximumAlternateReviews)} alternate versions. No acknowledgment was changed.`,
    );
  if (Buffer.byteLength(serialized) > reviewReceiptLimit)
    throw new ReviewReceiptCapacity("Review receipt exceeds 64 MiB. No acknowledgment was changed.");
  return serialized;
}
/** The caller owns the receipt lock across reading, merging and publication. */
function publishAcknowledgments(root: string, receipt: string, selected: Acknowledgment[]): void {
  const existing = readReviewApprovals(receipt, true);
  const additions = selected.filter(({ change, approval }) => {
    const saved = existing.get(reviewChangeDigest(change));
    return (
      !saved?.latest ||
      saved.approval.head !== approval.head ||
      (saved.approval.contents === undefined && approval.contents !== undefined)
    );
  });
  if (!additions.length) return;
  let contents: string;
  try {
    contents = mergeAcknowledgments(existing, additions);
  } catch (error) {
    if (!(error instanceof ReviewReceiptCapacity)) throw error;
    const head = reviewHead(root);
    const heads = retainedReviewHeads(root, head);
    // A latest acknowledgment can become an alternate in this same write.
    const candidates = [...existing.values()].map(({ change }) => change);
    const retained = withReceiptRetention(
      () => retainedAcknowledgments(root, candidates, heads),
      () => undefined,
    );
    if (!retained) throw error;
    contents = mergeAcknowledgments(existing, additions, { head, retained });
    const current = retainedReviewHeads(root);
    if (
      head !== reviewHead(root) ||
      heads.length !== current.length ||
      heads.some((tip, index) => tip !== current[index])
    )
      throw new StateConflict("Git changed during review receipt compaction. Confirm the review again.");
  }
  writeAtomic(receipt, contents);
}

/** Scan immutable commits before locking. Publish pruning only if the refs and receipts still match. */
export function maintainReviewReceipts(root: string): void {
  const receipt = reviewReceipt(root);
  const stamp = inputStamp(receipt);
  if (stamp === "missing") return;
  const observation = `${receipt}.retention`;
  const key = (version: string, head?: string, heads?: string[]) =>
    createHash("sha256")
      .update(JSON.stringify([version, head, heads]))
      .digest("hex");
  let observed: string | undefined;
  try {
    observed = readBoundedFile(observation, 64, "review retention observation").toString();
  } catch {
    // Missing or unreadable observations require a fresh scan.
  }
  const empty = key(stamp);
  if (observed === empty) return;
  const head = reviewHead(root);
  const heads = retainedReviewHeads(root, head);
  if (observed === key(stamp, head, heads)) return;
  const original = readBoundedFile(receipt, reviewReceiptLimit, "review receipt").toString("utf8");
  const approvals = decodeReviewReceipt(JSON.parse(original) as unknown);
  const candidates = [...approvals.values()].filter((ack) => !ack.latest).map(({ change }) => change);
  const retained = candidates.length
    ? withReceiptRetention<Set<string> | undefined>(
        () => retainedAcknowledgments(root, candidates, heads),
        () => undefined,
      )
    : new Set<string>();
  if (!retained) return;
  const compacted = candidates.length ? mergeAcknowledgments(approvals, [], { head, retained }) : original;
  withCacheLockSync(
    receipt,
    () => {
      if (stamp !== inputStamp(receipt) || head !== reviewHead(root)) return;
      const current = retainedReviewHeads(root, head);
      if (heads.length !== current.length || heads.some((tip, index) => tip !== current[index])) return;
      if (compacted !== original) writeAtomic(receipt, compacted);
      writeAtomic(observation, candidates.length ? key(inputStamp(receipt), head, heads) : empty, 0o600);
    },
    0,
  );
}

export function reviewFileContents(root: string, identity: string, snapshot?: GitSnapshot): Buffer | undefined {
  const [mode, oid] = identity.split(":");
  if (mode === "000000") return undefined;
  if (!oid || !["100644", "100755"].includes(mode ?? "")) throw new Error("review requires a regular file");
  if (snapshot) return snapshot.blob(oid);
  const bytes = readGitObjects(root, [oid], reviewFileLimit, { omitOversized: true, requirePresent: true }).get(oid);
  if (!bytes) throw new Error("review file exceeds the 2 MiB preview limit; review it in the terminal");
  return bytes;
}

/** Read the exact working version without Git filters, staging, or writing objects. */
export function workingReviewContents(root: string, change: ReviewChange): Buffer | undefined {
  const file = ownedPath(root, change.path);
  if (change.after.startsWith("000000:")) {
    if (existsSync(file)) throw new StateConflict("working file changed; refresh the review");
    return undefined;
  }
  const bytes = readProjectRecordFile(root, file, reviewFileLimit);
  if (!reviewBuffer(change, bytes)) throw new StateConflict("working file changed; refresh the review");
  return bytes;
}

/** Further edits within one review unit use its most recent acknowledgment. */
export function reviewedBaselines(
  root: string,
  head = reviewHead(root),
  path?: string,
  approvals: ReadonlyMap<string, Acknowledgment> = readReviewApprovals(reviewReceipt(root)),
): Map<string, { contents: string; approvedAt: string; mode: string }> {
  const candidates = [...approvals.values()].filter(
    (ack) =>
      (path === undefined || ack.change.path === path) &&
      ack.latest &&
      !ack.change.merge &&
      ack.approval.contents !== undefined,
  );
  let trees = new Map<string, string>();
  if (head) {
    try {
      trees = readCommitTrees(
        root,
        candidates.flatMap(({ approval }) => (approval.head && approval.head !== head ? [approval.head] : [])),
      );
    } catch {
      // Old baselines need a locally available tree; the current acknowledgment remains usable.
    }
  }
  const matches = new Map<string, boolean>();
  const matchingHead = (source: string | undefined) => {
    if (source === head) return true;
    if (!source || !head) return false;
    const cached = matches.get(source);
    if (cached !== undefined) return cached;
    const tree = trees.get(source);
    const same = tree ? storageReviewContext(root, tree, head) : false;
    matches.set(source, same);
    return same;
  };
  return new Map(
    candidates.flatMap((ack) =>
      matchingHead(ack.approval.head) && ack.approval.contents !== undefined
        ? [
            [
              ack.change.path,
              {
                contents: Buffer.from(ack.approval.contents, "base64").toString("utf8"),
                approvedAt: ack.approval.approved_at,
                mode: ack.change.after.split(":")[0] ?? "",
              },
            ] as const,
          ]
        : [],
    ),
  );
}

/** Copy actual consent only after proving a complete mechanical transformation on both sides. */
export function preserveTranslatedReviews(
  root: string,
  prior: { changes: ReviewChange[]; snapshot: GitSnapshot }[],
  next: { changes: ReviewChange[]; snapshot: GitSnapshot; head: string }[],
  transform: (contents: string, path: string) => string,
): void {
  const receipt = reviewReceipt(root);
  withCacheLockSync(
    receipt,
    () => {
      const saved = readReviewApprovals(receipt),
        selected: Acknowledgment[] = [];
      for (const unit of next)
        for (const change of unit.changes) {
          if (change.merge || saved.has(reviewChangeDigest(change))) continue;
          for (const oldUnit of prior) {
            const previous = oldUnit.changes.find((item) => item.path === change.path),
              approval = previous ? saved.get(reviewChangeDigest(previous))?.approval : undefined;
            if (!previous || previous.merge || !approval || previous.charter !== change.charter) continue;
            const same = (a: string, b: string) => {
              if (a.split(":")[0] !== b.split(":")[0]) return false;
              const left = reviewFileContents(root, a, oldUnit.snapshot),
                right = reviewFileContents(root, b, unit.snapshot);
              if (!left || !right) return left === right;
              if (left.includes(0) || left.toString("utf8").includes("\ufffd")) return left.equals(right);
              return Buffer.from(transform(left.toString("utf8"), change.path)).equals(right);
            };
            if (!same(previous.before, change.before) || !same(previous.after, change.after)) continue;
            const contents = change.path.endsWith(".md")
              ? (reviewFileContents(root, change.after, unit.snapshot)?.toString("base64") ?? "")
              : undefined;
            selected.push({
              change: reviewIdentity(change),
              approval: { ...approval, head: unit.head, ...(contents === undefined ? {} : { contents }) },
            });
            break;
          }
        }
      if (selected.length) publishAcknowledgments(root, receipt, selected);
    },
    0,
  );
}
