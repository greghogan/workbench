import { GitSnapshot, stagedReviewTree } from "../git/git-snapshot.js";
import { pendingMergeParents, provisionalCommits, retainedProvisionalCommits } from "../git/commit-history.js";
import { recordOwnerPath } from "../records/staged-records.js";
import {
  captureReviews,
  proposedMergeReview,
  reviewedChanges,
  reviewChangeStatus,
  ReviewSource,
} from "./review-service.js";
import { withRepositoryReads } from "../git/repository-reads.js";
import { committedReviewComparison, prefetchComparisons } from "./commit-comparison.js";
export { commitVersion, committedReviewComparison, type CommitVersion } from "./commit-comparison.js";

export function committedReview(root: string, revision: string, statusFor?: ReturnType<typeof reviewChangeStatus>) {
  const { captured, snapshot } = committedReviewComparison(root, revision),
    status = statusFor ? statusFor(captured.changes) : reviewedChanges(root, captured.changes);
  const pendingFiles = status.changes
    .filter((change) => !change.approved)
    .map((change) => ({
      path: change.path,
      action: change.charter
        ? "confirm human authorship"
        : change.previouslyConfirmedResult
          ? "review changes (same confirmed content, different baseline)"
          : "review changes",
    }));
  return {
    ...captured,
    ...status,
    pending: pendingFiles.length,
    pendingFiles,
    get snapshot(): GitSnapshot {
      return snapshot();
    },
  };
}
export function captureCommittedReview(root: string, revision: string) {
  const unit = committedReview(root, revision);
  return { unit, captured: captureReviews(root, unit.changes, ReviewSource.Staged, unit.snapshot) };
}

export function stagedMergeReview(root: string, tree?: string) {
  const others = pendingMergeParents(root);
  if (!others.length) return undefined;
  const result = tree ?? stagedReviewTree(root),
    snapshot = new GitSnapshot(root, { tree: result }),
    comparison = proposedMergeReview(root, snapshot, result, [snapshot.head, ...others]);
  return {
    ...comparison,
    ...reviewedChanges(root, comparison.changes, comparison.receipt),
    snapshot,
    source: ReviewSource.Staged,
  };
}

export function pendingCommitReviews(
  root: string,
  tip = "HEAD",
  unavailable?: (revision: string, error: unknown) => void,
) {
  return tip ? reviewUnits(root, provisionalCommits(root, tip), unavailable) : [];
}

export function reviewRecordGroups(paths: readonly string[]): { path: string; paths: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const collection = /^workbench\/collections\/([^/]+)\//.exec(path)?.[1];
    const owner = recordOwnerPath(path, [], collection ? [collection] : []) ?? path;
    const members = groups.get(owner) ?? [];
    members.push(path);
    groups.set(owner, members);
  }
  return [...groups].map(([path, paths]) => ({ path, paths }));
}

export function reviewRecordCount(paths: readonly string[]): number {
  return reviewRecordGroups(paths).length;
}

export function allCommitReviews(root: string) {
  return reviewUnits(root, retainedProvisionalCommits(root));
}

function reviewUnits(root: string, revisions: string[], unavailable?: (revision: string, error: unknown) => void) {
  if (!revisions.length) return [];
  return withRepositoryReads(() => {
    const status = reviewChangeStatus(root);
    const result: ReturnType<typeof committedReview>[] = [];
    for (let offset = 0; offset < revisions.length; offset += 32) {
      const batch = revisions.slice(offset, offset + 32);
      try {
        prefetchComparisons(root, batch);
      } catch (error) {
        if (!unavailable) throw error;
      }
      for (const revision of batch) {
        try {
          result.push(committedReview(root, revision, status));
        } catch (error) {
          if (!unavailable) throw error;
          unavailable(revision, error);
        }
      }
    }
    return result;
  });
}
