import { liveReadingDigest } from "../review/reading-status.js";
import type { ViewContext } from "../workspace/view-context.js";

export const immutableDocument = { "data-static-document": "" } as const;

export function currentDocument(context: ViewContext, storage: "plan" | "working", target: string) {
  return {
    "data-live-document": liveReadingDigest(context, storage, target) ?? "",
    "data-reading-target": target,
    "data-reading-storage": storage,
  };
}
