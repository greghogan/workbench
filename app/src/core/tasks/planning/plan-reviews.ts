import { DocumentReviewStore } from "../../review/document-reviews.js";
import { planningPaths } from "./plan-model.js";

export function planReviewTargets(reference: string, paths: Iterable<string>): string[] {
  return [
    reference,
    ...Array.from(paths)
      .filter((path) => path.startsWith(planningPaths.files))
      .map((path) => reference + "/" + path.slice(planningPaths.files.length)),
  ];
}

export function planReviewMoves(
  targets: readonly string[],
  translate: (target: string) => string,
  location: (previous: string) => string,
) {
  return targets.map((target) => ({
    before: { unit: "plan", target },
    after: { unit: "plan", target: translate(target) },
    location,
  }));
}

export function planReviewImpact(checkouts: readonly string[], targets: readonly string[]) {
  return checkouts.flatMap((checkout) => {
    const { documents, submitted } = new DocumentReviewStore(checkout).planImpact(targets);
    return documents.length || submitted.length ? [{ checkout, documents, submitted }] : [];
  });
}
