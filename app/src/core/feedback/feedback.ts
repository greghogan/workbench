import { describeError, writeDiagnosticText } from "../diagnostics/diagnostics.mjs";
import { existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { userDirectory } from "../storage/storage.js";
import { publishFile, writeNew } from "../runtime/file-publication.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { isRecord } from "../runtime/values.mjs";
import { resolveRecordReference } from "../records/record-resolver.js";

function directory(): string {
  return join(userDirectory("data"), "feedback");
}

export const feedbackLimit = 1024 * 1024;
// Reserve space for a disposition and record links even on a full submission.
const storedLimit = feedbackLimit + 64 * 1024;

function projectId(value: string): string {
  if (!/^[a-z][a-z0-9_-]*$/.test(value)) throw new Error("Expected a Workbench project ID");
  return value;
}

interface FeedbackReport {
  source?: string;
  target?: string;
  body?: string;
  revision?: string;
}

export function addFeedback(title: string, report: FeedbackReport = {}): string {
  if (!title.trim() || /[\r\n]/.test(title)) throw new Error("feedback title must be one nonempty line");
  const { source, target, body } = report;
  const evidence = body?.trim();
  const routing = [
    ...(source !== undefined ? ["Source: " + projectId(source)] : []),
    ...(target !== undefined ? ["Target: " + projectId(target)] : []),
    ...(report.revision !== undefined ? ["Workbench: " + revision(report.revision)] : []),
  ]
    .map((field) => field + "\n")
    .join("");
  const contents =
    "# " +
    title.trim() +
    "\n\nDisposition: New\n" +
    routing +
    "\n## Observed problem\n\n" +
    (evidence ? evidence + "\n" : "") +
    "\n## Context\n\n## Desired outcome\n\n## Resolution\n";
  if (Buffer.byteLength(contents) > feedbackLimit) throw new Error("Feedback exceeds 1 MiB");
  const folder = directory();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const id = String(BigInt(Date.now()) * 1000000n + (process.hrtime.bigint() % 1000000n));
  const path = join(folder, `${id}.md`);
  writeNew(path, contents, 0o600);
  return path;
}

export function resolveFeedback(
  root: string,
  id: string,
  dispositionInput: string,
  explanation: string,
  references: string[],
): string {
  if (!/^\d+$/.test(id)) throw new Error("feedback ID must contain only decimal digits");
  const choice = dispositionInput.toLowerCase();
  if (choice !== "accepted" && choice !== "rejected")
    throw new Error("feedback disposition must be 'accepted' or 'rejected'");
  const disposition = choice === "accepted" ? "Accepted" : "Rejected";
  if (!explanation.trim() || /[\r\n]/.test(explanation) || explanation.trim() === "## Resolution")
    throw new Error("feedback explanation must be one nonempty line distinct from the resolution heading");
  for (const reference of references) {
    const parsed = resolveRecordReference(root, reference);
    if (parsed.contents === undefined && !existsSync(parsed.path)) throw new Error(`record not found: ${reference}`);
  }
  const path = feedbackPath(id);
  const previous = readBoundedFile(path, storedLimit, "feedback");
  const original = previous.toString("utf8");
  const { information, newline } = parseFeedback(original);
  if (information.disposition !== "New") throw new Error(path + ": feedback is not open");
  const contents =
    original
      .replace(/^Disposition: New\r?$/m, "Disposition: " + disposition + (newline === "\r\n" ? "\r" : ""))
      .trimEnd() +
    newline +
    newline +
    explanation.trim() +
    newline +
    (references.length ? newline + "Records: " + references.join(", ") + newline : "");
  if (Buffer.byteLength(contents) > storedLimit)
    throw new Error("Resolution exceeds the space available in this feedback record");
  publishFile(path, contents, previous, 0o600);
  return path;
}

function feedbackPath(id: string): string {
  if (!/^\d+$/.test(id)) throw new Error("feedback ID must contain only decimal digits");
  const path = join(directory(), `${id}.md`);
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error(`${path}: expected a regular feedback file`);
  return path;
}

export function readFeedback(id: string): { id: string; path: string; contents: string } {
  const path = feedbackPath(id);
  const contents = readBoundedFile(path, storedLimit, "feedback").toString("utf8");
  return { id, path, contents };
}

export function exportFeedback(id: string) {
  const { contents } = readFeedback(id);
  parseFeedback(contents);
  return { version: 1, id, contents };
}

export function importFeedback(input: unknown): { id: string; path: string } {
  if (
    !isRecord(input) ||
    input.version !== 1 ||
    typeof input.id !== "string" ||
    !/^\d{1,32}$/.test(input.id) ||
    typeof input.contents !== "string"
  )
    throw new Error("Invalid feedback export");
  const { id, contents } = input;
  parseFeedback(contents);
  const folder = directory();
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, id + ".md");
  try {
    writeNew(path, contents, 0o600);
  } catch (error) {
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw error;
    if (readFeedback(id).contents !== contents)
      throw new Error("Different feedback already exists with ID " + id, { cause: error });
  }
  return { id, path };
}

function revision(value: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)) throw new Error("Expected a full Workbench commit ID");
  return value;
}

/** Only the routing header and final resolution belong to Workbench. Quoted diagnostics may contain either. */
function parseFeedback(contents: string) {
  if (Buffer.byteLength(contents) > storedLimit) throw new Error("Feedback exceeds storage limit");
  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  const end = contents.search(/^## /m);
  const [first, ...lines] = contents.slice(0, end).trimEnd().split(/\r?\n/);
  if (!first?.startsWith("# ") || !first.slice(2).trim() || end < 0) throw new Error("Invalid feedback contents");
  const fields = new Map<string, string>();
  for (const line of lines) {
    if (!line.trim()) continue;
    const [, name, value] = /^(Disposition|Source|Target|Workbench): (.+)$/.exec(line) ?? [];
    if (!name || !value || fields.has(name)) throw new Error("Invalid or duplicate feedback header");
    fields.set(name, value);
  }
  const disposition = fields.get("Disposition"),
    source = fields.get("Source"),
    target = fields.get("Target"),
    pin = fields.get("Workbench");
  if (disposition !== "New" && disposition !== "Accepted" && disposition !== "Rejected")
    throw new Error("Invalid feedback disposition");
  if (disposition === "New" && Buffer.byteLength(contents) > feedbackLimit) throw new Error("Feedback exceeds 1 MiB");
  const marker = [...contents.matchAll(/^## Resolution\r?$/gm)].at(-1);
  if (!marker) throw new Error("Feedback is missing its resolution section");
  const resolved = !!contents.slice(marker.index + marker[0].length).trim();
  if (resolved === (disposition === "New"))
    throw new Error(
      resolved ? "Open feedback resolution already has content" : "Resolved feedback requires an explanation",
    );
  return {
    newline,
    information: {
      title: first.slice(2).trim(),
      disposition,
      ...(source ? { source: projectId(source) } : {}),
      ...(target ? { target: projectId(target) } : {}),
      ...(pin ? { revision: revision(pin) } : {}),
    },
  };
}

export function queryFeedback(options: { all?: boolean; source?: string; target?: string }, query?: string) {
  if (query !== undefined && !query.trim()) throw new Error("search query must be nonempty");
  const source = options.source === undefined ? undefined : projectId(options.source);
  const target = options.target === undefined ? undefined : projectId(options.target);
  const folder = directory();
  const needle = query?.toLowerCase();
  return (existsSync(folder) ? readdirSync(folder) : [])
    .filter((name) => /^\d+\.md$/.test(name))
    .sort((a, b) => Number(BigInt(a.slice(0, -3)) - BigInt(b.slice(0, -3))) || a.localeCompare(b))
    .flatMap((name) => {
      const id = name.slice(0, -3);
      let entry, header;
      try {
        entry = readFeedback(id);
        header = parseFeedback(entry.contents).information;
      } catch (error) {
        writeDiagnosticText("Skipped feedback " + id + ": " + describeError(error));
        return [];
      }
      if (!options.all && header.disposition !== "New") return [];
      if ((source && header.source !== source) || (target && header.target !== target)) return [];
      if (needle && ![entry.id, entry.contents].join("\n").toLowerCase().includes(needle)) return [];
      return [{ id: entry.id, path: entry.path, ...header }];
    });
}
