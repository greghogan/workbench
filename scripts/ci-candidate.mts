import { isMainScript } from "./script-entry.mjs";
import { hashFile, readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { record, string, required } from "../app/src/core/runtime/values.mjs";
import { bundleCacheFile, readPreparedBundles, reuseBundles } from "./bundle-cache.mts";

export function hostTarget() {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  return os + "-" + process.arch;
}

export function isReleaseTarget(target: unknown): target is string {
  return typeof target === "string" && /^(linux-(x64|arm64)|macos-arm64|windows-x64)$/.test(target);
}

export interface CICandidate {
  version: 1;
  repository: string;
  revision: string;
  release: string;
  target: string;
  sha256: string;
  bundleBuildSha256?: string;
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
  const sha256 = hashFile(join(directory, "workbench-artifacts/workbench.tar.gz"));
  if (
    value.version !== 1 ||
    !isReleaseTarget(value.target) ||
    (expectedTarget !== undefined && value.target !== expectedTarget) ||
    value.repository !== repository ||
    value.revision !== revision ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    !/^\d+\.\d+\.\d+$/.test(release) ||
    value.sha256 !== sha256 ||
    readBoundedFile(join(directory, "workbench-artifacts/SHA256SUMS"), 4096).toString() !==
      `${sha256}  workbench.tar.gz\n`
  )
    throw new Error("CI candidate source identity or archive digest does not match");
  const bundleBuildSha256 = value.bundleBuildSha256;
  if (
    bundleBuildSha256 !== undefined &&
    (typeof bundleBuildSha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(bundleBuildSha256) ||
      hashFile(join(directory, "bundle-build.json"), 65536) !== bundleBuildSha256)
  )
    throw new Error("CI candidate bundle metadata digest does not match");
  return {
    version: 1,
    repository,
    revision,
    release,
    target: value.target,
    sha256,
    ...(bundleBuildSha256 === undefined ? {} : { bundleBuildSha256 }),
  };
}

export function candidateRevision(root = process.cwd()): string {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: root });
  if (dirty.length) throw new Error("Candidate must be built from a clean selected revision");
  return revision;
}

export function recordCandidate(directory: string, environment = process.env): CICandidate {
  const repository = required(environment.GITHUB_REPOSITORY, "Missing candidate repository");
  const revision = required(environment.GITHUB_SHA, "Missing candidate revision");
  if (candidateRevision() !== revision) throw new Error("Candidate must be built from a clean selected revision");
  const metadata = record(JSON.parse(readFileSync("package.json", "utf8")), "Invalid package metadata");
  let bundleBuildSha256: string | undefined;
  if (existsSync(bundleCacheFile)) {
    const prepared = readPreparedBundles(process.cwd());
    if (!prepared || prepared.obsolete.some((path) => existsSync(path)))
      throw new Error("Candidate bundles must match the selected source");
    const bytes = Buffer.from(JSON.stringify(prepared.value) + "\n");
    mkdirSync(join(directory, "bundle"), { recursive: true });
    for (const { path, bytes: contents } of prepared.files) writeFileSync(join(directory, path), contents);
    writeFileSync(join(directory, "bundle-build.json"), bytes);
    bundleBuildSha256 = createHash("sha256").update(bytes).digest("hex");
  }
  const value = {
    version: 1,
    repository,
    revision,
    target: hostTarget(),
    release: string(metadata.version, "Missing package version"),
    sha256: hashFile(join(directory, "workbench-artifacts/workbench.tar.gz")),
    ...(bundleBuildSha256 === undefined ? {} : { bundleBuildSha256 }),
  };
  writeFileSync(join(directory, "candidate.json"), JSON.stringify(value) + "\n", { flag: "wx" });
  return readCandidate(directory, repository, revision);
}

export function activateCandidate(directory: string, environment = process.env, root = process.cwd()): void {
  const candidate = readCandidate(
    directory,
    required(environment.GITHUB_REPOSITORY, "Missing repository"),
    required(environment.GITHUB_SHA, "Missing revision"),
  );
  if (
    !candidate.bundleBuildSha256 ||
    !reuseBundles(directory, root, {
      receiptFile: "bundle-build.json",
      expectedReceiptDigest: candidate.bundleBuildSha256,
    })
  )
    throw new Error("CI candidate bundles do not match this checkout or are incomplete");
}

if (isMainScript(import.meta.url)) {
  const directory = required(process.argv[3], "Missing candidate directory");
  if (process.argv[2] === "record") recordCandidate(directory);
  else if (process.argv[2] === "activate") activateCandidate(directory);
  else if (process.argv[2] === "verify")
    readCandidate(
      directory,
      required(process.env.GITHUB_REPOSITORY, "Missing repository"),
      required(process.env.GITHUB_SHA, "Missing revision"),
    );
  else throw new Error("Select candidate record, activate, or verify");
}
