import type { ProjectHierarchy } from "../projects/project-hierarchy.js";
import type { OpenDocumentReview } from "./document-reviews.js";

export const reviewWorkflows = ["plans", "reviews"] as const;
export type ReviewWorkflow = (typeof reviewWorkflows)[number];
export interface CommentScope {
  project?: string;
  collection?: string;
}
export interface CommentSelection extends CommentScope {
  checkout?: string;
  workflow?: ReviewWorkflow;
}

/** Keep the agent handoff in the same grammar as the CLI. Values are registry identifiers. */
export function commentArguments(selection: CommentScope & { checkout: string }) {
  if (selection.collection && selection.project) throw new Error("Select either --project or --collection");
  const options = ["--all", "--checkout", selection.checkout];
  if (selection.collection) options.push("--collection", selection.collection);
  if (selection.project) options.push("--project", selection.project);
  return options;
}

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

/** The root project spans the checkout, including imported collections. */
export function workflowScope(hierarchy: ProjectHierarchy, selection: CommentScope) {
  const { project, collection } = selection;
  if (collection) return (_scope: string, owner = "") => owner === collection;
  if (!project || project === hierarchy.projects[0]?.id) return () => true;
  const scopes = new Set(
    hierarchy.projects
      .filter((item) => hierarchy.lineage(item).some((ancestor) => ancestor.id === project))
      .map((item) => item.id),
  );
  return (scope: string, owner = "") => !owner && scopes.has(scope);
}

export function reviewWorkflow(reference: string, isBacklog?: (id: string) => boolean | undefined): ReviewWorkflow {
  if (!reference) return "reviews";
  return (isBacklog?.(reference) ?? reference.includes(":plan/")) ? "plans" : "reviews";
}

export function partitionComments(
  reviews: readonly OpenDocumentReview[],
  includes: (scope: string, collection: string) => boolean,
  isBacklog: (id: string) => boolean | undefined,
) {
  const groups: Record<ReviewWorkflow, OpenDocumentReview[]> = { plans: [], reviews: [] };
  for (const review of reviews) {
    if (includes(review.scope, review.collection)) groups[reviewWorkflow(review.reference, isBacklog)].push(review);
  }
  groups.plans.reverse();
  groups.reviews.reverse();
  return groups;
}
