// Generated from job.mts; edit the TypeScript source.
import {
  requireConsumerEvidence,
  recordCIPhase,
  createRunReport,
  runSucceeded,
  writeRunReport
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
  gid
} = parseCIWorkerRequest(JSON.parse(readFileSync(required(process.argv[2], "Missing worker request path"), "utf8")));
function execute(command, args, env = process.env) {
  const child = spawnSync(command, args, { cwd: workspace, env, stdio: "inherit" });
  if (child.error || child.status !== 0) throw new Error(`${command} failed: ${String(child.error ?? child.status)}`);
}
const operationEnvironment = {
  ...operation === void 0 ? {} : { WORKBENCH_CI_OPERATION: operation },
  ...operation !== void 0 && operation !== CIOperation.Checks ? { WORKBENCH_CI_INSTALL_PREREQUISITES: "1" } : {}
};
const workerStart = performance.now();
const run = createRunReport([target.id], reports);
const results = join(reports, "job-results.json");
writeRunReport(results, run);
try {
  if (profile) {
    const selection = join(reports, "targets.json");
    writeFileSync(selection, JSON.stringify([target]));
    let failure;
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
          ...operation === void 0 ? [] : ["--operation", operation],
          ...candidate === void 0 ? [] : ["--candidate", candidate],
          ...languageConsumerArgs(consumer)
        ],
        { ...process.env, ...shared }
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
      ...candidate ? { WORKBENCH_CI_CANDIDATE: candidate } : {}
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
      ...operation === void 0 ? {} : { operation },
      installPrerequisites: operation === CIOperation.Integration,
      ...consumer && candidate ? { consumer: { selection: consumer, candidate } } : {}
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
    let containerError;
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
        ...[
          [workspace, guestWorkspace],
          ...gitDirectory ? [[gitDirectory, gitDirectory]] : [],
          [cache, cache],
          ...storage === cache ? [] : [[storage, storage]],
          [reports, "/reports"]
        ].flatMap(([source, destination]) => {
          return ["--mount", mountFields("type=bind", `src=${source}`, `dst=${destination}`)];
        }),
        ...sharedRuntime ? ["--mount", mountFields("type=bind", `src=${distribution}`, `dst=${guestDistribution}`, "readonly")] : [],
        ...gitObjects ? ["--mount", mountFields("type=bind", `src=${gitObjects}`, `dst=${gitObjects}`, "readonly")] : [],
        ...candidate ? ["--mount", mountFields("type=bind", `src=${candidate}`, "dst=/candidate", "readonly")] : [],
        ...Object.entries({
          ...shared,
          ...operationEnvironment,
          HOME: "/reports/home",
          RUNNER_TEMP: "/reports",
          TMPDIR: "/tmp",
          WORKBENCH_DISTRIBUTION_ROOT: guestDistribution,
          WORKBENCH_PROJECT_ROOT: guestWorkspace,
          WORKBENCH_CI_TARGETS: "/reports/targets.json",
          ...candidate ? { WORKBENCH_CI_CANDIDATE: "/candidate" } : {},
          ...consumer ? { WORKBENCH_CI_CONSUMER: JSON.stringify(consumer) } : {}
        }).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        required(image, "Missing worker image"),
        "node",
        `${guestDistribution}/scripts/ci-linux/run.mjs`
      ]);
    } catch (error) {
      containerError = errorFrom(error);
    }
    const returned = readWorkerReport(
      join(reports, "guest-results.json"),
      [target.id],
      reports,
      "native container",
      containerError
    );
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (returned.timings) run.timings = returned.timings;
    if (returned.consumer) run.consumer = returned.consumer;
  }
} catch (error) {
  run.errors.push({
    phase: "target execution or results",
    message: error instanceof Error ? error.message : String(error)
  });
} finally {
  requireConsumerEvidence(run, consumer);
  recordCIPhase(run.timings ??= [], "worker elapsed", workerStart);
  writeRunReport(results, run);
}
if (!runSucceeded(run)) process.exitCode = 1;
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHtcbiAgcmVxdWlyZUNvbnN1bWVyRXZpZGVuY2UsXG4gIHJlY29yZENJUGhhc2UsXG4gIGNyZWF0ZVJ1blJlcG9ydCxcbiAgcnVuU3VjY2VlZGVkLFxuICB3cml0ZVJ1blJlcG9ydCxcbn0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1yZXN1bHRzLm1qc1wiO1xuaW1wb3J0IHsgcmVhZFdvcmtlclJlcG9ydCB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktd29ya2VyLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgZXJyb3JGcm9tIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gXCJub2RlOmNoaWxkX3Byb2Nlc3NcIjtcbmltcG9ydCB7IG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBleGVjdXRlQ0lUYXJnZXRzIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1leGVjdXRpb24ubWpzXCI7XG5pbXBvcnQgeyBsYW5ndWFnZUNvbnN1bWVyQXJncywgQ0lPcGVyYXRpb24gfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLW9wZXJhdGlvbnMubWpzXCI7XG5cbmltcG9ydCB7IHBhcnNlQ0lXb3JrZXJSZXF1ZXN0IH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS13b3JrZXItcmVxdWVzdC5tanNcIjtcblxuLy8gVGhpcyBwcml2YXRlIHJlcXVlc3QgaXMgY3JlYXRlZCBieSB0aGUgY29vcmRpbmF0b3IgZnJvbSBpdHMgZnJvemVuIHNvdXJjZSBzbmFwc2hvdC5cbmNvbnN0IHtcbiAgd29ya3NwYWNlLFxuICBnaXREaXJlY3RvcnksXG4gIGdpdE9iamVjdHMsXG4gIGRpc3RyaWJ1dGlvbixcbiAgdGFyZ2V0LFxuICBvcGVyYXRpb24sXG4gIHJlcG9ydHMsXG4gIGltYWdlLFxuICBwcm9maWxlLFxuICBjYW5kaWRhdGUsXG4gIGNhY2hlLFxuICBzdG9yYWdlLFxuICBjb25zdW1lcixcbiAgc2hhcmVkLFxuICBhZGFwdGVyLFxuICB1aWQsXG4gIGdpZCxcbn0gPSBwYXJzZUNJV29ya2VyUmVxdWVzdChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhyZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyB3b3JrZXIgcmVxdWVzdCBwYXRoXCIpLCBcInV0ZjhcIikpKTtcbmZ1bmN0aW9uIGV4ZWN1dGUoY29tbWFuZDogc3RyaW5nLCBhcmdzOiByZWFkb25seSBzdHJpbmdbXSwgZW52ID0gcHJvY2Vzcy5lbnYpIHtcbiAgY29uc3QgY2hpbGQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywgeyBjd2Q6IHdvcmtzcGFjZSwgZW52LCBzdGRpbzogXCJpbmhlcml0XCIgfSk7XG4gIGlmIChjaGlsZC5lcnJvciB8fCBjaGlsZC5zdGF0dXMgIT09IDApIHRocm93IG5ldyBFcnJvcihgJHtjb21tYW5kfSBmYWlsZWQ6ICR7U3RyaW5nKGNoaWxkLmVycm9yID8/IGNoaWxkLnN0YXR1cyl9YCk7XG59XG5jb25zdCBvcGVyYXRpb25FbnZpcm9ubWVudCA9IHtcbiAgLi4uKG9wZXJhdGlvbiA9PT0gdW5kZWZpbmVkID8ge30gOiB7IFdPUktCRU5DSF9DSV9PUEVSQVRJT046IG9wZXJhdGlvbiB9KSxcbiAgLi4uKG9wZXJhdGlvbiAhPT0gdW5kZWZpbmVkICYmIG9wZXJhdGlvbiAhPT0gQ0lPcGVyYXRpb24uQ2hlY2tzID8geyBXT1JLQkVOQ0hfQ0lfSU5TVEFMTF9QUkVSRVFVSVNJVEVTOiBcIjFcIiB9IDoge30pLFxufTtcbmNvbnN0IHdvcmtlclN0YXJ0ID0gcGVyZm9ybWFuY2Uubm93KCk7XG5jb25zdCBydW4gPSBjcmVhdGVSdW5SZXBvcnQoW3RhcmdldC5pZF0sIHJlcG9ydHMpO1xuY29uc3QgcmVzdWx0cyA9IGpvaW4ocmVwb3J0cywgXCJqb2ItcmVzdWx0cy5qc29uXCIpO1xud3JpdGVSdW5SZXBvcnQocmVzdWx0cywgcnVuKTtcbnRyeSB7XG4gIGlmIChwcm9maWxlKSB7XG4gICAgY29uc3Qgc2VsZWN0aW9uID0gam9pbihyZXBvcnRzLCBcInRhcmdldHMuanNvblwiKTtcbiAgICB3cml0ZUZpbGVTeW5jKHNlbGVjdGlvbiwgSlNPTi5zdHJpbmdpZnkoW3RhcmdldF0pKTtcbiAgICBsZXQgZmFpbHVyZTogRXJyb3IgfCB1bmRlZmluZWQ7XG4gICAgdHJ5IHtcbiAgICAgIGV4ZWN1dGUoXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtcbiAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICBcImNpLWltYWdlLWpvYlwiLFxuICAgICAgICAgIHByb2ZpbGUsXG4gICAgICAgICAgXCItLWxvY2FsLWltYWdlXCIsXG4gICAgICAgICAgcmVxdWlyZWQoaW1hZ2UsIFwiTWlzc2luZyB3b3JrZXIgaW1hZ2VcIiksXG4gICAgICAgICAgXCItLXRhcmdldHNcIixcbiAgICAgICAgICBzZWxlY3Rpb24sXG4gICAgICAgICAgXCItLXJlcG9ydHNcIixcbiAgICAgICAgICByZXBvcnRzLFxuICAgICAgICAgIC4uLihvcGVyYXRpb24gPT09IHVuZGVmaW5lZCA/IFtdIDogW1wiLS1vcGVyYXRpb25cIiwgb3BlcmF0aW9uXSksXG4gICAgICAgICAgLi4uKGNhbmRpZGF0ZSA9PT0gdW5kZWZpbmVkID8gW10gOiBbXCItLWNhbmRpZGF0ZVwiLCBjYW5kaWRhdGVdKSxcbiAgICAgICAgICAuLi5sYW5ndWFnZUNvbnN1bWVyQXJncyhjb25zdW1lciksXG4gICAgICAgIF0sXG4gICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIC4uLnNoYXJlZCB9LFxuICAgICAgKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbHVyZSA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgfVxuICAgIGNvbnN0IHJldHVybmVkID0gcmVhZFdvcmtlclJlcG9ydChyZXN1bHRzLCBbdGFyZ2V0LmlkXSwgcmVwb3J0cywgXCJwcmVwYXJlZCBpbWFnZVwiLCBmYWlsdXJlKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAocmV0dXJuZWQudGltaW5ncykgcnVuLnRpbWluZ3MgPSByZXR1cm5lZC50aW1pbmdzO1xuICAgIGlmIChyZXR1cm5lZC5jb25zdW1lcikgcnVuLmNvbnN1bWVyID0gcmV0dXJuZWQuY29uc3VtZXI7XG4gIH0gZWxzZSBpZiAodGFyZ2V0LmtpbmQgPT09IFwiZW52aXJvbm1lbnRcIiB8fCBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkludGVncmF0aW9uKSB7XG4gICAgY29uc3QgZW52ID0ge1xuICAgICAgLi4ucHJvY2Vzcy5lbnYsXG4gICAgICAuLi5zaGFyZWQsXG4gICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiB3b3Jrc3BhY2UsXG4gICAgICBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGRpc3RyaWJ1dGlvbixcbiAgICAgIFdPUktCRU5DSF9DSV9ET0NLRVI6IGFkYXB0ZXIsXG4gICAgICAuLi4oY2FuZGlkYXRlID8geyBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiBjYW5kaWRhdGUgfSA6IHt9KSxcbiAgICB9O1xuICAgIGlmICh0YXJnZXQuZW52aXJvbm1lbnQgPT09IFwiZGV2Y29udGFpbmVyXCIpXG4gICAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLWRldmNvbnRhaW5lclwiXSwgZW52KTtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBleGVjdXRlQ0lUYXJnZXRzKHtcbiAgICAgIHRhcmdldHM6IFt0YXJnZXRdLFxuICAgICAgd29ya3NwYWNlLFxuICAgICAgZGlzdHJpYnV0aW9uLFxuICAgICAgcmVwb3J0cyxcbiAgICAgIHJlc3VsdEZpbGU6IHJlc3VsdHMsXG4gICAgICBlbnYsXG4gICAgICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgb3BlcmF0aW9uIH0pLFxuICAgICAgaW5zdGFsbFByZXJlcXVpc2l0ZXM6IG9wZXJhdGlvbiA9PT0gQ0lPcGVyYXRpb24uSW50ZWdyYXRpb24sXG4gICAgICAuLi4oY29uc3VtZXIgJiYgY2FuZGlkYXRlID8geyBjb25zdW1lcjogeyBzZWxlY3Rpb246IGNvbnN1bWVyLCBjYW5kaWRhdGUgfSB9IDoge30pLFxuICAgIH0pO1xuICAgIHJ1bi50YXJnZXRzID0gcmVzdWx0LnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJlc3VsdC5lcnJvcnM7XG4gICAgaWYgKHJlc3VsdC50aW1pbmdzKSBydW4udGltaW5ncyA9IHJlc3VsdC50aW1pbmdzO1xuICAgIGlmIChyZXN1bHQuY29uc3VtZXIpIHJ1bi5jb25zdW1lciA9IHJlc3VsdC5jb25zdW1lcjtcbiAgfSBlbHNlIHtcbiAgICBta2RpclN5bmMoam9pbihyZXBvcnRzLCBcImhvbWVcIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgIHdyaXRlRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcInRhcmdldHMuanNvblwiKSwgSlNPTi5zdHJpbmdpZnkoW3RhcmdldF0pKTtcbiAgICBjb25zdCBndWVzdFdvcmtzcGFjZSA9IGdpdERpcmVjdG9yeSA/IHdvcmtzcGFjZSA6IFwiL3dvcmtzcGFjZVwiO1xuICAgIGNvbnN0IGluc2lkZSA9IHJlbGF0aXZlKHdvcmtzcGFjZSwgZGlzdHJpYnV0aW9uKTtcbiAgICBjb25zdCBzaGFyZWRSdW50aW1lID0gaW5zaWRlID09PSBcIi4uXCIgfHwgaW5zaWRlLnN0YXJ0c1dpdGgoYC4uJHtzZXB9YCkgfHwgaXNBYnNvbHV0ZShpbnNpZGUpO1xuICAgIGNvbnN0IGd1ZXN0RGlzdHJpYnV0aW9uID0gc2hhcmVkUnVudGltZSA/IFwiL29wdC93b3JrYmVuY2gtcnVudGltZVwiIDogam9pbihndWVzdFdvcmtzcGFjZSwgaW5zaWRlKTtcbiAgICBsZXQgY29udGFpbmVyRXJyb3I6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKFwiZG9ja2VyXCIsIFtcbiAgICAgICAgXCJydW5cIixcbiAgICAgICAgXCItLXJtXCIsXG4gICAgICAgIFwiLS1sYWJlbFwiLFxuICAgICAgICBgd29ya2JlbmNoLmNpLndvcmtzcGFjZT0ke3dvcmtzcGFjZX1gLFxuICAgICAgICBcIi0tbmV0d29yaz1ob3N0XCIsXG4gICAgICAgIFwiLS1jYXAtZHJvcD1BTExcIixcbiAgICAgICAgXCItLXNlY3VyaXR5LW9wdD1uby1uZXctcHJpdmlsZWdlc1wiLFxuICAgICAgICBcIi0tdXNlclwiLFxuICAgICAgICBgJHtTdHJpbmcodWlkKX06JHtTdHJpbmcoZ2lkKX1gLFxuICAgICAgICBcIi0td29ya2RpclwiLFxuICAgICAgICBndWVzdFdvcmtzcGFjZSxcbiAgICAgICAgLi4uKFxuICAgICAgICAgIFtcbiAgICAgICAgICAgIFt3b3Jrc3BhY2UsIGd1ZXN0V29ya3NwYWNlXSxcbiAgICAgICAgICAgIC4uLihnaXREaXJlY3RvcnkgPyBbW2dpdERpcmVjdG9yeSwgZ2l0RGlyZWN0b3J5XSBhcyBjb25zdF0gOiBbXSksXG4gICAgICAgICAgICBbY2FjaGUsIGNhY2hlXSxcbiAgICAgICAgICAgIC4uLihzdG9yYWdlID09PSBjYWNoZSA/IFtdIDogW1tzdG9yYWdlLCBzdG9yYWdlXSBhcyBjb25zdF0pLFxuICAgICAgICAgICAgW3JlcG9ydHMsIFwiL3JlcG9ydHNcIl0sXG4gICAgICAgICAgXSBhcyBjb25zdFxuICAgICAgICApLmZsYXRNYXAoKFtzb3VyY2UsIGRlc3RpbmF0aW9uXSkgPT4ge1xuICAgICAgICAgIHJldHVybiBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtzb3VyY2V9YCwgYGRzdD0ke2Rlc3RpbmF0aW9ufWApXTtcbiAgICAgICAgfSksXG4gICAgICAgIC4uLihzaGFyZWRSdW50aW1lXG4gICAgICAgICAgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtkaXN0cmlidXRpb259YCwgYGRzdD0ke2d1ZXN0RGlzdHJpYnV0aW9ufWAsIFwicmVhZG9ubHlcIildXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihnaXRPYmplY3RzXG4gICAgICAgICAgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtnaXRPYmplY3RzfWAsIGBkc3Q9JHtnaXRPYmplY3RzfWAsIFwicmVhZG9ubHlcIildXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihjYW5kaWRhdGUgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtjYW5kaWRhdGV9YCwgXCJkc3Q9L2NhbmRpZGF0ZVwiLCBcInJlYWRvbmx5XCIpXSA6IFtdKSxcbiAgICAgICAgLi4uT2JqZWN0LmVudHJpZXMoe1xuICAgICAgICAgIC4uLnNoYXJlZCxcbiAgICAgICAgICAuLi5vcGVyYXRpb25FbnZpcm9ubWVudCxcbiAgICAgICAgICBIT01FOiBcIi9yZXBvcnRzL2hvbWVcIixcbiAgICAgICAgICBSVU5ORVJfVEVNUDogXCIvcmVwb3J0c1wiLFxuICAgICAgICAgIFRNUERJUjogXCIvdG1wXCIsXG4gICAgICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBndWVzdERpc3RyaWJ1dGlvbixcbiAgICAgICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiBndWVzdFdvcmtzcGFjZSxcbiAgICAgICAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUUzogXCIvcmVwb3J0cy90YXJnZXRzLmpzb25cIixcbiAgICAgICAgICAuLi4oY2FuZGlkYXRlID8geyBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiBcIi9jYW5kaWRhdGVcIiB9IDoge30pLFxuICAgICAgICAgIC4uLihjb25zdW1lciA/IHsgV09SS0JFTkNIX0NJX0NPTlNVTUVSOiBKU09OLnN0cmluZ2lmeShjb25zdW1lcikgfSA6IHt9KSxcbiAgICAgICAgfSkuZmxhdE1hcCgoW2tleSwgdmFsdWVdKSA9PiBbXCItLWVudlwiLCBgJHtrZXl9PSR7dmFsdWV9YF0pLFxuICAgICAgICByZXF1aXJlZChpbWFnZSwgXCJNaXNzaW5nIHdvcmtlciBpbWFnZVwiKSxcbiAgICAgICAgXCJub2RlXCIsXG4gICAgICAgIGAke2d1ZXN0RGlzdHJpYnV0aW9ufS9zY3JpcHRzL2NpLWxpbnV4L3J1bi5tanNgLFxuICAgICAgXSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnRhaW5lckVycm9yID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICB9XG4gICAgY29uc3QgcmV0dXJuZWQgPSByZWFkV29ya2VyUmVwb3J0KFxuICAgICAgam9pbihyZXBvcnRzLCBcImd1ZXN0LXJlc3VsdHMuanNvblwiKSxcbiAgICAgIFt0YXJnZXQuaWRdLFxuICAgICAgcmVwb3J0cyxcbiAgICAgIFwibmF0aXZlIGNvbnRhaW5lclwiLFxuICAgICAgY29udGFpbmVyRXJyb3IsXG4gICAgKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAocmV0dXJuZWQudGltaW5ncykgcnVuLnRpbWluZ3MgPSByZXR1cm5lZC50aW1pbmdzO1xuICAgIGlmIChyZXR1cm5lZC5jb25zdW1lcikgcnVuLmNvbnN1bWVyID0gcmV0dXJuZWQuY29uc3VtZXI7XG4gIH1cbn0gY2F0Y2ggKGVycm9yKSB7XG4gIHJ1bi5lcnJvcnMucHVzaCh7XG4gICAgcGhhc2U6IFwidGFyZ2V0IGV4ZWN1dGlvbiBvciByZXN1bHRzXCIsXG4gICAgbWVzc2FnZTogZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpLFxuICB9KTtcbn0gZmluYWxseSB7XG4gIHJlcXVpcmVDb25zdW1lckV2aWRlbmNlKHJ1biwgY29uc3VtZXIpO1xuICByZWNvcmRDSVBoYXNlKChydW4udGltaW5ncyA/Pz0gW10pLCBcIndvcmtlciBlbGFwc2VkXCIsIHdvcmtlclN0YXJ0KTtcbiAgd3JpdGVSdW5SZXBvcnQocmVzdWx0cywgcnVuKTtcbn1cbmlmICghcnVuU3VjY2VlZGVkKHJ1bikpIHByb2Nlc3MuZXhpdENvZGUgPSAxO1xuIl0sIm1hcHBpbmdzIjoiO0FBQUE7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLHdCQUF3QjtBQUNqQyxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLFVBQVUsaUJBQWlCO0FBQ3BDLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsV0FBVyxjQUFjLHFCQUFxQjtBQUN2RCxTQUFTLFlBQVksTUFBTSxVQUFVLFdBQVc7QUFDaEQsU0FBUyx3QkFBd0I7QUFDakMsU0FBUyxzQkFBc0IsbUJBQW1CO0FBRWxELFNBQVMsNEJBQTRCO0FBR3JDLE1BQU07QUFBQSxFQUNKO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxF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
