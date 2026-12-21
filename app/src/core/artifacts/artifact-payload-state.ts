import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { artifactManifestValue as manifestValue, type FileArtifactManifest } from "./artifact-manifest.mjs";
import { manifestBytes, manifestOutput, transferArtifactPayload, validatePayload } from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { hashFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { cacheScratchRoot } from "../storage/storage.js";
import { publisherSigningPolicy, type PublisherSigningPolicy } from "./publisher-signatures.mts";
import {
  artifactFileName,
  recipeKey,
  artifactSourceRevision,
  resolveFileRecipe,
  inputKey,
  nativeArchiveScratch,
  decodeManifest,
  requireLocalHost,
  runRecipe,
  verifierKey,
} from "./artifact-recipe.js";

export function readManifest(directory: string, row: ArtifactPlanEntry, toolchain?: string): FileArtifactManifest {
  return decodeManifest(manifestValue(manifestBytes(directory)), row, toolchain);
}

export function discardStaleVerification(root: string, manifest: FileArtifactManifest, row: ArtifactPlanEntry) {
  if (manifest.verification && manifest.verification.verifier !== verifierKey(root, row)) delete manifest.verification;
}

export function payloadManifest(
  stage: string,
  row: ArtifactPlanEntry,
  inputs: string,
  revision: string | null,
  toolchain?: string,
  packed?: { sha256: string; bytes: number },
): FileArtifactManifest {
  const file = artifactFileName(row);
  if (readdirSync(stage).some((name) => name !== file))
    throw new InvalidInput(`Artifact recipe must produce only ${file} in its output directory`);
  const payload = ownedPath(stage, file);
  const stat = lstatSync(payload);
  const { sha256, bytes } = packed ?? { sha256: hashFile(payload, undefined, "artifact payload"), bytes: stat.size };
  if (!stat.isFile() || stat.size !== bytes) throw new StateConflict("The archive changed during packaging");
  if (!bytes) throw new InvalidInput("Artifact recipe produced an empty file");
  return {
    version: 1,
    recipe: recipeKey(row, toolchain),
    inputs,
    revision,
    ...(row.releaseTag ? { releaseTag: row.releaseTag } : {}),
    file,
    bytes,
    sha256,
  };
}

export async function verifyPayload(
  root: string,
  row: ArtifactPlanEntry,
  directory: string,
  data: FileArtifactManifest,
  toolchain?: string,
  archiveSigning?: PublisherSigningPolicy,
) {
  requireLocalHost(row);
  const selected = resolveFileRecipe(root, row);
  const revision = artifactSourceRevision(root);
  const prepareInputs = selected.backend !== "command";
  if (prepareInputs && inputKey(root, row, toolchain, revision, undefined, selected) !== data.inputs)
    throw new StateConflict("Prepared artifact does not match the receiving project profile inputs");
  const native = selected.backend === "native";
  const verifier = verifierKey(root, row, undefined, selected);
  // Windows release launchers can load libraries relative to the extracted executable.
  // Keep the verification path short even when the artifact cache has deeply nested generations.
  const ownedScratch = native
    ? nativeArchiveScratch(root, "verify")
    : process.platform === "win32" && row.archive
      ? createCacheScratch(directory, "release verify", cacheScratchRoot())
      : undefined;
  const scratch = ownedScratch?.directory ?? mkdtempSync(join(directory, ".verify-"));
  try {
    // Give the verifier its own path, outside the checkout and separate from the retained candidate.
    // Native restore authenticates this private copy before extraction and checks its complete inventory.
    const packagedFile = "package" in selected.recipe ? selected.recipe.package.file : undefined;
    const verificationPackage = packagedFile === undefined ? undefined : join(scratch, "package");
    if (verificationPackage) mkdirSync(verificationPackage, { mode: 0o700 });
    const stagedDirectory = verificationPackage ?? scratch;
    const stagedManifest = packagedFile === undefined ? data : { ...data, file: packagedFile };
    await transferArtifactPayload(
      ownedPath(directory, data.file),
      ownedPath(stagedDirectory, stagedManifest.file),
      data,
      {
        verifyClone: !native,
        commandVerifier: selected.backend === "command",
      },
    );
    await runRecipe(root, row, "verify", scratch, {
      selected,
      toolchain,
      expectedInputs: data.inputs,
      verifiedSha256: data.sha256,
      verificationPackage,
      ...(archiveSigning
        ? { archiveSigning }
        : native && existsSync(join(directory, data.file + ".sig"))
          ? { archiveSigning: publisherSigningPolicy(root) }
          : {}),
    });
    if (artifactSourceRevision(root) !== revision) throw new StateConflict("Artifact verification source changed");
    const current = resolveFileRecipe(root, row);
    if (verifierKey(root, row, undefined, current) !== verifier)
      throw new StateConflict("Artifact verifier inputs changed during verification");
    if (prepareInputs && inputKey(root, row, toolchain, revision, undefined, current) !== data.inputs)
      throw new StateConflict("Prepared profile inputs changed during verification");
    if (!native) validatePayload(stagedDirectory, stagedManifest);
    validatePayload(directory, data);
    const verified = {
      ...data,
      verification: {
        platform: row.platform,
        sha256: data.sha256,
        time: new Date().toISOString(),
        verifier,
        revision,
      },
    };
    manifestOutput(directory, verified);
    return verified;
  } finally {
    if (ownedScratch) ownedScratch.release();
    else rmSync(scratch, { recursive: true, force: true });
  }
}

export interface FileArtifact {
  generation: string;
  directory: string;
  manifest: FileArtifactManifest;
}

export interface FileArtifactState {
  state: "verified" | "unverified" | "outdated" | "missing" | "unavailable";
  artifact?: FileArtifact;
  measuredAt?: string;
  modifiedAt?: string;
  generationChoices?: string[];
  detail?: string;
}
