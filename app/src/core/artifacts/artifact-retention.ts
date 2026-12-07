import { existsSync, readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { manifestName, validatePayload } from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { ownedPath } from "../runtime/paths.js";
import { CacheBusy, CacheLockState, inspectCacheMetadataLock, withCacheLock } from "../storage/cache-lock.js";
import {
  inspectCacheOperations,
  recoverCacheDestination,
  recoverCacheOperation,
  removeOwnedCache,
} from "../storage/cache-operations.js";
import { cacheGenerationMarker, cacheSizeMarker } from "../storage/cache-generation.mjs";
import { userConfigValues } from "../configuration/user-config.js";
import { keptCacheAssets } from "../projects/project-registry.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { digestPattern, inputKey, nativeArchiveWorkspace, matchesNativeArchiveSeed } from "./artifact-recipe.js";
import { readManifest, type FileArtifact } from "./artifact-payload-state.js";

/** Retire only older local builds of a verified replacement. Transfers may carry unique target evidence. */
export async function maintainFileArtifactCache(
  root: string,
  row: ArtifactPlanEntry,
  replacement: FileArtifact,
  toolchain?: string,
): Promise<void> {
  if (!replacement.manifest.verification) return;
  if (replacement.generation !== replacement.manifest.inputs) return;
  try {
    const settings = userConfigValues();
    const maximum = settings["cache.max_generations"] as number;
    const ageDays = settings["cache.max_age_days"] as number;
    if (!settings["cache.auto_prune"] || (!maximum && !ageDays)) return;
    const expiry = Date.now() - ageDays * 86_400_000;
    const newer = Date.parse(replacement.manifest.verification.time);
    const inspect = (directory: string) => {
      const manifest = readManifest(directory, row, toolchain);
      if (
        basename(directory) !== manifest.inputs ||
        !manifest.verification ||
        Date.parse(manifest.verification.time) >= newer ||
        readdirSync(directory).some(
          (name) => ![manifestName, manifest.file, cacheSizeMarker, cacheGenerationMarker].includes(name),
        )
      )
        return;
      return manifest;
    };
    const parent = dirname(replacement.directory);
    for (const operation of inspectCacheOperations(parent))
      if (operation.action === "delete" && operation.state === "pending") await recoverCacheOperation(operation);
    const candidates = readdirSync(parent).flatMap((generation) => {
      if (!digestPattern.test(generation) || generation === replacement.generation) return [];
      try {
        const directory = ownedPath(parent, generation);
        const manifest = inspect(directory);
        return manifest?.verification ? [{ directory, time: Date.parse(manifest.verification.time) }] : [];
      } catch {
        return []; // Unrecognized ownership supplies no removal authority.
      }
    });
    candidates.sort((a, b) => b.time - a.time || a.directory.localeCompare(b.directory));
    const selected = candidates.filter(
      ({ time }, index) => (maximum > 0 && index >= maximum - 1) || (ageDays > 0 && time <= expiry),
    );
    if (!selected.length || inputKey(root, row, toolchain) !== replacement.manifest.inputs) return;
    for (const { directory } of selected) {
      if (inspectCacheMetadataLock(directory).state !== CacheLockState.Unlocked) continue;
      try {
        await withCacheLock(
          directory,
          async () => {
            if (keptCacheAssets().has(directory)) return;
            const manifest = inspect(directory);
            if (!manifest) return;
            validatePayload(directory, manifest);
            if ("nativeProfile" in row.definition) {
              const workspace = nativeArchiveWorkspace(root, directory);
              if (existsSync(workspace)) {
                if (!matchesNativeArchiveSeed(workspace, manifest.sha256)) return;
                await removeOwnedCache(workspace);
              } else {
                await recoverCacheDestination(workspace);
              }
            }
            await removeOwnedCache(directory);
          },
          0,
        );
      } catch (error) {
        if (!(error instanceof CacheBusy)) throw error;
      }
    }
  } catch (error) {
    try {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.Command,
        DiagnosticOutcome.Failed,
        { command: "artifact cache maintenance" },
        error,
        "verified artifact retained; older artifacts could not be pruned",
      );
    } catch {
      // Optional maintenance cannot invalidate the verified replacement.
    }
  }
}
