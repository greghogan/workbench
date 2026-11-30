import { reviewText } from "../../core/review/review-snapshot.js";
import type { JSX } from "preact";
import type { RecordLookup } from "../../core/records/record-lookup.js";
import { markdown, type MarkdownRecord } from "./markdown-view.js";
import { reviewDifference } from "./document-review.js";
import { codeDifference, type FileDifferenceOptions } from "./code-difference.js";

export function historyComparison(
  before: Buffer | undefined,
  after: Buffer | undefined,
  options: { path: string; split?: boolean | undefined; tooLarge?: boolean } & (
    | ({ purpose: "file" } & FileDifferenceOptions)
    | {
        purpose: "record";
        record: MarkdownRecord;
        previousRecord?: MarkdownRecord;
        references: RecordLookup;
        pageTitle?: string;
      }
  ),
): JSX.Element {
  if (options.tooLarge) return <p class="notice">File exceeds the preview limit; download and inspect it.</p>;
  if ([before, after].some((bytes) => bytes !== undefined && !reviewText(bytes)))
    return <p class="notice">Binary file: download and inspect it.</p>;
  const previous = before?.toString(),
    current = after?.toString();
  if (options.purpose === "file") return codeDifference(previous, current, options.split, options.path, options);
  if (options.path.endsWith(".md"))
    return before && after && previous !== current
      ? reviewDifference({
          before: previous ?? "",
          after: current ?? "",
          unchanged: false,
          context: {
            record: options.record,
            ...(options.previousRecord ? { previousRecord: options.previousRecord } : {}),
            records: options.references,
            ...(options.pageTitle ? { pageTitle: options.pageTitle } : {}),
          },
          split: options.split,
        })
      : markdown(current ?? previous ?? "", options.record, options.references, options.pageTitle);
  return codeDifference(previous, current, options.split, options.path, { context: "all" });
}
