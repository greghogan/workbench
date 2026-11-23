import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isReleaseTarget, readCandidate } from "./ci-candidate.mts";
import { required } from "../app/src/core/runtime/values.mjs";
import { checkedWorkbenchArchive, checkedWorkbenchArchiveArtifact } from "./release-contract.mts";
const repository = required(process.env.GITHUB_REPOSITORY, "Missing repository");
const revision = required(process.env.GITHUB_SHA, "Missing revision");
const temporary = required(process.env.RUNNER_TEMP, "Missing runner directory");
const artifact = required(process.env.CANDIDATE_ARTIFACT, "Missing candidate artifact");
const targets: unknown = JSON.parse(required(process.env.RELEASE_TARGETS, "Missing release targets"));
if (!Array.isArray(targets) || !targets.every(isReleaseTarget) || new Set(targets).size !== targets.length)
  throw new Error("Invalid configured native release targets");
const packages: Record<string, { sha256: string; zip?: string }> = {};
let release: string | undefined;
for (const target of targets) {
  const directory = join(temporary, "platform-packages", `${artifact}-${target}`);
  const candidate = readCandidate(directory, repository, revision, target);
  if (release !== undefined && release !== candidate.release) throw new Error("Native package versions differ");
  release = candidate.release;
  const published = join(temporary, "release-packages", checkedWorkbenchArchiveArtifact(target, artifact));
  const archive = checkedWorkbenchArchive(published, target, revision);
  if (target.startsWith("linux-") && archive.sha256 !== candidate.sha256)
    throw new Error(`${target}: catalog release differs from the tested npm tarball`);
  packages[target] = { sha256: candidate.sha256, ...(target.startsWith("linux-") ? {} : { zip: archive.sha256 }) };
}
writeFileSync(
  join(temporary, "release-ready.json"),
  JSON.stringify({
    version: 3,
    repository,
    revision,
    release,
    packages,
    run: required(process.env.GITHUB_RUN_ID, "Missing run"),
    attempt: required(process.env.GITHUB_RUN_ATTEMPT, "Missing attempt"),
    artifact,
  }) + "\n",
);
