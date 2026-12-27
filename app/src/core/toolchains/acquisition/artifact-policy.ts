import { createHash } from "node:crypto";
import { zigPublisherDigest } from "./zig-signature.js";
import { artifactLimits } from "./artifact-streams.js";
import type { ToolAsset } from "../tool-downloads.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export interface ArchiveFilter {
  revision: number;
  include: string[];
  required: string[];
}

export const filterIdentity = (filter: ArchiveFilter): string => digest(JSON.stringify(filter));

/** Installation and offline provenance must apply the same reviewed per-asset bounds. */
export function toolArchiveLimits(asset: ToolAsset) {
  const { entries = artifactLimits.entries, retained = artifactLimits.retained } = asset.archiveLimits ?? {};
  if (!Number.isSafeInteger(entries) || entries < 1 || entries > 400_000)
    throw new Error("artifact entry override must be between 1 and 400,000");
  // The Windows GHC ZIP includes MinGW and documentation. Keep the default for every other archive.
  if (
    !Number.isSafeInteger(retained) ||
    retained < 1 ||
    retained > 5 * 1024 ** 3 ||
    (asset.archiveLimits?.retained !== undefined && asset.format !== "zip")
  )
    throw new Error("retained byte overrides require a ZIP archive and a limit between 1 byte and 5 GiB");
  return { ...artifactLimits, entries, retained };
}

/** Record proof identities and trust digests, without copying whole keyrings into each installation. */
export function acquisitionProvenance(asset: ToolAsset) {
  const signature = asset.signature ?? asset.checksums?.signature ?? asset.repository?.signature;
  return {
    url: asset.url,
    backupUrls: asset.backupUrls,
    sha256: asset.sha256,
    format: asset.format,
    strip: asset.strip,
    zipLinks: asset.zipLinks,
    bin: asset.bin,
    executable: asset.executable,
    build: asset.build,
    phpExtensions: asset.phpExtensions,
    glibcMinimum: asset.glibcMinimum,
    // Source-build recipe changes invalidate the affected compiled installations.
    buildRevision: asset.build
      ? { php: 3, ruby: 2, perl: 1, rakudo: 1, lua: 1, erlang: 1, ghc: 2 }[asset.build]
      : undefined,
    filter: asset.filter,
    limits: {
      ...toolArchiveLimits(asset),
      windowLog: asset.zstdWindowLogMax ?? artifactLimits.windowLog,
    },
    evidence: {
      ...(asset.minisign ? { minisign: asset.minisign, publisherSha256: zigPublisherDigest } : {}),
      ...(signature
        ? {
            signature: {
              url: signature.url,
              backupUrls: signature.backupUrls,
              signers: signature.signers,
              keysSha256: digest(signature.keys),
            },
          }
        : {}),
      ...(asset.checksums
        ? {
            checksums: {
              url: asset.checksums.url,
              backupUrls: asset.checksums.backupUrls,
              subject: asset.checksums.subject,
              format: asset.checksums.format,
            },
          }
        : {}),
      ...(asset.attestation ? { attestation: { ...asset.attestation, roots: digest(asset.attestation.roots) } } : {}),
      ...(asset.repository ? { repository: { ...asset.repository, signature: undefined } } : {}),
      ...(asset.authenticationUnavailable ? { unavailable: asset.authenticationUnavailable } : {}),
    },
  };
}
/** Alternative locations do not change verified bytes, required proofs, extraction, or build recipes. */
export const acquisitionIdentity = (asset: ToolAsset): string =>
  digest(
    JSON.stringify(acquisitionProvenance(asset), (key, value: unknown) => (key === "backupUrls" ? undefined : value)),
  );
