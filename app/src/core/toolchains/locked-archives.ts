import { createReadStream } from "node:fs";
import type { InheritedWindowsJob } from "../runtime/windows-process.mjs";
import {
  managedInputRepository,
  managedInputSource,
  readManagedInput,
} from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { type ArtifactSignature, verifySignatureStream } from "./acquisition/artifact-signatures.js";
import { download } from "./tool-downloads.js";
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
    if (managed) {
      const file = managedInputSource(managed, asset.url, asIntegrity(asset.sha256));
      if (asset.signature) {
        const digest = asset.signature.sha256;
        const proof = readManagedInput(
          managed,
          asset.signature.url,
          digest ? asIntegrity(digest) : undefined,
          64 * 1024,
        );
        // Consume the same realized repository even when its root differs from the caller's working directory.
        await verifySignatureStream(() => createReadStream(file, { signal }), asset.signature, signal, proof.bytes);
      }
      return file;
    }
    const started = performance.now();
    const archive = await download(asset, { signal });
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

function asIntegrity(digest: string) {
  return `sha256-${Buffer.from(digest, "hex").toString("base64")}`;
}
