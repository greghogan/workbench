// Generated from job.mts; edit the TypeScript source.
import { readWorkerReport } from "../../app/src/core/execution/ci/support/ci-worker-results.mjs";
import { mountFields } from "../../app/src/core/execution/environments/managed/managed-contract.mjs";
import { required, errorFrom } from "../../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { executeCITargets } from "../../app/src/core/execution/ci/support/ci-execution.mjs";
import { CIOperation } from "../../app/src/core/execution/ci/support/ci-operations.mjs";
import { createRunReport, runSucceeded, writeRunReport } from "../../app/src/core/execution/ci/support/ci-results.mjs";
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
    const returned = readWorkerReport(results, [target.id], reports, "prepared image", failure);
    run.targets = returned.targets;
    run.errors = returned.errors;
    if (returned.timings) run.timings = returned.timings;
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
          ...candidate ? { WORKBENCH_CI_CANDIDATE: "/candidate" } : {}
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgcmVhZFdvcmtlclJlcG9ydCB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktd29ya2VyLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgZXJyb3JGcm9tIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gXCJub2RlOmNoaWxkX3Byb2Nlc3NcIjtcbmltcG9ydCB7IG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBleGVjdXRlQ0lUYXJnZXRzIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1leGVjdXRpb24ubWpzXCI7XG5pbXBvcnQgeyBDSU9wZXJhdGlvbiB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktb3BlcmF0aW9ucy5tanNcIjtcbmltcG9ydCB7IGNyZWF0ZVJ1blJlcG9ydCwgcnVuU3VjY2VlZGVkLCB3cml0ZVJ1blJlcG9ydCB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVzdWx0cy5tanNcIjtcbmltcG9ydCB7IHBhcnNlQ0lXb3JrZXJSZXF1ZXN0IH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS13b3JrZXItcmVxdWVzdC5tanNcIjtcblxuLy8gVGhpcyBwcml2YXRlIHJlcXVlc3QgaXMgY3JlYXRlZCBieSB0aGUgY29vcmRpbmF0b3IgZnJvbSBpdHMgZnJvemVuIHNvdXJjZSBzbmFwc2hvdC5cbmNvbnN0IHtcbiAgd29ya3NwYWNlLFxuICBnaXREaXJlY3RvcnksXG4gIGdpdE9iamVjdHMsXG4gIGRpc3RyaWJ1dGlvbixcbiAgdGFyZ2V0LFxuICBvcGVyYXRpb24sXG4gIHJlcG9ydHMsXG4gIGltYWdlLFxuICBwcm9maWxlLFxuICBjYW5kaWRhdGUsXG4gIGNhY2hlLFxuICBzaGFyZWQsXG4gIGFkYXB0ZXIsXG4gIHVpZCxcbiAgZ2lkLFxufSA9IHBhcnNlQ0lXb3JrZXJSZXF1ZXN0KEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKHJlcXVpcmVkKHByb2Nlc3MuYXJndlsyXSwgXCJNaXNzaW5nIHdvcmtlciByZXF1ZXN0IHBhdGhcIiksIFwidXRmOFwiKSkpO1xuZnVuY3Rpb24gZXhlY3V0ZShjb21tYW5kOiBzdHJpbmcsIGFyZ3M6IHJlYWRvbmx5IHN0cmluZ1tdLCBlbnYgPSBwcm9jZXNzLmVudikge1xuICBjb25zdCBjaGlsZCA9IHNwYXduU3luYyhjb21tYW5kLCBhcmdzLCB7IGN3ZDogd29ya3NwYWNlLCBlbnYsIHN0ZGlvOiBcImluaGVyaXRcIiB9KTtcbiAgaWYgKGNoaWxkLmVycm9yIHx8IGNoaWxkLnN0YXR1cyAhPT0gMCkgdGhyb3cgbmV3IEVycm9yKGAke2NvbW1hbmR9IGZhaWxlZDogJHtTdHJpbmcoY2hpbGQuZXJyb3IgPz8gY2hpbGQuc3RhdHVzKX1gKTtcbn1cbmNvbnN0IG9wZXJhdGlvbkVudmlyb25tZW50ID0ge1xuICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgV09SS0JFTkNIX0NJX09QRVJBVElPTjogb3BlcmF0aW9uIH0pLFxuICAuLi4ob3BlcmF0aW9uICE9PSB1bmRlZmluZWQgJiYgb3BlcmF0aW9uICE9PSBDSU9wZXJhdGlvbi5DaGVja3MgPyB7IFdPUktCRU5DSF9DSV9JTlNUQUxMX1BSRVJFUVVJU0lURVM6IFwiMVwiIH0gOiB7fSksXG59O1xuY29uc3QgcnVuID0gY3JlYXRlUnVuUmVwb3J0KFt0YXJnZXQuaWRdLCByZXBvcnRzKTtcbmNvbnN0IHJlc3VsdHMgPSBqb2luKHJlcG9ydHMsIFwiam9iLXJlc3VsdHMuanNvblwiKTtcbndyaXRlUnVuUmVwb3J0KHJlc3VsdHMsIHJ1bik7XG50cnkge1xuICBpZiAocHJvZmlsZSkge1xuICAgIGNvbnN0IHNlbGVjdGlvbiA9IGpvaW4ocmVwb3J0cywgXCJ0YXJnZXRzLmpzb25cIik7XG4gICAgd3JpdGVGaWxlU3luYyhzZWxlY3Rpb24sIEpTT04uc3RyaW5naWZ5KFt0YXJnZXRdKSk7XG4gICAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKFxuICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICBbXG4gICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgXCJjaS1pbWFnZS1qb2JcIixcbiAgICAgICAgICBwcm9maWxlLFxuICAgICAgICAgIFwiLS1sb2NhbC1pbWFnZVwiLFxuICAgICAgICAgIHJlcXVpcmVkKGltYWdlLCBcIk1pc3Npbmcgd29ya2VyIGltYWdlXCIpLFxuICAgICAgICAgIFwiLS10YXJnZXRzXCIsXG4gICAgICAgICAgc2VsZWN0aW9uLFxuICAgICAgICAgIFwiLS1yZXBvcnRzXCIsXG4gICAgICAgICAgcmVwb3J0cyxcbiAgICAgICAgICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyBbXSA6IFtcIi0tb3BlcmF0aW9uXCIsIG9wZXJhdGlvbl0pLFxuICAgICAgICAgIC4uLihjYW5kaWRhdGUgPT09IHVuZGVmaW5lZCA/IFtdIDogW1wiLS1jYW5kaWRhdGVcIiwgY2FuZGlkYXRlXSksXG4gICAgICAgIF0sXG4gICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIC4uLnNoYXJlZCB9LFxuICAgICAgKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbHVyZSA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgfVxuICAgIGNvbnN0IHJldHVybmVkID0gcmVhZFdvcmtlclJlcG9ydChyZXN1bHRzLCBbdGFyZ2V0LmlkXSwgcmVwb3J0cywgXCJwcmVwYXJlZCBpbWFnZVwiLCBmYWlsdXJlKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAocmV0dXJuZWQudGltaW5ncykgcnVuLnRpbWluZ3MgPSByZXR1cm5lZC50aW1pbmdzO1xuICB9IGVsc2UgaWYgKHRhcmdldC5raW5kID09PSBcImVudmlyb25tZW50XCIgfHwgb3BlcmF0aW9uID09PSBDSU9wZXJhdGlvbi5JbnRlZ3JhdGlvbikge1xuICAgIGNvbnN0IGVudiA9IHtcbiAgICAgIC4uLnByb2Nlc3MuZW52LFxuICAgICAgLi4uc2hhcmVkLFxuICAgICAgV09SS0JFTkNIX1BST0pFQ1RfUk9PVDogd29ya3NwYWNlLFxuICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBkaXN0cmlidXRpb24sXG4gICAgICBXT1JLQkVOQ0hfQ0lfRE9DS0VSOiBhZGFwdGVyLFxuICAgICAgLi4uKGNhbmRpZGF0ZSA/IHsgV09SS0JFTkNIX0NJX0NBTkRJREFURTogY2FuZGlkYXRlIH0gOiB7fSksXG4gICAgfTtcbiAgICBpZiAodGFyZ2V0LmVudmlyb25tZW50ID09PSBcImRldmNvbnRhaW5lclwiKVxuICAgICAgZXhlY3V0ZShwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwidG9vbHNcIiwgXCJpbnN0YWxsXCIsIFwiLS1kZXZjb250YWluZXJcIl0sIGVudik7XG4gICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgZXhlY3V0ZUNJVGFyZ2V0cyh7XG4gICAgICB0YXJnZXRzOiBbdGFyZ2V0XSxcbiAgICAgIHdvcmtzcGFjZSxcbiAgICAgIGRpc3RyaWJ1dGlvbixcbiAgICAgIHJlcG9ydHMsXG4gICAgICByZXN1bHRGaWxlOiByZXN1bHRzLFxuICAgICAgZW52LFxuICAgICAgLi4uKG9wZXJhdGlvbiA9PT0gdW5kZWZpbmVkID8ge30gOiB7IG9wZXJhdGlvbiB9KSxcbiAgICAgIGluc3RhbGxQcmVyZXF1aXNpdGVzOiBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkludGVncmF0aW9uLFxuICAgIH0pO1xuICAgIHJ1bi50YXJnZXRzID0gcmVzdWx0LnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJlc3VsdC5lcnJvcnM7XG4gIH0gZWxzZSB7XG4gICAgbWtkaXJTeW5jKGpvaW4ocmVwb3J0cywgXCJob21lXCIpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICB3cml0ZUZpbGVTeW5jKGpvaW4ocmVwb3J0cywgXCJ0YXJnZXRzLmpzb25cIiksIEpTT04uc3RyaW5naWZ5KFt0YXJnZXRdKSk7XG4gICAgY29uc3QgZ3Vlc3RXb3Jrc3BhY2UgPSBnaXREaXJlY3RvcnkgPyB3b3Jrc3BhY2UgOiBcIi93b3Jrc3BhY2VcIjtcbiAgICBjb25zdCBpbnNpZGUgPSByZWxhdGl2ZSh3b3Jrc3BhY2UsIGRpc3RyaWJ1dGlvbik7XG4gICAgY29uc3Qgc2hhcmVkUnVudGltZSA9IGluc2lkZSA9PT0gXCIuLlwiIHx8IGluc2lkZS5zdGFydHNXaXRoKGAuLiR7c2VwfWApIHx8IGlzQWJzb2x1dGUoaW5zaWRlKTtcbiAgICBjb25zdCBndWVzdERpc3RyaWJ1dGlvbiA9IHNoYXJlZFJ1bnRpbWUgPyBcIi9vcHQvd29ya2JlbmNoLXJ1bnRpbWVcIiA6IGpvaW4oZ3Vlc3RXb3Jrc3BhY2UsIGluc2lkZSk7XG4gICAgbGV0IGNvbnRhaW5lckVycm9yOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgZXhlY3V0ZShcImRvY2tlclwiLCBbXG4gICAgICAgIFwicnVuXCIsXG4gICAgICAgIFwiLS1ybVwiLFxuICAgICAgICBcIi0tbGFiZWxcIixcbiAgICAgICAgYHdvcmtiZW5jaC5jaS53b3Jrc3BhY2U9JHt3b3Jrc3BhY2V9YCxcbiAgICAgICAgXCItLW5ldHdvcms9aG9zdFwiLFxuICAgICAgICBcIi0tY2FwLWRyb3A9QUxMXCIsXG4gICAgICAgIFwiLS1zZWN1cml0eS1vcHQ9bm8tbmV3LXByaXZpbGVnZXNcIixcbiAgICAgICAgXCItLXVzZXJcIixcbiAgICAgICAgYCR7U3RyaW5nKHVpZCl9OiR7U3RyaW5nKGdpZCl9YCxcbiAgICAgICAgXCItLXdvcmtkaXJcIixcbiAgICAgICAgZ3Vlc3RXb3Jrc3BhY2UsXG4gICAgICAgIC4uLihcbiAgICAgICAgICBbXG4gICAgICAgICAgICBbd29ya3NwYWNlLCBndWVzdFdvcmtzcGFjZV0sXG4gICAgICAgICAgICAuLi4oZ2l0RGlyZWN0b3J5ID8gW1tnaXREaXJlY3RvcnksIGdpdERpcmVjdG9yeV0gYXMgY29uc3RdIDogW10pLFxuICAgICAgICAgICAgW2NhY2hlLCBjYWNoZV0sXG4gICAgICAgICAgICBbcmVwb3J0cywgXCIvcmVwb3J0c1wiXSxcbiAgICAgICAgICBdIGFzIGNvbnN0XG4gICAgICAgICkuZmxhdE1hcCgoW3NvdXJjZSwgZGVzdGluYXRpb25dKSA9PiB7XG4gICAgICAgICAgcmV0dXJuIFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke3NvdXJjZX1gLCBgZHN0PSR7ZGVzdGluYXRpb259YCldO1xuICAgICAgICB9KSxcbiAgICAgICAgLi4uKHNoYXJlZFJ1bnRpbWVcbiAgICAgICAgICA/IFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke2Rpc3RyaWJ1dGlvbn1gLCBgZHN0PSR7Z3Vlc3REaXN0cmlidXRpb259YCwgXCJyZWFkb25seVwiKV1cbiAgICAgICAgICA6IFtdKSxcbiAgICAgICAgLi4uKGdpdE9iamVjdHNcbiAgICAgICAgICA/IFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke2dpdE9iamVjdHN9YCwgYGRzdD0ke2dpdE9iamVjdHN9YCwgXCJyZWFkb25seVwiKV1cbiAgICAgICAgICA6IFtdKSxcbiAgICAgICAgLi4uKGNhbmRpZGF0ZSA/IFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke2NhbmRpZGF0ZX1gLCBcImRzdD0vY2FuZGlkYXRlXCIsIFwicmVhZG9ubHlcIildIDogW10pLFxuICAgICAgICAuLi5PYmplY3QuZW50cmllcyh7XG4gICAgICAgICAgLi4uc2hhcmVkLFxuICAgICAgICAgIC4uLm9wZXJhdGlvbkVudmlyb25tZW50LFxuICAgICAgICAgIEhPTUU6IFwiL3JlcG9ydHMvaG9tZVwiLFxuICAgICAgICAgIFJVTk5FUl9URU1QOiBcIi9yZXBvcnRzXCIsXG4gICAgICAgICAgVE1QRElSOiBcIi90bXBcIixcbiAgICAgICAgICBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGd1ZXN0RGlzdHJpYnV0aW9uLFxuICAgICAgICAgIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IGd1ZXN0V29ya3NwYWNlLFxuICAgICAgICAgIFdPUktCRU5DSF9DSV9UQVJHRVRTOiBcIi9yZXBvcnRzL3RhcmdldHMuanNvblwiLFxuICAgICAgICAgIC4uLihjYW5kaWRhdGUgPyB7IFdPUktCRU5DSF9DSV9DQU5ESURBVEU6IFwiL2NhbmRpZGF0ZVwiIH0gOiB7fSksXG4gICAgICAgIH0pLmZsYXRNYXAoKFtrZXksIHZhbHVlXSkgPT4gW1wiLS1lbnZcIiwgYCR7a2V5fT0ke3ZhbHVlfWBdKSxcbiAgICAgICAgcmVxdWlyZWQoaW1hZ2UsIFwiTWlzc2luZyB3b3JrZXIgaW1hZ2VcIiksXG4gICAgICAgIFwibm9kZVwiLFxuICAgICAgICBgJHtndWVzdERpc3RyaWJ1dGlvbn0vc2NyaXB0cy9jaS1saW51eC9ydW4ubWpzYCxcbiAgICAgIF0pO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBjb250YWluZXJFcnJvciA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgfVxuICAgIGNvbnN0IHJldHVybmVkID0gcmVhZFdvcmtlclJlcG9ydChcbiAgICAgIGpvaW4ocmVwb3J0cywgXCJndWVzdC1yZXN1bHRzLmpzb25cIiksXG4gICAgICBbdGFyZ2V0LmlkXSxcbiAgICAgIHJlcG9ydHMsXG4gICAgICBcIm5hdGl2ZSBjb250YWluZXJcIixcbiAgICAgIGNvbnRhaW5lckVycm9yLFxuICAgICk7XG4gICAgcnVuLnRhcmdldHMgPSByZXR1cm5lZC50YXJnZXRzO1xuICAgIHJ1bi5lcnJvcnMgPSByZXR1cm5lZC5lcnJvcnM7XG4gIH1cbn0gY2F0Y2ggKGVycm9yKSB7XG4gIHJ1bi5lcnJvcnMucHVzaCh7XG4gICAgcGhhc2U6IFwidGFyZ2V0IGV4ZWN1dGlvbiBvciByZXN1bHRzXCIsXG4gICAgbWVzc2FnZTogZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpLFxuICB9KTtcbn0gZmluYWxseSB7XG4gIHdyaXRlUnVuUmVwb3J0KHJlc3VsdHMsIHJ1bik7XG59XG5pZiAoIXJ1blN1Y2NlZWRlZChydW4pKSBwcm9jZXNzLmV4aXRDb2RlID0gMTtcbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsd0JBQXdCO0FBQ2pDLFNBQVMsbUJBQW1CO0FBQzVCLFNBQVMsVUFBVSxpQkFBaUI7QUFDcEMsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxXQUFXLGNBQWMscUJBQXFCO0FBQ3ZELFNBQVMsWUFBWSxNQUFNLFVBQVUsV0FBVztBQUNoRCxTQUFTLHdCQUF3QjtBQUNqQyxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLGlCQUFpQixjQUFjLHNCQUFzQjtBQUM5RCxTQUFTLDRCQUE0QjtBQUdyQyxNQUFNO0FBQUEsRUFDSjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FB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
