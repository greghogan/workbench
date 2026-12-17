import { constants, copyFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FileArtifactManifest } from "./artifact-manifest.mjs";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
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

export function copyArtifactPayload(directory: string, manifest: FileArtifactManifest, stage: string): string {
  const target = ownedPath(stage, manifest.file);
  copyFileSync(ownedPath(directory, manifest.file), target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  if (statSync(target).size !== manifest.bytes) throw new StateConflict("Artifact payload does not match its manifest");
  return target;
}

export function stageArtifactPayload(directory: string, manifest: FileArtifactManifest, stage: string): string {
  copyArtifactPayload(directory, manifest, stage);
  return validatePayload(stage, manifest);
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
