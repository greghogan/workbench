// Generated from job.mts; edit the TypeScript source.
import { mountFields } from "../../app/src/core/execution/environments/managed/managed-contract.mjs";
import { required, errorFrom } from "../../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { executeCITargets } from "../../app/src/core/execution/ci/support/ci-execution.mjs";
import { CIOperation } from "../../app/src/core/execution/ci/support/ci-operations.mjs";
import {
  createRunReport,
  parseRunReport,
  runSucceeded,
  writeRunReport
} from "../../app/src/core/execution/ci/support/ci-results.mjs";
import { parseCIWorkerRequest } from "../../app/src/core/execution/ci/support/ci-worker-request.mjs";
const {
  workspace,
  distribution,
  target,
  operation,
  reports,
  image,
  profile,
  candidate,
  cache,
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
          ...candidate === void 0 ? [] : ["--candidate", candidate]
        ],
        { ...process.env, ...shared }
      );
    } catch (error) {
      failure = errorFrom(error);
    }
    const returned = parseRunReport(JSON.parse(readFileSync(results, "utf8")), [target.id], reports);
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (failure && (runSucceeded(returned) || returned.targets.some((result) => result.finished === void 0)))
      throw failure;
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
      installPrerequisites: operation === CIOperation.Integration
    });
    run.targets = result.targets;
    run.errors = result.errors;
  } else {
    mkdirSync(join(reports, "home"), { recursive: true });
    writeFileSync(join(reports, "targets.json"), JSON.stringify([target]));
    const guestDistribution = `/workspace/${relative(workspace, distribution)}`;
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
        "/workspace",
        ...[
          [workspace, "/workspace"],
          [cache, cache],
          [reports, "/reports"]
        ].flatMap(([source, destination]) => {
          return ["--mount", mountFields("type=bind", `src=${source}`, `dst=${destination}`)];
        }),
        ...candidate ? ["--mount", mountFields("type=bind", `src=${candidate}`, "dst=/candidate", "readonly")] : [],
        ...Object.entries({
          ...shared,
          ...operationEnvironment,
          HOME: "/reports/home",
          RUNNER_TEMP: "/reports",
          TMPDIR: "/tmp",
          WORKBENCH_DISTRIBUTION_ROOT: guestDistribution,
          WORKBENCH_PROJECT_ROOT: "/workspace",
          WORKBENCH_CI_TARGETS: "/reports/targets.json",
          ...candidate ? { WORKBENCH_CI_CANDIDATE: "/candidate" } : {}
        }).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
        required(image, "Missing worker image"),
        "node",
        `${guestDistribution}/scripts/ci-linux/run.mjs`
      ]);
    } catch (error) {
      containerError = errorFrom(error);
    }
    const returned = parseRunReport(
      JSON.parse(readFileSync(join(reports, "guest-results.json"), "utf8")),
      [target.id],
      reports
    );
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (containerError && (runSucceeded(returned) || returned.targets.some((result) => result.finished === void 0)))
      throw containerError;
  }
} catch (error) {
  run.errors.push({
    phase: "target execution or results",
    message: error instanceof Error ? error.message : String(error)
  });
} finally {
  writeRunReport(results, run);
}
if (!runSucceeded(run)) process.exitCode = 1;
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgbW91bnRGaWVsZHMgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHsgcmVxdWlyZWQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBqb2luLCByZWxhdGl2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IGV4ZWN1dGVDSVRhcmdldHMgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWV4ZWN1dGlvbi5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1vcGVyYXRpb25zLm1qc1wiO1xuaW1wb3J0IHtcbiAgY3JlYXRlUnVuUmVwb3J0LFxuICBwYXJzZVJ1blJlcG9ydCxcbiAgcnVuU3VjY2VlZGVkLFxuICB3cml0ZVJ1blJlcG9ydCxcbn0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1yZXN1bHRzLm1qc1wiO1xuaW1wb3J0IHsgcGFyc2VDSVdvcmtlclJlcXVlc3QgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXdvcmtlci1yZXF1ZXN0Lm1qc1wiO1xuXG4vLyBUaGlzIHByaXZhdGUgcmVxdWVzdCBpcyBjcmVhdGVkIGJ5IHRoZSBjb29yZGluYXRvciBmcm9tIGl0cyBmcm96ZW4gc291cmNlIHNuYXBzaG90LlxuY29uc3Qge1xuICB3b3Jrc3BhY2UsXG4gIGRpc3RyaWJ1dGlvbixcbiAgdGFyZ2V0LFxuICBvcGVyYXRpb24sXG4gIHJlcG9ydHMsXG4gIGltYWdlLFxuICBwcm9maWxlLFxuICBjYW5kaWRhdGUsXG4gIGNhY2hlLFxuICBzaGFyZWQsXG4gIGFkYXB0ZXIsXG4gIHVpZCxcbiAgZ2lkLFxufSA9IHBhcnNlQ0lXb3JrZXJSZXF1ZXN0KEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKHJlcXVpcmVkKHByb2Nlc3MuYXJndlsyXSwgXCJNaXNzaW5nIHdvcmtlciByZXF1ZXN0IHBhdGhcIiksIFwidXRmOFwiKSkpO1xuZnVuY3Rpb24gZXhlY3V0ZShjb21tYW5kOiBzdHJpbmcsIGFyZ3M6IHJlYWRvbmx5IHN0cmluZ1tdLCBlbnYgPSBwcm9jZXNzLmVudikge1xuICBjb25zdCBjaGlsZCA9IHNwYXduU3luYyhjb21tYW5kLCBhcmdzLCB7IGN3ZDogd29ya3NwYWNlLCBlbnYsIHN0ZGlvOiBcImluaGVyaXRcIiB9KTtcbiAgaWYgKGNoaWxkLmVycm9yIHx8IGNoaWxkLnN0YXR1cyAhPT0gMCkgdGhyb3cgbmV3IEVycm9yKGAke2NvbW1hbmR9IGZhaWxlZDogJHtTdHJpbmcoY2hpbGQuZXJyb3IgPz8gY2hpbGQuc3RhdHVzKX1gKTtcbn1cbmNvbnN0IG9wZXJhdGlvbkVudmlyb25tZW50ID0ge1xuICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgV09SS0JFTkNIX0NJX09QRVJBVElPTjogb3BlcmF0aW9uIH0pLFxuICAuLi4ob3BlcmF0aW9uICE9PSB1bmRlZmluZWQgJiYgb3BlcmF0aW9uICE9PSBDSU9wZXJhdGlvbi5DaGVja3MgPyB7IFdPUktCRU5DSF9DSV9JTlNUQUxMX1BSRVJFUVVJU0lURVM6IFwiMVwiIH0gOiB7fSksXG59O1xuY29uc3QgcnVuID0gY3JlYXRlUnVuUmVwb3J0KFt0YXJnZXQuaWRdLCByZXBvcnRzKTtcbmNvbnN0IHJlc3VsdHMgPSBqb2luKHJlcG9ydHMsIFwiam9iLXJlc3VsdHMuanNvblwiKTtcbndyaXRlUnVuUmVwb3J0KHJlc3VsdHMsIHJ1bik7XG50cnkge1xuICBpZiAocHJvZmlsZSkge1xuICAgIGNvbnN0IHNlbGVjdGlvbiA9IGpvaW4ocmVwb3J0cywgXCJ0YXJnZXRzLmpzb25cIik7XG4gICAgd3JpdGVGaWxlU3luYyhzZWxlY3Rpb24sIEpTT04uc3RyaW5naWZ5KFt0YXJnZXRdKSk7XG4gICAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKFxuICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICBbXG4gICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgXCJjaS1pbWFnZS1qb2JcIixcbiAgICAgICAgICBwcm9maWxlLFxuICAgICAgICAgIFwiLS1sb2NhbC1pbWFnZVwiLFxuICAgICAgICAgIHJlcXVpcmVkKGltYWdlLCBcIk1pc3Npbmcgd29ya2VyIGltYWdlXCIpLFxuICAgICAgICAgIFwiLS10YXJnZXRzXCIsXG4gICAgICAgICAgc2VsZWN0aW9uLFxuICAgICAgICAgIFwiLS1yZXBvcnRzXCIsXG4gICAgICAgICAgcmVwb3J0cyxcbiAgICAgICAgICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyBbXSA6IFtcIi0tb3BlcmF0aW9uXCIsIG9wZXJhdGlvbl0pLFxuICAgICAgICAgIC4uLihjYW5kaWRhdGUgPT09IHVuZGVmaW5lZCA/IFtdIDogW1wiLS1jYW5kaWRhdGVcIiwgY2FuZGlkYXRlXSksXG4gICAgICAgIF0sXG4gICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIC4uLnNoYXJlZCB9LFxuICAgICAgKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbHVyZSA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgfVxuICAgIGNvbnN0IHJldHVybmVkID0gcGFyc2VSdW5SZXBvcnQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVzdWx0cywgXCJ1dGY4XCIpKSwgW3RhcmdldC5pZF0sIHJlcG9ydHMpO1xuICAgIHJ1bi50YXJnZXRzID0gcmV0dXJuZWQudGFyZ2V0cztcbiAgICBydW4uZXJyb3JzID0gcmV0dXJuZWQuZXJyb3JzO1xuICAgIGlmIChmYWlsdXJlICYmIChydW5TdWNjZWVkZWQocmV0dXJuZWQpIHx8IHJldHVybmVkLnRhcmdldHMuc29tZSgocmVzdWx0KSA9PiByZXN1bHQuZmluaXNoZWQgPT09IHVuZGVmaW5lZCkpKVxuICAgICAgdGhyb3cgZmFpbHVyZTtcbiAgfSBlbHNlIGlmICh0YXJnZXQua2luZCA9PT0gXCJlbnZpcm9ubWVudFwiIHx8IG9wZXJhdGlvbiA9PT0gQ0lPcGVyYXRpb24uSW50ZWdyYXRpb24pIHtcbiAgICBjb25zdCBlbnYgPSB7XG4gICAgICAuLi5wcm9jZXNzLmVudixcbiAgICAgIC4uLnNoYXJlZCxcbiAgICAgIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IHdvcmtzcGFjZSxcbiAgICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogZGlzdHJpYnV0aW9uLFxuICAgICAgV09SS0JFTkNIX0NJX0RPQ0tFUjogYWRhcHRlcixcbiAgICAgIC4uLihjYW5kaWRhdGUgPyB7IFdPUktCRU5DSF9DSV9DQU5ESURBVEU6IGNhbmRpZGF0ZSB9IDoge30pLFxuICAgIH07XG4gICAgaWYgKHRhcmdldC5lbnZpcm9ubWVudCA9PT0gXCJkZXZjb250YWluZXJcIilcbiAgICAgIGV4ZWN1dGUocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tZGV2Y29udGFpbmVyXCJdLCBlbnYpO1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGV4ZWN1dGVDSVRhcmdldHMoe1xuICAgICAgdGFyZ2V0czogW3RhcmdldF0sXG4gICAgICB3b3Jrc3BhY2UsXG4gICAgICBkaXN0cmlidXRpb24sXG4gICAgICByZXBvcnRzLFxuICAgICAgcmVzdWx0RmlsZTogcmVzdWx0cyxcbiAgICAgIGVudixcbiAgICAgIC4uLihvcGVyYXRpb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBvcGVyYXRpb24gfSksXG4gICAgICBpbnN0YWxsUHJlcmVxdWlzaXRlczogb3BlcmF0aW9uID09PSBDSU9wZXJhdGlvbi5JbnRlZ3JhdGlvbixcbiAgICB9KTtcbiAgICBydW4udGFyZ2V0cyA9IHJlc3VsdC50YXJnZXRzO1xuICAgIHJ1bi5lcnJvcnMgPSByZXN1bHQuZXJyb3JzO1xuICB9IGVsc2Uge1xuICAgIG1rZGlyU3luYyhqb2luKHJlcG9ydHMsIFwiaG9tZVwiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgd3JpdGVGaWxlU3luYyhqb2luKHJlcG9ydHMsIFwidGFyZ2V0cy5qc29uXCIpLCBKU09OLnN0cmluZ2lmeShbdGFyZ2V0XSkpO1xuICAgIGNvbnN0IGd1ZXN0RGlzdHJpYnV0aW9uID0gYC93b3Jrc3BhY2UvJHtyZWxhdGl2ZSh3b3Jrc3BhY2UsIGRpc3RyaWJ1dGlvbil9YDtcbiAgICBsZXQgY29udGFpbmVyRXJyb3I6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKFwiZG9ja2VyXCIsIFtcbiAgICAgICAgXCJydW5cIixcbiAgICAgICAgXCItLXJtXCIsXG4gICAgICAgIFwiLS1sYWJlbFwiLFxuICAgICAgICBgd29ya2JlbmNoLmNpLndvcmtzcGFjZT0ke3dvcmtzcGFjZX1gLFxuICAgICAgICBcIi0tbmV0d29yaz1ob3N0XCIsXG4gICAgICAgIFwiLS1jYXAtZHJvcD1BTExcIixcbiAgICAgICAgXCItLXNlY3VyaXR5LW9wdD1uby1uZXctcHJpdmlsZWdlc1wiLFxuICAgICAgICBcIi0tdXNlclwiLFxuICAgICAgICBgJHtTdHJpbmcodWlkKX06JHtTdHJpbmcoZ2lkKX1gLFxuICAgICAgICBcIi0td29ya2RpclwiLFxuICAgICAgICBcIi93b3Jrc3BhY2VcIixcbiAgICAgICAgLi4uKFxuICAgICAgICAgIFtcbiAgICAgICAgICAgIFt3b3Jrc3BhY2UsIFwiL3dvcmtzcGFjZVwiXSxcbiAgICAgICAgICAgIFtjYWNoZSwgY2FjaGVdLFxuICAgICAgICAgICAgW3JlcG9ydHMsIFwiL3JlcG9ydHNcIl0sXG4gICAgICAgICAgXSBhcyBjb25zdFxuICAgICAgICApLmZsYXRNYXAoKFtzb3VyY2UsIGRlc3RpbmF0aW9uXSkgPT4ge1xuICAgICAgICAgIHJldHVybiBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtzb3VyY2V9YCwgYGRzdD0ke2Rlc3RpbmF0aW9ufWApXTtcbiAgICAgICAgfSksXG4gICAgICAgIC4uLihjYW5kaWRhdGUgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtjYW5kaWRhdGV9YCwgXCJkc3Q9L2NhbmRpZGF0ZVwiLCBcInJlYWRvbmx5XCIpXSA6IFtdKSxcbiAgICAgICAgLi4uT2JqZWN0LmVudHJpZXMoe1xuICAgICAgICAgIC4uLnNoYXJlZCxcbiAgICAgICAgICAuLi5vcGVyYXRpb25FbnZpcm9ubWVudCxcbiAgICAgICAgICBIT01FOiBcIi9yZXBvcnRzL2hvbWVcIixcbiAgICAgICAgICBSVU5ORVJfVEVNUDogXCIvcmVwb3J0c1wiLFxuICAgICAgICAgIFRNUERJUjogXCIvdG1wXCIsXG4gICAgICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBndWVzdERpc3RyaWJ1dGlvbixcbiAgICAgICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiBcIi93b3Jrc3BhY2VcIixcbiAgICAgICAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUUzogXCIvcmVwb3J0cy90YXJnZXRzLmpzb25cIixcbiAgICAgICAgICAuLi4oY2FuZGlkYXRlID8geyBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiBcIi9jYW5kaWRhdGVcIiB9IDoge30pLFxuICAgICAgICB9KS5mbGF0TWFwKChba2V5LCB2YWx1ZV0pID0+IFtcIi0tZW52XCIsIGAke2tleX09JHt2YWx1ZX1gXSksXG4gICAgICAgIHJlcXVpcmVkKGltYWdlLCBcIk1pc3Npbmcgd29ya2VyIGltYWdlXCIpLFxuICAgICAgICBcIm5vZGVcIixcbiAgICAgICAgYCR7Z3Vlc3REaXN0cmlidXRpb259L3NjcmlwdHMvY2ktbGludXgvcnVuLm1qc2AsXG4gICAgICBdKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgY29udGFpbmVyRXJyb3IgPSBlcnJvckZyb20oZXJyb3IpO1xuICAgIH1cbiAgICBjb25zdCByZXR1cm5lZCA9IHBhcnNlUnVuUmVwb3J0KFxuICAgICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcImd1ZXN0LXJlc3VsdHMuanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgICAgIFt0YXJnZXQuaWRdLFxuICAgICAgcmVwb3J0cyxcbiAgICApO1xuICAgIHJ1bi50YXJnZXRzID0gcmV0dXJuZWQudGFyZ2V0cztcbiAgICBydW4uZXJyb3JzID0gcmV0dXJuZWQuZXJyb3JzO1xuICAgIGlmIChjb250YWluZXJFcnJvciAmJiAocnVuU3VjY2VlZGVkKHJldHVybmVkKSB8fCByZXR1cm5lZC50YXJnZXRzLnNvbWUoKHJlc3VsdCkgPT4gcmVzdWx0LmZpbmlzaGVkID09PSB1bmRlZmluZWQpKSlcbiAgICAgIHRocm93IGNvbnRhaW5lckVycm9yO1xuICB9XG59IGNhdGNoIChlcnJvcikge1xuICBydW4uZXJyb3JzLnB1c2goe1xuICAgIHBoYXNlOiBcInRhcmdldCBleGVjdXRpb24gb3IgcmVzdWx0c1wiLFxuICAgIG1lc3NhZ2U6IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKSxcbiAgfSk7XG59IGZpbmFsbHkge1xuICB3cml0ZVJ1blJlcG9ydChyZXN1bHRzLCBydW4pO1xufVxuaWYgKCFydW5TdWNjZWVkZWQocnVuKSkgcHJvY2Vzcy5leGl0Q29kZSA9IDE7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLFVBQVUsaUJBQWlCO0FBQ3BDLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsV0FBVyxjQUFjLHFCQUFxQjtBQUN2RCxTQUFTLE1BQU0sZ0JBQWdCO0FBQy9CLFNBQVMsd0JBQXdCO0FBQ2pDLFNBQVMsbUJBQW1CO0FBQzVCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLDRCQUE0QjtBQUdyQyxNQUFNO0FBQUEsRUFDSjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUNGLElBQUkscUJBQXFCLEtBQUssTUFBTSxhQUFhLFNBQVMsUUFBUSxLQUFLLENBQUMsR0FBRyw2QkFBNkIsR0FBRyxNQUFNLENBQUMsQ0FBQztBQUNuSCxTQUFTLFFBQVEsU0FBaUIsTUFBeUIsTUFBTSxRQUFRLEtBQUs7QUFDNUUsUUFBTSxRQUFRLFVBQVUsU0FBUyxNQUFNLEVBQUUsS0FBSyxXQUFXLEtBQUssT0FBTyxVQUFVLENBQUM7QUFDaEYsTUFBSSxNQUFNLFNBQVMsTUFBTSxXQUFXLEVBQUcsT0FBTSxJQUFJLE1BQU0sR0FBRyxPQUFPLFlBQVksT0FBTyxNQUFNLFNBQVMsTUFBTSxNQUFNLENBQUMsRUFBRTtBQUNwSDtBQUNBLE1BQU0sdUJBQXVCO0FBQUEsRUFDM0IsR0FBSSxjQUFjLFNBQVksQ0FBQyxJQUFJLEVBQUUsd0JBQXdCLFVBQVU7QUFBQSxFQUN2RSxHQUFJLGNBQWMsVUFBYSxjQUFjLFlBQVksU0FBUyxFQUFFLG9DQUFvQyxJQUFJLElBQUksQ0FBQztBQUNuSDtBQUNBLE1BQU0sTUFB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QSxRQUN0QixFQUNBLFFBQVEsQ0FBQyxDQUFDLFFBQVEsV0FBVyxNQUFNO0FBQ25DLGlCQUFPLENBQUMsV0FBVyxZQUFZLGFBQWEsT0FBTyxNQUFNLElBQUksT0FBTyxXQUFXLEVBQUUsQ0FBQztBQUFBLFFBQ3BGLENBQUM7QUFBQSxRQUNELEdBQUksWUFBWSxDQUFDLFdBQVcsWUFBWSxhQUFhLE9BQU8sU0FBUyxJQUFJLGtCQUFrQixVQUFVLENBQUMsSUFBSSxDQUFDO0FBQUEsUUFDM0csR0FBRyxPQUFPLFFBQVE7QUFBQSxVQUNoQixHQUFHO0FBQUEsVUFDSCxHQUFHO0FBQUEsVUFDSCxNQUFNO0FBQUEsVUFDTixhQUFhO0FBQUEsVUFDYixRQUFRO0FBQUEsVUFDUiw2QkFBNkI7QUFBQSxVQUM3Qix3QkFBd0I7QUFBQSxVQUN4QixzQkFBc0I7QUFBQSxVQUN0QixHQUFJLFlBQVksRUFBRSx3QkFBd0IsYUFBYSxJQUFJLENBQUM7QUFBQSxRQUM5RCxDQUFDLEVBQUUsUUFBUSxDQUFDLENBQUMsS0FBSyxLQUFLLE1BQU0sQ0FBQyxTQUFTLEdBQUcsR0FBRyxJQUFJLEtBQUssRUFBRSxDQUFDO0FBQUEsUUFDekQsU0FBUyxPQUFPLHNCQUFzQjtBQUFBLFFBQ3RDO0FBQUEsUUFDQSxHQUFHLGlCQUFpQjtBQUFBLE1BQ3RCLENBQUM7QUFBQSxJQUNILFNBQVMsT0FBTztBQUNkLHVCQUFpQixVQUFVLEtBQUs7QUFBQSxJQUNsQztBQUNBLFVBQU0sV0FBVztBQUFBLE1BQ2YsS0FBSyxNQUFNLGFBQWEsS0FBSyxTQUFTLG9CQUFvQixHQUFHLE1BQU0sQ0FBQztBQUFBLE1BQ3BFLENBQUMsT0FBTyxFQUFFO0FBQUEsTUFDVjtBQUFBLElBQ0Y7QUFDQSxRQUFJLFVBQVUsU0FBUztBQUN2QixRQUFJLFNBQVMsU0FBUztBQUN0QixRQUFJLG1CQUFtQixhQUFhLFFBQVEsS0FBSyxTQUFTLFFBQVEsS0FBSyxDQUFDLFdBQVcsT0FBTyxhQUFhLE1BQVM7QUFDOUcsWUFBTTtBQUFBLEVBQ1Y7QUFDRixTQUFTLE9BQU87QUFDZCxNQUFJLE9BQU8sS0FBSztBQUFBLElBQ2QsT0FBTztBQUFBLElBQ1AsU0FBUyxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLO0FBQUEsRUFDaEUsQ0FBQztBQUNILFVBQUU7QUFDQSxpQkFBZSxTQUFTLEdBQUc7QUFDN0I7QUFDQSxJQUFJLENBQUMsYUFBYSxHQUFHLEVBQUcsU0FBUSxXQUFXOyIsIm5hbWVzIjpbXSwiZmlsZSI6InNjcmlwdHMvY2ktbGludXgvam9iLm1qcyJ9
