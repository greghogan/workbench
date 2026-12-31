import { existsSync, lstatSync, realpathSync, statfsSync, mkdirSync } from "node:fs";
import { writeNew } from "../../runtime/file-publication.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { randomUUID } from "node:crypto";
import { records, strings } from "../../runtime/values.mjs";
import { join } from "node:path";
import { cachePruneCandidates, inspectCache, pruneCache } from "../../storage/build-cache.js";
import { discoverCacheSizesAsync, measureCacheSize } from "../../storage/cache-size.js";
import { cacheOwners } from "../../storage/cache-owners.js";
import { userDirectory } from "../../storage/storage.js";
import { projectRegistrySnapshot, inspectRegisteredCheckout } from "../../projects/project-registry.js";
import { filterPreparedImages } from "../../artifacts/image-contract.js";
import { defaultImagePruneSelection } from "../../artifacts/image-retention.js";
import { workerAccess } from "./ci-routing.js";
import { workerStorePath, WorkerStore, contentID, digest } from "./worker-store.js";
import type { Channel } from "./worker-channel.js";

export interface CacheGroup {
  type: string;
  bytes: number;
  reclaimable: number;
  protected: number;
  reason?: string;
  unknown: number;
  shared?: string;
  generation?: string;
}
export interface SharedVersion {
  id: string;
  generation: string;
}
export interface HostCache {
  host: string;
  measured?: string;
  freeBytes?: number;
  groups?: CacheGroup[];
  token?: string;
  error?: string;
  removedBytes?: number;
  skipped?: string;
  freeChange?: number;
}
export interface CacheScope {
  all: boolean;
  dependencies: boolean;
  fresh: boolean;
}

function available(directory: string) {
  try {
    const { bavail, bsize } = statfsSync(directory);
    return bavail * bsize;
  } catch {
    return undefined;
  }
}

function group<T extends { bytes?: number | undefined }>(
  type: string,
  entries: T[],
  eligible: T[],
  key: (value: T) => string,
): CacheGroup {
  const keys = new Set(eligible.map(key));
  const unique = new Map(entries.map((item) => [key(item), item]));
  let bytes = 0,
    reclaimable = 0,
    unknown = 0,
    protectedCount = 0;
  for (const [id, item] of unique) {
    if (item.bytes === undefined) unknown++;
    bytes += item.bytes ?? 0;
    if (keys.has(id)) reclaimable += item.bytes ?? 0;
    else protectedCount++;
  }
  return { type, bytes, reclaimable, protected: protectedCount, unknown };
}

async function inventory(root: string | undefined, scope: CacheScope) {
  const { value: report } = await discoverCacheSizesAsync(() => inspectCache(root, root === undefined));
  if (scope.fresh) {
    // Multiple registrations can share one physical package directory. Bound
    // admission separately from the shared filesystem I/O budget in cache-size.
    const entries = [...report.entries, ...(report.tools?.entries ?? [])];
    const unique = new Map(entries.map((entry) => [entry.directory, entry]));
    const pending = unique.values();
    async function measure() {
      for (const entry of pending) {
        const current = await measureCacheSize(
          entry.measurement ?? { directory: entry.directory, state: "pending" },
          true,
        );
        entry.measurement = current;
        entry.bytes = current.bytes;
      }
    }
    const batch = await Promise.allSettled(Array.from({ length: Math.min(4, unique.size) }, measure));
    for (const item of batch) if (item.status === "rejected") throw item.reason;
    for (const entry of entries) {
      const measured = unique.get(entry.directory);
      if (measured?.measurement && entry !== measured) {
        entry.measurement = measured.measurement;
        entry.bytes = measured.bytes;
      }
    }
  }
  // A scoped worker cannot grant authority over unrelated personal tools.
  const scoped = { ...report };
  if (root !== undefined) delete scoped.tools;
  else {
    const registered = new Set(
      cacheOwners(report.entries)
        .filter((owner) => owner.registeredProject)
        .map((owner) => owner.checkout),
    );
    scoped.entries = report.entries.filter((entry) => registered.has(entry.identity.checkout));
  }
  if (report.images?.location === "local") {
    const defaults = defaultImagePruneSelection(report.images);
    scoped.images = filterPreparedImages(report.images, (entry) => defaults.has(entry.reference));
  }
  const candidates = cachePruneCandidates(scoped, scope.dependencies);
  const files = [...candidates.entries, ...(candidates.tools?.entries ?? [])].map((entry) => {
    const stat = lstatSync(entry.directory, { bigint: true });
    return [
      entry.directory,
      String(stat.ino),
      String(stat.ctimeNs),
      entry.bytes,
      entry.identity,
      entry.measurement?.state,
    ];
  });
  return {
    root,
    report,
    candidates,
    version: [
      root,
      files,
      candidates.images?.entries.map((e) => [e.key, e.identity]),
      candidates.builders?.entries.map((e) => [e.key, e.bytes, e.cleanup]),
    ],
  };
}

function hostIdentity() {
  const directory = userDirectory("state");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "cache-host-id");
  try {
    const id = randomUUID();
    writeNew(path, id, 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const bytes = readBoundedFile(path, 36, "cache host identity");
  if (bytes.length !== 36) throw new Error("Invalid cache host identity");
  return digest(bytes);
}

export async function hostInventory(
  root: string,
  scope: CacheScope,
  mounts: string[],
  projects?: string[],
  expected?: string,
  omit: SharedVersion[] = [],
): Promise<HostCache> {
  const all = scope.all && !projects;
  const paths = scope.all ? (projects ?? projectRegistrySnapshot().projects.map((p) => p.path)) : [realpathSync(root)];
  const stores = new Map<string, WorkerStore>();
  for (const path of new Set(paths)) {
    const directory = workerStorePath(path);
    if (existsSync(directory)) stores.set(directory, new WorkerStore(directory));
  }
  for (const mount of new Set(mounts)) {
    const directory = workerStorePath("", mount);
    if (existsSync(directory)) stores.set(directory, new WorkerStore(directory));
  }
  const reports: Awaited<ReturnType<typeof inventory>>[] = [];
  for (const project of all ? [undefined] : [...new Set(paths)]) reports.push(await inventory(project, scope));
  // A remote account can expose the same store through multiple checkouts.
  // Count a shared object once and let any protected reference veto removal.
  const groups: CacheGroup[] = [];
  const protectedObjects = new Map<string, Set<string>>();
  function summarize<T extends { bytes?: number | undefined }>(
    type: string,
    select: (report: (typeof reports)[number]["report"]) => T[],
    key: (item: T) => string,
  ) {
    const all: T[] = [],
      eligible: T[] = [],
      protectedKeys = new Set<string>();
    for (const { report, candidates } of reports) {
      const accepted = select(candidates);
      const keys = new Set(accepted.map(key));
      for (const item of select(report)) {
        all.push(item);
        if (!keys.has(key(item))) protectedKeys.add(key(item));
      }
      eligible.push(...accepted);
    }
    protectedObjects.set(type, protectedKeys);
    const summary = group(
      type,
      all,
      eligible.filter((item) => !protectedKeys.has(key(item))),
      key,
    );
    if (summary.protected) {
      const protectedElsewhere = eligible.some((value) => protectedKeys.has(key(value)));
      if (protectedElsewhere) summary.reason = "Protected by another checkout";
      else if (type === "Images") summary.reason = "Current image, referenced layer, or unavailable project metadata";
      else if (type === "Builders") summary.reason = "Active builder or locked builder state";
      else if (type === "Tools") summary.reason = "Tool selection, active lock or missing ownership evidence";
      else
        summary.reason = scope.dependencies
          ? "Active checkout or unresolved ownership"
          : "Active checkout or retained dependencies";
    }
    groups.push(summary);
  }
  if (reports.length) {
    summarize(
      "Builds",
      (r) => r.entries,
      (e) => e.directory,
    );
    summarize(
      "Tools",
      (r) => r.tools?.entries ?? [],
      (e) => e.directory,
    );
    summarize(
      "Builders",
      (r) => r.builders?.entries ?? [],
      (e) => e.key,
    );
    summarize(
      "Images",
      (r) => (r.images?.location === "local" ? r.images.entries : []),
      (e) => e.image,
    );
  }
  const seen = new Map<string, Set<string>>();
  function allowed(type: string, key: string) {
    const keys = seen.get(type) ?? new Set<string>();
    seen.set(type, keys);
    if (keys.has(key) || protectedObjects.get(type)?.has(key)) return false;
    keys.add(key);
    return true;
  }
  for (const { candidates } of reports) {
    candidates.entries = candidates.entries.filter((item) => allowed("Builds", item.directory));
    if (candidates.tools)
      candidates.tools.entries = candidates.tools.entries.filter((item) => allowed("Tools", item.directory));
    if (candidates.builders)
      candidates.builders.entries = candidates.builders.entries.filter((item) => allowed("Builders", item.key));
    if (candidates.images?.location === "local")
      candidates.images = filterPreparedImages(candidates.images, (item) => allowed("Images", item.image));
  }
  const transfers = new Map<string, { store: WorkerStore; generation: string }>();
  for (const store of stores.values()) {
    const state = store.inspect(false);
    if (transfers.has(state.identity)) continue;
    groups.push({
      type: store.shared ? "Shared blocks" : "Transfer blocks",
      bytes: state.bytes,
      reclaimable: state.reclaimable,
      protected: state.protected,
      ...(state.protected ? { reason: "Active transfer or retained job content" } : {}),
      unknown: 0,
      shared: state.identity,
      generation: state.generation,
    });
    transfers.set(state.identity, { store, generation: state.generation });
  }
  const identity = hostIdentity();
  const token = digest(
    JSON.stringify([
      identity,
      scope.all,
      scope.dependencies,
      [...new Set(paths)].sort(),
      reports.map((r) => r.version),
      [...protectedObjects].map(([type, keys]) => [type, [...keys].sort()]),
      [...transfers].map(([id, item]) => [id, omit.find((item) => item.id === id)?.generation ?? item.generation]),
    ]),
  );
  const freeBytes = available(reports[0]?.report.storageRoot ?? userDirectory("cache"));
  const result: HostCache = {
    host: "local",
    token,
    groups,
    measured: new Date().toISOString(),
    ...(freeBytes === undefined ? {} : { freeBytes }),
  };
  if (expected === undefined) return result;
  if (expected !== token) return { ...result, skipped: "Host or cache contents changed since preview" };
  let removedBytes = 0;
  const skipped: string[] = [];
  for (const [id, { store, generation }] of transfers) {
    if (omit.some((item) => item.id === id)) continue;
    try {
      removedBytes += store.inspect(true, generation).reclaimable;
    } catch {
      skipped.push("Busy or changed transfer store");
    }
  }
  for (const { root: checkout, candidates } of reports) {
    if (
      !candidates.entries.length &&
      !candidates.tools?.entries.length &&
      !candidates.builders?.entries.length &&
      !candidates.images?.entries.length
    )
      continue;
    try {
      await pruneCache({ report: candidates, root: checkout, dependencies: scope.dependencies, apply: true });
    } catch {
      skipped.push("Cache cleanup incomplete; refresh to review retained items");
    }
  }
  const after = await hostInventory(root, scope, mounts, projects);
  for (const item of groups) {
    if (item.shared || item.type === "Images") continue;
    const current = after.groups?.find((g) => g.type === item.type);
    if (current) removedBytes += Math.max(0, item.bytes - current.bytes);
  }
  if (after.freeBytes !== undefined && freeBytes !== undefined) after.freeChange = after.freeBytes - freeBytes;
  if (skipped.length) after.skipped = skipped.join("; ");
  return { ...after, removedBytes };
}

// Only the personal registry can identify the same checkout at different paths.
// A repository name, a remote URL or the SSH landing directory cannot do so.
export function authorizedCacheProjects(projects?: string[], requested?: string[]) {
  if (!projects && !requested) return;
  const registry = projectRegistrySnapshot();
  const paths = projects ?? registry.projects.map((item) => item.path);
  const matches = new Map<string, string>();
  for (const path of paths) {
    const project = registry.registeredAtPath(path);
    if (!project || realpathSync(path) !== path || inspectRegisteredCheckout(path, project).error)
      throw new Error("Cannot verify allowed checkout");
    const id = digest(project.id);
    if (!requested || requested.includes(id)) matches.set(id, path);
  }
  if (!matches.size) throw new Error("No matching authorized checkout");
  return matches;
}

export async function serveWorkerCache(
  root: string,
  link: Channel,
  action: "inspect" | "prune",
  stores: WorkerStore[],
) {
  const request = await link.receive();
  const access = workerAccess(root);
  if (request.op !== "cache" || !access.actions.includes(action) || !access.actions.includes("inspect"))
    throw new Error("Unauthorized cache operation");
  const mounts = stores.map((store) => store.directory);
  const allowed = [access.sharedSource, access.sharedCache].filter((path): path is string => !!path);
  if (mounts.some((path) => !allowed.some((base) => workerStorePath("", base) === path)))
    throw new Error("Worker mounts changed");
  const scope = {
    all: request.all === true,
    dependencies: request.dependencies === true,
    fresh: action === "prune" || request.fresh === true,
  };
  const expected = action === "prune" ? contentID(request.token) : undefined;
  const omit = records(request.omit ?? [], "Invalid shared storage").map((item) => ({
    id: contentID(item.id),
    generation: contentID(item.generation),
  }));
  let projects = access.projects;
  if (scope.all && request.projects !== undefined) {
    try {
      const ids = strings(request.projects, "Invalid project selection").map(contentID);
      const matches = authorizedCacheProjects(access.projects, ids);
      if (!matches) throw new Error("Missing project selection");
      projects = [...matches.values()];
    } catch {
      await link.send({ scopeUnavailable: true });
      if ((await link.receive()).op !== "close") throw new Error("Expected disconnect");
      return;
    }
  }
  try {
    const result = await hostInventory(
      root,
      scope,
      allowed.filter((path) => mounts.includes(workerStorePath("", path))),
      projects,
      expected,
      omit,
    );
    await link.send({ cache: result, prunable: access.actions.includes("prune") });
  } catch {
    throw new Error("Worker could not complete cache operation");
  }
  if ((await link.receive()).op !== "close") throw new Error("Expected disconnect");
}
