import {
  requireConsumerEvidence,
  recordCIPhase,
  createRunReport,
  runSucceeded,
  writeRunReport,
} from "../../app/src/core/execution/ci/support/ci-results.mjs";
import { readWorkerReport } from "../../app/src/core/execution/ci/support/ci-worker-results.mjs";
import { mountFields } from "../../app/src/core/execution/environments/managed/managed-contract.mjs";
import { required, errorFrom } from "../../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { executeCITargets } from "../../app/src/core/execution/ci/support/ci-execution.mjs";
import { languageConsumerArgs, CIOperation } from "../../app/src/core/execution/ci/support/ci-operations.mjs";

import { parseCIWorkerRequest } from "../../app/src/core/execution/ci/support/ci-worker-request.mjs";

// This private request is created by the coordinator from its frozen source snapshot.
const {
  workspace,
  gitDirectory,
  gitObjects,
  distribution,
  target,
  operation,
  reports,
  image,
  profile,
  candidate,
  cache,
  storage,
  consumer,
  shared,
  adapter,
  uid,
  gid,
} = parseCIWorkerRequest(JSON.parse(readFileSync(required(process.argv[2], "Missing worker request path"), "utf8")));
function execute(command: string, args: readonly string[], env = process.env) {
  const child = spawnSync(command, args, { cwd: workspace, env, stdio: "inherit" });
  if (child.error || child.status !== 0) throw new Error(`${command} failed: ${String(child.error ?? child.status)}`);
}
const operationEnvironment = {
  ...(operation === undefined ? {} : { WORKBENCH_CI_OPERATION: operation }),
  ...(operation !== undefined && operation !== CIOperation.Checks ? { WORKBENCH_CI_INSTALL_PREREQUISITES: "1" } : {}),
};
const workerStart = performance.now();
const run = createRunReport([target.id], reports);
const results = join(reports, "job-results.json");
writeRunReport(results, run);
try {
  if (profile) {
    const selection = join(reports, "targets.json");
    writeFileSync(selection, JSON.stringify([target]));
    let failure: Error | undefined;
    try {
      execute(
        process.execPath,
        [
          join(distribution, "bin/workbench.mjs"),
          "ci-image-job",
          profile,
          "--local-image",
          required(image, "Missing worker image"),
          "--targets",
          selection,
          "--reports",
          reports,
          ...(operation === undefined ? [] : ["--operation", operation]),
          ...(candidate === undefined ? [] : ["--candidate", candidate]),
          ...languageConsumerArgs(consumer),
        ],
        { ...process.env, ...shared },
      );
    } catch (error) {
      failure = errorFrom(error);
    }
    const returned = readWorkerReport(results, [target.id], reports, "prepared image", failure);
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (returned.timings) run.timings = returned.timings;
    if (returned.consumer) run.consumer = returned.consumer;
  } else if (target.kind === "environment" || operation === CIOperation.Integration) {
    const env = {
      ...process.env,
      ...shared,
      WORKBENCH_PROJECT_ROOT: workspace,
      WORKBENCH_DISTRIBUTION_ROOT: distribution,
      WORKBENCH_CI_DOCKER: adapter,
      ...(candidate ? { WORKBENCH_CI_CANDIDATE: candidate } : {}),
    };
    if (target.environment === "devcontainer")
      execute(process.execPath, [join(distribution, "bin/workbench.mjs"), "tools", "install", "--devcontainer"], env);
    const result = await executeCITargets({
      targets: [target],
      workspace,
      distribution,
      reports,
      resultFile: results,
      env,
      ...(operation === undefined ? {} : { operation }),
      installPrerequisites: operation === CIOperation.Integration,
      ...(consumer && candidate ? { consumer: { selection: consumer, candidate } } : {}),
    });
    run.targets = result.targets;
    run.errors = result.errors;
    if (result.timings) run.timings = result.timings;
    if (result.consumer) run.consumer = result.consumer;
  } else {
    mkdirSync(join(reports, "home"), { recursive: true });
    writeFileSync(join(reports, "targets.json"), JSON.stringify([target]));
    const guestWorkspace = gitDirectory ? workspace : "/workspace";
    const inside = relative(workspace, distribution);
    const sharedRuntime = inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
    const guestDistribution = sharedRuntime ? "/opt/workbench-runtime" : join(guestWorkspace, inside);
    let containerError: Error | undefined;
    try {
      execute("docker", [
        "run",
        "--rm",
        "--label",
        `workbench.ci.workspace=${workspace}`,
        "--network=host",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--user",
        `${String(uid)}:${String(gid)}`,
        "--workdir",
        guestWorkspace,
        ...(
          [
            [workspace, guestWorkspace],
            ...(gitDirectory ? [[gitDirectory, gitDirectory] as const] : []),
            [cache, cache],
            ...(storage === cache ? [] : [[storage, storage] as const]),
            [reports, "/reports"],
          ] as const
        ).flatMap(([source, destination]) => {
          return ["--mount", mountFields("type=bind", `src=${source}`, `dst=${destination}`)];
        }),
        ...(sharedRuntime
          ? ["--mount", mountFields("type=bind", `src=${distribution}`, `dst=${guestDistribution}`, "readonly")]
          : []),
        ...(gitObjects
          ? ["--mount", mountFields("type=bind", `src=${gitObjects}`, `dst=${gitObjects}`, "readonly")]
          : []),
        ...(candidate ? ["--mount", mountFields("type=bind", `src=${candidate}`, "dst=/candidate", "readonly")] : []),
        ...Object.entries({
          ...shared,
          ...operationEnvironment,
          HOME: "/reports/home",
          RUNNER_TEMP: "/reports",
          TMPDIR: "/tmp",
          WORKBENCH_DISTRIBUTION_ROOT: guestDistribution,
          WORKBENCH_PROJECT_ROOT: guestWorkspace,
          WORKBENCH_CI_TARGETS: "/reports/targets.json",
          ...(candidate ? { WORKBENCH_CI_CANDIDATE: "/candidate" } : {}),
          ...(consumer ? { WORKBENCH_CI_CONSUMER: JSON.stringify(consumer) } : {}),
        }).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        required(image, "Missing worker image"),
        "node",
        `${guestDistribution}/scripts/ci-linux/run.mjs`,
      ]);
    } catch (error) {
      containerError = errorFrom(error);
    }
    const returned = readWorkerReport(
      join(reports, "guest-results.json"),
      [target.id],
      reports,
      "native container",
      containerError,
    );
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (returned.timings) run.timings = returned.timings;
    if (returned.consumer) run.consumer = returned.consumer;
  }
} catch (error) {
  run.errors.push({
    phase: "target execution or results",
    message: error instanceof Error ? error.message : String(error),
  });
} finally {
  requireConsumerEvidence(run, consumer);
  recordCIPhase((run.timings ??= []), "worker elapsed", workerStart);
  writeRunReport(results, run);
}
if (!runSucceeded(run)) process.exitCode = 1;
