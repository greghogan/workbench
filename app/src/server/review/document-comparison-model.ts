import { parseDocument, visit } from "yaml";
import { diffArrays } from "diff";
import { isStringArray } from "../../core/runtime/values.mjs";
import { isDeepStrictEqual } from "node:util";
import { splitFrontmatter } from "../../core/records/record-document.js";
import { metadataObject } from "../../core/records/record-metadata.js";
import { compareDocuments, textChanges } from "./document-comparison.js";
import type { SourceDifference } from "./diff.js";
import type { MarkdownIt as MarkdownParser } from "markdown-it";
import { ComparisonWork, replaceMiddle, type ComparisonBudget } from "./comparison-budget.js";

function fields(contents: string): {
  body: string;
  values: Record<string, unknown>;
  comments: string[];
  error: string;
} {
  const parts = splitFrontmatter(contents);
  if (!parts) return { body: contents, values: {}, comments: [], error: "" };
  try {
    const document = parseDocument(parts.yaml);
    if (document.errors.length) throw new Error("Invalid record fields");
    const values: unknown = document.toJS();
    if (!metadataObject(values)) throw new Error("Expected record fields");
    const comments: (string | null | undefined)[] = [document.commentBefore, document.comment];
    visit(document, {
      Node: (_key, node) => {
        comments.push(node.commentBefore, node.comment);
      },
    });
    return {
      body: parts.body,
      values,
      comments: comments.filter((comment): comment is string => !!comment),
      error: "",
    };
  } catch {
    return {
      body: parts.body,
      values: {},
      comments: [],
      error: "Record fields could not be parsed. Review the file using the command line.",
    };
  }
}
function compareEntries<T>(before: T[], after: T[], work: ComparisonWork, comparator?: (left: T, right: T) => boolean) {
  const changes =
    work.available() &&
    diffArrays(before, after, {
      ...(comparator ? { comparator } : {}),
      timeout: Math.min(10, work.remaining()),
      maxEditLength: work.maxEdits,
    });
  if (changes) return changes;

  return replaceMiddle(before, after, comparator);
}

// Object lists need an unambiguous key. Compare complete entries so a changed artifact is
// shown as a replacement and the reviewer can inspect its previous and current details.
function artifacts(values: unknown): values is Record<string, unknown>[] {
  if (!Array.isArray(values)) return false;
  const names = new Set<string>();
  for (const row of values as unknown[]) {
    if (!metadataObject(row) || typeof row.file !== "string" || !row.file || names.has(row.file)) return false;
    names.add(row.file);
  }
  return true;
}

function listChanges(key: string, before: unknown, after: unknown, work: ComparisonWork) {
  if (isStringArray(before) && isStringArray(after)) return compareEntries(before, after, work);
  if (key === "artifacts" && artifacts(before) && artifacts(after))
    return compareEntries(before, after, work, (a, b) => a.file === b.file && isDeepStrictEqual(a, b));
  return undefined;
}

/** Preparation owns values and comparison decisions; rendering owns mutable Markdown renderer tokens. */
export function prepareDocumentComparison(
  difference: SourceDifference,
  pageTitle?: string,
  options: { parser?: MarkdownParser; previousParser?: MarkdownParser; budget?: ComparisonBudget } = {},
) {
  const work = new ComparisonWork(options.budget);
  const old = fields(difference.before),
    next = fields(difference.after);
  const previousKeys = Object.keys(old.values);
  const currentKeys = Object.keys(next.values);
  const changes = compareEntries(previousKeys, currentKeys, work);
  const keys = [...new Set(changes.flatMap((change) => change.value))];
  return {
    old,
    next,
    compared: compareDocuments(old.body, next.body, pageTitle, { ...options, reuse: true, work }),
    sameMetadata: isDeepStrictEqual(old.values, next.values),
    rows: keys.map((key) => {
      const before = old.values[key],
        after = next.values[key];
      const same = isDeepStrictEqual(before, after);
      return {
        key,
        before,
        after,
        same,
        entries: same ? undefined : listChanges(key, before, after, work),
        parts: typeof before === "string" && typeof after === "string" ? textChanges(before, after, work) : undefined,
      };
    }),
  };
}
