import type { ArchiveSuffix } from "./artifact-catalog.js";

export interface ReleaseFile {
  path: string;
  sha256: string;
  bytes: number;
}

export interface VerifiedReleaseAsset extends ReleaseFile {
  name: string;
  target: string;
}

/** Check the complete namespace before creating a draft or downloading into a case-insensitive directory. */
export function requirePortableReleaseNames(names: readonly string[]): void {
  if (!names.length) throw new Error("Select release files with portable asset names");
  const seen = new Set<string>();
  for (const name of names) {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9._+-]{0,254}$/.test(name) ||
      name.endsWith(".") ||
      /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    )
      throw new Error("Select release files with portable asset names: " + name);
    const key = name.toLowerCase();
    if (seen.has(key)) throw new Error("Release asset names must be unique ignoring case: " + name);
    seen.add(key);
  }
}

export function sameReleaseAssets(expected: readonly string[], actual: readonly string[]): boolean {
  const assets = new Set(actual);
  return expected.length === actual.length && expected.every((asset) => assets.delete(asset));
}

const archiveFormats = ["tar.gz", "tar.zst", "tar.bz2", "tar", "uncompressed.zip", "zip"] as const;

function releaseArchiveExtension(format: string): string {
  return format === "uncompressed.zip" ? "-uncompressed.zip" : `.${format}`;
}

export function releaseArchiveFormat(name: string): ArchiveSuffix | undefined {
  if (name.endsWith(".tgz")) return "tar.gz";
  return archiveFormats.find((format) => name.endsWith(releaseArchiveExtension(format)));
}

export function releaseArchiveExtensions(platform: string): string[] {
  return (
    platform === "linux"
      ? archiveFormats.filter((format) => format.startsWith("tar"))
      : (["zip", "uncompressed.zip", "tar.gz"] as const)
  ).map(releaseArchiveExtension);
}

export function releaseSignatureName(name: string): string {
  return `${name}.sig`;
}

export function releaseAssetName(owner: string, version: string, platform: string, extension: string, qualifier = "") {
  return `${owner}-${version}-${platform}${qualifier ? "-" + qualifier : ""}${releaseArchiveExtension(extension)}`;
}

export function releaseAssetRecords(
  assets: readonly VerifiedReleaseAsset[],
  urlFor: (asset: VerifiedReleaseAsset, index: number) => string | undefined,
  pathFor: (asset: VerifiedReleaseAsset) => string = (asset) => asset.path,
) {
  return assets.map((asset, index) => {
    const url = urlFor(asset, index);
    if (!url) throw new Error("Hosted publisher did not return the artifact URL");
    return { target: asset.target, path: pathFor(asset), url };
  });
}
