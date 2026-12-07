import { existsSync, readdirSync, rmSync, lstatSync, renameSync } from "node:fs";
import { ownedPath } from "../runtime/paths.js";
import { userDirectory } from "../storage/storage.js";
import { join } from "node:path";
import { projectRegistrySnapshot } from "../projects/project-registry.js";
import { gitWorktrees } from "../git/worktrees.js";
import { CacheLockState, inspectCacheMetadataLock, withCacheLockSync } from "../storage/cache-lock.js";
import { collectionHash } from "./collection-schema.js";
import {
  collectionSnapshot,
  snapshotRoot,
  verifySnapshot,
  incomingSnapshot,
  snapshotSummary,
} from "./collection-snapshots.js";
import { collectionPins, hasCollectionProject } from "./collections.js";

function snapshotOwners(root?: string) {
  const roots = new Set(projectRegistrySnapshot().projects.map((project) => project.path));
  if (root) roots.add(root);
  const owners = new Map<string, string[]>(),
    problems: string[] = [];
  const seen = new Set<string>();
  function inspect(path: string, registered: boolean) {
    if (seen.has(path)) return;
    if (!existsSync(path)) throw new Error("checkout unavailable");
    if (!hasCollectionProject(path)) {
      if (registered) throw new Error("missing Workbench configuration");
      return;
    }
    for (const pin of collectionPins(path)) {
      const ownersForPin = owners.get(pin.sha256) ?? [];
      ownersForPin.push(path);
      owners.set(pin.sha256, ownersForPin);
    }
    seen.add(path);
  }
  for (const path of roots) {
    try {
      inspect(path, true);
      if (!existsSync(join(path, ".git"))) continue;
      for (const tree of gitWorktrees(path)) {
        if (tree.bare || seen.has(tree.directory)) continue;
        try {
          inspect(tree.directory, roots.has(tree.directory));
        } catch (error) {
          problems.push(tree.directory + ": " + String(error));
        }
      }
    } catch (error) {
      problems.push(path + ": " + String(error));
    }
  }
  return { owners, problems };
}
function requireComplete(pins: ReturnType<typeof snapshotOwners>) {
  if (pins.problems.length)
    throw new Error(
      "Cannot inspect collection pins. Restore unavailable checkouts or remove their registration before pruning.\n" +
        pins.problems.join("\n"),
    );
}

function inventory(path: string, sha256: string) {
  const summary = snapshotSummary(path, sha256);
  let bytes = 0,
    allocated = 0;
  for (const name of summary.names) {
    const info = lstatSync(ownedPath(path, name));
    if (!info.isFile()) throw new Error(name + ": expected a regular file");
    bytes += info.size;
    allocated += info.blocks * 512;
  }
  return { id: summary.id, revision: summary.revision, bytes, allocated };
}

// Unregistered clones may need these baselines offline. Only explicit cleanup may remove them.
export function collectionCache(root?: string, prune = false, apply = false, verify = false) {
  const directory = snapshotRoot();
  if (!existsSync(userDirectory("cache"))) return [];
  const pins = snapshotOwners(root);
  if (prune) requireComplete(pins);
  const report: {
    sha256: string;
    id: string;
    revision: string;
    path: string;
    bytes: number;
    allocated: number;
    owners: string[];
    problems: string[];
    state: string;
    error?: string;
  }[] = [];
  // Only process reservations made by the importer. Older unowned scratch
  // directories have no proof that the downloader has stopped.
  const cache = userDirectory("cache");
  for (const entry of readdirSync(cache, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^collection-fetch-[0-9a-f-]{36}$/.test(entry.name)) continue;
    const path = ownedPath(cache, entry.name);
    const lock = inspectCacheMetadataLock(path);
    if (lock.state !== CacheLockState.Abandoned || !lock.digest) continue;
    if (apply && prune)
      withCacheLockSync(
        path,
        () => {
          rmSync(path, { recursive: true, force: true });
        },
        1000,
        (digest) => {
          if (digest !== lock.digest) throw new Error("Snapshot acquisition changed");
        },
      );
    report.push({
      sha256: "",
      path,
      id: "interrupted Git acquisition",
      revision: "",
      bytes: 0,
      allocated: 0,
      state: "abandoned",
      owners: [],
      problems: pins.problems,
    });
  }
  if (!existsSync(directory)) return report;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const sha256 = entry.name.replace(/\.incoming$/, "");
    if (!entry.isDirectory() || !collectionHash.test(sha256)) continue;
    const staged = sha256 !== entry.name;
    const owners = pins.owners.get(sha256) ?? [];
    if (prune && owners.length && !staged) continue;
    const target = collectionSnapshot(sha256);
    const path = staged ? incomingSnapshot(sha256) : target;
    const base = { sha256, path, owners, problems: pins.problems };
    try {
      const fields = inventory(path, sha256);
      if (verify || prune || staged) verifySnapshot(path, sha256);
      if (staged && existsSync(target)) verifySnapshot(target, sha256);
      const state = staged ? "interrupted" : owners.length ? "pinned" : pins.problems.length ? "unknown" : "unused";
      if (prune && apply) {
        withCacheLockSync(target, () => {
          const current = snapshotOwners(root);
          requireComplete(current);
          if (!staged && current.owners.has(sha256))
            throw new Error("Snapshot became pinned during cleanup. Preview the selection again.");
          verifySnapshot(path, sha256);
          if (staged && !existsSync(target)) renameSync(path, target);
          else {
            if (staged) verifySnapshot(target, sha256);
            rmSync(path, { recursive: true });
          }
        });
      }
      report.push({ ...base, ...fields, state });
    } catch (error) {
      if (apply) throw error;
      report.push({
        ...base,
        id: "?",
        revision: "?",
        bytes: 0,
        allocated: 0,
        state: "unavailable",
        error: String(error),
      });
    }
  }
  return report;
}
