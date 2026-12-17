import { constants, statSync } from "node:fs";
import { copyFile, lstat, rm } from "node:fs/promises";
import { join } from "node:path";
import type { FileArtifactManifest } from "./artifact-manifest.mjs";
import { copyFileDigest, hashFile, hashFileAsync, readBoundedFile } from "../runtime/file-reads.js";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
import { processCancellation } from "../runtime/owned-child.mjs";
import { StateConflict } from "../runtime/input-errors.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { isRecord } from "../runtime/values.mjs";

export const manifestName = "workbench-artifact.json";

export function manifestBytes(directory: string): Buffer {
  return readBoundedFile(join(directory, manifestName), 256 * 1024, "artifact manifest");
}

export function validatePayload(directory: string, manifest: FileArtifactManifest): string {
  const file = ownedPath(directory, manifest.file);
  if (hashFile(file, manifest.bytes, "artifact payload") !== manifest.sha256 || statSync(file).size !== manifest.bytes)
    throw new StateConflict("Artifact payload does not match its manifest");
  return file;
}

/** Try a filesystem clone first. A physical copy hashes as it writes and can be cancelled between blocks. */
export async function transferArtifactPayload(
  source: string,
  target: string,
  manifest: Pick<FileArtifactManifest, "bytes" | "sha256">,
  { signal: parent, verifyClone = true }: { signal?: AbortSignal; verifyClone?: boolean } = {},
): Promise<string> {
  const cancellation = parent ? undefined : processCancellation();
  const signal = parent ?? cancellation?.signal;
  let created = false;
  try {
    signal?.throwIfAborted();
    const before = await lstat(source);
    if (!before.isFile() || before.size !== manifest.bytes)
      throw new StateConflict("Artifact payload does not match its manifest");
    try {
      await copyFile(source, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE_FORCE);
      created = true;
    } catch (error) {
      if (!["EXDEV", "ENOSYS", "EINVAL", "ENOTSUP", "EOPNOTSUPP"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      const { digest, bytes } = await copyFileDigest(source, target, manifest.bytes, signal);
      created = true;
      if (digest !== manifest.sha256 || bytes !== manifest.bytes)
        throw new StateConflict("Artifact payload does not match its manifest");
      return target;
    }
    signal?.throwIfAborted();
    if (
      (await lstat(target)).size !== manifest.bytes ||
      (verifyClone && (await hashFileAsync(target, signal, manifest.bytes)) !== manifest.sha256)
    )
      throw new StateConflict("Artifact payload does not match its manifest");
    return target;
  } catch (failure) {
    if (created)
      try {
        await rm(target);
      } catch (cleanup) {
        throw combineFailures(failure, cleanup, "Artifact transfer and cleanup failed");
      }
    throw failure;
  } finally {
    cancellation?.close();
  }
}

export function stageArtifactPayload(
  directory: string,
  manifest: FileArtifactManifest,
  stage: string,
  options?: Parameters<typeof transferArtifactPayload>[3],
): Promise<string> {
  return transferArtifactPayload(
    ownedPath(directory, manifest.file),
    ownedPath(stage, manifest.file),
    manifest,
    options,
  );
}

export function encodeManifest(manifest: FileArtifactManifest): string {
  const ordered = (_key: string, value: unknown) =>
    isRecord(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((name) => [name, value[name]]),
        )
      : value;
  return JSON.stringify(manifest, ordered, 2) + "\n";
}

export function manifestOutput(directory: string, manifest: FileArtifactManifest): void {
  writeAtomic(join(directory, manifestName), encodeManifest(manifest));
}
