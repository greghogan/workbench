// Generated from job.mts; edit the TypeScript source.
import { mountFields } from "../managed-contract.mjs";
import { required, errorFrom } from "../values.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { executeCITargets } from "../ci-execution.mjs";
import { CIOperation } from "../ci-operations.mjs";
import { createRunReport, parseRunReport, runSucceeded, writeRunReport } from "../ci-results.mjs";
import { parseCIWorkerRequest } from "../ci-worker-request.mjs";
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgbW91bnRGaWVsZHMgfSBmcm9tIFwiLi4vbWFuYWdlZC1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IHJlcXVpcmVkLCBlcnJvckZyb20gfSBmcm9tIFwiLi4vdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgc3Bhd25TeW5jIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHsgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiwgcmVsYXRpdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBleGVjdXRlQ0lUYXJnZXRzIH0gZnJvbSBcIi4uL2NpLWV4ZWN1dGlvbi5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uIH0gZnJvbSBcIi4uL2NpLW9wZXJhdGlvbnMubWpzXCI7XG5pbXBvcnQgeyBjcmVhdGVSdW5SZXBvcnQsIHBhcnNlUnVuUmVwb3J0LCBydW5TdWNjZWVkZWQsIHdyaXRlUnVuUmVwb3J0IH0gZnJvbSBcIi4uL2NpLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBwYXJzZUNJV29ya2VyUmVxdWVzdCB9IGZyb20gXCIuLi9jaS13b3JrZXItcmVxdWVzdC5tanNcIjtcblxuLy8gVGhpcyBwcml2YXRlIHJlcXVlc3QgaXMgY3JlYXRlZCBieSB0aGUgY29vcmRpbmF0b3IgZnJvbSBpdHMgZnJvemVuIHNvdXJjZSBzbmFwc2hvdC5cbmNvbnN0IHsgd29ya3NwYWNlLCBkaXN0cmlidXRpb24sIHRhcmdldCwgb3BlcmF0aW9uLCByZXBvcnRzLCBpbWFnZSwgcHJvZmlsZSwgY2FjaGUsIHNoYXJlZCwgYWRhcHRlciwgdWlkLCBnaWQgfSA9XG4gIHBhcnNlQ0lXb3JrZXJSZXF1ZXN0KEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKHJlcXVpcmVkKHByb2Nlc3MuYXJndlsyXSwgXCJNaXNzaW5nIHdvcmtlciByZXF1ZXN0IHBhdGhcIiksIFwidXRmOFwiKSkpO1xuZnVuY3Rpb24gZXhlY3V0ZShjb21tYW5kOiBzdHJpbmcsIGFyZ3M6IHJlYWRvbmx5IHN0cmluZ1tdLCBlbnYgPSBwcm9jZXNzLmVudikge1xuICBjb25zdCBjaGlsZCA9IHNwYXduU3luYyhjb21tYW5kLCBhcmdzLCB7IGN3ZDogd29ya3NwYWNlLCBlbnYsIHN0ZGlvOiBcImluaGVyaXRcIiB9KTtcbiAgaWYgKGNoaWxkLmVycm9yIHx8IGNoaWxkLnN0YXR1cyAhPT0gMCkgdGhyb3cgbmV3IEVycm9yKGAke2NvbW1hbmR9IGZhaWxlZDogJHtTdHJpbmcoY2hpbGQuZXJyb3IgPz8gY2hpbGQuc3RhdHVzKX1gKTtcbn1cbmNvbnN0IG9wZXJhdGlvbkVudmlyb25tZW50ID0ge1xuICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgV09SS0JFTkNIX0NJX09QRVJBVElPTjogb3BlcmF0aW9uIH0pLFxuICAuLi4ob3BlcmF0aW9uICE9PSB1bmRlZmluZWQgJiYgb3BlcmF0aW9uICE9PSBDSU9wZXJhdGlvbi5DaGVja3MgPyB7IFdPUktCRU5DSF9DSV9JTlNUQUxMX1BSRVJFUVVJU0lURVM6IFwiMVwiIH0gOiB7fSksXG59O1xuY29uc3QgcnVuID0gY3JlYXRlUnVuUmVwb3J0KFt0YXJnZXQuaWRdLCByZXBvcnRzKTtcbmNvbnN0IHJlc3VsdHMgPSBqb2luKHJlcG9ydHMsIFwiam9iLXJlc3VsdHMuanNvblwiKTtcbndyaXRlUnVuUmVwb3J0KHJlc3VsdHMsIHJ1bik7XG50cnkge1xuICBpZiAocHJvZmlsZSkge1xuICAgIHdyaXRlRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcInRhcmdldHMuanNvblwiKSwgSlNPTi5zdHJpbmdpZnkoW3RhcmdldF0pKTtcbiAgICBjb25zdCBlbnYgPSB7XG4gICAgICAuLi5vcGVyYXRpb25FbnZpcm9ubWVudCxcbiAgICAgIFJVTk5FUl9URU1QOiBcIi9yZXBvcnRzXCIsXG4gICAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUUzogXCIvcmVwb3J0cy90YXJnZXRzLmpzb25cIixcbiAgICAgIFdPUktCRU5DSF9DUFVfQlVER0VUOiBzaGFyZWQuV09SS0JFTkNIX0NQVV9CVURHRVQsXG4gICAgICAuLi4oc2hhcmVkLldPUktCRU5DSF9DUFVTID09PSB1bmRlZmluZWQgPyB7fSA6IHsgV09SS0JFTkNIX0NQVVM6IHNoYXJlZC5XT1JLQkVOQ0hfQ1BVUyB9KSxcbiAgICB9O1xuICAgIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgZXhlY3V0ZShwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICBcImNpLWltYWdlLWV4ZWNcIixcbiAgICAgICAgcHJvZmlsZSxcbiAgICAgICAgXCItLWltYWdlXCIsXG4gICAgICAgIHJlcXVpcmVkKGltYWdlLCBcIk1pc3Npbmcgd29ya2VyIGltYWdlXCIpLFxuICAgICAgICBcIi0tcmVwb3J0c1wiLFxuICAgICAgICByZXBvcnRzLFxuICAgICAgICBcIi0tZW52LWpzb25cIixcbiAgICAgICAgSlNPTi5zdHJpbmdpZnkoZW52KSxcbiAgICAgICAgXCItLVwiLFxuICAgICAgICBcIm5vZGVcIixcbiAgICAgICAgXCJ7d29ya2JlbmNofS9zY3JpcHRzL2NpLWxpbnV4L3J1bi5tanNcIixcbiAgICAgIF0pO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsdXJlID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICB9XG4gICAgY29uc3QgcmV0dXJuZWQgPSBwYXJzZVJ1blJlcG9ydChcbiAgICAgIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocmVwb3J0cywgXCJndWVzdC1yZXN1bHRzLmpzb25cIiksIFwidXRmOFwiKSksXG4gICAgICBbdGFyZ2V0LmlkXSxcbiAgICAgIHJlcG9ydHMsXG4gICAgKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAoZmFpbHVyZSAmJiBydW5TdWNjZWVkZWQocmV0dXJuZWQpKSB0aHJvdyBmYWlsdXJlO1xuICB9IGVsc2UgaWYgKHRhcmdldC5raW5kID09PSBcImVudmlyb25tZW50XCIpIHtcbiAgICBjb25zdCBlbnYgPSB7XG4gICAgICAuLi5wcm9jZXNzLmVudixcbiAgICAgIC4uLnNoYXJlZCxcbiAgICAgIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IHdvcmtzcGFjZSxcbiAgICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogZGlzdHJpYnV0aW9uLFxuICAgICAgV09SS0JFTkNIX0NJX0RPQ0tFUjogYWRhcHRlcixcbiAgICB9O1xuICAgIGlmICh0YXJnZXQuZW52aXJvbm1lbnQgPT09IFwiZGV2Y29udGFpbmVyXCIpXG4gICAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLWRldmNvbnRhaW5lclwiXSwgZW52KTtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBleGVjdXRlQ0lUYXJnZXRzKHtcbiAgICAgIHRhcmdldHM6IFt0YXJnZXRdLFxuICAgICAgd29ya3NwYWNlLFxuICAgICAgZGlzdHJpYnV0aW9uLFxuICAgICAgcmVwb3J0cyxcbiAgICAgIHJlc3VsdEZpbGU6IHJlc3VsdHMsXG4gICAgICBlbnYsXG4gICAgICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgb3BlcmF0aW9uIH0pLFxuICAgIH0pO1xuICAgIHJ1bi50YXJnZXRzID0gcmVzdWx0LnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJlc3VsdC5lcnJvcnM7XG4gIH0gZWxzZSB7XG4gICAgbWtkaXJTeW5jKGpvaW4ocmVwb3J0cywgXCJob21lXCIpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICB3cml0ZUZpbGVTeW5jKGpvaW4ocmVwb3J0cywgXCJ0YXJnZXRzLmpzb25cIiksIEpTT04uc3RyaW5naWZ5KFt0YXJnZXRdKSk7XG4gICAgY29uc3QgZ3Vlc3REaXN0cmlidXRpb24gPSBgL3dvcmtzcGFjZS8ke3JlbGF0aXZlKHdvcmtzcGFjZSwgZGlzdHJpYnV0aW9uKX1gO1xuICAgIGxldCBjb250YWluZXJFcnJvcjogRXJyb3IgfCB1bmRlZmluZWQ7XG4gICAgdHJ5IHtcbiAgICAgIGV4ZWN1dGUoXCJkb2NrZXJcIiwgW1xuICAgICAgICBcInJ1blwiLFxuICAgICAgICBcIi0tcm1cIixcbiAgICAgICAgXCItLWxhYmVsXCIsXG4gICAgICAgIGB3b3JrYmVuY2guY2kud29ya3NwYWNlPSR7d29ya3NwYWNlfWAsXG4gICAgICAgIFwiLS1uZXR3b3JrPWhvc3RcIixcbiAgICAgICAgXCItLWNhcC1kcm9wPUFMTFwiLFxuICAgICAgICBcIi0tc2VjdXJpdHktb3B0PW5vLW5ldy1wcml2aWxlZ2VzXCIsXG4gICAgICAgIFwiLS11c2VyXCIsXG4gICAgICAgIGAke1N0cmluZyh1aWQpfToke1N0cmluZyhnaWQpfWAsXG4gICAgICAgIFwiLS13b3JrZGlyXCIsXG4gICAgICAgIFwiL3dvcmtzcGFjZVwiLFxuICAgICAgICAuLi4oXG4gICAgICAgICAgW1xuICAgICAgICAgICAgW3dvcmtzcGFjZSwgXCIvd29ya3NwYWNlXCJdLFxuICAgICAgICAgICAgW2NhY2hlLCBjYWNoZV0sXG4gICAgICAgICAgICBbcmVwb3J0cywgXCIvcmVwb3J0c1wiXSxcbiAgICAgICAgICBdIGFzIGNvbnN0XG4gICAgICAgICkuZmxhdE1hcCgoW3NvdXJjZSwgZGVzdGluYXRpb25dKSA9PiB7XG4gICAgICAgICAgcmV0dXJuIFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke3NvdXJjZX1gLCBgZHN0PSR7ZGVzdGluYXRpb259YCldO1xuICAgICAgICB9KSxcbiAgICAgICAgLi4uT2JqZWN0LmVudHJpZXMoe1xuICAgICAgICAgIC4uLnNoYXJlZCxcbiAgICAgICAgICAuLi5vcGVyYXRpb25FbnZpcm9ubWVudCxcbiAgICAgICAgICBIT01FOiBcIi9yZXBvcnRzL2hvbWVcIixcbiAgICAgICAgICBSVU5ORVJfVEVNUDogXCIvcmVwb3J0c1wiLFxuICAgICAgICAgIFRNUERJUjogXCIvdG1wXCIsXG4gICAgICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBndWVzdERpc3RyaWJ1dGlvbixcbiAgICAgICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiBcIi93b3Jrc3BhY2VcIixcbiAgICAgICAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUUzogXCIvcmVwb3J0cy90YXJnZXRzLmpzb25cIixcbiAgICAgICAgfSkuZmxhdE1hcCgoW2tleSwgdmFsdWVdKSA9PiBbXCItLWVudlwiLCBgJHtrZXl9PSR7dmFsdWV9YF0pLFxuICAgICAgICByZXF1aXJlZChpbWFnZSwgXCJNaXNzaW5nIHdvcmtlciBpbWFnZVwiKSxcbiAgICAgICAgXCJub2RlXCIsXG4gICAgICAgIGAke2d1ZXN0RGlzdHJpYnV0aW9ufS9zY3JpcHRzL2NpLWxpbnV4L3J1bi5tanNgLFxuICAgICAgXSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnRhaW5lckVycm9yID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICB9XG4gICAgY29uc3QgcmV0dXJuZWQgPSBwYXJzZVJ1blJlcG9ydChcbiAgICAgIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocmVwb3J0cywgXCJndWVzdC1yZXN1bHRzLmpzb25cIiksIFwidXRmOFwiKSksXG4gICAgICBbdGFyZ2V0LmlkXSxcbiAgICAgIHJlcG9ydHMsXG4gICAgKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAoY29udGFpbmVyRXJyb3IgJiYgKHJ1blN1Y2NlZWRlZChyZXR1cm5lZCkgfHwgcmV0dXJuZWQudGFyZ2V0cy5zb21lKChyZXN1bHQpID0+IHJlc3VsdC5maW5pc2hlZCA9PT0gdW5kZWZpbmVkKSkpXG4gICAgICB0aHJvdyBjb250YWluZXJFcnJvcjtcbiAgfVxufSBjYXRjaCAoZXJyb3IpIHtcbiAgcnVuLmVycm9ycy5wdXNoKHtcbiAgICBwaGFzZTogXCJ0YXJnZXQgZXhlY3V0aW9uIG9yIHJlc3VsdHNcIixcbiAgICBtZXNzYWdlOiBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvciksXG4gIH0pO1xufSBmaW5hbGx5IHtcbiAgd3JpdGVSdW5SZXBvcnQocmVzdWx0cywgcnVuKTtcbn1cbmlmICghcnVuU3VjY2VlZGVkKHJ1bikpIHByb2Nlc3MuZXhpdENvZGUgPSAxO1xuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyxVQUFVLGlCQUFpQjtBQUNwQyxTQUFTLGlCQUFpQjtBQUMxQixTQUFTLFdBQVcsY0FBYyxxQkFBcUI7QUFDdkQsU0FBUyxNQUFNLGdCQUFnQjtBQUMvQixTQUFTLHdCQUF3QjtBQUNqQyxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLGlCQUFpQixnQkFBZ0IsY0FBYyxzQkFBc0I7QUFDOUUsU0FBUyw0QkFBNEI7QUFHckMsTUFBTSxFQUFFLFdBQVcsY0FBYyxRQUFRLFdBQVcsU0FBUyxPQUFPLFNBQVMsT0FBTyxRQUFRLFNBQVMsS0FBSyxJQUFJLElBQzVHLHFCQUFxQixLQUFLLE1BQU0sYUFBYSxTQUFTLFFBQVEsS0FBSyxDQUFDLEdBQUcsNkJBQTZCLEdBQUcsTUFBTSxDQUFDLENBQUM7QUFDakgsU0FBUyxRQUFRLFNBQWlCLE1BQXlCLE1BQU0sUUFBUSxLQUFLO0FBQzVFLFFBQU0sUUFBUSxVQUFVLFNBQVMsTUFBTSxFQUFFLEtBQUssV0FBVyxLQUFLLE9BQU8sVUFBVSxDQUFDO0FBQ2hGLE1BQUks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O0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBLEdBQUcsT0FBTyxHQUFHLENBQUMsSUFBSSxPQUFPLEdBQUcsQ0FBQztBQUFBLFFBQzdCO0FBQUEsUUFDQTtBQUFBLFFBQ0EsR0FDRTtBQUFBLFVBQ0UsQ0FBQyxXQUFXLFlBQVk7QUFBQSxVQUN4QixDQUFDLE9BQU8sS0FBSztBQUFBLFVBQ2IsQ0FBQyxTQUFTLFVBQVU7QUFBQSxRQUN0QixFQUNBLFFBQVEsQ0FBQyxDQUFDLFFBQVEsV0FBVyxNQUFNO0FBQ25DLGlCQUFPLENBQUMsV0FBVyxZQUFZLGFBQWEsT0FBTyxNQUFNLElBQUksT0FBTyxXQUFXLEVBQUUsQ0FBQztBQUFBLFFBQ3BGLENBQUM7QUFBQSxRQUNELEdBQUcsT0FBTyxRQUFRO0FBQUEsVUFDaEIsR0FBRztBQUFBLFVBQ0gsR0FBRztBQUFBLFVBQ0gsTUFBTTtBQUFBLFVBQ04sYUFBYTtBQUFBLFVBQ2IsUUFBUTtBQUFBLFVBQ1IsNkJBQTZCO0FBQUEsVUFDN0Isd0JBQXdCO0FBQUEsVUFDeEIsc0JBQXNCO0FBQUEsUUFDeEIsQ0FBQyxFQUFFLFFBQVEsQ0FBQyxDQUFDLEtBQUssS0FBSyxNQUFNLENBQUMsU0FBUyxHQUFHLEdBQUcsSUFBSSxLQUFLLEVBQUUsQ0FBQztBQUFBLFFBQ3pELFNBQVMsT0FBTyxzQkFBc0I7QUFBQSxRQUN0QztBQUFBLFFBQ0EsR0FBRyxpQkFBaUI7QUFBQSxNQUN0QixDQUFDO0FBQUEsSUFDSCxTQUFTLE9BQU87QUFDZCx1QkFBaUIsVUFBVSxLQUFLO0FBQUEsSUFDbEM7QUFDQSxVQUFNLFdBQVc7QUFBQSxNQUNmLEtBQUssTUFBTSxhQUFhLEtBQUssU0FBUyxvQkFBb0IsR0FBRyxNQUFNLENBQUM7QUFBQSxNQUNwRSxDQUFDLE9BQU8sRUFBRTtBQUFBLE1BQ1Y7QUFBQSxJQUNGO0FBQ0EsUUFBSSxVQUFVLFNBQVM7QUFDdkIsUUFBSSxTQUFTLFNBQVM7QUFDdEIsUUFBSSxtQkFBbUIsYUFBYSxRQUFRLEtBQUssU0FBUyxRQUFRLEtBQUssQ0FBQyxXQUFXLE9BQU8sYUFBYSxNQUFTO0FBQzlHLFlBQU07QUFBQSxFQUNWO0FBQ0YsU0FBUyxPQUFPO0FBQ2QsTUFBSSxPQUFPLEtBQUs7QUFBQSxJQUNkLE9BQU87QUFBQSxJQUNQLFNBQVMsaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSztBQUFBLEVBQ2hFLENBQUM7QUFDSCxVQUFFO0FBQ0EsaUJBQWUsU0FBUyxHQUFHO0FBQzdCO0FBQ0EsSUFBSSxDQUFDLGFBQWEsR0FBRyxFQUFHLFNBQVEsV0FBVzsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL2NpLWxpbnV4L2pvYi5tanMifQ==
