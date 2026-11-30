import type { OpenDocumentReview } from "./document-reviews.js";

export type ReviewWorkflow = "plans" | "reviews";

/** Open review summaries retain their destination URL across moves and restarts. */
export function reviewWorkflow(location: string, isBacklog?: (id: string) => boolean): ReviewWorkflow {
  const path = new URL(location, "http://workbench.invalid").pathname.replace(/^\/projects\/[a-f0-9]{24}(?=\/)/, "");
  if (/^\/plans\/[^/]+(?:\/files)?$/.test(path)) return "plans";
  const record = /^\/records\/([^/]+)$/.exec(path)?.[1];
  if (record && isBacklog?.(decodeURIComponent(record))) return "plans";
  return "reviews";
}

export function selectReviewComments(
  reviews: readonly OpenDocumentReview[],
  includes: (scope: string, collection: string) => boolean,
  workflow?: ReviewWorkflow,
  isBacklog?: (id: string) => boolean,
): OpenDocumentReview[] {
  return reviews
    .filter(
      ({ scope, collection, location }) =>
        includes(scope, collection) && (workflow === undefined || reviewWorkflow(location, isBacklog) === workflow),
    )
    .reverse();
}
