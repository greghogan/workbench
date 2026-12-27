import { createPublicKey, createHash, verify } from "node:crypto";

// Zig publishes prehashed Minisign signatures. Pin the publisher separately
// from each release. The signature covers the BLAKE2b digest of the archive.
const publisher = Buffer.from("RWSGOq2NVecA2UPNdBUZykf1CCb147pkmdtYxgb3Ti+JO/wCYvhbAb/U", "base64");
export const zigPublisherDigest = createHash("sha256").update(publisher).digest("hex");
const publicKey = createPublicKey({
  format: "der",
  type: "spki",
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publisher.subarray(10)]),
});

export function createZigVerifier(encoded: string) {
  const proof = Buffer.from(encoded, "base64");
  if (
    proof.length !== 74 ||
    proof.toString("base64") !== encoded ||
    proof.toString("latin1", 0, 2) !== "ED" ||
    !proof.subarray(2, 10).equals(publisher.subarray(2, 10))
  )
    throw new Error("Invalid Zig release signature or publisher");
  const digest = createHash("blake2b512");
  return {
    update(bytes: Buffer) {
      digest.update(bytes);
    },
    verify() {
      if (!verify(null, digest.digest(), publicKey, proof.subarray(10)))
        throw new Error("Zig release signature verification failed");
    },
  };
}
