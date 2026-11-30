import { liveReadingDigest } from "../review/reading-status.js";
import type { ViewContext } from "../workspace/view-context.js";

export const immutableDocument = { "data-static-document": "", "data-document-source": "commit" } as const;

export function currentDocument(context: ViewContext, storage: "plan" | "working", target: string, baseline?: string) {
  return {
    "data-document-source": baseline ? "comparison" : storage,
    "data-document-baseline": baseline,
    "data-live-document": liveReadingDigest(context, storage, target, baseline) ?? "",
    "data-reading-target": target,
    "data-reading-storage": storage,
  };
}
