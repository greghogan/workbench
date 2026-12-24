import { checkTransferSpace } from "./transfer-space.js";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  artifactDigest as digest,
  artifactManifestValue as manifestValue,
  type FileArtifactManifest,
} from "./artifact-manifest.mjs";
import {
  encodeManifest,
  manifestBytes,
  manifestName,
  manifestOutput,
  transferArtifactPayload,
  validatePayload,
} from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { nativeArchiveDigest, restoreNativeArchive, writeNativeArchive } from "./native-archive.js";
import { readLanguageRoots } from "../projects/project-configuration.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { createHash } from "node:crypto";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import {
  hasPublisherSigningPolicy,
  publisherSigningPolicy,
  checkPublisherKeys,
  verifyPublisherFiles,
} from "./publisher-signatures.mts";
import { nativeArtifactDownloads } from "../toolchains/native/native-tools.js";
import {
  fileRecipe,
  nativeSelection,
  nativeArchiveIdentity,
  preparedInputArchive,
  artifactFileName,
  recipeKey,
  artifactSourceRevision,
  inputKey,
  cachePath,
  nativeArchiveScratch,
  decodeManifest,
  requireLocalHost,
  verifierKey,
} from "./artifact-recipe.js";
import { readManifest, verifyPayload, type FileArtifact } from "./artifact-payload-state.js";
import { transferGeneration } from "./artifact-inventory.js";

export async function exportFileArtifact(artifact: FileArtifact, destination: string, unverified = false) {
  if (!artifact.manifest.verification && !unverified)
    throw new InvalidInput("Verify the artifact before export or explicitly opt in to unverified transfer");
  const checkDestination = (path: string) => {
    const fromCache = relative(dirname(artifact.directory), path);
    if (!isAbsolute(fromCache) && fromCache !== ".." && !fromCache.startsWith(`..${sep}`))
      throw new InvalidInput("Export to a directory outside the artifact cache");
  };
  checkDestination(resolve(destination));
  mkdirSync(destination, { recursive: true });
  const parent = realpathSync(destination);
  checkDestination(parent);
  const contents = Buffer.from(encodeManifest(artifact.manifest));
  const checksum = createHash("sha256").update(contents).digest("hex");
  const directory = ownedPath(parent, `artifact-${checksum}`);
  const delivery = { directory, manifestSha256: checksum };
  return withCacheLock(
    artifact.directory,
    async () =>
      withCacheLock(
        directory,
        async () => {
          if (existsSync(directory)) {
            if (!manifestBytes(directory).equals(contents))
              throw new StateConflict(`Artifact export has a different manifest: ${directory}`);
            validatePayload(directory, artifact.manifest);
            return delivery;
          }
          const stage = mkdtempSync(join(parent, ".artifact-export-"));
          try {
            const file = ownedPath(artifact.directory, artifact.manifest.file);
            await transferArtifactPayload(file, join(stage, artifact.manifest.file), artifact.manifest);
            if (existsSync(file + ".sig"))
              writeAtomic(
                join(stage, artifact.manifest.file + ".sig"),
                readBoundedFile(file + ".sig", 64 * 1024, "artifact signature"),
              );
            writeAtomic(join(stage, manifestName), contents);
            renameSync(stage, directory);
            return delivery;
          } finally {
            rmSync(stage, { recursive: true, force: true });
          }
        },
        undefined,
        undefined,
        { mutable: false },
      ),
    undefined,
    undefined,
    { mutable: false },
  );
}

/** Package signed metadata around previously qualified inputs and qualify the resulting archive before delivery. */
export async function exportSignedNativeArchive(
  root: string,
  row: ArtifactPlanEntry,
  artifact: FileArtifact,
  destination: string,
  toolchain?: string,
) {
  const recipe = fileRecipe(row);
  if (!("nativeProfile" in recipe) || !artifact.manifest.verification)
    throw new InvalidInput("Select a verified native toolchain or development archive to sign");
  const { kind, profile } = nativeSelection(root, row, recipe);
  const identity = nativeArchiveIdentity(row, recipe, kind, artifact.manifest.inputs);
  const policy = publisherSigningPolicy(root);
  const scratch = nativeArchiveScratch(root, "inputs");
  return withProcessCancellation(async (signal) => {
    try {
      const archive = join(scratch.directory, artifact.manifest.file);
      const cache = join(scratch.directory, "cache");
      const signer = await withCacheLock(
        artifact.directory,
        async () => {
          const source = validatePayload(artifact.directory, artifact.manifest);
          if (existsSync(source + ".sig")) {
            await verifyPublisherFiles(policy, "release", [{ file: source, signature: source + ".sig" }], signal);
            return;
          }
          const signer = await checkPublisherKeys(policy, ["toolchain", "release"], signal);
          await restoreNativeArchive(source, cache, identity, artifact.manifest.sha256, undefined, signal);
          return signer;
        },
        undefined,
        signal,
        { mutable: false },
      );
      let verified = artifact;
      if (signer) {
        // The expanded cache and signed replacement coexist until verification.
        checkTransferSpace(scratch.directory, artifact.manifest.bytes, "Repackaging the native archive");
        const paths = profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path);
        const selectedToolchain = toolchain ?? profile.toolchain;
        await writeNativeArchive(
          cache,
          archive,
          identity,
          {
            signer,
            revision: artifact.manifest.revision,
            downloads: nativeArtifactDownloads(root, paths, selectedToolchain ? { toolchain: selectedToolchain } : {}),
          },
          signal,
        );
        await signer.sign("release", archive, archive + ".sig", signal);
        verified = await importFileArtifact(root, row, archive, undefined, toolchain ? { toolchain } : {});
      }
      const delivery = await exportFileArtifact(verified, destination);
      const file = ownedPath(delivery.directory, verified.manifest.file);
      await verifyPublisherFiles(policy, "release", [{ file, signature: file + ".sig" }], signal);
      return delivery;
    } finally {
      scratch.release();
    }
  });
}

export async function importFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  source: string,
  expected: string | undefined,
  options: { toolchain?: string; verifiedOnTarget?: boolean } = {},
) {
  const { toolchain, verifiedOnTarget = false } = options;
  if (!verifiedOnTarget) requireLocalHost(row);
  const from = realpathSync(source);
  const sourceInfo = lstatSync(from);
  const standalone = sourceInfo.isFile();
  const native = "nativeProfile" in row.definition;
  const signaturePath = `${standalone ? from : ownedPath(from, artifactFileName(row))}.sig`;
  const signing =
    native && (hasPublisherSigningPolicy(root) || existsSync(signaturePath)) ? publisherSigningPolicy(root) : undefined;
  if (expected !== undefined || !signing) digest(expected, "transfer SHA-256");
  let manifest: FileArtifactManifest;
  if (standalone) {
    if (!native || verifiedOnTarget)
      throw new InvalidInput("Only native input archives support importing a standalone file");
    const sha256 = nativeArchiveDigest(from);
    if (expected !== undefined && sha256 !== expected)
      throw new StateConflict("Native archive does not match the supplied SHA-256");
    manifest = {
      version: 1,
      recipe: recipeKey(row, toolchain),
      inputs: inputKey(root, row, toolchain),
      revision: null,
      file: artifactFileName(row),
      sha256,
      bytes: sourceInfo.size,
    };
  } else {
    const contents = manifestBytes(from);
    if (expected !== undefined && createHash("sha256").update(contents).digest("hex") !== expected)
      throw new StateConflict("Artifact manifest does not match the supplied SHA-256");
    manifest = decodeManifest(manifestValue(contents), row, toolchain);
  }
  if (preparedInputArchive(row) && inputKey(root, row, toolchain) !== manifest.inputs)
    throw new StateConflict("Prepared artifact does not match the receiving project profile inputs");
  const revision = verifiedOnTarget ? artifactSourceRevision(root) : undefined;
  const proof = manifest.verification;
  if (
    verifiedOnTarget &&
    (row.kind !== "release" ||
      !revision ||
      manifest.revision !== revision ||
      proof?.revision !== revision ||
      proof.verifier !== verifierKey(root, row))
  )
    throw new StateConflict(
      "A verified release transfer requires target verification from this exact clean source revision",
    );
  const retainVerification = async (directory: string, candidate: FileArtifactManifest) => {
    if (signing) {
      const file = validatePayload(directory, candidate);
      return withProcessCancellation(async (signal) => {
        const temporary = nativeArchiveScratch(root, "verify");
        try {
          const signature = join(temporary.directory, "archive.sig");
          const proof = readBoundedFile(signaturePath, 64 * 1024, "artifact signature");
          writeAtomic(signature, proof);
          await verifyPublisherFiles(signing, "release", [{ file, signature }], signal);
          const verified = await verifyPayload(root, row, directory, candidate, toolchain, signing);
          writeAtomic(file + ".sig", proof);
          return verified;
        } finally {
          temporary.release();
        }
      });
    }
    if (!verifiedOnTarget || !proof) return verifyPayload(root, row, directory, candidate, toolchain);
    validatePayload(directory, candidate);
    if (artifactSourceRevision(root) !== revision) throw new StateConflict("Artifact import source changed");
    const verified: FileArtifactManifest = { ...candidate, verification: { ...proof, source: "transfer" } };
    manifestOutput(directory, verified);
    return verified;
  };
  const payload = standalone ? from : ownedPath(from, manifest.file);
  const generation = transferGeneration(manifest);
  const directory = cachePath(root, generation);
  mkdirSync(resolve(directory, ".."), { recursive: true, mode: 0o700 });
  return withCacheWriter(directory, async (publish) => {
    if (existsSync(directory)) {
      if (!standalone) validatePayload(from, manifest);
      const current = readManifest(directory, row, toolchain);
      if (transferGeneration(current) !== generation || !current.verification)
        throw new StateConflict("Existing artifact import is not verified");
      validatePayload(directory, current);
      return {
        generation,
        directory,
        manifest:
          !preparedInputArchive(row) &&
          current.verification.verifier === verifierKey(root, row) &&
          (verifiedOnTarget || current.verification.source !== "transfer") &&
          (row.kind !== "release" || current.verification.revision === (revision ?? artifactSourceRevision(root)))
            ? current
            : await retainVerification(directory, current),
      };
    }
    let verified: FileArtifactManifest | undefined;
    await publish(
      async (stage) => {
        const target = join(stage, manifest.file);
        await transferArtifactPayload(payload, target, manifest, { verifyClone: false });
        verified = await retainVerification(stage, manifest);
      },
      { mode: "create", externalWriters: true },
    );
    if (!verified) throw new Error("Artifact import did not retain verification");
    return { generation, directory, manifest: verified };
  });
}
