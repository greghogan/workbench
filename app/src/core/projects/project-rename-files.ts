import { parse } from "smol-toml";
import { isScalar, parseDocument } from "yaml";
import { extname, join } from "node:path";
import { existsSync, lstatSync } from "node:fs";
import { gitBytes } from "../git/git-snapshot.js";
import { editToml } from "../configuration/toml-edit.js";
import { recordProjectsFromData, readConfig, readProjects } from "./project-configuration.js";
import { projectPaths } from "./project-paths.js";
import { record, isRecord } from "../runtime/values.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { renameScopeReferences, scopeTextExtensions, scopeTextLimit } from "../records/scope-references.js";
import { kinds, detail } from "../records/record-identity.js";
import { ownedPath } from "../runtime/paths.js";
import { ProjectHierarchy } from "./project-hierarchy.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { generatedAgentContext, renderScopeContext } from "../records/agents.js";
import { inspectDecisionScopes } from "../records/decisions.js";
import { readInventoryRecords, recordInventory } from "../records/archive-store.js";
import { renderMap } from "../records/maps.js";
import { readTaskStructure } from "../tasks/task-model.js";

export interface RenameFile {
  path: string;
  before?: string;
  contents: string;
}

export function renameFileText(root: string, path: string): Buffer | undefined {
  const file = ownedPath(root, path);
  if (!existsSync(file)) return undefined;
  return readBoundedFile(file, scopeTextLimit, "project rename input");
}

function configReferences(value: unknown, scope: ReadonlyMap<string, string>, field?: string): unknown {
  if (typeof value === "string") {
    if (field && ["project", "projects", "scope", "scopes"].includes(field)) return scope.get(value) ?? value;
    return renameScopeReferences(value, scope);
  }
  if (Array.isArray(value)) return value.map((entry: unknown) => configReferences(entry, scope, field));
  if (isRecord(value))
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, configReferences(entry, scope, key)]));
  return value;
}

function recordId(contents: string, kind: "CIT" | "REL", before: string, after: string): string {
  const document = parseDocument(contents);
  const id = document.getIn(kind === "CIT" ? [0, "id"] : ["id"], true);
  const prefix = `${before}-${kind}-`;
  if (!isScalar(id) || typeof id.value !== "string" || !id.value.startsWith(prefix) || !id.range) return contents;
  const replacement = after + id.value.slice(before.length);
  return (
    contents.slice(0, id.range[0]) +
    (id.type === "PLAIN" && kind === "REL" ? replacement : JSON.stringify(replacement)) +
    contents.slice(id.range[1])
  );
}

export function inspectRenameFiles(root: string, oldId: string, newId: string, repair: boolean) {
  let projects = readProjects(root);
  const owned = projects.map(({ path }) => (path === "." ? "workbench/" : path + "/workbench/"));
  const references = new Map([[oldId, newId]]);
  const renamed: RenameFile[] = [];
  const generated: RenameFile[] = [];
  const external = new Set<string>();
  const edited = new Map<string, string>();
  const append = (group: RenameFile[], path: string, source: Buffer | undefined, text: string) => {
    const contents = Buffer.from(text);
    if (source?.equals(contents)) return;
    group.push({
      path,
      ...(source ? { before: source.toString("base64") } : {}),
      contents: contents.toString("base64"),
    });
    edited.set(join(root, path), text);
  };
  const files = gitBytes(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).toString().split("\0");
  const staged = new Set(
    gitBytes(root, ["diff", "--cached", "--no-renames", "--name-only", "-z"]).toString().split("\0"),
  );
  const config = readConfig(root);
  if (config.collections?.sources?.some(({ id }) => id === newId))
    throw new InvalidInput("The new project ID is already used by a project-owned collection");
  const hierarchy = new ProjectHierarchy(projects);
  const adopted = (config.collections?.sources ?? [])
    .filter(({ id }) => !!id)
    .map(({ id }) => `workbench/collections/${id}/`);
  const managed = new Set(["AGENTS.md", ...owned.flatMap((prefix) => kinds.map((kind) => prefix + detail(kind).map))]);
  const configPaths: ReadonlySet<string> = new Set([
    projectPaths.config,
    projectPaths.automation,
    projectPaths.profiles,
  ]);

  if (!repair) {
    const source = renameFileText(root, projectPaths.projects);
    if (!source) throw new InvalidInput("The project scope registry is absent");
    const value = record(parse(source.toString()), "Invalid project scopes");
    if (!Array.isArray(value.project)) throw new InvalidInput("The project scope registry is absent");
    const row = record(
      (value.project as unknown[]).find((entry) => isRecord(entry) && entry.id === oldId),
      "The source project declaration is missing",
    );
    row.id = newId;
    const updated = record(configReferences(value, references), "Invalid renamed project registry");
    projects = recordProjectsFromData(updated, projectPaths.projects);
    append(renamed, projectPaths.projects, source, editToml(source.toString(), updated));
  }

  for (const path of new Set(files)) {
    if (managed.has(path) || path === projectPaths.projects || adopted.some((prefix) => path.startsWith(prefix)))
      continue;
    const inScope = owned.some((prefix) => path.startsWith(prefix) && !path.startsWith(prefix + "."));
    if (!(inScope || path.startsWith("docs/") || path === "README.md")) continue;
    if (!scopeTextExtensions.has(extname(path).toLowerCase())) continue;
    const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > scopeTextLimit) continue;
    const bytes = renameFileText(root, path);
    if (!bytes) continue;
    const source = bytes.toString();
    if (!Buffer.from(source).equals(bytes) || source.includes("\0")) continue;

    let next = renameScopeReferences(source, references);
    if (configPaths.has(path)) {
      const before = parse(source);
      const after = record(configReferences(before, references), "Invalid renamed project configuration");
      next = JSON.stringify(before) === JSON.stringify(after) ? source : editToml(source, after);
    }
    if (hierarchy.recordOwner(path)?.id === oldId) {
      if (/(?:^|\/)workbench\/citations\/(?:.*\/)?CIT-[0-9A-Z]+\.json$/.test(path))
        next = recordId(next, "CIT", oldId, newId);
      if (/(?:^|\/)workbench\/releases\/(?:.*\/)?REL-[0-9A-Z]+\.yaml$/.test(path))
        next = recordId(next, "REL", oldId, newId);
    }
    if (next === source) continue;
    if (repair || !inScope || path.endsWith("/CHARTER.md")) external.add(path);
    else append(renamed, path, bytes, next);
  }

  if (!repair) {
    // Render against the bytes slated for publication so validation runs before any working files change.
    const decisions = inspectDecisionScopes(root, false, undefined, projects, edited);
    const tasks = readTaskStructure(root, projects, edited);
    const agents = generatedAgentContext(
      root,
      renderScopeContext(root, decisions, config.markdown?.wrap_width ?? 120, false),
    );
    append(
      generated,
      "AGENTS.md",
      agents.previous === undefined ? undefined : Buffer.from(agents.previous),
      agents.contents,
    );
    for (const project of projects) {
      for (const kind of kinds) {
        const path = (project.path === "." ? "" : project.path + "/") + "workbench/" + detail(kind).map;
        const records = kind === "TSK" ? [] : recordInventory(root, project.path, kind);
        const contents = readInventoryRecords(root, records);
        for (const { path } of records) {
          const replacement = edited.get(path);
          if (replacement !== undefined) contents.set(path, Buffer.from(replacement));
        }
        const source = renameFileText(root, path);
        const map = renderMap(root, project, kind, { records, contents, tasks, projects, decisions });
        append(generated, path, source, map);
      }
    }
  }
  const touched = [...renamed, ...generated].map(({ path }) => path).sort();
  return {
    renamed,
    generated,
    externalReferences: [...external].sort(),
    staged: touched.filter((path) => staged.has(path)),
    index: touched.length
      ? gitBytes(root, ["--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...touched]).toString()
      : "",
  };
}
