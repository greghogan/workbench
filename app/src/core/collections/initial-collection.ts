import { initialToolPin } from "../distribution/project-tool-pin.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ReviewSource, approveReviewFiles, reviewStatus } from "../review/review-service.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { StateConflict } from "../runtime/input-errors.js";
import { ownedPath } from "../runtime/paths.js";
import { collectionFileLimit } from "./collection-files.js";
import { collectionOriginals } from "./collection-snapshots.js";

import type { CollectionPin } from "./collection-schema.js";

/** Adopt committed policy, including when the development checkout contains unreviewed edits. */
export function initialCollectionSource(distribution: string) {
  const checkout = existsSync(join(distribution, ".git")) ? distribution : undefined;
  const pin = initialToolPin(distribution);
  return {
    source: pin.repository.replace(/^git\+/, ""),
    commit: pin.revision,
    ...(checkout ? { fetchFrom: checkout } : {}),
  };
}

/** One explicit acceptance covers the verified import, never project adaptations or unrelated records. */
export function acceptCollectionAdoption(root: string, pin: CollectionPin): void {
  const original = collectionOriginals(pin);
  const prefix = `workbench/collections/${pin.id}/`;
  const changes = reviewStatus(root, ReviewSource.Working).changes.filter((change) => change.path.startsWith(prefix));
  for (const change of changes) {
    const expected = original.files.get(`workbench/${change.path.slice(prefix.length)}`);
    if (
      !expected ||
      !existsSync(ownedPath(root, change.path)) ||
      !readBoundedFile(ownedPath(root, change.path), collectionFileLimit, "initial collection acceptance").equals(
        expected,
      )
    )
      throw new StateConflict(
        "Collection differs from its pinned original; review its project adaptations with workbench review.",
      );
  }
  if (changes.length)
    approveReviewFiles(
      root,
      changes.map(({ path, digest }) => ({ path, digest })),
      true,
      ReviewSource.Working,
    );
}
