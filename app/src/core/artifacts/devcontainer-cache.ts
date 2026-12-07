import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync } from "node:fs";
import { basename, relative, sep } from "node:path";
import { readBuildGeneration } from "./builds.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";

const readyMarker = ".workbench-ready";
const attemptMarker = ".workbench-prepare-attempt";

export function requirePreparedDependencyCache(directory: string) {
  const marker = ownedPath(directory, readyMarker);
  if (!existsSync(marker) || readBoundedFile(marker, 64, "Dev Container cache readiness").toString() !== "ready\n")
    throw new InvalidInput("Host dependency cache is unprepared; run workbench prepare for this profile");
}

export function invalidateDependencyPreparation(directory: string, preparation?: string) {
  rmSync(ownedPath(directory, readyMarker), { force: true });
  const attempt = ownedPath(directory, attemptMarker);
  if (preparation) writeAtomic(attempt, basename(preparation), 0o600);
  else rmSync(attempt, { force: true });
}

export function noteDependencyPreparation(directory: string, preparation: string) {
  const key = createHash("sha256").update(directory).digest("hex");
  writeAtomic(ownedPath(preparation, key + ".cache"), directory, 0o600);
}

/** Promote only the caches reached by a successful preparation run. */
export async function finishDependencyPreparation(storageRoot: string, preparation: string) {
  for (const name of readdirSync(preparation).filter((entry) => /^[a-f0-9]{64}\.cache$/.test(entry))) {
    const location = readBoundedFile(ownedPath(preparation, name), 8192, "Dev Container cache path").toString();
    const directory = ownedPath(storageRoot, relative(storageRoot, location).split(sep).join("/"));
    await withCacheLock(directory, () => {
      readBuildGeneration(storageRoot, directory, "dependencies");
      const attempt = ownedPath(directory, attemptMarker);
      if (
        !existsSync(attempt) ||
        readBoundedFile(attempt, 256, "Dev Container preparation attempt").toString() !== basename(preparation)
      )
        throw new StateConflict("Another process prepared the Dev Container cache; run workbench prepare again");
      rmSync(attempt, { force: true });
      writeAtomic(ownedPath(directory, readyMarker), "ready\n", 0o600);
      return Promise.resolve();
    });
  }
}
