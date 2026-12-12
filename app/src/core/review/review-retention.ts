import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { ProvisionalHistoryLimit, retainedProvisionalVersions } from "../git/commit-history.js";
import { gitBytes } from "../git/git-snapshot.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { reviewChangeDigest } from "./review-snapshot.js";
import { committedReviewComparison } from "./commit-comparison.js";
import type { ReviewChange } from "./proposed-review.js";

/** An incomplete maintenance scan cannot establish that any old receipt is disposable. */
export function withReceiptRetention<T>(prune: () => T, keep: () => T): T {
  try {
    return prune();
  } catch (error) {
    if (!(error instanceof ProvisionalHistoryLimit)) throw error;
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Unavailable,
      {},
      undefined,
      "Review receipt cleanup deferred because local branches exceed the history scan limit",
    );
    return keep();
  }
}

const pair = (path: string, before: string, after: string) => JSON.stringify([path, before, after]);

/** Retention proves existing consent is still needed; it neither creates nor extends consent. */
export function retainedAcknowledgments(
  root: string,
  candidates: readonly ReviewChange[],
  heads?: string[],
): Set<string> {
  const retained = new Set<string>();
  if (!candidates.length) return retained;
  const mergeDigests = new Set<string>();
  const linear = new Map<string, string[]>();
  const paths = new Set<string>();
  for (const change of candidates) {
    const digest = reviewChangeDigest(change);
    if (change.merge) mergeDigests.add(digest);
    else {
      const key = pair(change.path, change.before, change.after);
      const group = linear.get(key);
      if (group) group.push(digest);
      else linear.set(key, [digest]);
      paths.add(change.path);
    }
  }
  const commits = retainedProvisionalVersions(root, heads);
  const revisions = commits.filter(({ parents }) => parents.length < 2).map(({ commit }) => commit);
  const batch = new Array<string>();
  let size = 0;
  const scan = (selected: readonly string[]) => {
    const fields = gitBytes(
      root,
      [
        "--literal-pathspecs",
        "diff-tree",
        "--stdin",
        "--root",
        "--no-commit-id",
        "-r",
        "--raw",
        "--no-abbrev",
        "--no-renames",
        "-z",
        "--",
        ...batch,
      ],
      selected.join("\n") + "\n",
    )
      .toString()
      .split("\0");
    if (fields.pop() !== "" || fields.length % 2) throw new InvalidInput("Invalid retained review comparison");
    for (let index = 0; index < fields.length; index += 2) {
      const match =
        /^:([0-7]{6}) ([0-7]{6}) ([a-f0-9]{40}(?:[a-f0-9]{24})?) ([a-f0-9]{40}(?:[a-f0-9]{24})?) [A-Z][0-9]*$/.exec(
          fields[index] ?? "",
        );
      const path = fields[index + 1];
      const [, beforeMode, afterMode, before, after] = match ?? [];
      if (!beforeMode || !afterMode || !before || !after || path === undefined)
        throw new InvalidInput("Invalid retained review file comparison");
      for (const digest of linear.get(pair(path, `${beforeMode}:${before}`, `${afterMode}:${after}`)) ?? [])
        retained.add(digest);
    }
  };
  const inspect = () => {
    if (!batch.length) return;
    const limit = Math.max(1, Math.floor((8 * 1024 * 1024) / (size + 192 * batch.length)));
    for (let offset = 0; offset < revisions.length; offset += limit) scan(revisions.slice(offset, offset + limit));
  };
  for (const path of paths) {
    const cost = Buffer.byteLength(path) + 4;
    if (batch.length && size + cost > 8192) {
      inspect();
      batch.length = 0;
      size = 0;
    }
    batch.push(path);
    size += cost;
  }
  inspect();
  if (mergeDigests.size)
    for (const { commit, parents } of commits) {
      if (parents.length < 2) continue;
      for (const change of committedReviewComparison(root, commit).captured.changes) {
        const digest = reviewChangeDigest(change);
        if (mergeDigests.has(digest)) retained.add(digest);
      }
    }
  return retained;
}
