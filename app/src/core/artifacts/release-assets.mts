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
