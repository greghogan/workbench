import { releaseArchiveByteLimit } from "../app/src/core/distribution/bundle-layout.mts";
import { createHash } from "node:crypto";
import { lstatSync, statSync } from "node:fs";
import { hashFile, readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { join } from "node:path";
import { record, records, string } from "../app/src/core/runtime/values.mjs";
import {
  artifactDigest,
  artifactManifestValue,
  decodeArtifactManifest,
} from "../app/src/core/artifacts/artifact-manifest.mts";
import type { CICandidate } from "./ci-candidate.mts";

import { ciPlatforms, isCIPlatform, type CIPlatform } from "../app/src/core/execution/ci/support/ci-platforms.mts";
export const isReleaseTarget = isCIPlatform;
type ReleaseTarget = CIPlatform;
const archiveFormats = { linux: "tar.gz", macos: "zip", windows: "zip" } as const;

export function checkedWorkbenchArchiveArtifact(target: string, candidate: string): string {
  return `release-packages-workbench-app.${target}.native-${candidate}`;
}

export function releaseTargets(value: unknown): ReleaseTarget[] {
  if (!Array.isArray(value) || !value.length || !value.every(isReleaseTarget) || new Set(value).size !== value.length)
    throw new Error("Expected a nonempty list of unique native release targets");
  return value;
}

function readReleaseFile(path: string, maximum: number): Buffer {
  return readBoundedFile(path, maximum, "release evidence file");
}

/** Reauthenticate the exact package bytes retained by the selected native Checks job. */
export function checkedWorkbenchArchive(directory: string, target: ReleaseTarget, revision: string) {
  const readMetadata = (path: string): unknown => JSON.parse(readReleaseFile(path, 256 * 1024).toString("utf8"));
  const report = record(readMetadata(join(directory, "packages.json")), "Invalid release package report");
  const entries = records(report.packages, "Missing release package outcomes");
  const [entry] = entries;
  if (
    report.version !== 1 ||
    report.revision !== revision ||
    report.tag !== undefined ||
    entries.length !== 1 ||
    entry?.id !== `native.${target}.archive.workbench-release` ||
    entry.status !== "verified"
  )
    throw new Error(`${target}: missing matching native release package evidence`);
  const expected = string(entry.manifestSha256, "Missing release package manifest digest");
  if (!/^[a-f0-9]{64}$/.test(expected) || entry.directory !== `artifact-${expected}`)
    throw new Error(`${target}: invalid release package manifest digest`);
  const exported = join(directory, entry.directory);
  if (!lstatSync(exported).isDirectory()) throw new Error(`${target}: invalid release package directory`);
  const contents = readReleaseFile(join(exported, "workbench-artifact.json"), 256 * 1024);
  if (createHash("sha256").update(contents).digest("hex") !== expected)
    throw new Error(`${target}: release package manifest differs from native verification`);
  const format = archiveFormats[ciPlatforms[target].os];
  const filename = `artifact.${format}`;
  const manifest = decodeArtifactManifest(artifactManifestValue(contents), {
    recipe: artifactDigest(entry.recipe, "recipe"),
    file: filename,
    platform: target,
  });
  const evidence = manifest.verification;
  const file = join(exported, filename);
  if (
    manifest.revision !== revision ||
    evidence?.revision !== revision ||
    evidence.source !== undefined ||
    entry.sha256 !== manifest.sha256 ||
    manifest.bytes > releaseArchiveByteLimit ||
    statSync(file).size !== manifest.bytes ||
    hashFile(file, manifest.bytes, "release archive") !== manifest.sha256
  )
    throw new Error(`${target}: release package differs from the verified bytes or source`);
  return { file, sha256: manifest.sha256, format, bytes: manifest.bytes };
}

/** Only promote bytes from successful complete main CI. Never execute or rebuild downloaded code. */
export function successfulReleaseRun(value: unknown, repository: string, id: string) {
  const run = record(value, "Invalid Checks run");
  if (
    String(run.id) !== id ||
    run.status !== "completed" ||
    run.conclusion !== "success" ||
    run.head_branch !== "main" ||
    !["push", "workflow_dispatch"].includes(string(run.event, "Missing event")) ||
    run.path !== ".github/workflows/checks.yml" ||
    record(run.repository, "Missing repository").full_name !== repository ||
    record(run.head_repository, "Missing source repository").full_name !== repository ||
    !/^[0-9a-f]{40}$/.test(string(run.head_sha, "Missing revision")) ||
    !Number.isSafeInteger(run.run_attempt) ||
    Number(run.run_attempt) < 1
  )
    throw new Error("Publication requires successful complete Checks from this repository's main branch");
  return { revision: string(run.head_sha, "Missing revision"), attempt: String(run.run_attempt) };
}

export function readReleaseProof(
  value: unknown,
  repository: string,
  id: string,
  selected: { revision: string; attempt: string },
) {
  const proof = record(value, "Invalid release evidence");
  const artifact = string(proof.artifact, "Missing candidate artifact");
  if (
    proof.version !== 3 ||
    proof.run !== id ||
    proof.attempt !== selected.attempt ||
    proof.revision !== selected.revision ||
    proof.repository !== repository ||
    !new RegExp(`^workbench-candidate-${id}-[1-9][0-9]*$`).test(artifact)
  )
    throw new Error("Release proof belongs to another run or revision");
  const packages = record(proof.packages, "Missing verified native packages");
  const release = string(proof.release, "Missing release version");
  const digests = releaseTargets(Object.keys(packages)).map((target) => {
    const value = record(packages[target], "Invalid native package proof");
    const sha256 = string(value.sha256, "Missing npm package digest");
    const zip = value.zip;
    if (
      !/^[a-f0-9]{64}$/.test(sha256) ||
      (archiveFormats[ciPlatforms[target].os] === "zip"
        ? typeof zip !== "string" || !/^[a-f0-9]{64}$/.test(zip)
        : zip !== undefined)
    )
      throw new Error(`Invalid ${target} package digest`);
    return { target, sha256, ...(typeof zip === "string" ? { zip } : {}) };
  });
  return { artifact, release, packages: digests };
}
export function verifyReleaseCandidate(
  proof: { sha256: string; release: string },
  candidate: CICandidate,
  source: unknown,
): void {
  if (proof.sha256 !== candidate.sha256 || proof.release !== candidate.release)
    throw new Error("Candidate differs from the tested release proof");
  if (record(source, "Invalid source metadata").version !== candidate.release)
    throw new Error("Release version differs from tested source");
}
