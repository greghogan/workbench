import type { ManagedStorePin } from "../execution/environments/managed/managed-contract.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ImageExecution, imageDigest } from "./image-contract.js";
import type { retainedInputManifest } from "./image-input-explanation.js";
import type { VerificationProof } from "./offline-verification.js";

export interface PreparedImageReceipt {
  version: number;
  profile: string;
  inputs: string;
  inputManifest?: ReturnType<typeof retainedInputManifest>;
  image: string;
  platform: string;
  verified: string;
  verificationHost?: string;
  verificationMethod?: ImageExecution;
  published?: string;
  verification?: VerificationProof;
  qualification?: string;
  builderCaches?: string[] | undefined;
  storePin?: ManagedStorePin;
}

/** Check the receipt shared by qualification, reuse, and retention before applying caller-specific criteria. */
export function readPreparedImageReceipt(path: string, profile: string, platform: string): PreparedImageReceipt {
  const receipt = JSON.parse(
    readBoundedFile(path, 8 * 1024 * 1024, "prepared image receipt").toString(),
  ) as PreparedImageReceipt | null;
  if (
    receipt?.version !== 1 ||
    receipt.profile !== profile ||
    typeof receipt.inputs !== "string" ||
    !/^[a-f0-9]{64}$/.test(receipt.inputs) ||
    typeof receipt.image !== "string" ||
    !imageDigest.test(receipt.image) ||
    !["linux-x64", "linux-arm64"].includes(receipt.platform) ||
    receipt.platform !== platform ||
    typeof receipt.verified !== "string" ||
    !Number.isFinite(Date.parse(receipt.verified)) ||
    (receipt.verificationMethod !== undefined && !Object.values(ImageExecution).includes(receipt.verificationMethod))
  )
    throw new Error(`${path}: prepared image receipt does not match ${profile} for ${platform}`);
  return receipt;
}
