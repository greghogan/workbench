import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { userDirectory } from "../../storage/storage.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { record, records, string } from "../../runtime/values.mjs";
import { readRouting, type Worker } from "./ci-routing.js";
import { contentID, digest } from "./worker-store.js";
import { workerSession } from "./worker-coordinator.js";
import {
  authorizedCacheProjects,
  hostInventory,
  type HostCache,
  type CacheScope,
  type SharedVersion,
} from "./worker-cache.js";

export type { HostCache } from "./worker-cache.js";
export interface HostSelection {
  all?: boolean | undefined;
  local?: boolean | undefined;
  worker?: string | undefined;
  dependencies?: boolean | undefined;
  fresh?: boolean | undefined;
}

function selectedHosts(root: string, selection: HostSelection) {
  if (selection.local && selection.worker !== undefined) throw new Error("Choose --local or --worker");
  const hosts = new Map<string, Worker | undefined>();
  if (selection.worker === undefined) hosts.set("local", undefined);
  if (selection.local) return hosts;
  const routing = readRouting(root, undefined, !!selection.all);
  for (const [name, worker] of routing.hosts) {
    if (selection.worker !== undefined && selection.worker !== name) continue;
    if (worker.actions.includes("inspect")) hosts.set(name, worker);
  }
  if (selection.worker !== undefined && !hosts.has(selection.worker))
    throw new Error("No inspection permission for worker " + selection.worker);
  return hosts;
}

export function cacheHosts(root: string, selection: HostSelection) {
  return [...selectedHosts(root, selection).keys()];
}

function location(root: string, selection: HostSelection, worker?: Worker) {
  const key = digest(JSON.stringify([selection.all ? "*" : realpathSync(root), !!selection.dependencies, worker]));
  return join(userDirectory("state"), "cache-hosts", key + ".json");
}

function amount(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid cache measurement");
  return value;
}

// Decode the same bounded, path-free format from the saved measurement and SSH.
function measurement(host: string, value: unknown): HostCache {
  const data = record(value, "Invalid cache report");
  const measured = string(data.measured, "Missing cache measurement time");
  if (!Number.isFinite(Date.parse(measured))) throw new Error("Invalid measurement time");
  const groups = records(data.groups, "Invalid cache groups").map((g) => {
    const type = string(g.type, "Invalid cache type");
    if (!["Tools", "Builds", "Images", "Builders", "Transfer blocks", "Shared blocks"].includes(type))
      throw new Error("Unknown cache group");
    return {
      type,
      bytes: amount(g.bytes),
      reclaimable: amount(g.reclaimable),
      protected: amount(g.protected),
      ...(typeof g.reason === "string" && /^[A-Za-z ,.-]{1,120}$/.test(g.reason) ? { reason: g.reason } : {}),
      unknown: amount(g.unknown),
      ...(g.shared !== undefined ? { shared: contentID(g.shared), generation: contentID(g.generation) } : {}),
    };
  });
  const report: HostCache = { host, groups, measured };
  if (data.token !== undefined) report.token = contentID(data.token);
  if (data.freeBytes !== undefined) report.freeBytes = amount(data.freeBytes);
  if (data.removedBytes !== undefined) report.removedBytes = amount(data.removedBytes);
  if (typeof data.freeChange === "number" && Number.isSafeInteger(data.freeChange)) report.freeChange = data.freeChange;
  if (data.skipped !== undefined)
    report.skipped = string(data.skipped, "Invalid cache message")
      .replace(/\p{Cc}/gu, " ")
      .slice(0, 300);
  return report;
}

function uniqueStorage(hosts: HostCache[]) {
  const seen = new Set<string>();
  for (const host of hosts) {
    if (!host.groups) continue;
    host.groups = host.groups.filter((group) => {
      if (!group.shared) return true;
      if (seen.has(group.shared)) return false;
      seen.add(group.shared);
      return true;
    });
  }
  return hosts;
}

export function savedHostCaches(root: string, selection: HostSelection) {
  const results: HostCache[] = [];
  for (const [host, worker] of selectedHosts(root, selection)) {
    const path = location(root, selection, worker);
    try {
      results.push(
        existsSync(path)
          ? measurement(host, JSON.parse(readBoundedFile(path, 2 * 1024 * 1024, "cache measurement").toString()))
          : { host },
      );
    } catch {
      results.push({ host, error: "Saved measurement unavailable" });
    }
  }
  return uniqueStorage(results);
}

class ProjectScopeUnavailable extends Error {
  constructor() {
    super("Cannot verify matching registered checkout identities for restricted --all");
  }
}

async function remote(root: string, worker: Worker, scope: CacheScope, omit: SharedVersion[], review?: HostCache) {
  const action = review ? "prune" : "inspect";
  let projects: string[] | undefined;
  if (scope.all && worker.projects) {
    try {
      const matches = authorizedCacheProjects(worker.projects);
      if (!matches) throw new ProjectScopeUnavailable();
      projects = [...matches.keys()];
    } catch {
      throw new ProjectScopeUnavailable();
    }
  }
  const response = await workerSession(
    root,
    worker,
    action,
    (link) =>
      link.request({
        op: "cache",
        ...scope,
        ...(projects ? { projects } : {}),
        ...(review ? { token: review.token, omit } : {}),
      }),
    true,
  );
  if (response.scopeUnavailable === true) throw new ProjectScopeUnavailable();
  const result = measurement(worker.alias, response.cache);
  if (!worker.actions.includes("prune") || response.prunable !== true) {
    delete result.token;
    result.skipped = "Inspection only";
  }
  return result;
}

async function collect(root: string, selection: HostSelection, reviewed?: HostCache[]) {
  const hosts = selectedHosts(root, selection);
  const scope: CacheScope = {
    all: !!selection.all,
    dependencies: !!selection.dependencies,
    fresh: !!selection.fresh || !!reviewed,
  };
  const results: HostCache[] = [];
  const localMounts =
    selection.worker === undefined
      ? [...readRouting(root, undefined, scope.all).hosts.values()]
          .flatMap((worker) => [worker.sharedSource, worker.sharedCache])
          .filter((path): path is string => !!path)
      : [];
  for (const [host, worker] of hosts) {
    const prior = reviewed?.find((item) => item.host === host);
    if (reviewed && !prior?.token) {
      results.push(prior ?? { host, skipped: "Absent from preview" });
      continue;
    }
    // Earlier hosts own the transfers counted once in a combined offer.
    // The other hosts still revalidate and prune their independent objects.
    const omit: SharedVersion[] = [];
    for (const previous of reviewed ?? []) {
      if (previous.host === host) break;
      if (!previous.token) continue;
      for (const group of previous.groups ?? []) {
        if (group.shared && group.generation) omit.push({ id: group.shared, generation: group.generation });
      }
    }
    try {
      const result = worker
        ? await remote(root, worker, scope, omit, prior)
        : await hostInventory(root, scope, localMounts, undefined, prior?.token, omit);
      results.push(result);
      try {
        writeAtomic(location(root, selection, worker), JSON.stringify(result), 0o600);
      } catch {
        result.error = "Could not save measurement";
      }
    } catch (error) {
      results.push({
        host,
        error:
          worker && !(error instanceof ProjectScopeUnavailable)
            ? "Worker unavailable or permission denied"
            : error instanceof Error
              ? error.message
              : "Local cache unavailable",
      });
    }
  }
  return uniqueStorage(results);
}

export function inspectHostCaches(root: string, selection: HostSelection) {
  return collect(root, selection);
}

export function applyHostCaches(root: string, selection: HostSelection, reviewed: HostCache[]) {
  return collect(root, selection, reviewed);
}
