import { join } from "node:path";
import { executeCI, withCIScratch } from "../execution/ci/support/ci-lifecycle.mjs";
import { preparedImageRecord, storePinForImage } from "./local-images.js";
import { cacheScratchRoot } from "../storage/storage.js";
import { imageDigest as imageId } from "./image-contract.js";
import { profileRequiresBinfmt } from "./image-emulation.js";
import { acceptImageTag } from "./image-publication.js";
import { type PreparedImageReceipt as Receipt } from "./prepared-image-receipt.js";
import {
  offlineProfile,
  offlineInputs,
  offlineReceiptPath,
  preparedOfflineProfile,
  executionEvidence,
  offlineImageReference,
  imageReferenceForInputs,
  offlineCandidateReference,
} from "./offline-inputs.js";
import { assertNativeDockerHost } from "./offline-container.js";
import { verifyQualificationCurrent, qualifyPreparedCandidate } from "./offline-qualification.js";
import { withOfflineProfileLock, workingBuilderCaches, maintainPreparedImages } from "./offline-profile-lock.js";

export async function verifyOfflineProfile(
  root: string,
  name: string,
  image?: string,
  architecture: string = process.arch,
  transfer?: { inputs: string; load: () => Promise<string> },
): Promise<void> {
  await withOfflineProfileLock(root, name, architecture, async () => {
    let imageToVerify = image;
    if (transfer) {
      if (!image || offlineInputs(root, offlineProfile(root, name), architecture) !== transfer.inputs)
        throw new Error("Prepared image inputs differ from the current profile; transfer a matching image");
      if (architecture !== process.arch && profileRequiresBinfmt(architecture))
        throw new Error("Foreign image verification requires enabled binfmt_misc with a persistent F-flag emulator");
      await assertNativeDockerHost();
      imageToVerify = await transfer.load();
    }
    const profile = offlineProfile(root, name);
    const inputs = offlineInputs(root, profile, architecture);
    const candidate = offlineCandidateReference(root, name, inputs, architecture);
    const assembled = preparedImageRecord(root, candidate);
    if (!imageToVerify && assembled?.image) {
      const images = await executeCI(
        "docker",
        ["image", "ls", "--no-trunc", "--quiet", "--filter", `reference=${candidate}`],
        { capture: true },
      );
      if (images.trim() === assembled.image) imageToVerify = assembled.image;
    }
    if (!imageToVerify) {
      const reference = imageReferenceForInputs(root, profile, inputs, architecture);
      try {
        const [id, label] = (
          await executeCI(
            "docker",
            ["image", "inspect", "--format", '{{.Id}} {{index .Config.Labels "org.workbench.inputs"}}', reference],
            { capture: true },
          )
        )
          .trim()
          .split(" ");
        if (!id || !imageId.test(id) || label !== inputs)
          throw new Error("Local image identity does not match this profile's inputs");
        imageToVerify = id;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("No such image")) throw error;
      }
    }
    const receipt = await verifyAcceptedProfile(root, name, imageToVerify, false, architecture, transfer?.inputs);
    if (imageToVerify && assembled?.image === receipt.image) {
      const images = await executeCI(
        "docker",
        ["image", "ls", "--no-trunc", "--quiet", "--filter", `reference=${candidate}`],
        { capture: true },
      );
      if (images.trim() === receipt.image) await executeCI("docker", ["image", "rm", candidate]);
    }
  });
  await maintainPreparedImages(root);
}

export async function verifyAcceptedProfile(
  root: string,
  name: string,
  image?: string,
  retry = false,
  architecture: string = process.arch,
  expectedInputs?: string,
  retain = true,
): Promise<Receipt> {
  const profile = offlineProfile(root, name);
  if (architecture !== process.arch && profileRequiresBinfmt(architecture))
    throw new Error("Foreign image verification requires enabled binfmt_misc with a persistent F-flag emulator");
  if (image && !imageId.test(image)) throw new Error("Verification requires an immutable sha256 image ID");
  let receipt: Receipt =
    image && !retry
      ? {
          version: 1,
          profile: name,
          inputs: offlineInputs(root, profile, architecture),
          image,
          platform: `linux-${architecture}`,
          verified: "",
        }
      : preparedOfflineProfile(root, profile, architecture);
  if (expectedInputs !== undefined && receipt.inputs !== expectedInputs)
    throw new Error("Prepared image inputs changed during transfer; preserving the previous receipt");
  if (image && !retry) {
    try {
      const previous = preparedOfflineProfile(root, profile, architecture);
      if (previous.image === image) receipt = previous;
    } catch {
      // Explicit qualification can accept a new image; failure still preserves the old receipt.
    }
  }
  return withCIScratch(cacheScratchRoot(), "workbench-offline-verify", async (temporary) => {
    const source = join(temporary, "source");
    const age = Date.now() - Date.parse(receipt.verified);
    const { reuse, qualification, verification, inputManifest } = await qualifyPreparedCandidate(
      root,
      profile,
      source,
      architecture,
      { image: image ?? receipt.image, inputs: receipt.inputs },
      {
        retain,
        previous: retry && image === receipt.image && age >= 0 && age <= 30 * 60 * 1000 ? receipt : undefined,
        ...(expectedInputs === undefined ? {} : { stderr: true as const }),
      },
    );
    if (
      (!image || retry) &&
      preparedOfflineProfile(root, offlineProfile(root, name), architecture).image !== receipt.image
    )
      throw new Error("Accepted image changed during verification");
    if (reuse) {
      console.log(`Reused recent matching offline verification for ${name}.`);
      return receipt;
    }
    if (!retain) return receipt;
    const reference = offlineImageReference(root, name, architecture);
    const pin =
      storePinForImage(root, name, reference, receipt.image, receipt.inputs) ??
      storePinForImage(
        root,
        name,
        offlineCandidateReference(root, name, receipt.inputs, architecture),
        receipt.image,
        receipt.inputs,
      );
    verifyQualificationCurrent(root, name, architecture, receipt.inputs, qualification, "verification");
    const updated: Receipt = {
      ...receipt,
      inputManifest,
      verified: new Date().toISOString(),
      qualification,
      ...executionEvidence(architecture),
      builderCaches: receipt.builderCaches ?? workingBuilderCaches(root),
      ...(pin ? { storePin: pin } : {}),
      ...(verification ? { verification } : {}),
    };
    if (!verification) delete updated.verification;
    await acceptImageTag(root, name, reference, updated, offlineReceiptPath(root, name, architecture));
    return updated;
  });
}
