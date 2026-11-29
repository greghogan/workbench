import { projectPaths } from "../projects/project-paths.js";
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { parse as yamlParse, stringify as yamlStringify } from "yaml";
import { readProjects, selectProject } from "../projects/project-configuration.js";
import { readText } from "../runtime/files.js";
import { rootOf } from "../projects/project-context.js";
import { scan } from "./record-files.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { type Project } from "../projects/project-model.js";
import { createRecord } from "./record-creation.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { StateConflict } from "../runtime/input-errors.js";

interface Notes {
  summary: string;
  changes: string[];
  extensions?: Record<string, unknown>;
}
interface Artifact {
  target: string;
  file: string;
  url: string;
  bytes: number;
  sha256: string;
  extensions?: Record<string, unknown>;
}
type ReleaseDetails = Pick<Release, "version" | "revision" | "tag" | "released" | "notes" | "extensions">;
interface Release {
  id: string;
  version: string;
  revision: string;
  tag: string;
  released: string;
  yanked: boolean;
  notes: Notes;
  artifacts: Artifact[];
  extensions?: Record<string, unknown>;
}

function fields(value: unknown, keys: string[], path: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path}: expected a mapping`);
  for (const [key, entry] of Object.entries(value)) {
    if (key === "extensions") {
      if (!entry || typeof entry !== "object" || Array.isArray(entry))
        throw new Error(`${path}: 'extensions' must be a mapping`);
    } else if (!keys.includes(key))
      throw new Error(`${path}: unknown field '${key}'; custom fields belong in 'extensions'`);
  }
}

function token(value: unknown, name: string, path: string): asserts value is string {
  if (
    typeof value !== "string" ||
    !value ||
    /\s/.test(value) ||
    value.split("").some((character) => character.charCodeAt(0) < 32)
  ) {
    throw new Error(`${path}: '${name}' must be one nonempty token`);
  }
}
function oneLine(value: unknown, name: string, path: string): asserts value is string {
  if (typeof value !== "string" || !value.trim() || /[\r\n]/.test(value)) {
    throw new Error(`${path}: '${name}' must be one nonempty line`);
  }
}
function identity(document: Partial<Release>, path: string): void {
  token(document.version, "version", path);
  token(document.tag, "tag", path);
  token(document.revision, "revision", path);
  token(document.released, "released", path);
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(document.revision)) {
    throw new Error(`${path}: 'revision' must be a 40- or 64-character lowercase hexadecimal identity`);
  }
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(document.released) ||
    !Number.isFinite(Date.parse(document.released)) ||
    new Date(document.released).toISOString().slice(0, 10) !== document.released
  )
    throw new Error(`${path}: 'released' must be a real date in YYYY-MM-DD format`);
  fields(document.notes, ["summary", "changes"], `${path}: notes`);
  oneLine(document.notes.summary, "notes.summary", path);
  if (!Array.isArray(document.notes.changes)) throw new Error(`${path}: 'notes.changes' must be an array`);
  for (const change of document.notes.changes) oneLine(change, "notes.changes entry", path);
}
function validateArtifacts(artifacts: Partial<Artifact>[] | undefined, path: string): void {
  if (!Array.isArray(artifacts) || artifacts.length === 0) throw new Error(`${path}: 'artifacts' must be nonempty`);
  const filenames = new Set<string>();
  for (const artifact of artifacts) {
    fields(artifact, ["target", "file", "url", "bytes", "sha256"], `${path}: artifact`);
    token(artifact.target, "artifacts.target", path);
    token(artifact.file, "artifacts.file", path);
    if (/[/\\]/.test(artifact.file) || artifact.file === "." || artifact.file === "..")
      throw new Error(`${path}: artifact 'file' must be a filename without directory components`);
    if (filenames.has(artifact.file)) throw new Error(`${path}: duplicate artifact filename '${artifact.file}'`);
    filenames.add(artifact.file);
    if (
      typeof artifact.url !== "string" ||
      !URL.canParse(artifact.url) ||
      !artifact.url.startsWith("https://") ||
      /\s/.test(artifact.url) ||
      !artifact.url.endsWith(`/${artifact.file}`)
    ) {
      throw new Error(`${path}: artifact 'url' must be HTTPS and end with its filename`);
    }
    if (typeof artifact.bytes !== "number" || !Number.isSafeInteger(artifact.bytes) || artifact.bytes <= 0)
      throw new Error(`${path}: artifact 'bytes' must be positive`);
    if (typeof artifact.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(artifact.sha256))
      throw new Error(`${path}: artifact 'sha256' must be lowercase hexadecimal`);
  }
}
export function parseRelease(contents: string, path: string, number?: string, projectId?: string): Release {
  let document: Partial<Release> | null;
  try {
    document = yamlParse(contents) as Partial<Release> | null;
  } catch (error) {
    throw new Error(`${path}: invalid release YAML: ${String(error)}`, { cause: error });
  }
  fields(document, ["id", "version", "revision", "tag", "released", "yanked", "notes", "artifacts"], path);
  token(document.id, "id", path);
  if (number !== undefined && (!document.id.endsWith(`-REL-${number}`) || document.id === `-REL-${number}`)) {
    throw new Error(`${path}: 'id' must end with '-REL-${number}' and include a project ID`);
  }
  if (projectId !== undefined && number !== undefined && document.id !== `${projectId}-REL-${number}`)
    throw new Error(`${path}: 'id' must be '${projectId}-REL-${number}'`);
  if (typeof document.yanked !== "boolean") throw new Error(`${path}: 'yanked' must be Boolean`);
  identity(document, path);
  validateArtifacts(document.artifacts, path);
  return document as Release;
}

export function sha256(path: string): string {
  const file = openSync(path, "r");
  try {
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(65536);
    for (;;) {
      const count = readSync(file, buffer, 0, buffer.length, null);
      if (count === 0) break;
      digest.update(buffer.subarray(0, count));
    }
    return digest.digest("hex");
  } finally {
    closeSync(file);
  }
}

export async function addRelease(root: string, specificationPath: string, projectId?: string): Promise<string> {
  const specification = yamlParse(readText(specificationPath)) as {
    version: string;
    revision: string;
    tag: string;
    released: string;
    notes: Notes;
    artifacts: { target: string; path: string; url: string; extensions?: Record<string, unknown> }[];
    extensions?: Record<string, unknown>;
  };
  fields(specification, ["version", "revision", "tag", "released", "notes", "artifacts"], specificationPath);
  const pseudo = { ...specification, id: "draft-REL-0", yanked: false } as unknown as Partial<Release>;
  identity(pseudo, specificationPath);
  if (!Array.isArray(specification.artifacts) || specification.artifacts.length === 0) {
    throw new Error(`${specificationPath}: 'artifacts' must be nonempty`);
  }
  const artifacts = specification.artifacts.map((input) => {
    fields(input, ["target", "path", "url"], `${specificationPath}: artifact`);
    oneLine(input.path, "artifacts.path", specificationPath);
    const path = isAbsolute(input.path) ? input.path : join(dirname(specificationPath), input.path);
    const metadata = lstatSync(path);
    if (!metadata.isFile() || metadata.isSymbolicLink())
      throw new Error(`${path}: artifact must be a regular, non-symlink file`);
    return {
      target: input.target,
      file: basename(path),
      url: input.url,
      bytes: metadata.size,
      sha256: sha256(path),
      ...(input.extensions ? { extensions: input.extensions } : {}),
    };
  });
  return recordRelease(root, specification, artifacts, projectId);
}

export async function recordRelease(
  root: string,
  specification: ReleaseDetails,
  artifacts: Artifact[],
  projectId?: string,
): Promise<string> {
  const path = `release ${specification.tag}`;
  identity({ ...specification, id: "draft-REL-0", yanked: false }, path);
  validateArtifacts(artifacts, path);
  const project = selectProject(root, projectId);
  return withCacheLock(join(root, "workbench", "release-publication"), async () => {
    for (const candidate of scan(rootOf(root, project), "REL")) {
      const prior = parseRelease(readText(candidate.path), candidate.path, candidate.number, project.id);
      if (prior.version === specification.version && prior.tag !== specification.tag)
        throw new StateConflict(`Release ${specification.version} already uses tag '${prior.tag}'`);
      if (prior.tag !== specification.tag) continue;
      if (
        prior.revision !== specification.revision ||
        prior.version !== specification.version ||
        prior.artifacts.length !== artifacts.length ||
        prior.artifacts.some(
          ({ target, file, url, bytes, sha256 }) =>
            !artifacts.some(
              (entry) =>
                entry.target === target &&
                entry.file === file &&
                entry.url === url &&
                entry.bytes === bytes &&
                entry.sha256 === sha256,
            ),
        )
      )
        throw new StateConflict("An existing release record describes a different publication");
      return candidate.path;
    }
    return createRecord(root, "REL", project.id, (number) =>
      yamlStringify({
        id: `${project.id}-REL-${number}`,
        version: specification.version,
        revision: specification.revision,
        tag: specification.tag,
        released: specification.released,
        yanked: false,
        notes: specification.notes,
        artifacts,
        ...(specification.extensions ? { extensions: specification.extensions } : {}),
      }),
    );
  });
}

export function renderReleaseIndex(root: string, project: Project): string {
  let output = "# version\ttarget\turl\tbytes\tsha256\treference\n";
  const seen = new Set<string>();
  for (const record of scan(rootOf(root, project), "REL")) {
    const document = parseRelease(readText(record.path), record.path, record.number, project.id);
    if (document.yanked) continue;
    for (const artifact of document.artifacts) {
      const identity = `${document.version}\u0000${artifact.target}\u0000${artifact.file}`;
      if (seen.has(identity)) throw new Error(`${record.path}: duplicate release archive for version and target`);
      seen.add(identity);
      output +=
        `${document.version}\t${artifact.target}\t${artifact.url}\t${String(artifact.bytes)}\t${artifact.sha256}\t` +
        `${project.id}:REL-${record.number}\n`;
    }
  }
  return output;
}

export function syncReleaseIndexes(root: string, checkOnly = false): string[] {
  const changed: string[] = [];
  for (const project of readProjects(root)) {
    const path = join(rootOf(root, project), projectPaths.releaseIndex);
    const expected = renderReleaseIndex(root, project);
    const actual = existsSync(path) ? readText(path) : undefined;
    if (actual === expected) continue;
    if (checkOnly) throw new Error(`${path}: release index is missing or stale; run 'workbench sync'`);
    writeAtomic(path, expected);
    changed.push(path);
  }
  return changed;
}
