import { UserFacingError } from "../diagnostics/diagnostic-errors.mjs";
import { writeDiagnosticText } from "../diagnostics/diagnostics.mjs";
import { CILifecycle, executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { otherImageClaims } from "./local-images.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { acquireRegistryImage } from "../toolchains/acquisition/image-acquisition.mts";
import { verifyPublishedImage } from "./oci-signatures.js";
import { hasPublisherSigningPolicy } from "./publisher-signatures.mts";
import { imageReference } from "./container-references.js";
import { imageTagLock } from "./image-contract.js";
import { acceptImageTag, publishVerifiedImage } from "./image-publication.js";
import { registryImageDigest } from "./registry-images.js";
import type { DevelopmentProfile } from "./profile-schema.js";
import { offlineProfile, offlineReceiptPath, preparedOfflineProfile, offlineImageReference } from "./offline-inputs.js";
import { assertNativeDockerHost } from "./offline-container.js";
import { maintainPreparedImages, withOfflineProfileLock } from "./offline-profile-lock.js";
import { verifyAcceptedProfile } from "./offline-verify.js";

/** Hold the checked-out tag only while acquiring an independent reference for verification. */
export async function stagePreparedTag(
  root: string,
  profile: DevelopmentProfile,
  reference: string,
  destination: string,
  architecture: string,
  inputs: string,
  pullOnly: boolean,
  lifecycle: CILifecycle,
): Promise<boolean> {
  return withCacheLock(imageTagLock(reference), async () => {
    let sourceTag = reference;
    let available = false;
    if (!pullOnly) {
      try {
        await executeCI("docker", ["image", "inspect", reference], { capture: true });
        available = true;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("No such image")) throw error;
      }
    }
    if (!available && profile.offline?.registry) {
      try {
        // Pull by digest when another checkout owns the tag. A forced pull must not replace its local image.
        const signed = hasPublisherSigningPolicy(root);
        if (signed || otherImageClaims(root, reference).length) {
          const digest = await registryImageDigest(reference, lifecycle.signal);
          if (!digest) throw new Error(`No published image for ${reference}`);
          if (signed)
            await verifyPublishedImage(
              root,
              digest,
              {
                profile: profile.name,
                kind: profile.offline.kind ?? "development",
                target: `linux-${architecture}`,
                inputs,
              },
              lifecycle.signal,
            );
          sourceTag = digest;
        }
        await acquireRegistryImage(sourceTag, {
          platform: `linux/${architecture === "x64" ? "amd64" : "arm64"}`,
          profile: profile.name,
        });
        available = true;
      } catch (error) {
        await lifecycle.checkpoint();
        if (pullOnly)
          throw new UserFacingError(
            `Required prepared image ${reference} could not be pulled. ${error instanceof Error ? error.message : "Registry acquisition failed"}`,
            { cause: error },
          );
        writeDiagnosticText(
          `Could not retrieve prepared image ${reference}; building ${profile.name} locally.\n${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (!available) return false;
    await executeCI("docker", ["tag", sourceTag, destination]);
    return true;
  });
}

export async function publishOfflineProfile(
  root: string,
  name: string,
  target: string,
  architecture: string = process.arch,
) {
  if (!imageReference(target)) throw new Error("Publication requires an explicit registry/repository:tag");
  const path = offlineReceiptPath(root, name, architecture);
  const result = await withOfflineProfileLock(root, name, architecture, async () => {
    await assertNativeDockerHost();
    const prepared = preparedOfflineProfile(root, offlineProfile(root, name), architecture);
    const receipt = await verifyAcceptedProfile(root, name, prepared.image, true, architecture);
    const published = await publishVerifiedImage(target, receipt.image, architecture);
    try {
      if (preparedOfflineProfile(root, offlineProfile(root, name), architecture).inputs !== receipt.inputs)
        throw new Error("Profile changed during publication");
      await acceptImageTag(
        root,
        name,
        offlineImageReference(root, name, architecture),
        { ...receipt, published },
        path,
      );
    } catch (error) {
      throw new Error(`Published and verified ${published}. Could not update the local publication receipt.`, {
        cause: error,
      });
    }
    console.log(`Published and verified ${published}`);
    return published;
  });
  await maintainPreparedImages(root);
  return result;
}

/** Qualify delivery bytes without switching the image used by this or another checkout. */
export async function qualifyOfflineProfileImage(
  root: string,
  name: string,
  architecture: string,
  image: string,
  inputs: string,
) {
  await withOfflineProfileLock(root, name, architecture, () =>
    verifyAcceptedProfile(root, name, image, false, architecture, inputs, false),
  );
}
