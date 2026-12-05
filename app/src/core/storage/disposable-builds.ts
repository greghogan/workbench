import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { relative, sep } from "node:path";
import {
  buildReceiptStamp,
  cleanCheckBuild,
  readBuildGeneration,
  type CheckBuildGeneration,
} from "../artifacts/builds.js";
import { keptCacheAssets } from "../projects/project-registry.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeNew } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { isRecord } from "../runtime/values.mjs";
import { CacheBusy } from "./cache-lock.js";
import { processGone } from "./process-lock.js";
import { userDirectory } from "./storage.js";

const journal = (root: string) => ownedPath(root, "disposable-builds");

// Only a generation newly created for a disposable checkout is enrolled. Shared
// host generations, check logs, retained workspaces and pre-existing inputs stay out.
export function ownDisposableBuild(generation: CheckBuildGeneration): () => void {
  const { storageRoot, directory, kind } = generation;
  const parent = journal(storageRoot);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const path = ownedPath(parent, randomUUID() + ".json");
  const stamp = buildReceiptStamp(generation);
  writeNew(
    path,
    JSON.stringify({
      kind,
      subpath: relative(storageRoot, directory).split(sep).join("/"),
      stamp,
      host: hostname(),
      pid: process.pid,
      locks: userDirectory("cache"),
    }),
    0o600,
  );
  return () => {
    release(path, generation, stamp);
  };
}

function release(path: string, generation: CheckBuildGeneration, stamp: string) {
  try {
    const done = cleanCheckBuild(
      generation,
      () => buildReceiptStamp(generation) === stamp && !keptCacheAssets().has(generation.directory),
    );
    if (done) rmSync(path, { force: true });
  } catch (error) {
    if (!(error instanceof CacheBusy)) throw error;
  }
}

/** Never discover ownership from a pathname or from an unavailable checkout.
 * Re-read the generation receipt under the same lock as normal checkout cleanup. */
export function recoverDisposableBuilds(root: string, failed: (error: unknown) => void) {
  const parent = journal(root);
  if (!existsSync(parent)) return;
  for (const name of readdirSync(parent)) {
    if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
    const path = ownedPath(parent, name);
    try {
      const entry: unknown = JSON.parse(readBoundedFile(path, 16 * 1024, "disposable build receipt").toString());
      if (
        !isRecord(entry) ||
        entry.host !== hostname() ||
        entry.locks !== userDirectory("cache") ||
        typeof entry.pid !== "number" ||
        !Number.isSafeInteger(entry.pid) ||
        entry.pid < 1 ||
        !processGone(entry.pid) ||
        typeof entry.subpath !== "string" ||
        typeof entry.stamp !== "string" ||
        (entry.kind !== "builds" && entry.kind !== "dependencies")
      )
        continue;
      const directory = ownedPath(root, entry.subpath);
      if (!existsSync(directory)) {
        rmSync(path, { force: true });
        continue;
      }
      const identity = readBuildGeneration(root, directory, entry.kind);
      release(path, { directory, kind: entry.kind, identity, storageRoot: root }, entry.stamp);
    } catch (error) {
      if (existsSync(path)) failed(error);
    }
  }
}
