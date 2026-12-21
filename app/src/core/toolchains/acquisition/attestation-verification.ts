import { bundleFromJSON } from "@sigstore/bundle";
import { createHash } from "node:crypto";
import { HashAlgorithm, TrustedRoot } from "@sigstore/protobuf-specs";
import { Verifier, toSignedEntity, toTrustMaterial } from "@sigstore/verify";
import { attestationSizeLimit, type ArtifactAttestation } from "./artifact-attestations.js";

/** Authenticate a signed digest statement; streaming acquisition must still match that digest. */
export function verifyAttestation(
  text: string,
  digest: string,
  metadata: Pick<ArtifactAttestation, "signer" | "subject" | "roots" | "release" | "format" | "predicate">,
  algorithm: "sha256" | "sha512" = "sha256",
  artifact?: Buffer,
): void {
  if (text.length > attestationSizeLimit(metadata)) throw new Error("artifact attestation exceeds its size limit");
  let records: unknown[];
  try {
    const document = JSON.parse(text) as { attestations?: { bundle: unknown }[] };
    records = Array.isArray(document)
      ? (document as unknown[])
      : Array.isArray(document.attestations)
        ? document.attestations.map((entry) => entry.bundle)
        : [document];
  } catch {
    records = text
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as unknown);
  }
  const roots = metadata.roots
    .trim()
    .split("\n")
    .map((line) => TrustedRoot.fromJSON(JSON.parse(line)));
  const identity = `^${metadata.signer.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
  let lastError: unknown;
  for (const record of records) {
    const bundle = bundleFromJSON(record);
    const message = metadata.format === "message-signature";
    if (bundle.content.$case !== (message ? "messageSignature" : "dsseEnvelope")) continue;
    for (const root of roots) {
      try {
        if (!root.tlogs.length && !root.timestampAuthorities.length)
          throw new Error("attestation trust root has no trusted timestamp authority");
        const verifier = new Verifier(toTrustMaterial(root), {
          ctlogThreshold: root.ctlogs.length ? 1 : 0,
          tlogThreshold: root.tlogs.length ? 1 : 0,
          timestampThreshold: root.tlogs.length ? 0 : 1,
        });
        if (bundle.content.$case === "messageSignature") {
          const claim = bundle.content.messageSignature.messageDigest;
          if (
            metadata.release ||
            metadata.predicate ||
            algorithm !== "sha256" ||
            !artifact ||
            claim.algorithm !== HashAlgorithm.SHA2_256 ||
            claim.digest.toString("hex") !== digest ||
            createHash("sha256").update(artifact).digest("hex") !== digest
          )
            throw new Error("Sigstore signature does not match the locked artifact digest");
          verifier.verify(toSignedEntity(bundle, artifact), {
            subjectAlternativeName: identity,
            extensions: { issuer: "https://token.actions.githubusercontent.com" },
          });
          return;
        }
        verifier.verify(toSignedEntity(bundle), {
          subjectAlternativeName: identity,
          ...(metadata.release ? {} : { extensions: { issuer: "https://token.actions.githubusercontent.com" } }),
        });
        const statement = JSON.parse(Buffer.from(bundle.content.dsseEnvelope.payload).toString("utf8")) as {
          _type: string;
          predicateType: string;
          subject: { name: string; digest: Partial<Record<"sha256" | "sha512", string>> }[];
          predicate?: { repository?: string; tag?: string };
        };
        if (
          statement._type !== "https://in-toto.io/Statement/v1" ||
          statement.predicateType !==
            (metadata.release
              ? "https://in-toto.io/attestation/release/v0.2"
              : (metadata.predicate ?? "https://slsa.dev/provenance/v1"))
        )
          throw new Error("artifact attestation has an unexpected statement type");
        if (
          metadata.release &&
          (metadata.signer !== "https://dotcom.releases.github.com" ||
            statement.predicate?.repository !== metadata.release.repository ||
            statement.predicate.tag !== metadata.release.tag)
        )
          throw new Error("release attestation does not bind the expected repository and tag");
        if (
          !statement.subject.some(
            (subject) => subject.name === metadata.subject && subject.digest[algorithm] === digest,
          )
        )
          throw new Error("artifact attestation does not bind the expected filename and digest");
        return;
      } catch (error) {
        lastError = error;
      }
    }
  }
  throw new Error("upstream artifact attestation verification failed", { cause: lastError });
}
