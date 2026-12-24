import { sha256Integrity } from "./dependency-identity.mjs";
import { createReadStream, existsSync } from "node:fs";
import type { InheritedWindowsJob } from "../runtime/windows-process.mjs";
import {
  managedInputRepository,
  managedInputSource,
  readManagedInput,
} from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { type ArtifactSignature, verifySignatureStream } from "./acquisition/artifact-signatures.js";
import { artifactProofPath } from "./acquisition/artifact-proofs.js";
import { readBoundedFile, hashFileAsync } from "../runtime/file-reads.js";
import { artifactLimits } from "./acquisition/artifact-streams.js";
import { download, toolDownloadPath } from "./tool-downloads.js";
import { verifyPauseArchives } from "./pause-catalog.js";

interface LockedArchive {
  sha256: string;
  url: string;
  pause?: string;
  signature?: ArtifactSignature;
}

/** The caller supplies lock order, including any bootstrap entries.
 * Managed environments already verified their fixed-output downloads. */
export async function lockedArchives(
  directory: string,
  distribution: string,
  archives: readonly LockedArchive[],
  signal: AbortSignal,
  inheritedWindowsJob?: InheritedWindowsJob,
) {
  signal.throwIfAborted();
  const managed = managedInputRepository(directory);
  if (!managed)
    await verifyPauseArchives(
      distribution,
      archives.flatMap((asset) => (asset.pause ? [[asset.pause, asset] as const] : [])),
      signal,
      inheritedWindowsJob,
    );
  return mapWork(archives, { capacity: 4, signal }, async (asset) => {
    const started = performance.now();
    const archive = await pinnedPackageArchive(asset, managed, process.env, signal, "Locked package " + asset.url);
    diagnostic(
      LogLevel.Debug,
      DiagnosticOperation.ArtifactConnection,
      DiagnosticOutcome.Completed,
      { url: asset.url, elapsedMs: Math.round(performance.now() - started) },
      undefined,
      "Acquired locked archive",
    );
    return archive;
  });
}

/** Resolve a SHA-256 locked input in a single authority. Never fall through from a managed store to the network. */
export async function pinnedPackageArchive(
  asset: LockedArchive,
  repository: ReturnType<typeof managedInputRepository>,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  label: string,
  cache?: string,
  compressed = artifactLimits.compressed,
) {
  signal.throwIfAborted();
  if (repository) {
    const file = managedInputSource(repository, asset.url, sha256Integrity(asset.sha256));
    if (asset.signature) {
      const digest = asset.signature.sha256;
      const proof = readManagedInput(
        repository,
        asset.signature.url,
        digest ? sha256Integrity(digest) : undefined,
        64 * 1024,
      );
      // Consume the same realized repository even when its root differs from the caller's working directory.
      await verifySignatureStream(() => createReadStream(file, { signal }), asset.signature, signal, proof.bytes);
    }
    return file;
  }

  if (
    env.WORKBENCH_MANAGED_COMPILER === "1" ||
    ["nix", "nix-docker", "guix"].includes(env.WORKBENCH_CHECK_ENVIRONMENT ?? "")
  )
    throw new Error(label + ": missing verified managed input");
  if (env.WORKBENCH_OFFLINE !== "1") return download(asset, { signal, compressed });
  const source = toolDownloadPath(asset, cache);
  if (!existsSync(source)) throw new Error(label + ": missing offline archive. Run workbench prepare online.");
  if ((await hashFileAsync(source, signal, compressed)) !== asset.sha256)
    throw new Error(label + ": cached archive failed SHA-256 verification");
  if (asset.signature) {
    const proof = readBoundedFile(
      artifactProofPath(asset.signature.url, cache),
      64 * 1024,
      "offline artifact signature",
    );
    await verifySignatureStream(() => createReadStream(source, { signal }), asset.signature, signal, proof);
  }
  return source;
}
