import { parse } from "smol-toml";
import { readGitTree, readGitObjects, type GitEntry } from "../../core/git/git-snapshot.js";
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
  const entries = suppliedEntries?.() ?? logicalRecordEntries(root, readGitTree(root, revision)),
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
    pending: { record: BrowserRecord; oid: string }[] = [];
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
    pending.push({ record, oid: entry.oid });
  }
  for (let offset = 0; offset < pending.length; offset += 16) {
    const selected = pending.slice(offset, offset + 16),
      bodies = readGitObjects(
        root,
        selected.map(({ oid }) => oid),
        2 * 1024 * 1024,
        { retainedBytes: 32 * 1024 * 1024 },
      );
    for (const { record, oid } of selected) {
      const bytes = bodies.get(oid);
      if (!bytes) continue;
      try {
        describeRecord(record, bytes.toString());
        recordObjects.set(record, oid);
      } catch (error) {
        record.previewError = error instanceof Error ? error.message : String(error);
      }
    }
  }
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
