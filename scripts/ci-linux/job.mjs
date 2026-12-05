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
          ...consumer?.kind === "language" ? ["--consumer-language", consumer.language] : []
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
  writeRunReport(results, run);
}
if (!runSucceeded(run)) process.exitCode = 1;
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImpvYi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgcmVhZFdvcmtlclJlcG9ydCB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktd29ya2VyLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgZXJyb3JGcm9tIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gXCJub2RlOmNoaWxkX3Byb2Nlc3NcIjtcbmltcG9ydCB7IG1rZGlyU3luYywgcmVhZEZpbGVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBleGVjdXRlQ0lUYXJnZXRzIH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1leGVjdXRpb24ubWpzXCI7XG5pbXBvcnQgeyBDSU9wZXJhdGlvbiB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktb3BlcmF0aW9ucy5tanNcIjtcbmltcG9ydCB7IGNyZWF0ZVJ1blJlcG9ydCwgcnVuU3VjY2VlZGVkLCB3cml0ZVJ1blJlcG9ydCB9IGZyb20gXCIuLi8uLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVzdWx0cy5tanNcIjtcbmltcG9ydCB7IHBhcnNlQ0lXb3JrZXJSZXF1ZXN0IH0gZnJvbSBcIi4uLy4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS13b3JrZXItcmVxdWVzdC5tanNcIjtcblxuLy8gVGhpcyBwcml2YXRlIHJlcXVlc3QgaXMgY3JlYXRlZCBieSB0aGUgY29vcmRpbmF0b3IgZnJvbSBpdHMgZnJvemVuIHNvdXJjZSBzbmFwc2hvdC5cbmNvbnN0IHtcbiAgd29ya3NwYWNlLFxuICBnaXREaXJlY3RvcnksXG4gIGdpdE9iamVjdHMsXG4gIGRpc3RyaWJ1dGlvbixcbiAgdGFyZ2V0LFxuICBvcGVyYXRpb24sXG4gIHJlcG9ydHMsXG4gIGltYWdlLFxuICBwcm9maWxlLFxuICBjYW5kaWRhdGUsXG4gIGNhY2hlLFxuICBzdG9yYWdlLFxuICBjb25zdW1lcixcbiAgc2hhcmVkLFxuICBhZGFwdGVyLFxuICB1aWQsXG4gIGdpZCxcbn0gPSBwYXJzZUNJV29ya2VyUmVxdWVzdChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhyZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyB3b3JrZXIgcmVxdWVzdCBwYXRoXCIpLCBcInV0ZjhcIikpKTtcbmZ1bmN0aW9uIGV4ZWN1dGUoY29tbWFuZDogc3RyaW5nLCBhcmdzOiByZWFkb25seSBzdHJpbmdbXSwgZW52ID0gcHJvY2Vzcy5lbnYpIHtcbiAgY29uc3QgY2hpbGQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywgeyBjd2Q6IHdvcmtzcGFjZSwgZW52LCBzdGRpbzogXCJpbmhlcml0XCIgfSk7XG4gIGlmIChjaGlsZC5lcnJvciB8fCBjaGlsZC5zdGF0dXMgIT09IDApIHRocm93IG5ldyBFcnJvcihgJHtjb21tYW5kfSBmYWlsZWQ6ICR7U3RyaW5nKGNoaWxkLmVycm9yID8/IGNoaWxkLnN0YXR1cyl9YCk7XG59XG5jb25zdCBvcGVyYXRpb25FbnZpcm9ubWVudCA9IHtcbiAgLi4uKG9wZXJhdGlvbiA9PT0gdW5kZWZpbmVkID8ge30gOiB7IFdPUktCRU5DSF9DSV9PUEVSQVRJT046IG9wZXJhdGlvbiB9KSxcbiAgLi4uKG9wZXJhdGlvbiAhPT0gdW5kZWZpbmVkICYmIG9wZXJhdGlvbiAhPT0gQ0lPcGVyYXRpb24uQ2hlY2tzID8geyBXT1JLQkVOQ0hfQ0lfSU5TVEFMTF9QUkVSRVFVSVNJVEVTOiBcIjFcIiB9IDoge30pLFxufTtcbmNvbnN0IHJ1biA9IGNyZWF0ZVJ1blJlcG9ydChbdGFyZ2V0LmlkXSwgcmVwb3J0cyk7XG5jb25zdCByZXN1bHRzID0gam9pbihyZXBvcnRzLCBcImpvYi1yZXN1bHRzLmpzb25cIik7XG53cml0ZVJ1blJlcG9ydChyZXN1bHRzLCBydW4pO1xudHJ5IHtcbiAgaWYgKHByb2ZpbGUpIHtcbiAgICBjb25zdCBzZWxlY3Rpb24gPSBqb2luKHJlcG9ydHMsIFwidGFyZ2V0cy5qc29uXCIpO1xuICAgIHdyaXRlRmlsZVN5bmMoc2VsZWN0aW9uLCBKU09OLnN0cmluZ2lmeShbdGFyZ2V0XSkpO1xuICAgIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgICB0cnkge1xuICAgICAgZXhlY3V0ZShcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwiY2ktaW1hZ2Utam9iXCIsXG4gICAgICAgICAgcHJvZmlsZSxcbiAgICAgICAgICBcIi0tbG9jYWwtaW1hZ2VcIixcbiAgICAgICAgICByZXF1aXJlZChpbWFnZSwgXCJNaXNzaW5nIHdvcmtlciBpbWFnZVwiKSxcbiAgICAgICAgICBcIi0tdGFyZ2V0c1wiLFxuICAgICAgICAgIHNlbGVjdGlvbixcbiAgICAgICAgICBcIi0tcmVwb3J0c1wiLFxuICAgICAgICAgIHJlcG9ydHMsXG4gICAgICAgICAgLi4uKG9wZXJhdGlvbiA9PT0gdW5kZWZpbmVkID8gW10gOiBbXCItLW9wZXJhdGlvblwiLCBvcGVyYXRpb25dKSxcbiAgICAgICAgICAuLi4oY2FuZGlkYXRlID09PSB1bmRlZmluZWQgPyBbXSA6IFtcIi0tY2FuZGlkYXRlXCIsIGNhbmRpZGF0ZV0pLFxuICAgICAgICAgIC4uLihjb25zdW1lcj8ua2luZCA9PT0gXCJsYW5ndWFnZVwiID8gW1wiLS1jb25zdW1lci1sYW5ndWFnZVwiLCBjb25zdW1lci5sYW5ndWFnZV0gOiBbXSksXG4gICAgICAgIF0sXG4gICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIC4uLnNoYXJlZCB9LFxuICAgICAgKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbHVyZSA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgfVxuICAgIGNvbnN0IHJldHVybmVkID0gcmVhZFdvcmtlclJlcG9ydChyZXN1bHRzLCBbdGFyZ2V0LmlkXSwgcmVwb3J0cywgXCJwcmVwYXJlZCBpbWFnZVwiLCBmYWlsdXJlKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAocmV0dXJuZWQudGltaW5ncykgcnVuLnRpbWluZ3MgPSByZXR1cm5lZC50aW1pbmdzO1xuICAgIGlmIChyZXR1cm5lZC5jb25zdW1lcikgcnVuLmNvbnN1bWVyID0gcmV0dXJuZWQuY29uc3VtZXI7XG4gIH0gZWxzZSBpZiAodGFyZ2V0LmtpbmQgPT09IFwiZW52aXJvbm1lbnRcIiB8fCBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkludGVncmF0aW9uKSB7XG4gICAgY29uc3QgZW52ID0ge1xuICAgICAgLi4ucHJvY2Vzcy5lbnYsXG4gICAgICAuLi5zaGFyZWQsXG4gICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiB3b3Jrc3BhY2UsXG4gICAgICBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGRpc3RyaWJ1dGlvbixcbiAgICAgIFdPUktCRU5DSF9DSV9ET0NLRVI6IGFkYXB0ZXIsXG4gICAgICAuLi4oY2FuZGlkYXRlID8geyBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiBjYW5kaWRhdGUgfSA6IHt9KSxcbiAgICB9O1xuICAgIGlmICh0YXJnZXQuZW52aXJvbm1lbnQgPT09IFwiZGV2Y29udGFpbmVyXCIpXG4gICAgICBleGVjdXRlKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLWRldmNvbnRhaW5lclwiXSwgZW52KTtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBleGVjdXRlQ0lUYXJnZXRzKHtcbiAgICAgIHRhcmdldHM6IFt0YXJnZXRdLFxuICAgICAgd29ya3NwYWNlLFxuICAgICAgZGlzdHJpYnV0aW9uLFxuICAgICAgcmVwb3J0cyxcbiAgICAgIHJlc3VsdEZpbGU6IHJlc3VsdHMsXG4gICAgICBlbnYsXG4gICAgICAuLi4ob3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgb3BlcmF0aW9uIH0pLFxuICAgICAgaW5zdGFsbFByZXJlcXVpc2l0ZXM6IG9wZXJhdGlvbiA9PT0gQ0lPcGVyYXRpb24uSW50ZWdyYXRpb24sXG4gICAgICAuLi4oY29uc3VtZXIgJiYgY2FuZGlkYXRlID8geyBjb25zdW1lcjogeyBzZWxlY3Rpb246IGNvbnN1bWVyLCBjYW5kaWRhdGUgfSB9IDoge30pLFxuICAgIH0pO1xuICAgIHJ1bi50YXJnZXRzID0gcmVzdWx0LnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJlc3VsdC5lcnJvcnM7XG4gICAgaWYgKHJlc3VsdC50aW1pbmdzKSBydW4udGltaW5ncyA9IHJlc3VsdC50aW1pbmdzO1xuICAgIGlmIChyZXN1bHQuY29uc3VtZXIpIHJ1bi5jb25zdW1lciA9IHJlc3VsdC5jb25zdW1lcjtcbiAgfSBlbHNlIHtcbiAgICBta2RpclN5bmMoam9pbihyZXBvcnRzLCBcImhvbWVcIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgIHdyaXRlRmlsZVN5bmMoam9pbihyZXBvcnRzLCBcInRhcmdldHMuanNvblwiKSwgSlNPTi5zdHJpbmdpZnkoW3RhcmdldF0pKTtcbiAgICBjb25zdCBndWVzdFdvcmtzcGFjZSA9IGdpdERpcmVjdG9yeSA/IHdvcmtzcGFjZSA6IFwiL3dvcmtzcGFjZVwiO1xuICAgIGNvbnN0IGluc2lkZSA9IHJlbGF0aXZlKHdvcmtzcGFjZSwgZGlzdHJpYnV0aW9uKTtcbiAgICBjb25zdCBzaGFyZWRSdW50aW1lID0gaW5zaWRlID09PSBcIi4uXCIgfHwgaW5zaWRlLnN0YXJ0c1dpdGgoYC4uJHtzZXB9YCkgfHwgaXNBYnNvbHV0ZShpbnNpZGUpO1xuICAgIGNvbnN0IGd1ZXN0RGlzdHJpYnV0aW9uID0gc2hhcmVkUnVudGltZSA/IFwiL29wdC93b3JrYmVuY2gtcnVudGltZVwiIDogam9pbihndWVzdFdvcmtzcGFjZSwgaW5zaWRlKTtcbiAgICBsZXQgY29udGFpbmVyRXJyb3I6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgIHRyeSB7XG4gICAgICBleGVjdXRlKFwiZG9ja2VyXCIsIFtcbiAgICAgICAgXCJydW5cIixcbiAgICAgICAgXCItLXJtXCIsXG4gICAgICAgIFwiLS1sYWJlbFwiLFxuICAgICAgICBgd29ya2JlbmNoLmNpLndvcmtzcGFjZT0ke3dvcmtzcGFjZX1gLFxuICAgICAgICBcIi0tbmV0d29yaz1ob3N0XCIsXG4gICAgICAgIFwiLS1jYXAtZHJvcD1BTExcIixcbiAgICAgICAgXCItLXNlY3VyaXR5LW9wdD1uby1uZXctcHJpdmlsZWdlc1wiLFxuICAgICAgICBcIi0tdXNlclwiLFxuICAgICAgICBgJHtTdHJpbmcodWlkKX06JHtTdHJpbmcoZ2lkKX1gLFxuICAgICAgICBcIi0td29ya2RpclwiLFxuICAgICAgICBndWVzdFdvcmtzcGFjZSxcbiAgICAgICAgLi4uKFxuICAgICAgICAgIFtcbiAgICAgICAgICAgIFt3b3Jrc3BhY2UsIGd1ZXN0V29ya3NwYWNlXSxcbiAgICAgICAgICAgIC4uLihnaXREaXJlY3RvcnkgPyBbW2dpdERpcmVjdG9yeSwgZ2l0RGlyZWN0b3J5XSBhcyBjb25zdF0gOiBbXSksXG4gICAgICAgICAgICBbY2FjaGUsIGNhY2hlXSxcbiAgICAgICAgICAgIC4uLihzdG9yYWdlID09PSBjYWNoZSA/IFtdIDogW1tzdG9yYWdlLCBzdG9yYWdlXSBhcyBjb25zdF0pLFxuICAgICAgICAgICAgW3JlcG9ydHMsIFwiL3JlcG9ydHNcIl0sXG4gICAgICAgICAgXSBhcyBjb25zdFxuICAgICAgICApLmZsYXRNYXAoKFtzb3VyY2UsIGRlc3RpbmF0aW9uXSkgPT4ge1xuICAgICAgICAgIHJldHVybiBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtzb3VyY2V9YCwgYGRzdD0ke2Rlc3RpbmF0aW9ufWApXTtcbiAgICAgICAgfSksXG4gICAgICAgIC4uLihzaGFyZWRSdW50aW1lXG4gICAgICAgICAgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtkaXN0cmlidXRpb259YCwgYGRzdD0ke2d1ZXN0RGlzdHJpYnV0aW9ufWAsIFwicmVhZG9ubHlcIildXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihnaXRPYmplY3RzXG4gICAgICAgICAgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtnaXRPYmplY3RzfWAsIGBkc3Q9JHtnaXRPYmplY3RzfWAsIFwicmVhZG9ubHlcIildXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihjYW5kaWRhdGUgPyBbXCItLW1vdW50XCIsIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtjYW5kaWRhdGV9YCwgXCJkc3Q9L2NhbmRpZGF0ZVwiLCBcInJlYWRvbmx5XCIpXSA6IFtdKSxcbiAgICAgICAgLi4uT2JqZWN0LmVudHJpZXMoe1xuICAgICAgICAgIC4uLnNoYXJlZCxcbiAgICAgICAgICAuLi5vcGVyYXRpb25FbnZpcm9ubWVudCxcbiAgICAgICAgICBIT01FOiBcIi9yZXBvcnRzL2hvbWVcIixcbiAgICAgICAgICBSVU5ORVJfVEVNUDogXCIvcmVwb3J0c1wiLFxuICAgICAgICAgIFRNUERJUjogXCIvdG1wXCIsXG4gICAgICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBndWVzdERpc3RyaWJ1dGlvbixcbiAgICAgICAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiBndWVzdFdvcmtzcGFjZSxcbiAgICAgICAgICBXT1JLQkVOQ0hfQ0lfVEFSR0VUUzogXCIvcmVwb3J0cy90YXJnZXRzLmpzb25cIixcbiAgICAgICAgICAuLi4oY2FuZGlkYXRlID8geyBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiBcIi9jYW5kaWRhdGVcIiB9IDoge30pLFxuICAgICAgICAgIC4uLihjb25zdW1lciA/IHsgV09SS0JFTkNIX0NJX0NPTlNVTUVSOiBKU09OLnN0cmluZ2lmeShjb25zdW1lcikgfSA6IHt9KSxcbiAgICAgICAgfSkuZmxhdE1hcCgoW2tleSwgdmFsdWVdKSA9PiBbXCItLWVudlwiLCBgJHtrZXl9PSR7dmFsdWV9YF0pLFxuICAgICAgICByZXF1aXJlZChpbWFnZSwgXCJNaXNzaW5nIHdvcmtlciBpbWFnZVwiKSxcbiAgICAgICAgXCJub2RlXCIsXG4gICAgICAgIGAke2d1ZXN0RGlzdHJpYnV0aW9ufS9zY3JpcHRzL2NpLWxpbnV4L3J1bi5tanNgLFxuICAgICAgXSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnRhaW5lckVycm9yID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICB9XG4gICAgY29uc3QgcmV0dXJuZWQgPSByZWFkV29ya2VyUmVwb3J0KFxuICAgICAgam9pbihyZXBvcnRzLCBcImd1ZXN0LXJlc3VsdHMuanNvblwiKSxcbiAgICAgIFt0YXJnZXQuaWRdLFxuICAgICAgcmVwb3J0cyxcbiAgICAgIFwibmF0aXZlIGNvbnRhaW5lclwiLFxuICAgICAgY29udGFpbmVyRXJyb3IsXG4gICAgKTtcbiAgICBydW4udGFyZ2V0cyA9IHJldHVybmVkLnRhcmdldHM7XG4gICAgcnVuLmVycm9ycyA9IHJldHVybmVkLmVycm9ycztcbiAgICBpZiAocmV0dXJuZWQudGltaW5ncykgcnVuLnRpbWluZ3MgPSByZXR1cm5lZC50aW1pbmdzO1xuICAgIGlmIChyZXR1cm5lZC5jb25zdW1lcikgcnVuLmNvbnN1bWVyID0gcmV0dXJuZWQuY29uc3VtZXI7XG4gIH1cbn0gY2F0Y2ggKGVycm9yKSB7XG4gIHJ1bi5lcnJvcnMucHVzaCh7XG4gICAgcGhhc2U6IFwidGFyZ2V0IGV4ZWN1dGlvbiBvciByZXN1bHRzXCIsXG4gICAgbWVzc2FnZTogZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmcoZXJyb3IpLFxuICB9KTtcbn0gZmluYWxseSB7XG4gIHdyaXRlUnVuUmVwb3J0KHJlc3VsdHMsIHJ1bik7XG59XG5pZiAoIXJ1blN1Y2NlZWRlZChydW4pKSBwcm9jZXNzLmV4aXRDb2RlID0gMTtcbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsd0JBQXdCO0FBQ2pDLFNBQVMsbUJBQW1CO0FBQzVCLFNBQVMsVUFBVSxpQkFBaUI7QUFDcEMsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxXQUFXLGNBQWMscUJBQXFCO0FBQ3ZELFNBQVMsWUFBWSxNQUFNLFVBQVUsV0FBVztBQUNoRCxTQUFTLHdCQUF3QjtBQUNqQyxTQUFTLG1CQUFtQjtBQUM1QixTQUFTLGlCQUFpQixjQUFjLHNCQUFzQjtBQUM5RCxTQUFTLDRCQUE0QjtBQUdyQyxNQUFNO0FBQUEsRUFDSjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFDRixJQUFJLHFCQUFxQixLQUFLLE1BQU0sYUFBYSxTQUFTLFFBQVEsS0FBSyxDQUFDLEdBQUcsNkJBQTZCLEdBQUcsTUFBTSxDQUFDLENBQUM7QUFDbkgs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QUUsQ0FBQztBQUFBLFFBQ3BGLENBQUM7QUFBQSxRQUNELEdBQUksZ0JBQ0EsQ0FBQyxXQUFXLFlBQVksYUFBYSxPQUFPLFlBQVksSUFBSSxPQUFPLGlCQUFpQixJQUFJLFVBQVUsQ0FBQyxJQUNuRyxDQUFDO0FBQUEsUUFDTCxHQUFJLGFBQ0EsQ0FBQyxXQUFXLFlBQVksYUFBYSxPQUFPLFVBQVUsSUFBSSxPQUFPLFVBQVUsSUFBSSxVQUFVLENBQUMsSUFDMUYsQ0FBQztBQUFBLFFBQ0wsR0FBSSxZQUFZLENBQUMsV0FBVyxZQUFZLGFBQWEsT0FBTyxTQUFTLElBQUksa0JBQWtCLFVBQVUsQ0FBQyxJQUFJLENBQUM7QUFBQSxRQUMzRyxHQUFHLE9BQU8sUUFBUTtBQUFBLFVBQ2hCLEdBQUc7QUFBQSxVQUNILEdBQUc7QUFBQSxVQUNILE1BQU07QUFBQSxVQUNOLGFBQWE7QUFBQSxVQUNiLFFBQVE7QUFBQSxVQUNSLDZCQUE2QjtBQUFBLFVBQzdCLHdCQUF3QjtBQUFBLFVBQ3hCLHNCQUFzQjtBQUFBLFVBQ3RCLEdBQUksWUFBWSxFQUFFLHdCQUF3QixhQUFhLElBQUksQ0FBQztBQUFBLFVBQzVELEdBQUksV0FBVyxFQUFFLHVCQUF1QixLQUFLLFVBQVUsUUFBUSxFQUFFLElBQUksQ0FBQztBQUFBLFFBQ3hFLENBQUMsRUFBRSxRQUFRLENBQUMsQ0FBQyxLQUFLLEtBQUssTUFBTSxDQUFDLFNBQVMsR0FBRyxHQUFHLElBQUksS0FBSyxFQUFFLENBQUM7QUFBQSxRQUN6RCxTQUFTLE9BQU8sc0JBQXNCO0FBQUEsUUFDdEM7QUFBQSxRQUNBLEdBQUcsaUJBQWlCO0FBQUEsTUFDdEIsQ0FBQztBQUFBLElBQ0gsU0FBUyxPQUFPO0FBQ2QsdUJBQWlCLFVBQVUsS0FBSztBQUFBLElBQ2xDO0FBQ0EsVUFBTSxXQUFXO0FBQUEsTUFDZixLQUFLLFNBQVMsb0JBQW9CO0FBQUEsTUFDbEMsQ0FBQyxPQUFPLEVBQUU7QUFBQSxNQUNWO0FBQUEsTUFDQTtBQUFBLE1BQ0E7QUFBQSxJQUNGO0FBQ0EsUUFBSSxVQUFVLFNBQVM7QUFDdkIsUUFBSSxTQUFTLFNBQVM7QUFDdEIsUUFBSSxTQUFTLFFBQVMsS0FBSSxVQUFVLFNBQVM7QUFDN0MsUUFBSSxTQUFTLFNBQVUsS0FBSSxXQUFXLFNBQVM7QUFBQSxFQUNqRDtBQUNGLFNBQVMsT0FBTztBQUNkLE1BQUksT0FBTyxLQUFLO0FBQUEsSUFDZCxPQUFPO0FBQUEsSUFDUCxTQUFTLGlCQUFpQixRQUFRLE1BQU0sVUFBVSxPQUFPLEtBQUs7QUFBQSxFQUNoRSxDQUFDO0FBQ0gsVUFBRTtBQUNBLGlCQUFlLFNBQVMsR0FBRztBQUM3QjtBQUNBLElBQUksQ0FBQyxhQUFhLEdBQUcsRUFBRyxTQUFRLFdBQVc7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9jaS1saW51eC9qb2IubWpzIn0=
