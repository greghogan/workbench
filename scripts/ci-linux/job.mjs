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
const { workspace, distribution, target, operation, reports, image, profile, cache, shared, adapter, uid, gid } = parseCIWorkerRequest(JSON.parse(readFileSync(required(process.argv[2], "Missing worker request path"), "utf8")));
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
    writeFileSync(join(reports, "targets.json"), JSON.stringify([target]));
    const env = {
      ...operationEnvironment,
      RUNNER_TEMP: "/reports",
      WORKBENCH_CI_TARGETS: "/reports/targets.json",
      WORKBENCH_CPU_BUDGET: shared.WORKBENCH_CPU_BUDGET,
      ...shared.WORKBENCH_CPUS === void 0 ? {} : { WORKBENCH_CPUS: shared.WORKBENCH_CPUS }
    };
    let failure;
    try {
      execute(process.execPath, [
        join(distribution, "bin/workbench.mjs"),
        "ci-image-exec",
        profile,
        "--image",
        required(image, "Missing worker image"),
        "--reports",
        reports,
        "--env-json",
        JSON.stringify(env),
        "--",
        "node",
        "{workbench}/scripts/ci-linux/run.mjs"
      ]);
    } catch (error) {
      failure = errorFrom(error);
    }
    const returned = parseRunReport(
      JSON.parse(readFileSync(join(reports, "guest-results.json"), "utf8")),
      [target.id],
      reports
    );
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (failure && runSucceeded(returned)) throw failure;
  } else if (target.kind === "environment") {
    const env = {
      ...process.env,
      ...shared,
      WORKBENCH_PROJECT_ROOT: workspace,
      WORKBENCH_DISTRIBUTION_ROOT: distribution,
      WORKBENCH_CI_DOCKER: adapter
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
      ...operation === void 0 ? {} : { operation }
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
        ...Object.entries({
          ...shared,
          ...operationEnvironment,
          HOME: "/reports/home",
          RUNNER_TEMP: "/reports",
          TMPDIR: "/tmp",
          WORKBENCH_DISTRIBUTION_ROOT: guestDistribution,
          WORKBENCH_PROJECT_ROOT: "/workspace",
          WORKBENCH_CI_TARGETS: "/reports/targets.json"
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgbW91bnRGaWVsZHMgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHsgcmVxdWlyZWQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBqb2luLCByZWxhdGl2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IGV4ZWN1dGVDSVRhcmdldHMgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWV4ZWN1dGlvbi5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1vcGVyYXRpb25zLm1qc1wiO1xuaW1wb3J0IHtcbiAgY3JlYXRlUnVuUmVwb3J0LFxuICBwYXJzZVJ1blJlcG9ydCxcbiAgcnVuU3VjY2VlZGVkLFxuICB3cml0ZVJ1blJlcG9ydCxcbn0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1yZXN1bHRzLm1qc1wiO1xuaW1wb3J0IHsgcGFyc2VDSVdvcmtlclJlcXVlc3QgfSBmcm9tIFwiLi4vLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXdvcmtlci1yZXF1ZXN0Lm1qc1wiO1xuXG4vLyBUaGlzIHByaXZhdGUgcmVxdWVzdCBpcyBjcmVhdGVkIGJ5IHRoZSBjb29yZGluYXRvciBmcm9tIGl0cyBmcm96ZW4gc291cmNlIHNuYXBzaG90LlxuY29uc3QgeyB3b3Jrc3BhY2UsIGRpc3RyaWJ1dGlvbiwgdGFyZ2V0LCBvcGVyYXRpb24sIHJlcG9ydHMsIGltYWdlLCBwcm9maWxlLCBjYWNoZSwgc2hhcmVkLCBhZGFwdGVyLCB1aWQsIGdpZCB9ID1cbiAgcGFyc2VDSVdvcmtlclJlcXVlc3QoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVxdWlyZWQocHJvY2Vzcy5hcmd2WzJdLCBcIk1pc3Npbmcgd29ya2VyIHJlcXVlc3QgcGF0aFwiKSwgXCJ1dGY4XCIpKSk7XG5mdW5jdGlvbiBleGVjdXRlKGNvbW1hbmQ6IHN0cmluZywgYXJnczogcmVhZG9ubHkgc3RyaW5nW10sIGVudiA9IHByb2Nlc3MuZW52KSB7XG4gIGNvbnN0IGNoaWxkID0gc3Bhd25TeW5jKGNvbW1hbmQsIGFyZ3MsIHsgY3dkOiB3b3Jrc3BhY2UsIGVudiwgc3RkaW86IFwiaW5oZXJpdFwiIH0pO1xuICBpZiAoY2hpbGQuZXJyb3IgfHwgY2hpbGQuc3RhdHVzICE9PSAwKSB0aHJvdyBuZXcgRXJyb3IoYCR7Y29tbWFuZH0gZmFpbGVkOiAke1N0cmluZyhjaGlsZC5lcnJvciA/PyBjaGlsZC5zdGF0dXMpfWApO1xufVxuY29uc3Qgb3BlcmF0aW9uRW52aXJvbm1lbnQgPSB7XG4gIC4uLihvcGVyYXRpb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBXT1JLQkVOQ0hfQ0lfT1BFUkFUSU9OOiBvcGVyYXRpb24gfSksXG4gIC4uLihvcGVyYXRpb24gIT09IHVuZGVmaW5lZCAmJiBvcGVyYXRpb24gIT09IENJT3BlcmF0aW9uLkNoZWNrcyA/IHsgV09SS0JFTkNIX0NJX0lOU1RBTExfUFJFUkVRVUlTSVRFUzogXCIxXCIgfSA6IHt9KSxcbn07XG5jb25zdCBydW4gPSBjcmVhdGVSdW5SZXBvcnQoW3RhcmdldC5pZF0sIHJlcG9ydHMpO1xuY29uc3QgcmVzdWx0cyA9IGpvaW4ocmVwb3J0cywgXCJqb2ItcmVzdWx0cy5qc29uXCIpO1xud3JpdGVSdW5SZXBvcnQocmVzdWx0cywgcnVuKTtcbnRyeSB7XG4gIGlmIChwcm9maWxlKSB7XG4gICAgd3JpdGVGaWxlU3luYyhqb2luKHJlcG9ydHMsIFwidGFyZ2V0cy5qc29uXCIpLCBKU09OLnN0cmluZ2lmeShbdGFyZ2V0XSkpO1xuICAgIGNvbnN0IGVudiA9IHtcbiAgICAgIC4uLm9wZXJhdGlvbkVudmlyb25tZW50LFxuICAgICAgUlVOTkVSX1RFTVA6IFwiL3JlcG9ydHNcIixcbiAgICAgIFdPUktCRU5DSF9DSV9UQVJHRVRTOiBcIi9yZXBvcnRzL3RhcmdldHMuanNvblwiLFxuICAgICAgV09SS0JFTkNIX0NQVV9CVURHRVQ6IHNoYXJlZC5XT1JLQkVOQ0hfQ1BVX0JVREdFVCxcbiAgICAgIC4uLihzaGFyZWQuV09SS0JFTkNIX0NQVVMgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBXT1JLQkVOQ0hfQ1BVUzogc2hhcmVkLldPUktCRU5DSF9DUFVTIH0pLFxuICAgIH07XG4gICAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgIFwiY2ktaW1hZ2UtZXhlY1wiLFxuICAgICAgICBwcm9maWxlLFxuICAgICAgICBcIi0taW1hZ2VcIixcbiAgICAgICAgcmVxdWlyZWQoaW1hZ2UsIFwiTWlzc2luZyB3b3JrZXIgaW1hZ2VcIiksXG4gICAgICAgIFwiLS1yZXBvcnRzXCIsXG4gICAgICAgIHJlcG9ydHMsXG4gICAgICAgIFwiLS1lbnYtanNvblwiLFxuICAgICAgICBKU09OLnN0cmluZ2lmeShlbnYpLFxuICAgICAgICBcIi0tXCIsXG4gICAgICAgIFwibm9kZVwiLFxuICAgICAgICBcInt3b3JrYmVuY2h9L3NjcmlwdHMvY2ktbGludXgvcnVuLm1qc1wiLFxuICAgICAgXSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWx1cmUgPSBlcnJvckZyb20oZXJyb3IpO1xuICAgIH1cbiAgICBjb25zdCByZXR1cm5lZCA9IHBhcnNlUnVuUmVwb3J0KFxuICAgICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcImd1ZXN0LXJlc3VsdHMuanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgICAgIFt0YXJnZXQuaWRdLFxuICAgICAgcmVwb3J0cyxcbiAgICApO1xuICAgIHJ1bi50YXJnZXRzID0gcmV0dXJuZWQudGFyZ2V0cztcbiAgICBydW4uZXJyb3JzID0gcmV0dXJuZWQuZXJyb3JzO1xuICAgIGlmIChmYWlsdXJlICYmIHJ1blN1Y2NlZWRlZChyZXR1cm5lZCkpIHRocm93IGZhaWx1cmU7XG4gIH0gZWxzZSBpZiAodGFyZ2V0LmtpbmQgPT09IFwiZW52aXJvbm1lbnRcIikge1xuICAgIGNvbnN0IGVudiA9IHtcbiAgICAgIC4uLnByb2Nlc3MuZW52LFxuICAgICAgLi4uc2hhcmVkLFxuICAgICAgV09SS0JFTkNIX1BST0pFQ1RfUk9PVDogd29ya3NwYWNlLFxuICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBkaXN0cmlidXRpb24sXG4gICAgICBXT1JLQkVOQ0hfQ0lfRE9DS0VSOiBhZGFwdGVyLFxuICAgIH07XG4gICAgaWYgKHRhcmdldC5lbnZpcm9ubWVudCA9PT0gXCJkZXZjb250YWluZXJcIilcbiAgICAgIGV4ZWN1dGUocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tZGV2Y29udGFpbmVyXCJdLCBlbnYpO1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGV4ZWN1dGVDSVRhcmdldHMoe1xuICAgICAgdGFyZ2V0czogW3RhcmdldF0sXG4gICAgICB3b3Jrc3BhY2UsXG4gICAgICBkaXN0cmlidXRpb24sXG4gICAgICByZXBvcnRzLFxuICAgICAgcmVzdWx0RmlsZTogcmVzdWx0cyxcbiAgICAgIGVudixcbiAgICAgIC4uLihvcGVyYXRpb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBvcGVyYXRpb24gfSksXG4gICAgfSk7XG4gICAgcnVuLnRhcmdldHMgPSByZXN1bHQudGFyZ2V0cztcbiAgICBydW4uZXJyb3JzID0gcmVzdWx0LmVycm9ycztcbiAgfSBlbHNlIHtcbiAgICBta2RpclN5bmMoam9pbihyZXBvcnRzLCBcImhvbWVcIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgIHdyaXRlRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcInRhcmdldHMuanNvblwiKSwgSlNPTi5zdHJpbmdpZnkoW3RhcmdldF0pKTtcbiAgICBjb25zdCBndWVzdERpc3RyaWJ1dGlvbiA9IGAvd29ya3NwYWNlLyR7cmVsYXRpdmUod29ya3NwYWNlLCBkaXN0cmlidXRpb24pfWA7XG4gICAgbGV0IGNvbnRhaW5lckVycm9yOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgZXhlY3V0ZShcImRvY2tlclwiLCBbXG4gICAgICAgIFwicnVuXCIsXG4gICAgICAgIFwiLS1ybVwiLFxuICAgICAgICBcIi0tbGFiZWxcIixcbiAgICAgICAgYHdvcmtiZW5jaC5jaS53b3Jrc3BhY2U9JHt3b3Jrc3BhY2V9YCxcbiAgICAgICAgXCItLW5ldHdvcms9aG9zdFwiLFxuICAgICAgICBcIi0tY2FwLWRyb3A9QUxMXCIsXG4gICAgICAgIFwiLS1zZWN1cml0eS1vcHQ9bm8tbmV3LXByaXZpbGVnZXNcIixcbiAgICAgICAgXCItLXVzZXJcIixcbiAgICAgICAgYCR7U3RyaW5nKHVpZCl9OiR7U3RyaW5nKGdpZCl9YCxcbiAgICAgICAgXCItLXdvcmtkaXJcIixcbiAgICAgICAgXCIvd29ya3NwYWNlXCIsXG4gICAgICAgIC4uLihcbiAgICAgICAgICBbXG4gICAgICAgICAgICBbd29ya3NwYWNlLCBcIi93b3Jrc3BhY2VcIl0sXG4gICAgICAgICAgICBbY2FjaGUsIGNhY2hlXSxcbiAgICAgICAgICAgIFtyZXBvcnRzLCBcIi9yZXBvcnRzXCJdLFxuICAgICAgICAgIF0gYXMgY29uc3RcbiAgICAgICAgKS5mbGF0TWFwKChbc291cmNlLCBkZXN0aW5hdGlvbl0pID0+IHtcbiAgICAgICAgICByZXR1cm4gW1wiLS1tb3VudFwiLCBtb3VudEZpZWxkcyhcInR5cGU9YmluZFwiLCBgc3JjPSR7c291cmNlfWAsIGBkc3Q9JHtkZXN0aW5hdGlvbn1gKV07XG4gICAgICAgIH0pLFxuICAgICAgICAuLi5PYmplY3QuZW50cmllcyh7XG4gICAgICAgICAgLi4uc2hhcmVkLFxuICAgICAgICAgIC4uLm9wZXJhdGlvbkVudmlyb25tZW50LFxuICAgICAgICAgIEhPTUU6IFwiL3JlcG9ydHMvaG9tZVwiLFxuICAgICAgICAgIFJVTk5FUl9URU1QOiBcIi9yZXBvcnRzXCIsXG4gICAgICAgICAgVE1QRElSOiBcIi90bXBcIixcbiAgICAgICAgICBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGd1ZXN0RGlzdHJpYnV0aW9uLFxuICAgICAgICAgIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IFwiL3dvcmtzcGFjZVwiLFxuICAgICAgICAgIFdPUktCRU5DSF9DSV9UQVJHRVRTOiBcIi9yZXBvcnRzL3RhcmdldHMuanNvblwiLFxuICAgICAgICB9KS5mbGF0TWFwKChba2V5LCB2YWx1ZV0pID0+IFtcIi0tZW52XCIsIGAke2tleX09JHt2YWx1ZX1gXSksXG4gICAgICAgIHJlcXVpcmVkKGltYWdlLCBcIk1pc3Npbmcgd29ya2VyIGltYWdlXCIpLFxuICAgICAgICBcIm5vZGVcIixcbiAgICAgICAgYCR7Z3Vlc3REaXN0cmlidXRpb259L3NjcmlwdHMvY2ktbGludXgvcnVuLm1qc2AsXG4gICAgICBdKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgY29udGFpbmVyRXJyb3IgPSBlcnJvckZyb20oZXJyb3IpO1xuICAgIH1cbiAgICBjb25zdCByZXR1cm5lZCA9IHBhcnNlUnVuUmVwb3J0KFxuICAgICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcImd1ZXN0LXJlc3VsdHMuanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgICAgIFt0YXJnZXQuaWRdLFxuICAgICAgcmVwb3J0cyxcbiAgICApO1xuICAgIHJ1bi50YXJnZXRzID0gcmV0dXJuZWQudGFyZ2V0cztcbiAgICBydW4uZXJyb3JzID0gcmV0dXJuZWQuZXJyb3JzO1xuICAgIGlmIChjb250YWluZXJFcnJvciAmJiAocnVuU3VjY2VlZGVkKHJldHVybmVkKSB8fCByZXR1cm5lZC50YXJnZXRzLnNvbWUoKHJlc3VsdCkgPT4gcmVzdWx0LmZpbmlzaGVkID09PSB1bmRlZmluZWQpKSlcbiAgICAgIHRocm93IGNvbnRhaW5lckVycm9yO1xuICB9XG59IGNhdGNoIChlcnJvcikge1xuICBydW4uZXJyb3JzLnB1c2goe1xuICAgIHBoYXNlOiBcInRhcmdldCBleGVjdXRpb24gb3IgcmVzdWx0c1wiLFxuICAgIG1lc3NhZ2U6IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKSxcbiAgfSk7XG59IGZpbmFsbHkge1xuICB3cml0ZVJ1blJlcG9ydChyZXN1bHRzLCBydW4pO1xufVxuaWYgKCFydW5TdWNjZWVkZWQocnVuKSkgcHJvY2Vzcy5leGl0Q29kZSA9IDE7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLFVBQVUsaUJBQWlCO0FBQ3BDLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsV0FBVyxjQUFjLHFCQUFxQjtBQUN2RCxTQUFTLE1BQU0sZ0JBQWdCO0FBQy9CLFNBQVMsd0JBQXdCO0FBQ2pDLFNBQVMsbUJBQW1CO0FBQzVCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLDRCQUE0QjtBQUdyQyxNQUFNLEVBQUUsV0FBVyxjQUFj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T0FBTztBQUNkLHVCQUFpQixVQUFVLEtBQUs7QUFBQSxJQUNsQztBQUNBLFVBQU0sV0FBVztBQUFBLE1BQ2YsS0FBSyxNQUFNLGFBQWEsS0FBSyxTQUFTLG9CQUFvQixHQUFHLE1BQU0sQ0FBQztBQUFBLE1BQ3BFLENBQUMsT0FBTyxFQUFFO0FBQUEsTUFDVjtBQUFBLElBQ0Y7QUFDQSxRQUFJLFVBQVUsU0FBUztBQUN2QixRQUFJLFNBQVMsU0FBUztBQUN0QixRQUFJLG1CQUFtQixhQUFhLFFBQVEsS0FBSyxTQUFTLFFBQVEsS0FBSyxDQUFDLFdBQVcsT0FBTyxhQUFhLE1BQVM7QUFDOUcsWUFBTTtBQUFBLEVBQ1Y7QUFDRixTQUFTLE9BQU87QUFDZCxNQUFJLE9BQU8sS0FBSztBQUFBLElBQ2QsT0FBTztBQUFBLElBQ1AsU0FBUyxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLO0FBQUEsRUFDaEUsQ0FBQztBQUNILFVBQUU7QUFDQSxpQkFBZSxTQUFTLEdBQUc7QUFDN0I7QUFDQSxJQUFJLENBQUMsYUFBYSxHQUFHLEVBQUcsU0FBUSxXQUFXOyIsIm5hbWVzIjpbXSwiZmlsZSI6InNjcmlwdHMvY2ktbGludXgvam9iLm1qcyJ9
