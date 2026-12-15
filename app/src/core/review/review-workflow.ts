import type { OpenDocumentReview } from "./document-reviews.js";

export type ReviewWorkflow = "plans" | "reviews";

export const encodeReviewResource = (identity: string): string => encodeURIComponent(identity).replace(/%3A/gi, ":");

/** Preserve the mount and view selections while retargeting just a record resource. */
export function retargetReviewResource(
  location: string,
  rewrite: (identity: string) => string,
  scope?: [string, string],
): string {
  const url = new URL(location, "http://workbench.invalid");
  const segments = url.pathname.split("/");
  for (const [position, segment] of segments.entries()) {
    const encoded = segments[position + 1];
    if ((segment !== "plans" && segment !== "records") || !encoded) continue;
    const identity = decodeURIComponent(encoded);
    const target = rewrite(identity);
    if (target !== identity) segments[position + 1] = encodeReviewResource(target);
  }
  if (url.searchParams.get("scope") === scope?.[0]) url.searchParams.set("scope", scope[1]);
  return segments.join("/") + url.search + url.hash;
}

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
