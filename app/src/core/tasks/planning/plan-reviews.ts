import type { GitEntry } from "../../git/git-snapshot.js";
import { DocumentReviewStore, type ReviewTarget } from "../../review/document-reviews.js";
import { planningPaths } from "./plan-model.js";

export function planReviewTargets(reference: string, entries: ReadonlyMap<string, GitEntry>): ReviewTarget[] {
  const instance = entries.get(planningPaths.instance)?.oid;
  const paths = [...entries.keys()].filter((path) => path.startsWith(planningPaths.files));
  return [reference, ...paths.map((path) => reference + "/" + path.slice(planningPaths.files.length))].map(
    (target) => ({ unit: "plan", target, ...(instance ? { instance } : {}) }),
  );
}

export function planReviewMoves(
  targets: readonly ReviewTarget[],
  translate: (target: string) => string,
  location: (previous: string) => string,
) {
  return targets.map((target) => ({
    before: target,
    after: { ...target, target: translate(target.target) },
    location,
  }));
}

export function planReviewImpact(checkouts: readonly string[], targets: readonly ReviewTarget[]) {
  return checkouts.flatMap((checkout) => {
    const { documents, submitted } = new DocumentReviewStore(checkout).planImpact(targets);
    return documents.length || submitted.length ? [{ checkout, documents, submitted }] : [];
  });
}
