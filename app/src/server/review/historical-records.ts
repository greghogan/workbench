import { parse } from "smol-toml";
import {
  readGitPaths,
  readGitTree,
  readGitObjects,
  visitGitBlobs,
  type GitEntry,
} from "../../core/git/git-snapshot.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { resolve } from "node:path";
import { logicalRecordEntries } from "../../core/records/archive-store.js";
import { recordProjectsFromData } from "../../core/projects/project-configuration.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { classifyRecordPath } from "../../core/records/staged-records.js";
import { normalizedNumber } from "../../core/records/record-identity.js";
import { RecordLookup } from "../../core/records/record-lookup.js";
import { describeRecord } from "../../core/records/record-metadata.js";
import type { BrowserRecord } from "../../core/records/record-service.js";
const recentInventoryBudget = 32 * 1024;
const inventories = new WeightedCache<{ references: RecordLookup; paths: ReadonlySet<string> }>(
  32 * 1024 * 1024 - recentInventoryBudget,
);
const latestInventories = new WeightedCache<string>(recentInventoryBudget);
const recordObjects = new WeakMap<BrowserRecord, string>();
export function historicalRecords(
  root: string,
  revision: string,
  suppliedEntries?: () => ReadonlyMap<string, GitEntry>,
  selectedPaths?: readonly string[],
): { references: RecordLookup; paths: ReadonlySet<string> } {
  const directory = resolve(root);
  const key = JSON.stringify([directory, revision, selectedPaths]);
  const remember = () => {
    latestInventories.set(directory, key, 2 * (directory.length + key.length) + 64);
  };
  const immutable = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision);
  const cached = immutable ? inventories.get(key) : undefined;
  if (cached) {
    if (!selectedPaths) remember();
    return cached;
  }
  // Reuse records from a retained full inventory without keeping it alive after eviction.
  const recent = latestInventories.get(directory);
  const previous = recent === undefined ? undefined : inventories.get(recent);
  const entries =
      suppliedEntries?.() ??
      logicalRecordEntries(
        root,
        selectedPaths
          ? readGitPaths(root, revision, [
              projectPaths.projects,
              projectPaths.config,
              projectPaths.state,
              ...selectedPaths,
            ])
          : readGitTree(root, revision),
        selectedPaths,
      ),
    registry = entries.get(projectPaths.projects),
    config = entries.get(projectPaths.config),
    objects = readGitObjects(
      root,
      [registry?.oid, config?.oid].filter((oid): oid is string => !!oid),
    ),
    projects = registry
      ? recordProjectsFromData(parse(objects.get(registry.oid)?.toString() ?? ""), projectPaths.projects)
      : [],
    settings = config ? parse(objects.get(config.oid)?.toString() ?? "") : {},
    collections =
      (settings.collections as { sources?: { id: string }[] } | undefined)?.sources?.map((source) => source.id) ?? [],
    scopes = projects.map((project) => project.path),
    records: BrowserRecord[] = [],
    pending = new Map<string, BrowserRecord[]>();
  const ordered = [...projects].sort((a, b) => b.path.length - a.path.length);
  for (const path of selectedPaths ?? entries.keys()) {
    const entry = entries.get(path);
    if (!entry) continue;
    const kind = classifyRecordPath(path, scopes, collections),
      type = kind.charter
        ? "CHARTER"
        : (kind.primary ?? (kind.policy && /\/ADR-[0-9A-Z]+\.md$/.test(path) ? "ADR" : undefined));
    if (!type) continue;
    const collection = collections.find((id) => path.startsWith(`workbench/collections/${id}/`)),
      project = ordered.find((project) =>
        path.startsWith(`${project.path === "." ? "" : project.path + "/"}workbench/`),
      ),
      scope = collection ?? project?.id,
      number = type === "CHARTER" ? "" : new RegExp(`${type}-([0-9A-Z]+)\\.[^.]+$`).exec(path)?.[1];
    if (!scope || number === undefined) continue;
    const id = `${scope}:${type}${number ? "-" + normalizedNumber(number) : ""}`;
    const prior = previous?.references.path(resolve(root, path));
    if (
      prior?.id === id &&
      prior.path === path &&
      prior.collection === !!collection &&
      recordObjects.get(prior) === entry.oid
    ) {
      records.push(prior);
      continue;
    }
    const record: BrowserRecord = {
      id,
      type,
      scope,
      title: id,
      summary: "",
      status: "",
      path,
      directory: root,
      editable: false,
      local: false,
      collection: !!collection,
    };
    records.push(record);
    const matching = pending.get(entry.oid);
    if (matching) matching.push(record);
    else pending.set(entry.oid, [record]);
  }
  visitGitBlobs(root, [...pending.keys()], 2 * 1024 * 1024, (oid, bytes) => {
    for (const record of pending.get(oid) ?? []) {
      try {
        describeRecord(record, bytes.toString());
        recordObjects.set(record, oid);
      } catch (error) {
        record.previewError = error instanceof Error ? error.message : String(error);
      }
    }
  });
  const result = { references: new RecordLookup(records), paths: new Set(selectedPaths ?? entries.keys()) };
  if (immutable) {
    inventories.set(
      key,
      result,
      [...result.paths].reduce((size, path) => size + path.length * 2 + 64, 1) +
        records.reduce((size, record) => size + JSON.stringify(record).length * 2 + 256, 0),
    );
    if (!selectedPaths) remember();
  }
  return result;
}
