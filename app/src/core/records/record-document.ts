import { parseDocument, parse as yamlParse, stringify } from "yaml";
import { isRecord } from "../runtime/values.mjs";
import { normalizedNumber, type Kind } from "./record-identity.js";
import { observeRecord } from "./record-observation.js";

export type ProseKind = Exclude<Kind, "CIT" | "REL">;
export const taskStatuses = ["Planned", "Approved", "Accepted", "Canceled"] as const;
export const experimentStatuses = ["Planned", "Running", "Accepted", "Rejected", "Inconclusive"] as const;
export type TaskStatus = (typeof taskStatuses)[number];
export type ExperimentStatus = (typeof experimentStatuses)[number];
export const terminalTask: ReadonlySet<string> = new Set(["Accepted", "Canceled"]);
interface MetadataFields {
  summary?: never;
  agent_instruction?: never;
  status?: never;
  parent?: never;
  depends_on?: never;
  environment?: never;
  added_at?: never;
  extensions?: Record<string, unknown>;
}
type Fields<T> = Omit<MetadataFields, keyof T> & T;
export interface MetadataByKind {
  ADR: Fields<{ summary: string; agent_instruction?: string }>;
  TSK: Fields<{
    status: TaskStatus;
    parent?: string | null;
    depends_on?: string[];
    added_at?: string;
  }>;
  EXP: Fields<{ status: ExperimentStatus; environment: string | null }>;
  ENV: MetadataFields;
}
export type Metadata = MetadataByKind[ProseKind];
/** Draft serialization deliberately remains independent of completeness validation. */
export interface MetadataDraft {
  summary?: string;
  agent_instruction?: string;
  status?: string;
  parent?: string | null;
  depends_on?: string[];
  environment?: string | null;
  added_at?: string;
  extensions?: Record<string, unknown>;
}

function oneLine(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !/[\r\n]/.test(value);
}
export function recordTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}
function reference(value: unknown, kind: Kind): boolean {
  return typeof value === "string" && new RegExp(`^[a-z][a-z0-9_-]*:${kind}-[0-9a-z_]+$`, "i").test(value);
}
const references =
  (kind: Kind) =>
  (value: unknown): boolean =>
    Array.isArray(value) && value.every((entry: unknown) => reference(entry, kind));
interface Field {
  required?: boolean;
  valid: (value: unknown) => boolean;
  description: string;
}
const fields: Record<ProseKind, Record<string, Field>> = {
  ADR: {
    summary: { required: true, valid: oneLine, description: "one nonempty logical line" },
    agent_instruction: { valid: oneLine, description: "one nonempty logical line" },
  },
  TSK: {
    // Publication can compare against a remote commit that still carries the plan date.
    added_at: { valid: recordTimestamp, description: "a UTC ISO timestamp" },
    status: {
      required: true,
      valid: (value) => typeof value === "string" && new Set<string>(taskStatuses).has(value),
      description: taskStatuses.join(", "),
    },
    parent: {
      valid: (value) => value === null || reference(value, "TSK"),
      description: "null or a scoped TSK reference",
    },
    depends_on: { valid: references("TSK"), description: "an array of scoped TSK references" },
  },
  EXP: {
    status: {
      required: true,
      valid: (value) => typeof value === "string" && new Set<string>(experimentStatuses).has(value),
      description: experimentStatuses.join(", "),
    },
    environment: {
      required: true,
      valid: (value) => value === null || reference(value, "ENV"),
      description: "null or a scoped ENV reference",
    },
  },
  ENV: {},
};

export function splitFrontmatter(contents: string): { yaml: string; body: string } | undefined {
  const match = /^---\r?\n([\s\S]*?\n)?---(?:\r?\n|$)/.exec(contents);
  if (!match) return undefined;
  return { yaml: match[1] ?? "", body: contents.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)*/, "") };
}

/** Syntax parsing is independent of completeness: incomplete drafts can still be formatted. */
export function parseProseRecord(contents: string, path: string): { metadata: Record<string, unknown>; body: string } {
  return observeRecord(
    `prose:${contents}`,
    () => parseProse(contents, path),
    () => contents.length * 4,
  );
}

function parseProse(contents: string, path: string): { metadata: Record<string, unknown>; body: string } {
  const parts = splitFrontmatter(contents);
  if (!parts) throw new Error(`${path}: expected YAML frontmatter delimited by ---`);
  const document = parseDocument(parts.yaml);
  if (document.errors.length)
    throw new Error(`${path}: invalid frontmatter: ${document.errors.map((error) => error.message).join("; ")}`);
  const metadata: unknown = document.toJS();
  if (!isRecord(metadata)) throw new Error(`${path}: frontmatter must be a YAML mapping`);
  return { metadata, body: parts.body };
}

export function recordDocument<K extends ProseKind>(
  kind: K,
  contents: string,
  path: string,
): { metadata: MetadataByKind[K]; body: string } {
  return validateProseMetadata(kind, parseProseRecord(contents, path), path);
}

/** A migrated parent is comparison evidence. Preserve its exact bytes for the review digest. */
export function baselineTaskDocument(contents: string, path: string) {
  const { metadata, body } = parseProseRecord(contents, path);
  if (!Object.hasOwn(metadata, "review_records")) return validateProseMetadata("TSK", { metadata, body }, path);
  const { review_records: links, ...fields } = metadata;
  if (
    !Array.isArray(links) ||
    !links.every(
      (link: unknown) =>
        typeof link === "string" && /^[a-z][a-z0-9_-]*:(?:CHARTER|(?:ADR|ENV|EXP)-[0-9A-Z]+)$/.test(link),
    )
  )
    throw new Error(path + ": invalid historical review_records");
  return validateProseMetadata("TSK", { metadata: fields, body }, path);
}

function validateProseMetadata<K extends ProseKind>(
  kind: K,
  { metadata, body }: ReturnType<typeof parseProseRecord>,
  path: string,
): { metadata: MetadataByKind[K]; body: string } {
  const schema: Record<string, Field> = {
    ...fields[kind],
    extensions: { valid: isRecord, description: "a mapping of project-specific metadata" },
  };
  for (const key of Object.keys(metadata)) {
    if (!Object.hasOwn(schema, key))
      throw new Error(`${path}: unknown ${kind} metadata '${key}'; custom fields belong in 'extensions'`);
  }
  for (const [name, field] of Object.entries(schema)) {
    if (!Object.hasOwn(metadata, name) && !field.required) continue;
    if (!field.valid(metadata[name])) throw new Error(`${path}: '${name}' must be ${field.description}`);
  }
  return { metadata: metadata as MetadataByKind[K], body };
}

export function renderProseRecord(metadata: MetadataDraft, body: string): string {
  return `---\n${stringify(metadata)}---\n\n${body}${body.endsWith("\n") ? "" : "\n"}`;
}

export function recordTitle(kind: Kind, number: string, contents: string): string {
  if (kind === "CIT") {
    const parsed = JSON.parse(contents) as { title?: string }[];
    return parsed[0]?.title ?? "Untitled";
  }
  if (kind === "REL") {
    const parsed = yamlParse(contents) as { version?: string };
    return parsed.version ?? "Unknown";
  }
  const prefix = `# ${kind}-${normalizedNumber(number)}: `;
  const first = parseProseRecord(contents, `${kind}-${number}`).body.split(/\r?\n/, 1)[0] ?? "";
  if (!first.startsWith(prefix) || !first.slice(prefix.length).trim())
    throw new Error(`invalid title for ${kind}-${number}`);
  return first.slice(prefix.length);
}

/** Preserve frontmatter comments and the document body while changing a workflow state. */
export function replaceRecordStatus(contents: string, status: string): string {
  return editRecordMetadata(contents, { status });
}

export function editRecordMetadata(contents: string, changes: Readonly<Record<string, unknown>>): string {
  const parts = splitFrontmatter(contents),
    header = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(contents)?.[0];
  if (!parts || !header) throw new Error("Record frontmatter is missing or incomplete");
  const document = parseDocument(parts.yaml),
    ending = contents.includes("\r\n") ? "\r\n" : "\n";
  if (document.errors.length) throw new Error(document.errors.map((error) => error.message).join("; "));
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) document.delete(key);
    else document.set(key, value);
  }
  return `---${ending}${document.toString().replaceAll("\n", ending)}---${ending}${contents.slice(header.length)}`;
}
