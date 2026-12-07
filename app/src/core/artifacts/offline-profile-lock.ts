import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { CILifecycle, withCIProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { readConfig } from "../projects/project-configuration.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { currentBuildkitCacheKeys } from "./buildkit.js";
import { imageProfileLock, imageProfileMaintenanceLock } from "./image-contract.js";
import { autoPrunePreparedImages } from "./image-retention.js";
import { withPreparationActivity } from "./preparation-store.js";
import { recoverAbandonedPreparation } from "./development-locks.js";
import { offlineProfile, offlineInputs } from "./offline-inputs.js";

export function withOfflineProfileLock<T>(
  root: string,
  name: string,
  architecture: string,
  action: () => Promise<T>,
  checkout = root,
): Promise<T> {
  offlineProfile(root, name);
  const path = imageProfileLock(checkout, name, architecture),
    activity = `${path}.activity`;
  const cancellation = new CILifecycle();
  return withPreparationActivity(
    path,
    activity,
    async (owner) => {
      // Maintenance takes architecture operation locks first; it never races active preparation or publication.
      await withCacheLock(
        imageProfileMaintenanceLock(checkout, name),
        () => Promise.resolve(),
        undefined,
        cancellation.signal,
        { waitForLiveOwner: true },
      );
      return withCIProcessOwner(owner, action);
    },
    {
      dockerPreparation: true,
      signal: cancellation.signal,
      ...(checkout === root
        ? {
            onAbandoned: (digest) => {
              recoverAbandonedPreparation(root, name, architecture, digest);
            },
          }
        : {}),
    },
  ).finally(() => {
    cancellation.close();
  });
}

export function workingBuilderCaches(root: string): string[] | undefined {
  try {
    return currentBuildkitCacheKeys(root);
  } catch (error) {
    try {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.Command,
        DiagnosticOutcome.Unavailable,
        { command: "record builder cache requirements" },
        error,
      );
    } catch {
      /* Optional retention evidence preserves caches on failure. */
    }
    return undefined;
  }
}

export function maintainPreparedImages(root: string, checkout = root): Promise<void> {
  return autoPrunePreparedImages(
    checkout,
    (architecture = process.arch) =>
      new Map(
        (readConfig(root).development?.profiles ?? [])
          .filter((profile) => profile.offline)
          .map((profile) => [profile.name, offlineInputs(root, profile, architecture)]),
      ),
  );
}
