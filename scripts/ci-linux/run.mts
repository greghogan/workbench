import { required } from "../../app/src/core/runtime/values.mjs";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { readCITargets } from "../../app/src/core/execution/ci/support/ci-contract.mjs";
import { readCIOperation, readConsumerSelection } from "../../app/src/core/execution/ci/support/ci-operations.mjs";
import { executeCITargets } from "../../app/src/core/execution/ci/support/ci-execution.mjs";
import { runSucceeded } from "../../app/src/core/execution/ci/support/ci-results.mjs";
const distribution = required(process.env.WORKBENCH_DISTRIBUTION_ROOT, "WORKBENCH_DISTRIBUTION_ROOT is required");
const targets = readCITargets(
  JSON.parse(readFileSync(required(process.env.WORKBENCH_CI_TARGETS, "WORKBENCH_CI_TARGETS is required"), "utf8")),
);
const reports = required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required");
mkdirSync(required(process.env.HOME, "HOME is required"), { recursive: true });
const selected = process.env.WORKBENCH_CI_OPERATION;
const consumer = process.env.WORKBENCH_CI_CONSUMER;
const run = await executeCITargets({
  targets,
  distribution,
  workspace: process.cwd(),
  reports,
  resultFile: join(reports, "guest-results.json"),
  ...(selected === undefined ? {} : { operation: readCIOperation(selected) }),
  ...(process.env.WORKBENCH_CI_NAMED_CHECK ? { nativeCheck: process.env.WORKBENCH_CI_NAMED_CHECK } : {}),
  ...(consumer
    ? {
        consumer: {
          selection: readConsumerSelection(JSON.parse(consumer)),
          candidate: required(process.env.WORKBENCH_CI_CANDIDATE, "Missing package candidate"),
        },
      }
    : {}),
  setupOnly: process.env.WORKBENCH_CI_SETUP_ONLY === "1",
  installPrerequisites:
    process.env.WORKBENCH_CI_INSTALL_PREREQUISITES === "verified"
      ? "verified"
      : process.env.WORKBENCH_CI_INSTALL_PREREQUISITES === "1",
});
if (!runSucceeded(run)) process.exitCode = 1;
