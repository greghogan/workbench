import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { isReleaseTarget, readCandidate } from "./ci-candidate.mts";
import { required } from "../app/src/core/runtime/values.mjs";
import { checkedWorkbenchZip, checkedWorkbenchZipArtifact } from "./release-contract.mts";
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
  const published = join(temporary, "release-packages", checkedWorkbenchZipArtifact(target, artifact));
  packages[target] = target.startsWith("linux-")
    ? { sha256: candidate.sha256 }
    : { sha256: candidate.sha256, zip: checkedWorkbenchZip(published, target, revision).sha256 };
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
