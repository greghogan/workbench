import { readBoundedFile } from "../../runtime/file-reads.js";
import { artifactProof } from "./artifact-proofs.js";

export interface ArtifactAttestation {
  url: string;
  format?: "message-signature";
  signer: string;
  subject: string;
  roots: string;
  release?: { repository: string; tag: string };
}

export async function authenticateAttestation(
  metadata: ArtifactAttestation,
  digest: string,
  signal?: AbortSignal,
  artifactPath?: string,
): Promise<void> {
  const proof = await artifactProof(metadata.url, 2 * 1024 ** 2, "artifact attestation", signal);
  const { verifyAttestation } = await import("./attestation-verification.js");
  const artifact =
    artifactPath === undefined ? undefined : readBoundedFile(artifactPath, 256 * 1024 ** 2, "signed gem archive");
  verifyAttestation(proof.bytes.toString("utf8"), digest, metadata, "sha256", artifact);
  proof.accept();
}
