import { readBoundedFile } from "../runtime/file-reads.js";
import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { completeCacheInspection, completeCacheInspectionAsync } from "../storage/cache-size.js";
import { cacheSizeMarker, cacheGenerationMarker } from "../storage/cache-generation.mjs";
import { readLanguageRoots } from "../projects/project-configuration.js";
import { readBuildGeneration, type BuildIdentity } from "../artifacts/builds.js";
import { nativeInstallationPlan } from "./native/native-tools.js";
import type { CompilerSelection } from "./compilers.js";
import { checkCompilerUse, type CheckPlan, type CheckSelection } from "../execution/checks/check-plan.js";
import { userDirectory } from "../storage/storage.js";
import { ownedPath } from "../runtime/paths.js";
import { type ToolAdmission, withToolCacheAdmission } from "./tool-cache-lock.js";
import { toolRequirement, isToolRequirement, type ToolRequirement } from "./tool-requirements.js";
export interface ResultToolReference {
  directory: string;
  storageRoot: string;
  identity: BuildIdentity;
  kind: "builds" | "dependencies" | "checks";
  tools: ToolRequirement[];
  lastUsed?: string;
  verifiedAt?: string;
  platform?: string;
}
export interface ToolReferences {
  results: ResultToolReference[];
  issues: string[];
}
interface ReferenceIndex {
  version: 1;
  results: ResultToolReference[];
}
const location = () => ownedPath(userDirectory("state"), "cache-tool-references.json");
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function readIndex(): ReferenceIndex {
  const path = location();
  if (!existsSync(path)) return { version: 1, results: [] };
  const value: unknown = JSON.parse(readBoundedFile(path, 16 * 1024 * 1024, "cache reference index").toString("utf8"));
  if (
    !object(value) ||
    value.version !== 1 ||
    !Array.isArray(value.results) ||
    !value.results.every(
      (r: unknown) =>
        object(r) &&
        text(r.directory) &&
        isAbsolute(r.directory) &&
        text(r.storageRoot) &&
        isAbsolute(r.storageRoot) &&
        ["builds", "dependencies", "checks"].includes(String(r.kind)) &&
        object(r.identity) &&
        Array.isArray(r.tools) &&
        r.tools.every((tool: unknown) => isToolRequirement(tool)) &&
        (r.platform === undefined || (typeof r.platform === "string" && /^[a-z0-9]+-[a-z0-9]+$/.test(r.platform))) &&
        [r.lastUsed, r.verifiedAt].every(
          (date) => date === undefined || (typeof date === "string" && Number.isFinite(Date.parse(date))),
        ),
    )
  )
    throw new Error(`${path}: invalid cache reference index`);
  return value as unknown as ReferenceIndex;
}

export function selectedToolRequirements(
  root: string,
  path?: string | string[],
  selection: CompilerSelection = {},
): ToolRequirement[] {
  const paths = path === undefined ? undefined : Array.isArray(path) ? path : [path];
  const registered = new Set(readLanguageRoots(root).map((entry) => entry.path));
  const plan = paths
    ? paths.filter((entry) => registered.has(entry)).flatMap((entry) => nativeInstallationPlan(root, entry, selection))
    : nativeInstallationPlan(root, undefined, selection);
  return plan.map((entry) =>
    toolRequirement({ name: entry.tool, version: entry.version }, "directory" in entry ? entry.directory : undefined),
  );
}

export function checkToolRequirements(root: string, sessions: CheckPlan["sessions"], options: CheckSelection) {
  return sessions
    .filter(({ environment }) => environment === "native")
    .flatMap(({ directory, checks }) =>
      selectedToolRequirements(root, relative(root, directory).split(sep).join("/") || ".", {
        ...options,
        compilerUse: checkCompilerUse(checks, options),
      }),
    );
}

function retained(reference: ResultToolReference): boolean {
  if (!existsSync(reference.directory)) return false;
  readBuildGeneration(reference.storageRoot, reference.directory, reference.kind, reference.identity);
  if (reference.kind === "checks") return existsSync(ownedPath(reference.directory, "result.json"));
  // Preparing an empty workspace and writing logs does not create a build result.
  return readdirSync(reference.directory).some(
    (name) =>
      ![
        ".workbench-build.json",
        ".workbench-dependencies.json",
        "check-logs",
        cacheSizeMarker,
        cacheGenerationMarker,
      ].includes(name),
  );
}

/** Results own tool references. Removing a result releases them without a project lifecycle command. */
export function recordResultTools(reference: ResultToolReference, lease?: ToolAdmission): void {
  recordResultToolBatch([reference], lease);
}

export function recordResultToolBatch(references: readonly ResultToolReference[], lease?: ToolAdmission): void {
  if (!references.length) return;
  const record = () => {
    const state = readIndex();
    const results = new Map(state.results.map((entry) => [entry.directory, entry]));
    const lastUsed = new Date().toISOString();
    const platform = `${process.platform}-${process.arch}`;
    for (const reference of references) {
      readBuildGeneration(reference.storageRoot, reference.directory, reference.kind, reference.identity);
      const previous = results.get(reference.directory);
      const tools =
        previous && retained(previous)
          ? [...new Map([...previous.tools, ...reference.tools].map((tool) => [JSON.stringify(tool), tool])).values()]
          : reference.tools;
      results.delete(reference.directory);
      results.set(reference.directory, { ...reference, tools, lastUsed, platform });
    }
    writeAtomic(location(), JSON.stringify({ ...state, results: [...results.values()] }, null, 2) + "\n", 0o600);
  };
  if (lease) record();
  else withToolCacheAdmission(record);
}

/** Only a complete successful root gate establishes a replacement for older build generations. */
export function verifyBuildResults(directories: string[]): void {
  withToolCacheAdmission(() => {
    const state = readIndex();
    const now = new Date().toISOString();
    for (const reference of state.results) {
      if (directories.includes(reference.directory) && retained(reference)) {
        reference.lastUsed = now;
        reference.verifiedAt = now;
      }
    }
    writeAtomic(location(), JSON.stringify(state, null, 2) + "\n", 0o600);
  });
}

/** Maintenance compares ownership and verified replacements independently of routine timestamp refreshes. */
export function toolRetentionReferences(): ResultToolReference[] {
  return readIndex().results.sort((a, b) => a.directory.localeCompare(b.directory));
}

/** Inspection refreshes from actual retained results, independently of present-day project pins. */
function* toolReferenceInspection(): Generator<void, ToolReferences> {
  const references: ToolReferences = { results: [], issues: [] };
  try {
    for (const reference of readIndex().results) {
      yield;
      try {
        if (retained(reference)) references.results.push(reference);
      } catch (error) {
        references.results.push(reference);
        references.issues.push(`${reference.directory}: ${String(error)}`);
      }
    }
  } catch (error) {
    references.issues.push(`Cache references could not be verified: ${String(error)}`);
  }
  return references;
}

export function inspectToolReferences(): ToolReferences {
  return completeCacheInspection(toolReferenceInspection());
}

export function inspectToolReferencesAsync(signal: AbortSignal): Promise<ToolReferences> {
  return completeCacheInspectionAsync(toolReferenceInspection(), signal);
}

/** Pruning automatically drops references whose result was removed; ordinary inspection stays read-only. */
export function refreshToolReferences(): ToolReferences {
  return withToolCacheAdmission(() => {
    const references = inspectToolReferences();
    if (!references.issues.length && existsSync(location()))
      writeAtomic(location(), JSON.stringify({ version: 1, results: references.results }, null, 2) + "\n", 0o600);
    return references;
  });
}
