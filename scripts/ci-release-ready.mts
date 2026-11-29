import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readCandidate } from "./ci-candidate.mts";
import { record, required, string } from "../app/src/core/runtime/values.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { checkedWorkbenchArchive, isReleaseTarget, readReleaseProof, releaseTargets } from "./release-contract.mts";

const repository = required(process.env.GITHUB_REPOSITORY, "Missing repository");
const revision = required(process.env.GITHUB_SHA, "Missing revision");
const temporary = required(process.env.RUNNER_TEMP, "Missing runner directory");
const artifact = required(process.env.CANDIDATE_ARTIFACT, "Missing candidate artifact");
const run = required(process.env.GITHUB_RUN_ID, "Missing run");
const attempt = required(process.env.GITHUB_RUN_ATTEMPT, "Missing attempt");
const identity = { version: 3, repository, revision, run, attempt, artifact };

if (process.argv[2] === "--record-target") {
  const target = process.argv[3];
  if (!isReleaseTarget(target)) throw new Error("Expected one supported native release target");
  const candidate = readCandidate(join(temporary, "runtime-candidate"), repository, revision, target);
  const archive = checkedWorkbenchArchive(join(temporary, "release-packages"), target, revision);
  if (archive.format === "tar.gz" && archive.sha256 !== candidate.sha256)
    throw new Error(`${target}: catalog release differs from the tested npm tarball`);
  const proof = {
    ...identity,
    release: candidate.release,
    packages: { [target]: { sha256: candidate.sha256, ...(archive.format === "zip" ? { zip: archive.sha256 } : {}) } },
  };
  readReleaseProof(proof, repository, run, { revision, attempt });
  writeFileSync(join(temporary, "release-target.json"), JSON.stringify(proof) + "\n");
} else {
  const targets = releaseTargets(JSON.parse(required(process.env.RELEASE_TARGETS, "Missing release targets")));
  const packages: Record<string, { sha256: string; zip?: string }> = {};
  let release: string | undefined;
  for (const target of targets) {
    const path = join(
      temporary,
      "release-proofs",
      `release-proof-workbench-app.${target}.native-${artifact}`,
      "release-target.json",
    );
    const value = record(
      JSON.parse(readBoundedFile(path, 16 * 1024, "native release proof").toString()),
      "Invalid native release proof",
    );
    const verifiedAttempt = string(value.attempt, "Missing native release verification attempt");
    if (!/^[1-9][0-9]*$/.test(verifiedAttempt) || BigInt(verifiedAttempt) > BigInt(attempt))
      throw new Error(`${target}: invalid native release verification attempt`);
    const proof = readReleaseProof(value, repository, run, { revision, attempt: verifiedAttempt });
    const [entry] = proof.packages;
    if (proof.artifact !== artifact || proof.packages.length !== 1 || entry?.target !== target)
      throw new Error(`${target}: release proof does not match its platform candidate`);
    if (release !== undefined && release !== proof.release) throw new Error("Native package versions differ");
    release = proof.release;
    const { sha256, zip } = entry;
    packages[target] = { sha256, ...(zip ? { zip } : {}) };
  }
  const proof = { ...identity, release, packages };
  readReleaseProof(proof, repository, run, { revision, attempt });
  writeFileSync(join(temporary, "release-ready.json"), JSON.stringify(proof) + "\n");
}
