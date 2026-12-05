import { releaseArchiveByteLimit } from "../app/src/core/distribution/bundle-layout.mts";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { record, string } from "../app/src/core/runtime/values.mjs";
import { hashFile, readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { isCIPlatform } from "../app/src/core/execution/ci/support/ci-platforms.mts";

export function hostTarget() {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  return os + "-" + process.arch;
}

export function candidateRevision(root = process.cwd()): string {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: root });
  if (dirty.length) throw new Error("Candidate must be built from a clean selected revision");
  return revision;
}

export interface CICandidate {
  version: 1;
  repository: string;
  revision: string;
  release: string;
  target: string;
  sha256: string;
  bundleBuildSha256?: string;
  coverageAssets?: Partial<Record<CoverageAsset, string>>;
}

export const coverageAssets = [
  "browser-coverage-map.json",
  "consumer-coverage-map.json",
  "workflow-coverage.mjs",
] as const;
export type CoverageAsset = (typeof coverageAssets)[number];
export const coverageAssetLimit = 16 * 1024 ** 2;

export function candidateArchiveChecksum(directory: string): string {
  const sha256 = /^([a-f0-9]{64}) {2}workbench\.tar\.gz\n$/.exec(
    readBoundedFile(join(directory, "workbench-artifacts/SHA256SUMS"), 4096).toString(),
  )?.[1];
  if (!sha256) throw new Error("CI candidate source identity or archive digest does not match: invalid checksum file");
  return sha256;
}

/** Bind the portable archive to the exact source revision before transferring or executing it. */
export function readCandidate(
  directory: string,
  repository: string,
  revision: string,
  expectedTarget?: string,
): CICandidate {
  const value = record(
    JSON.parse(readBoundedFile(join(directory, "candidate.json"), 65536).toString()),
    "Invalid CI candidate",
  );
  const release = string(value.release, "Missing candidate release");
  if (
    value.version !== 1 ||
    !isCIPlatform(value.target) ||
    (expectedTarget !== undefined && value.target !== expectedTarget) ||
    value.repository !== repository ||
    value.revision !== revision ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    !/^\d+\.\d+\.\d+$/.test(release) ||
    typeof value.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(value.sha256)
  )
    throw new Error("CI candidate source identity or archive digest does not match");
  const sha256 = candidateArchiveChecksum(directory);
  if (value.sha256 !== sha256) throw new Error("CI candidate source identity or archive digest does not match");
  const bundleBuildSha256 = value.bundleBuildSha256;
  if (
    bundleBuildSha256 !== undefined &&
    (typeof bundleBuildSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(bundleBuildSha256) ||
      hashFile(join(directory, "bundle-build.json"), 65536) !== bundleBuildSha256)
  )
    throw new Error("CI candidate bundle metadata digest does not match");
  if (hashFile(join(directory, "workbench-artifacts/workbench.tar.gz"), releaseArchiveByteLimit) !== sha256)
    throw new Error("CI candidate source identity or archive digest does not match");
  const assets =
    value.coverageAssets === undefined ? undefined : record(value.coverageAssets, "Invalid candidate coverage assets");
  const verified: CICandidate["coverageAssets"] = {};
  for (const name of coverageAssets) {
    const digest = assets?.[name];
    if (digest === undefined) continue;
    if (typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))
      throw new Error(`Invalid digest for candidate coverage asset '${name}'`);
    verified[name] = digest;
  }
  if (assets && Object.keys(assets).length !== Object.keys(verified).length)
    throw new Error("Unknown candidate coverage asset");
  return {
    version: 1,
    repository,
    revision,
    release,
    target: value.target,
    sha256,
    ...(bundleBuildSha256 === undefined ? {} : { bundleBuildSha256 }),
    ...(assets === undefined ? {} : { coverageAssets: verified }),
  };
}
