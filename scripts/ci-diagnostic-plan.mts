import { appendFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { required } from "../app/src/core/runtime/values.mjs";
import { diagnosticDispatch } from "./ci-diagnostic-groups.mts";

const {
  DIAGNOSTIC_TARGET,
  DIAGNOSTIC_PROFILE,
  DIAGNOSTIC_GROUP,
  DIAGNOSTIC_PROJECT,
  DIAGNOSTIC_CHECK,
  DIAGNOSTIC_LANGUAGE,
  DIAGNOSTIC_PACKAGE,
  DIAGNOSTIC_CANDIDATE_RUN,
  DIAGNOSTIC_CANDIDATE_ATTEMPT,
  GITHUB_OUTPUT,
  GITHUB_SHA,
  GITHUB_REPOSITORY,
} = process.env;
const plan = diagnosticDispatch(
  process.cwd(),
  required(DIAGNOSTIC_TARGET, "Missing diagnostic target"),
  required(DIAGNOSTIC_PROFILE, "Missing diagnostic profile"),
  required(DIAGNOSTIC_GROUP, "Missing diagnostic group"),
  GITHUB_REPOSITORY,
  {
    project: DIAGNOSTIC_PROJECT ?? "",
    fullSharedSource: process.env.WORKBENCH_FULL_SHARED_SOURCE === "1",
    check: DIAGNOSTIC_CHECK ?? "",
    language: DIAGNOSTIC_LANGUAGE ?? "",
    releasePackage: DIAGNOSTIC_PACKAGE ?? "",
  },
);
if (DIAGNOSTIC_CANDIDATE_RUN && !plan.candidate)
  throw new Error("This diagnostic does not use a Workbench package candidate");
if (
  DIAGNOSTIC_CANDIDATE_RUN &&
  (!/^\d+$/.test(DIAGNOSTIC_CANDIDATE_RUN) || !/^[1-9]\d*$/.test(DIAGNOSTIC_CANDIDATE_ATTEMPT ?? ""))
)
  throw new Error("Select a numeric Checks run ID and a positive attempt number");
const scope = createHash("sha256")
  .update(
    JSON.stringify([
      plan.target,
      plan.profile,
      plan.group,
      plan.selection.path,
      plan.check,
      plan.language,
      plan.releasePackage,
    ]),
  )
  .digest("hex");
appendFileSync(
  required(GITHUB_OUTPUT, "Missing workflow output"),
  [
    `runner=${plan.runner}`,
    `architecture=${plan.architecture}`,
    `node=${plan.node}`,
    `image=${plan.image ?? ""}`,
    `kind=${plan.operation.kind}`,
    `signing=${String(["signed-zip", "release", "project", "setup", "consumer", "shared-source"].includes(plan.operation.kind))}`,
    `candidate=${String(plan.candidate)}`,
    `msvc=${String(plan.msvc)}`,
    `scope=${scope}`,
    `registry_host=${plan.registryHost ?? ""}`,
    `selection=${JSON.stringify({ revision: GITHUB_SHA, ...plan })}`,
    `cache=${JSON.stringify({ paths: plan.cacheSelections.map(({ path }) => path), selections: plan.cacheSelections, environment: "native" })}`,
  ].join("\n") + "\n",
);
