import { withTransferProgress } from "./artifact-transfer-progress.js";
import { executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { combineFailures, describeError } from "../diagnostics/diagnostic-errors.mjs";
import { writeDiagnosticText } from "../diagnostics/diagnostics.mjs";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { renameSync } from "node:fs";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { withCacheLock } from "../storage/cache-lock.js";
import { acquireRegistryImage } from "../toolchains/acquisition/image-acquisition.mts";
import { imageAcceptanceReceipt, imageTagLock, parsePreparedTag } from "./image-contract.js";
import { otherImageClaims, recordPreparedImage } from "./local-images.js";
import { registryImageDigest } from "./registry-images.js";

export async function acceptImageTag(
  root: string,
  name: string,
  reference: string,
  receipt: Parameters<typeof recordPreparedImage>[3],
  path: string,
): Promise<void> {
  await withCacheLock(imageTagLock(reference), async () => {
    const conflict = otherImageClaims(root, reference).find((claim) => claim.image !== receipt.image);
    if (conflict)
      throw new Error(
        `Preserving ${reference} used by ${conflict.checkout} (${conflict.profile}) at ${conflict.image}`,
      );
    const pending = imageAcceptanceReceipt(path);
    writeAtomic(pending, JSON.stringify(receipt, null, 2) + "\n", 0o600);
    await executeCI("docker", ["tag", receipt.image, reference]);
    recordPreparedImage(root, name, reference, receipt);
    renameSync(pending, path);
  });
}

async function pushLocalImage(
  target: string,
  image: string,
): Promise<{
  pushFailure?: unknown;
  cleanupFailure?: unknown;
}> {
  let tagged = false;
  try {
    const existing = (
      await executeCI("docker", ["image", "inspect", "--format", "{{.Id}}", target], { capture: true })
    ).trim();
    if (existing !== image) throw new Error(`Preserving existing local tag ${target} pointing at another image`);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("No such image")) throw error;
    await executeCI("docker", ["tag", image, target]);
    tagged = true;
  }
  const result: { pushFailure?: unknown; cleanupFailure?: unknown } = {};
  try {
    await withTransferProgress("push image", undefined, () => executeCI("docker", ["push", target]));
  } catch (error) {
    result.pushFailure = error;
  }
  if (tagged) {
    try {
      await executeCI("docker", ["image", "rm", target]);
    } catch (error) {
      result.cleanupFailure = error;
    }
  }
  return result;
}

/** Publish a verified image ID and return the authenticated registry digest. */
export async function publishVerifiedImage(target: string, image: string, architecture: string): Promise<string> {
  return withProcessCancellation(async (signal) => {
    let published: string | undefined;
    try {
      const matches = async (digest: string) => {
        await acquireRegistryImage(digest, {
          ...(architecture === process.arch ? {} : { platform: `linux/${architecture === "x64" ? "amd64" : "arm64"}` }),
          signal,
        });
        return (
          (await executeCI("docker", ["image", "inspect", "--format", "{{.Id}}", digest], { capture: true })).trim() ===
          image
        );
      };
      return await withCacheLock(imageTagLock(target), async () => {
        const immutable = parsePreparedTag(target.slice(target.lastIndexOf(":") + 1));
        const existing = await registryImageDigest(target, signal);
        if (existing && (immutable || (await matches(existing)))) {
          published = existing;
          writeDiagnosticText(`Registry tag ${target} resolves to ${published}.`);
          if (immutable && !(await matches(published)))
            throw new Error(`Registry tag ${target} points to a different image than the verified local image`);
        } else {
          if (existing && (await registryImageDigest(target, signal)) !== existing)
            throw new Error(`Registry tag ${target} changed before publication. Inspect the tag and retry.`);
          const { pushFailure, cleanupFailure } = await pushLocalImage(target, image);
          if (cleanupFailure !== undefined)
            writeDiagnosticText(`Could not remove the temporary local tag ${target}: ${describeError(cleanupFailure)}`);
          try {
            published = await registryImageDigest(target, signal);
            if (!published) throw new Error(`Published tag ${target} is missing from the registry`);
            writeDiagnosticText(`Registry tag ${target} resolves to ${published}.`);
            if (!(await matches(published)))
              throw new Error(`Registry tag ${target} points to a different image than the verified local image`);
          } catch (error) {
            if (pushFailure !== undefined)
              throw combineFailures(
                pushFailure,
                error,
                `Could not confirm registry publication of ${target}: ${describeError(pushFailure)}`,
              );
            throw error;
          }
        }
        if ((await registryImageDigest(target, signal)) !== published)
          throw new Error(`Registry tag ${target} changed during verification`);
        return published;
      });
    } catch (error) {
      if (published)
        throw new Error(
          `Registry verification did not complete for ${published}. Local publication receipt update pending: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      throw error;
    }
  });
}
