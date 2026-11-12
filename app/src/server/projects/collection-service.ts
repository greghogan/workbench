import { contentsDiff } from "../review/diff.js";
import { prepareCollectionReview } from "../../core/collections/collection-service.js";
import type { CollectionPin } from "../../core/collections/collection-schema.js";
import type { GitCollectionOptions } from "../../core/collections/collection-git.js";
import { reconcileCollection, type CollectionReviewPlan } from "../../core/collections/collection-reconcile.js";
import { StateConflict } from "../../core/runtime/input-errors.js";
import { acceptCollectionAdoption } from "../../core/collections/initial-collection.js";
import type { CollectionPreview } from "./protocol.js";

export interface CollectionRequest {
  acceptAll?: boolean;
  source: string;
  commit: string;
  collection: string;
  visibility: "public" | "private";
  id?: string;
}
/** Both interfaces use the same validated reconciliation, including its exact publication plan. */
export async function previewCollection(root: string, request: CollectionRequest): Promise<CollectionPreview> {
  let plan: CollectionReviewPlan | undefined;
  await reconcileCollection(
    root,
    request.source,
    request satisfies GitCollectionOptions,
    request.id,
    undefined,
    (current) => {
      plan = current;
      return "preview";
    },
  );
  if (!plan) throw new Error("collection preview was not produced");
  return {
    ...plan,
    differences: Object.fromEntries(
      plan.files
        .filter((file) => /\/ADR-[0-9A-Z]+\.md$/.test(file.path) && file.before !== null && file.after !== null)
        .map((file) => [file.path, contentsDiff(file.before ?? "", file.after ?? "", file.path)]),
    ),
  };
}
export async function applyCollection(
  root: string,
  request: CollectionRequest,
  expected: string,
): Promise<CollectionPin> {
  return reconcileCollection(root, request.source, request, request.id, undefined, (plan) => {
    if (plan.digest !== expected)
      throw new StateConflict("collection proposal changed; prepare and review a fresh preview");
    return undefined;
  });
}

export interface CollectionApplication {
  id: string;
  issues: string[];
  omitted: number;
}
/** Applying is distinct from preparation: a later diagnostic never misreports the already applied files as unchanged. */
export async function applyCollectionForReview(
  root: string,
  request: CollectionRequest,
  expected: string,
): Promise<CollectionApplication> {
  if (request.acceptAll && request.id)
    throw new StateConflict("Review adaptations when updating an existing collection");
  const pin = await applyCollection(root, request, expected);
  if (request.acceptAll) acceptCollectionAdoption(root, pin);
  return { id: pin.id, ...(await prepareCollectionReview(root)) };
}
