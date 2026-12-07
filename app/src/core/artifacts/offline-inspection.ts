import { layerCompression } from "./profile-schema.js";
import { hasPublisherSigningPolicy } from "./publisher-signatures.mjs";
import { existsSync } from "node:fs";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { readConfig } from "../projects/project-configuration.js";
import { explainImageInputs, inputManifestDigest } from "./image-input-explanation.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import {
  ImagePreparation,
  imageAcceptanceReceipt,
  RegistryAvailability,
  type OfflineImageState,
} from "./image-contract.js";
import { inspectPreparedImages, registryImageStatus } from "./prepared-images.js";
import {
  offlineProfile,
  offlineInputManifest,
  offlineInputs,
  offlineReceiptPath,
  imageReferenceForInputs,
  offlineCandidateReference,
} from "./offline-inputs.js";

function selectedImageProfiles(root: string, names: string[]) {
  const selected = names.length
    ? names
    : (readConfig(root).development?.profiles ?? [])
        .filter((profile) => profile.offline)
        .map((profile) => profile.name);
  return [...new Set(selected)].map((name) => offlineProfile(root, name));
}

export function explainOfflineImages(root: string, names: string[], architecture: string = process.arch) {
  return selectedImageProfiles(root, names).map((profile) => {
    const path = offlineReceiptPath(root, profile.name, architecture);
    const manifest = offlineInputManifest(root, profile, architecture);
    const inputs = inputManifestDigest(manifest);
    return explainImageInputs(
      path,
      profile.name,
      manifest,
      inputs,
      imageReferenceForInputs(root, profile, inputs, architecture),
    );
  });
}

/** Check registry manifests without downloading layers or changing the accepted local profile. */
export async function inspectOfflineImages(
  root: string,
  names: string[] = [],
  architecture: string = process.arch,
): Promise<OfflineImageState[]> {
  const selections = selectedImageProfiles(root, names).map((profile) => {
    const inputs = offlineInputs(root, profile, architecture);
    return { profile, inputs, reference: imageReferenceForInputs(root, profile, inputs, architecture) };
  });
  const local = inspectPreparedImages(
    root,
    new Set(
      selections.flatMap(({ profile, inputs, reference }) => [
        reference,
        offlineCandidateReference(root, profile.name, inputs, architecture),
      ]),
    ),
  );
  const cancellation = processCancellation();
  try {
    return await mapWork(selections, { capacity: 4, signal: cancellation.signal }, async ({ profile, reference }) => {
      const registry = profile.offline.registry
        ? await registryImageStatus(reference, cancellation.signal)
        : { state: RegistryAvailability.NotConfigured };
      const encoding =
        profile.offline.registry && hasPublisherSigningPolicy(root)
          ? layerCompression(profile.offline.layer_compression)
          : undefined;
      const selected = local.entries.find(
        (entry) => entry.reference === reference && entry.blockedReason !== "changed",
      );
      const accepting = existsSync(imageAcceptanceReceipt(offlineReceiptPath(root, profile.name, architecture)));
      const candidate = local.entries.find(
        (entry) =>
          entry.profile === profile.name &&
          entry.reference.startsWith("workbench-candidate-") &&
          entry.blockedReason !== "changed",
      );
      return {
        profile: profile.name,
        reference,
        local: accepting
          ? ImagePreparation.Assembled
          : selected
            ? selected.verified
              ? ImagePreparation.Prepared
              : ImagePreparation.Assembled
            : candidate
              ? ImagePreparation.Assembled
              : ImagePreparation.Missing,
        registry: registry.state,
        ...(encoding ? { publication: encoding } : {}),
        ...("detail" in registry && registry.detail ? { detail: registry.detail } : {}),
        ...(accepting || local.issues.length
          ? {
              local_issues: [
                ...local.issues,
                ...(accepting ? [`Image update for ${profile.name} needs recovery`] : []),
              ],
            }
          : {}),
        ...(selected?.verificationHost ? { verificationHost: selected.verificationHost } : {}),
        ...(selected?.verificationMethod ? { verificationMethod: selected.verificationMethod } : {}),
      };
    });
  } finally {
    cancellation.close();
  }
}
