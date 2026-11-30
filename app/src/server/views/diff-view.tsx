import { splitComparison } from "../review/comparison-preference.js";
import { compareFileLines } from "../review/file-comparison.js";
import { isTimestamp } from "../presentation/date-time.js";
import { prepareDocumentComparison } from "../review/document-comparison-model.js";
import type { ComponentChildren, JSX } from "preact";
import { parsePatch } from "diff";
import type { SourceDifference } from "../review/diff.js";
import { isDeepStrictEqual } from "node:util";
import { metadataLabel } from "../../core/records/record-metadata.js";
import type { RecordLookup } from "../../core/records/record-lookup.js";
import { metadataSection, metadataValue, metadataList } from "./record-content.js";
import { markdownParser, markdownTokens, type MarkdownRecord, type RenderedImages } from "./markdown-view.js";
import { reviewAnnotations, type TextPart } from "../review/document-comparison.js";
import type { ComparisonResult } from "../review/comparison-result.js";
export interface DifferenceContext {
  record?: MarkdownRecord | undefined;
  previousRecord?: MarkdownRecord;
  records: RecordLookup;
  pageTitle?: string;
  renderedImages?: RenderedImages;
}

export function showsImageChange(
  images: RenderedImages,
  path: string,
  change: "added" | "changed" | "removed",
  before: string | undefined,
  after: string | undefined,
): boolean {
  const shown = images.get(path);
  if (!shown || before === after) return false;
  return (
    (change === "added" || (before !== undefined && shown.has(before))) &&
    (change === "removed" || (after !== undefined && shown.has(after)))
  );
}
/** Creation and removal have their own file status; describe meaningful changes to existing files. */
export function fileModeChange(before: string | undefined, after: string | undefined): string | undefined {
  if (!before || !after || before === after || before === "000000" || after === "000000") return;
  if (before === "100644" && after === "100755") return "Executable permission added";
  if (before === "100755" && after === "100644") return "Executable permission removed";
  const labels: Record<string, string> = {
    "100644": "Regular file",
    "100755": "Executable file",
    "120000": "Symbolic link",
    "160000": "Git submodule",
  };
  return `File type: ${labels[before] ?? before} → ${labels[after] ?? after}`;
}
function highlightedPart(part: TextPart): ComponentChildren {
  if (part.change === "same") return part.text;
  const Tag = part.change === "added" ? "ins" : "del";
  const whitespace = part.text.length > 0 && !part.text.trim();
  return (
    <Tag class={whitespace ? "diff-whitespace" : undefined} title={whitespace ? "Whitespace change" : undefined}>
      {part.text}
    </Tag>
  );
}
function separated(parts: TextPart[]): ComponentChildren {
  return parts.map((part, index) => (
    <>
      {part.change === "added" && parts[index - 1]?.change === "removed" && (
        <span class="diff-separator" aria-hidden="true">
          {" "}
        </span>
      )}
      {highlightedPart(part)}
    </>
  ));
}
/** Complete formatted documents share the normal renderer's escaping, links, headings, and metadata presentation. */
export function sourceDiffView(
  difference: SourceDifference | null | undefined,
  context: DifferenceContext,
  override?: boolean,
): JSX.Element {
  if (!difference) return <p class="empty">No changes.</p>;
  const parser = markdownParser(context.record, context.records),
    previous = markdownParser(context.previousRecord ?? context.record, context.records, "previous-"),
    current = markdownParser(context.record, context.records, "current-");
  const {
    old,
    next,
    compared,
    rows: metadataRows,
    sameMetadata,
  } = prepareDocumentComparison(difference, context.pageTitle, { parser, previousParser: previous });
  const split = override ?? splitComparison(() => compareFileLines(old.body, next.body, 20));
  for (const renderer of [parser, previous, current]) reviewAnnotations(renderer);
  const rows = metadataRows.map(({ key, before, after, same, parts, entries }) => {
    const value = (side: "unified" | "previous" | "current") => {
      const present =
        side === "previous"
          ? Object.hasOwn(old.values, key)
          : side === "current"
            ? Object.hasOwn(next.values, key)
            : true;
      if (!present) return null;
      let content: ComponentChildren;
      if (same) content = metadataValue(after, context.records);
      else if (entries)
        content = (
          <ul>
            {entries.map(({ added, removed, value }) => {
              if ((added && side === "previous") || (removed && side === "current")) return null;
              return metadataList(value, context.records, 0, added ? "ins" : removed ? "del" : undefined);
            })}
          </ul>
        );
      else if (parts && !isTimestamp(before) && !isTimestamp(after))
        content = (
          <span class="metadata-text">
            {separated(
              parts.filter((part) => side === "unified" || part.change !== (side === "previous" ? "added" : "removed")),
            )}
          </span>
        );
      else
        content = (
          <>
            {side !== "current" && Object.hasOwn(old.values, key) && (
              <del>{metadataValue(before, context.records)}</del>
            )}
            {side === "unified" && Object.hasOwn(old.values, key) && Object.hasOwn(next.values, key) && (
              <span class="diff-separator" aria-hidden="true">
                {" "}
              </span>
            )}
            {side !== "previous" && Object.hasOwn(next.values, key) && (
              <ins>{metadataValue(after, context.records)}</ins>
            )}
          </>
        );
      return (
        <section class="record-metadata">
          {metadataSection(
            side === "unified" && !Object.hasOwn(next.values, key) ? (
              <del>{metadataLabel(key)}</del>
            ) : side === "unified" && !Object.hasOwn(old.values, key) ? (
              <ins>{metadataLabel(key)}</ins>
            ) : (
              metadataLabel(key)
            ),
            content,
          )}
        </section>
      );
    };
    return {
      unified: split ? null : value("unified"),
      previous: split ? value("previous") : null,
      current: split ? value("current") : null,
    };
  });
  const modeChanges = (difference.patch ? parsePatch(difference.patch) : []).flatMap((patch) => {
    const description = fileModeChange(patch.oldMode, patch.newMode);
    return description ? [<p class="diff-header">{description}</p>] : [];
  });
  const sourceChanged = difference.before !== difference.after || modeChanges.length > 0;
  const environment = context.renderedImages ? { renderedImages: context.renderedImages } : undefined;
  const blocks = [
    ...rows,
    ...compared.rows.map((row) => ({
      unified: split ? null : markdownTokens(parser, row.unified, "", environment),
      previous: split ? markdownTokens(previous, row.previous, "", environment) : null,
      current: split ? markdownTokens(current, row.current, "", environment) : null,
    })),
  ];
  const classes = "document-diff" + (split ? " split" : "");
  const scrollIndex = split ? 0 : undefined;
  const sourceOnly =
    sourceChanged && !modeChanges.length && !compared.changed && sameMetadata && !compared.referencesChanged;
  return (
    <section class="document-comparison">
      {modeChanges}
      {old.error || next.error ? <p class="notice">{old.error || next.error}</p> : null}
      {compared.coarse && <p class="notice">Some edited blocks are highlighted in full.</p>}
      {sourceOnly && <p class="notice">Only source formatting or comments changed.</p>}
      {!sourceOnly && !isDeepStrictEqual(old.comments, next.comments) && (
        <p class="notice">Frontmatter comments also changed.</p>
      )}
      {compared.referencesChanged && <p class="notice">Reference definitions changed.</p>}
      <div class="document-comparison-body">
        <section class={classes} aria-label="Document differences" tabIndex={scrollIndex}>
          {split ? (
            <table class="document-diff-table">
              <thead class="column-labels">
                <tr>
                  <th scope="col" aria-label="Previous">
                    <span class="sr-only">Previous</span>
                  </th>
                  <th scope="col" aria-label="Current">
                    <span class="sr-only">Current</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {blocks.map((row) => (
                  <tr>
                    <td data-diff-side="before">{row.previous}</td>
                    <td data-diff-side="after">{row.current}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            blocks.map((row) => row.unified)
          )}
        </section>
        <div class="document-gutter-slot">
          <div class="document-gutter" hidden>
            <canvas aria-hidden="true" tabIndex={-1} />
            <input
              type="range"
              min={0}
              max={100}
              value={0}
              aria-label="Document position"
              aria-orientation="vertical"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
export function comparisonView(result: ComparisonResult, context: DifferenceContext, split?: boolean): JSX.Element {
  return result.state === "unavailable" ? (
    <p class="notice">Source differences unavailable: {result.problem}</p>
  ) : (
    sourceDiffView(result.difference, context, split)
  );
}
