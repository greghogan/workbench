import { releaseArchiveByteLimit } from "../app/src/core/distribution/bundle-layout.mts";
import { isCIPlatform } from "../app/src/core/execution/ci/support/ci-platforms.mts";
import { isMainScript } from "./script-entry.mjs";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { record, string, required } from "../app/src/core/runtime/values.mjs";
import { hashFile } from "../app/src/core/runtime/file-reads.ts";
import { bundleCacheFile, readPreparedBundles, reuseBundles } from "./bundle-cache.mts";

import {
  hostTarget,
  candidateArchiveChecksum,
  candidateRevision,
  readCandidate,
  type CICandidate,
} from "./ci-candidate-source.mts";
export { hostTarget, candidateRevision, readCandidate, type CICandidate } from "./ci-candidate-source.mts";

export function recordCandidate(directory: string, environment = process.env): CICandidate {
  const repository = required(environment.GITHUB_REPOSITORY, "Missing candidate repository");
  const revision = required(environment.GITHUB_SHA, "Missing candidate revision");
  if (candidateRevision() !== revision) throw new Error("Candidate must be built from a clean selected revision");
  const metadata = record(JSON.parse(readFileSync("package.json", "utf8")), "Invalid package metadata");
  const target = hostTarget();
  const release = string(metadata.version, "Missing package version");
  const sha256 = candidateArchiveChecksum(directory);
  if (
    !isCIPlatform(target) ||
    !/^\d+\.\d+\.\d+$/.test(release) ||
    hashFile(join(directory, "workbench-artifacts/workbench.tar.gz"), releaseArchiveByteLimit) !== sha256
  )
    throw new Error("CI candidate source identity or archive digest does not match");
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
  const value: CICandidate = {
    version: 1,
    repository,
    revision,
    target,
    release,
    sha256,
    ...(bundleBuildSha256 === undefined ? {} : { bundleBuildSha256 }),
  };
  writeFileSync(join(directory, "candidate.json"), JSON.stringify(value) + "\n", { flag: "wx" });
  return value;
}

export function activateCandidate(
  directory: string,
  environment = process.env,
  root = process.cwd(),
  target?: string,
): void {
  const candidate = readCandidate(
    directory,
    required(environment.GITHUB_REPOSITORY, "Missing repository"),
    required(environment.GITHUB_SHA, "Missing revision"),
    target,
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
  else if (process.argv[2] === "activate") activateCandidate(directory, process.env, process.cwd(), process.argv[4]);
  else if (process.argv[2] === "verify")
    readCandidate(
      directory,
      required(process.env.GITHUB_REPOSITORY, "Missing repository"),
      required(process.env.GITHUB_SHA, "Missing revision"),
    );
  else throw new Error("Select candidate record, activate, or verify");
}
