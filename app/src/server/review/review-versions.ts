import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import type { Confirmation, reviewSource } from "./review-request.js";
import { DifferenceLayout } from "../routes/navigation-state.js";
import { routeURL } from "../routes/locations.js";
import { Route } from "../routes/routes.js";
import { reviewIdentity, reviewRetention } from "../../core/review/review-snapshot.js";
import { presentedReviewDigest, type PresentedReview, type ReviewChange } from "../../core/review/review-service.js";
import type { ReviewDocument } from "../workspace/workspace-service.js";
import { WebError } from "../http/errors.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";

interface RetainedReview {
  version: PresentedReview;
  before: string | null;
}

/** One listener owns bounded immutable presentations independently of the current workspace snapshot. */
export class ReviewVersions {
  private readonly versions: WeightedCache<RetainedReview>;
  constructor(options: { capacity?: number; maximumBytes?: number } = {}) {
    const { capacity = reviewRetention.capacity, maximumBytes = reviewRetention.maximumBytes } = options;
    if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1)
      throw new Error("Invalid review retention capacity");
    this.versions = new WeightedCache(maximumBytes, capacity);
  }

  retain(change: ReviewChange, document: Pick<ReviewDocument, "before" | "after" | "error">, head: string): void {
    this.retainBatch([{ change, document, downloadBefore: !change.path.endsWith(".md") }], head);
  }
  retainBatch(
    presentations: {
      change: ReviewChange;
      document: Pick<ReviewDocument, "before" | "after" | "error">;
      downloadBefore?: boolean;
    }[],
    head: string,
  ): void {
    const batch = new Map<string, { value: RetainedReview; cost: number }>();
    for (const { change, document, downloadBefore } of presentations) {
      if (document.error) throw new WebError(409, document.error);
      const identity = reviewIdentity(change);
      const version: PresentedReview = Object.freeze({
        head,
        change: Object.freeze(identity),
        contents: document.after,
      });
      const before = downloadBefore ? document.before : null;
      const value = Object.freeze({ version, before });
      batch.set(presentedReviewDigest(identity, head), { value, cost: retainedBytes(value) + 256 });
    }
    if (!this.versions.setBatch(batch))
      throw new WebError(413, "This complete review exceeds retained capacity; review the group using the CLI");
  }

  get(
    path: string,
    digest: string,
    selection: Confirmation = { layout: DifferenceLayout.Inline },
    source: ReturnType<typeof reviewSource> = {},
  ): RetainedReview {
    const entry = this.versions.get(digest);
    if (entry?.version.change.path !== path)
      throw new WebError(409, "This review version is no longer retained; refresh the review before confirming", {
        recovery: {
          href: selection.commit
            ? routeURL(Route.History, { path, ...selection, ...source })
            : routeURL(Route.Review, { path, ...selection, ...source }),
          label: "Refresh review",
        },
      });
    return entry;
  }

  clear(): void {
    this.versions.clear();
  }
}
