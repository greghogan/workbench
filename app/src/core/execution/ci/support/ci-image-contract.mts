import { record, string } from "../../../runtime/values.mjs";
import { verifiedRegistryReference } from "./ci-image-transfer.mjs";
interface CIImageIdentity {
  version: 1;
  profile: string;
  platform: "linux-x64" | "linux-arm64";
  inputs: string;
  reference: string;
}
export type PublishedCIImage = CIImageIdentity & { published: string };
export type PreparedCIImage = CIImageIdentity & { image: string; published?: string };
export type AcquiredCIImage = PreparedCIImage & PublishedCIImage;

export type CIImageFailure = Pick<CIImageIdentity, "profile" | "platform"> & {
  failure: string;
};
export type HostedCIImage = PublishedCIImage | CIImageFailure;

export function readCIImageFailure(value: unknown): CIImageFailure | undefined {
  const entry = record(value, "Invalid CI image resolution");
  if (!Object.hasOwn(entry, "failure")) return;
  if (
    (entry.platform !== "linux-x64" && entry.platform !== "linux-arm64") ||
    typeof entry.profile !== "string" ||
    !entry.profile ||
    typeof entry.failure !== "string" ||
    !entry.failure ||
    Buffer.byteLength(entry.failure) > 8192 ||
    Object.keys(entry).some((key) => !["platform", "profile", "failure"].includes(key))
  )
    throw new Error("Invalid CI image resolution failure");
  return { platform: entry.platform, profile: entry.profile, failure: entry.failure };
}

export function readHostedCIImage(value: unknown): HostedCIImage {
  return readCIImageFailure(value) ?? readPublishedCIImage(value);
}

/** Hosted handoffs carry a registry digest. Local execution evidence can also carry a Docker ID. */
export function readCIImageSelection(value: unknown): PreparedCIImage | PublishedCIImage {
  const entry = record(value, "Invalid acquired CI image");
  if (
    entry.version !== 1 ||
    (entry.platform !== "linux-x64" && entry.platform !== "linux-arm64") ||
    Object.keys(entry).some(
      (key) => !["version", "profile", "platform", "inputs", "reference", "image", "published"].includes(key),
    )
  )
    throw new Error("Invalid acquired CI image version, platform, or fields");
  const identity: CIImageIdentity = {
    version: 1,
    platform: entry.platform,
    profile: string(entry.profile, "Missing image profile"),
    inputs: string(entry.inputs, "Missing image inputs"),
    reference: string(entry.reference, "Missing image reference"),
  };
  if (!identity.profile || !identity.reference || !/^[a-f0-9]{64}$/.test(identity.inputs))
    throw new Error("Invalid acquired CI image identity");
  const published =
    entry.published === undefined
      ? undefined
      : verifiedRegistryReference(identity.reference, string(entry.published, "Invalid registry identity"));
  if (entry.image === undefined && published !== undefined) return { ...identity, published };
  const image = string(entry.image, "Missing image ID");
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error("Invalid acquired CI image identity");
  return { ...identity, image, ...(published === undefined ? {} : { published }) };
}

export function readPublishedCIImage(value: unknown): PublishedCIImage {
  const { version, profile, platform, inputs, reference, published } = readCIImageSelection(value);
  if (published === undefined) throw new Error("Registry acquisition requires an immutable published identity");
  return { version, profile, platform, inputs, reference, published };
}

export function readAcquiredCIImage(value: unknown): AcquiredCIImage {
  const image = readCIImageSelection(value);
  if (image.published === undefined) throw new Error("Registry acquisition requires an immutable published identity");
  if (!("image" in image)) throw new Error("Missing local CI image ID");
  return { ...image, published: image.published };
}
