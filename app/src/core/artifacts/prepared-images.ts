import { processCancellation } from "../runtime/owned-child.mjs";
import { workQueue } from "../execution/checks/work-admission.mjs";
import { executeCI, withCIProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { withPreparationActivity } from "./preparation-store.js";
import { withCacheLocksSync } from "../storage/cache-lock.js";
import { pruneItem, type CachePruneObserver } from "../storage/cache-prune-progress.js";
import { inspectPreparedImages, setImageClaim } from "./local-images.js";
import { revalidateRegistryImage, deleteRegistryImage } from "./registry-images.js";
import {
  imageProfileLock,
  imageProfileMaintenanceLock,
  imageTagLock,
  parsePreparedTag,
  type PreparedImageReport,
} from "./image-contract.js";
export {
  recordPreparedImage,
  inspectPreparedImages,
  inspectPreparedImagesAsync,
  preparedImageSource,
} from "./local-images.js";
export { registryImageStatus, inspectRegistryImages } from "./registry-images.js";
export type { PreparedImageEntry, PreparedImageReport } from "./image-contract.js";

/** Revalidate every selected item under profile locks before deleting any item. */
export async function prunePreparedImages(
  report: PreparedImageReport,
  progress?: CachePruneObserver,
  validate?: () => void,
): Promise<void> {
  if (report.issues.length && (report.location === "local" || !report.entries.length))
    throw new Error(`Cannot revalidate prepared images: ${report.issues.join("; ")}`);
  if (!report.entries.length) return;
  const blocked = report.entries.find((entry) => entry.blockedBy);
  if (blocked?.blockedBy)
    throw new Error(`Selected prepared image is not removable: ${blocked.reference} (${blocked.blockedBy})`);
  const operations = report.entries.flatMap((entry) =>
    report.location === "registry" && "tags" in entry
      ? entry.tags.flatMap((tag) => {
          const parsed = parsePreparedTag(tag);
          return parsed
            ? entry.profiles.map((name) => imageProfileLock(entry.checkout, name, parsed.architecture))
            : [];
        })
      : [entry.lock],
  );
  const maintenance = report.entries.flatMap((entry) =>
    (report.location === "registry" && "profiles" in entry ? entry.profiles : [entry.profile]).map((name) =>
      imageProfileMaintenanceLock(entry.checkout, name),
    ),
  );
  // Every path acquires architecture operation locks before profile-wide maintenance locks.
  const tags =
    report.location === "local"
      ? [...new Set(report.entries.map((entry) => imageTagLock(entry.reference)))].sort()
      : [];
  const locks = [...new Set(operations)].sort().concat([...new Set(maintenance)].sort(), tags);
  const remove = async () => {
    if (report.location === "local") {
      // A new inventory under the locks preserves the complete-set revalidation guarantee.
      const current = inspectPreparedImages(undefined, new Set(report.entries.map((entry) => entry.reference)));
      if (current.issues.length) throw new Error(`Cannot inspect prepared images: ${current.issues.join("; ")}`);
      const selected = new Set(report.entries.map((entry) => entry.key));
      const other = current.entries.find((entry) => !selected.has(entry.key));
      if (other)
        throw new Error(
          `Image ${other.reference} is also owned by ${other.checkout}; select all owning checkouts to remove the tag`,
        );
      const byKey = new Map(current.entries.map((entry) => [entry.key, entry]));
      for (const entry of report.entries) {
        const actual = byKey.get(entry.key);
        if (
          actual?.identity !== entry.identity ||
          actual.image !== entry.image ||
          actual.reference !== entry.reference ||
          JSON.stringify(actual.otherTags) !== JSON.stringify(entry.otherTags) ||
          (actual.blockedReason && actual.blockedReason !== "locked")
        )
          throw new Error(`Prepared image ${entry.reference} changed or became active; inspect again`);
      }
      validate?.();
      const byTag = new Map<string, string[]>();
      for (const entry of report.entries) {
        const claims = byTag.get(entry.reference) ?? [];
        claims.push(entry.catalog);
        byTag.set(entry.reference, claims);
      }
      for (const [reference, claims] of byTag)
        await pruneItem(
          `Images / ${reference}`,
          async () => {
            for (const path of claims) setImageClaim(path, "releasing");
            await executeCI("docker", ["image", "rm", reference], { capture: true });
            for (const path of claims) setImageClaim(path, "released");
          },
          progress,
        );
    } else {
      const owner = processCancellation();
      try {
        await workQueue(report.entries, { capacity: 4, signal: owner.signal }, (entry) =>
          revalidateRegistryImage(entry, owner.signal),
        );
        owner.signal.throwIfAborted();
        validate?.();
        for (const entry of report.entries)
          await pruneItem(
            `Registry images / ${entry.profile} / ${entry.reference}`,
            async () => {
              owner.signal.throwIfAborted();
              await deleteRegistryImage(entry, owner.signal);
            },
            progress,
          );
      } finally {
        owner.close();
      }
    }
  };
  const first = locks[0];
  if (report.location === "local" && first) {
    await withPreparationActivity(
      first,
      `${first}.activity`,
      (owner) => withCIProcessOwner(owner, () => withCacheLocksSync(locks.slice(1), remove)),
      undefined,
      0,
    );
  } else {
    await withCacheLocksSync(locks, remove);
  }
}
