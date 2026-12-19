import type { InheritedWindowsJob } from "../runtime/windows-process.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { download } from "./tool-downloads.js";
import { verifyPauseArchives } from "./pause-catalog.js";

interface LockedArchive {
  sha256: string;
  url: string;
  pause?: string;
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
  if (managed)
    return archives.map((asset) => {
      signal.throwIfAborted();
      return managedInputSource(managed, asset.url, `sha256-${Buffer.from(asset.sha256, "hex").toString("base64")}`);
    });
  await verifyPauseArchives(
    distribution,
    archives.flatMap((asset) => (asset.pause ? [[asset.pause, asset] as const] : [])),
    signal,
    inheritedWindowsJob,
  );
  return mapWork(archives, { capacity: 4, signal }, async (asset) => {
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
