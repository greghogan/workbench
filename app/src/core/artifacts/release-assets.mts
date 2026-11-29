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

export function releaseAssetName(owner: string, version: string, platform: string, extension: string, qualifier = "") {
  const suffix = extension === "uncompressed.zip" ? "-uncompressed.zip" : `.${extension}`;
  return `${owner}-${version}-${platform}${qualifier ? "-" + qualifier : ""}${suffix}`;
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
