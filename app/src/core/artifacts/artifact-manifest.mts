import { InvalidInput } from "../runtime/input-errors.ts";
import { record, string } from "../runtime/values.mjs";

export interface FileArtifactManifest {
  version: 1;
  recipe: string;
  inputs: string;
  revision: string | null;
  releaseTag?: string;
  file: string;
  sha256: string;
  bytes: number;
  verification?: {
    platform: string;
    sha256: string;
    verifier: string;
    time: string;
    revision: string | null;
    source?: "transfer";
  };
}

export function artifactDigest(input: unknown, field: string) {
  const value = string(input, `Missing artifact ${field}`);
  if (!/^[a-f0-9]{64}$/.test(value)) throw new InvalidInput(`Invalid artifact ${field}`);
  return value;
}

function decodedRevision(value: unknown): string | null {
  if (value === null || (typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))) return value;
  throw new InvalidInput("Invalid artifact source revision");
}

export function artifactManifestValue(contents: Buffer) {
  return record(JSON.parse(contents.toString("utf8")), "Invalid artifact manifest");
}

export function decodeArtifactManifest(
  value: Record<string, unknown>,
  expected: { recipe: string; file: string; platform: string; releaseTag?: string },
): FileArtifactManifest {
  if (
    value.version !== 1 ||
    value.recipe !== expected.recipe ||
    value.file !== expected.file ||
    value.releaseTag !== expected.releaseTag
  )
    throw new InvalidInput("Artifact manifest does not match the selected recipe, target, kind, and format");
  const bytes = value.bytes;
  if (typeof bytes !== "number" || !Number.isSafeInteger(bytes) || bytes < 1)
    throw new InvalidInput("Invalid artifact size");
  const revision = decodedRevision(value.revision);
  const sha256 = artifactDigest(value.sha256, "digest");
  const proof =
    value.verification === undefined ? undefined : record(value.verification, "Invalid artifact verification");
  const time = proof ? string(proof.time, "Missing verification time") : undefined;
  if (
    proof &&
    (proof.platform !== expected.platform ||
      proof.sha256 !== sha256 ||
      (proof.source !== undefined && proof.source !== "transfer") ||
      !Number.isFinite(Date.parse(time ?? "")))
  )
    throw new InvalidInput("Invalid artifact verification");
  return {
    version: 1,
    recipe: value.recipe,
    inputs: artifactDigest(value.inputs, "input digest"),
    revision,
    ...(expected.releaseTag ? { releaseTag: expected.releaseTag } : {}),
    file: value.file,
    sha256,
    bytes,
    ...(time && proof
      ? {
          verification: {
            platform: expected.platform,
            sha256,
            time,
            verifier: artifactDigest(proof.verifier, "verifier"),
            revision: decodedRevision(proof.revision ?? null),
            ...(proof.source === "transfer" ? { source: "transfer" } : {}),
          },
        }
      : {}),
  };
}
