import { InvalidInput } from "../runtime/input-errors.js";
import { recordDocument, recordTitle, type ProseKind } from "./record-document.js";
import MarkdownIt from "markdown-it";
const parser = new MarkdownIt({ html: true });

export const requiredExperimentProtocol = [
  "Hypothesis",
  "Candidate and baseline",
  "Independent variable",
  "Controls and correctness",
  "Workload",
  "Evaluation rule",
];
export const experimentEvidenceSections = ["Execution provenance", "Evidence", "Decision"] as const;

/** Use top-level Markdown headings only. A heading in a code sample cannot end the protocol. */
function sections(contents: string) {
  const result: { name: string; start: number; filled: boolean }[] = [];
  const tokens = parser.parse(contents, {});
  let current: (typeof result)[number] | undefined;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token) continue;
    if (token.type === "heading_open") {
      if (token.level === 0 && token.tag === "h1") current = undefined;
      if (token.level === 0 && token.tag === "h2") {
        current = { name: tokens[i + 1]?.content ?? "", start: token.map?.[0] ?? 0, filled: false };
        result.push(current);
      }
      i += 2;
    } else if (
      current &&
      (token.type === "html_block" ? token.content.replace(/<!--[\s\S]*?-->/g, " ") : token.content).trim()
    )
      current.filled = true;
  }
  return result;
}

export function section(contents: string, heading: string): boolean {
  return sections(contents).some((item) => item.name === heading && item.filled);
}

/** Only the trailing outcome can change while retaining approval of the protocol. */
export function experimentSections(body: string) {
  const headings = sections(body);
  const outcome = new Set<string>(experimentEvidenceSections);
  const seen = new Set<string>();
  const filled = new Set<string>();
  let end: number | undefined;
  for (const { name, start, filled: hasText } of headings) {
    if (outcome.has(name)) end ??= start;
    else if (end !== undefined) throw new InvalidInput("Place protocol sections before the experiment outcome");
    if ((outcome.has(name) || requiredExperimentProtocol.includes(name)) && seen.has(name))
      throw new InvalidInput("Duplicate experiment section: " + name);
    seen.add(name);
    if (hasText) filled.add(name);
  }
  const select = (names: readonly string[]) => names.filter((name) => !filled.has(name));
  return {
    protocol: (end === undefined ? body : body.split(/\r?\n/).slice(0, end).join("\n")).trimEnd(),
    missing: select(requiredExperimentProtocol),
    missingEvidence: select(experimentEvidenceSections),
    hasEvidence:
      end !== undefined &&
      body
        .split(/\r?\n/)
        .slice(end)
        .some((line) => line.trim() && !/^## (Execution provenance|Evidence|Decision)\s*$/.test(line)),
  };
}

export function proseRecordErrors(kind: ProseKind, number: string, path: string, contents: string): string[] {
  const errors: string[] = [];
  const { metadata, body } = recordDocument(kind, contents, path);
  recordTitle(kind, number, contents);
  if (kind === "EXP") {
    const parsed = experimentSections(body);
    for (const heading of parsed.missing) errors.push(`${path}: missing or empty ## ${heading}`);
    if (["Accepted", "Rejected", "Inconclusive"].includes(metadata.status ?? ""))
      for (const heading of parsed.missingEvidence) errors.push(`${path}: completed experiment needs ## ${heading}`);
  }
  if (kind === "ENV" && !section(body, "Hardware configuration"))
    errors.push(`${path}: missing or empty ## Hardware configuration`);
  return errors;
}
