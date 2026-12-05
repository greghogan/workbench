// Generated from ci-run.mts; edit the TypeScript source.
import { isStringArray, required, record, string, capturedText, errorFrom } from "../app/src/core/runtime/values.mjs";
import { errorMessage } from "../app/src/core/execution/ci/support/ci-results.mjs";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { compilerCompatibilityRoles } from "../app/src/core/execution/ci/support/ci-contract.mjs";
import {
  collectReports,
  reportState,
  verifyDiagnosticCheck
} from "../app/src/core/execution/ci/support/ci-reports.mjs";
const roots = JSON.parse(process.env.CHECK_ROOTS ?? "[]");
if (!isStringArray(roots) || !roots.length || roots.some((root) => typeof root !== "string" || !root))
  throw new Error("CHECK_ROOTS must list configured roots");
const workspace = process.cwd();
if (process.env.WORKBENCH_CI_TARGET && process.env.RUNNER_TEMP)
  process.env.WORKBENCH_STATE_HOME = join(
    process.env.WORKBENCH_DEVCONTAINER === "1" ? tmpdir() : process.env.RUNNER_TEMP,
    "workbench-state"
  );
const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT ?? workspace;
const mode = required(process.argv[2], "Missing CI mode");
function run(command, args, cwd = workspace, env = process.env, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit"
  });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed: ${String(result.error ?? result.status)}`);
  return capturedText(result.stdout);
}
const cli = (...args) => run(process.execPath, [join(distribution, "bin/workbench.mjs"), ...args]);
cli("project", "add", workspace);
const toolchain = process.env.CHECK_TOOLCHAIN ? ["--toolchain", process.env.CHECK_TOOLCHAIN] : [];
let failed = false;
const successful = [];
for (const [index, root] of roots.entries()) {
  console.log(`::group::${mode}: ${root}`);
  try {
    if (mode === "native-verify") {
      try {
        cli("image-tool-probe", "native", "--path", root, "--selected-only", ...toolchain);
      } catch {
        cli("tools", "install", "--path", root, "--exclude-tool", "miri", ...toolchain);
      }
    } else if (mode === "consumer-runtime") {
      cli("tools", "install", "--path", root, "--tool", "node");
    } else if (["native", "native-install", "native-check"].includes(mode)) {
      if (mode !== "native-check") {
        cli("tools", "install", "--path", root, "--exclude-tool", "miri", ...toolchain);
        if (process.env.WORKBENCH_PREPARED !== "1" && process.env.WORKBENCH_OFFLINE !== "1")
          cli("prepare", "--path", root, "--environment", "native", ...toolchain);
      }
      if (mode !== "native-install") {
        const name = process.env.WORKBENCH_CI_NAMED_CHECK;
        const network = process.env.WORKBENCH_CI_CHECK_NETWORK ?? "all";
        const report = process.env.RUNNER_TEMP && (name || process.platform !== "linux" || network !== "all") ? join(process.env.RUNNER_TEMP, name ? "check.json" : `check-${String(index)}.json`) : void 0;
        cli(
          "ci-checks",
          root,
          "--network",
          network,
          ...toolchain,
          ...name ? ["--check", name] : [],
          ...report ? ["--report", report] : []
        );
        if (report && name) verifyDiagnosticCheck(JSON.parse(readFileSync(report, "utf8")), name);
      }
    } else if (mode === "integration") {
      const consumer = process.argv.slice(3);
      if (consumer.length) {
        cli(
          "shell",
          "--path",
          root,
          "--environment",
          "native",
          ...toolchain,
          "--",
          "node",
          join(distribution, "scripts/check-consumers.mts"),
          ...consumer
        );
        continue;
      }
      const source = join(workspace, root, "build", "consumer-integration");
      const before = reportState(source);
      const destination = join(
        required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"),
        "consumer-integration",
        String(index)
      );
      let failure;
      try {
        cli("check", "--role", "integration", "--path", root, "--environment", "native", "--no-cache", ...toolchain);
      } catch (error) {
        failure = errorFrom(error);
      }
      try {
        collectReports(source, destination, before);
      } catch (error) {
        if (failure !== void 0)
          throw new AggregateError(
            [failure, error],
            `Integration check and report collection failed: ${errorMessage(failure)}; ${errorMessage(error)}`,
            { cause: error }
          );
        throw error;
      }
      if (failure !== void 0) throw failure;
    } else if (mode === "release") {
      const candidate = root === "." ? process.env.WORKBENCH_CI_CANDIDATE : void 0;
      if (!candidate) cli("check", "--role", "release", "--path", root, "--environment", "native", ...toolchain);
      const artifacts = join(required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"), "release-artifacts");
      mkdirSync(artifacts, { recursive: true });
      const pathVariables = () => record(
        record(
          JSON.parse(
            run(
              process.execPath,
              [
                join(distribution, "bin/workbench.mjs"),
                "paths",
                "--path",
                root,
                "--environment",
                "native",
                ...toolchain
              ],
              workspace,
              process.env,
              true
            )
          ),
          "Invalid project paths"
        ).variables,
        "Missing path variables"
      );
      const directory = candidate ? join(candidate, "workbench-artifacts") : string(pathVariables().WORKBENCH_DIST_DIR, "Missing release directory");
      const format = process.platform === "linux" ? "tar.gz" : "zip";
      const { verifyPackedRelease } = createRequire(import.meta.url)(
        "../bundle/package.cjs"
      );
      const cancellation = processCancellation();
      try {
        await verifyPackedRelease(
          directory,
          join(artifacts, `${String(index)}.${format}`),
          format,
          cancellation.signal,
          (extracted) => {
            run(
              process.execPath,
              [
                join(distribution, "bin/workbench.mjs"),
                "check",
                "--role",
                "release-verify",
                "--path",
                root,
                "--environment",
                "native",
                ...toolchain
              ],
              workspace,
              { ...process.env, WORKBENCH_CI_CANDIDATE: void 0, WORKBENCH_RELEASE_ARTIFACT: extracted }
            );
          }
        );
      } finally {
        cancellation.close();
      }
      writeFileSync(join(artifacts, `${String(index)}.txt`), `${root}
`);
    } else if (mode === "environment") {
      cli(
        "ci-checks",
        root,
        "--environment",
        required(process.env.CHECK_ENVIRONMENT, "CHECK_ENVIRONMENT is required"),
        "--network",
        process.env.WORKBENCH_CI_CHECK_NETWORK ?? "all"
      );
    } else if (mode === "compatibility" || mode === "python") {
      const runtime = mode === "python" ? "python" : process.env.RUNTIME;
      const version = mode === "python" ? process.env.PYTHON_VERSION : process.env.RUNTIME_VERSION;
      if (!runtime || !["node", "python", "go", "rust", "java", "ruby", "php"].includes(runtime) || !version)
        throw new Error("compatibility requires a runtime and version");
      run(
        process.execPath,
        [join(distribution, "bin/workbench.mjs"), "compatibility-exec", root, runtime, version, "--checks"],
        workspace,
        { ...process.env, CHECK_ROOTS: JSON.stringify([root]) }
      );
    } else if (mode === "compiler" || mode === "compiler-install") {
      const selection = [
        "--compiler",
        required(process.env.COMPILER, "COMPILER is required"),
        "--compiler-version",
        required(process.env.COMPILER_VERSION, "COMPILER_VERSION is required")
      ];
      if (mode === "compiler-install") cli("tools", "install", "--path", root, ...selection);
      else {
        const roles = JSON.parse(process.env.CHECK_ROLES ?? "[]");
        if (!isStringArray(roles) || !roles.length || roles.some((role) => !compilerCompatibilityRoles.includes(role)))
          throw new Error("CHECK_ROLES must list compiler compatibility roles");
        for (const role of roles) cli("check", "--role", role, "--path", root, "--environment", "native", ...selection);
      }
    } else throw new Error(`unknown CI mode: ${mode}`);
    successful.push(root);
  } catch (error) {
    failed = true;
    console.error(`::error::${root}: ${errorMessage(error)}`);
  } finally {
    console.log("::endgroup::");
  }
}
if (["native", "native-install", "native-check", "release"].includes(mode) && process.env.GITHUB_OUTPUT)
  appendFileSync(process.env.GITHUB_OUTPUT, `roots=${JSON.stringify(successful)}
`);
if (failed) process.exitCode = 1;
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJ1bi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNTdHJpbmdBcnJheSwgcmVxdWlyZWQsIHJlY29yZCwgc3RyaW5nLCBjYXB0dXJlZFRleHQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBjcmVhdGVSZXF1aXJlIH0gZnJvbSBcIm5vZGU6bW9kdWxlXCI7XG5pbXBvcnQgeyBwcm9jZXNzQ2FuY2VsbGF0aW9uIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qc1wiO1xuaW1wb3J0IHsgY29tcGlsZXJDb21wYXRpYmlsaXR5Um9sZXMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHtcbiAgY29sbGVjdFJlcG9ydHMsXG4gIHJlcG9ydFN0YXRlLFxuICB2ZXJpZnlEaWFnbm9zdGljQ2hlY2ssXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVwb3J0cy5tanNcIjtcblxuY29uc3Qgcm9vdHM6IHVua25vd24gPSBKU09OLnBhcnNlKHByb2Nlc3MuZW52LkNIRUNLX1JPT1RTID8/IFwiW11cIik7XG5pZiAoIWlzU3RyaW5nQXJyYXkocm9vdHMpIHx8ICFyb290cy5sZW5ndGggfHwgcm9vdHMuc29tZSgocm9vdCkgPT4gdHlwZW9mIHJvb3QgIT09IFwic3RyaW5nXCIgfHwgIXJvb3QpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST09UUyBtdXN0IGxpc3QgY29uZmlndXJlZCByb290c1wiKTtcbmNvbnN0IHdvcmtzcGFjZSA9IHByb2Nlc3MuY3dkKCk7XG4vLyBSZWdpc3RyYXRpb24gc3RheXMgcHJpdmF0ZS4gQ29udGFpbmVyIHN0YXRlIGJlbG9uZ3MgdG8gaXRzIGRpc3Bvc2FibGUgZmlsZXN5c3RlbSxcbi8vIHNvIGEgdGVybWluYXRlZCBndWVzdCBjYW5ub3QgbGVhdmUgdW5yZWFkYWJsZSBwcml2YXRlIGRpcmVjdG9yaWVzIGluIHVwbG9hZGVkIHJlcG9ydHMuXG5pZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX1RBUkdFVCAmJiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUClcbiAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1NUQVRFX0hPTUUgPSBqb2luKFxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9ERVZDT05UQUlORVIgPT09IFwiMVwiID8gdG1wZGlyKCkgOiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCxcbiAgICBcIndvcmtiZW5jaC1zdGF0ZVwiLFxuICApO1xuY29uc3QgZGlzdHJpYnV0aW9uID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UID8/IHdvcmtzcGFjZTtcbmNvbnN0IG1vZGUgPSByZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBDSSBtb2RlXCIpO1xuZnVuY3Rpb24gcnVuKGNvbW1hbmQ6IHN0cmluZywgYXJnczogc3RyaW5nW10sIGN3ZCA9IHdvcmtzcGFjZSwgZW52ID0gcHJvY2Vzcy5lbnYsIGNhcHR1cmUgPSBmYWxzZSkge1xuICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywge1xuICAgIGN3ZCxcbiAgICBlbnYsXG4gICAgZW5jb2Rpbmc6IFwidXRmOFwiLFxuICAgIHN0ZGlvOiBjYXB0dXJlID8gW1wiaWdub3JlXCIsIFwicGlwZVwiLCBcImluaGVyaXRcIl0gOiBcImluaGVyaXRcIixcbiAgfSk7XG4gIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7Y29tbWFuZH0gZmFpbGVkOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0YXR1cyl9YCk7XG4gIHJldHVybiBjYXB0dXJlZFRleHQocmVzdWx0LnN0ZG91dCk7XG59XG5jb25zdCBjbGkgPSAoLi4uYXJnczogc3RyaW5nW10pID0+IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIC4uLmFyZ3NdKTtcbmNsaShcInByb2plY3RcIiwgXCJhZGRcIiwgd29ya3NwYWNlKTtcbmNvbnN0IHRvb2xjaGFpbiA9IHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTiA/IFtcIi0tdG9vbGNoYWluXCIsIHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTl0gOiBbXTtcbmxldCBmYWlsZWQgPSBmYWxzZTtcbmNvbnN0IHN1Y2Nlc3NmdWwgPSBbXTtcbmZvciAoY29uc3QgW2luZGV4LCByb290XSBvZiByb290cy5lbnRyaWVzKCkpIHtcbiAgY29uc29sZS5sb2coYDo6Z3JvdXA6OiR7bW9kZX06ICR7cm9vdH1gKTtcbiAgdHJ5IHtcbiAgICBpZiAobW9kZSA9PT0gXCJuYXRpdmUtdmVyaWZ5XCIpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNsaShcImltYWdlLXRvb2wtcHJvYmVcIiwgXCJuYXRpdmVcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLXNlbGVjdGVkLW9ubHlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvLyBBIHByZWNlZGluZyBjb250YWluZXIgbWF5IGhhdmUgdXNlZCBhIHRvb2wgYWJzZW50IGZyb20gdGhlIGZyZXNoIGltYWdlLlxuICAgICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWV4Y2x1ZGUtdG9vbFwiLCBcIm1pcmlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiY29uc3VtZXItcnVudGltZVwiKSB7XG4gICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLXRvb2xcIiwgXCJub2RlXCIpO1xuICAgIH0gZWxzZSBpZiAoW1wibmF0aXZlXCIsIFwibmF0aXZlLWluc3RhbGxcIiwgXCJuYXRpdmUtY2hlY2tcIl0uaW5jbHVkZXMobW9kZSkpIHtcbiAgICAgIC8vIE1pcmkgaXMgYW4gZXhwbGljaXRseSBzZWxlY3RlZCBtYW51YWwgY2hlY2ssIG5vdCBwYXJ0IG9mIHRoZSBvcmRpbmFyeSBDSSBzdGFnZS5cbiAgICAgIGlmIChtb2RlICE9PSBcIm5hdGl2ZS1jaGVja1wiKSB7XG4gICAgICAgIGNsaShcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZXhjbHVkZS10b29sXCIsIFwibWlyaVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgICBpZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BSRVBBUkVEICE9PSBcIjFcIiAmJiBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfT0ZGTElORSAhPT0gXCIxXCIpXG4gICAgICAgICAgY2xpKFwicHJlcGFyZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH1cbiAgICAgIGlmIChtb2RlICE9PSBcIm5hdGl2ZS1pbnN0YWxsXCIpIHtcbiAgICAgICAgY29uc3QgbmFtZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9OQU1FRF9DSEVDSztcbiAgICAgICAgY29uc3QgbmV0d29yayA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DSEVDS19ORVRXT1JLID8/IFwiYWxsXCI7XG4gICAgICAgIGNvbnN0IHJlcG9ydCA9XG4gICAgICAgICAgcHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAgJiYgKG5hbWUgfHwgcHJvY2Vzcy5wbGF0Zm9ybSAhPT0gXCJsaW51eFwiIHx8IG5ldHdvcmsgIT09IFwiYWxsXCIpXG4gICAgICAgICAgICA/IGpvaW4ocHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAsIG5hbWUgPyBcImNoZWNrLmpzb25cIiA6IGBjaGVjay0ke1N0cmluZyhpbmRleCl9Lmpzb25gKVxuICAgICAgICAgICAgOiB1bmRlZmluZWQ7XG4gICAgICAgIGNsaShcbiAgICAgICAgICBcImNpLWNoZWNrc1wiLFxuICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgXCItLW5ldHdvcmtcIixcbiAgICAgICAgICBuZXR3b3JrLFxuICAgICAgICAgIC4uLnRvb2xjaGFpbixcbiAgICAgICAgICAuLi4obmFtZSA/IFtcIi0tY2hlY2tcIiwgbmFtZV0gOiBbXSksXG4gICAgICAgICAgLi4uKHJlcG9ydCA/IFtcIi0tcmVwb3J0XCIsIHJlcG9ydF0gOiBbXSksXG4gICAgICAgICk7XG4gICAgICAgIGlmIChyZXBvcnQgJiYgbmFtZSkgdmVyaWZ5RGlhZ25vc3RpY0NoZWNrKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKHJlcG9ydCwgXCJ1dGY4XCIpKSwgbmFtZSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcImludGVncmF0aW9uXCIpIHtcbiAgICAgIGNvbnN0IGNvbnN1bWVyID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDMpO1xuICAgICAgaWYgKGNvbnN1bWVyLmxlbmd0aCkge1xuICAgICAgICBjbGkoXG4gICAgICAgICAgXCJzaGVsbFwiLFxuICAgICAgICAgIFwiLS1wYXRoXCIsXG4gICAgICAgICAgcm9vdCxcbiAgICAgICAgICBcIi0tZW52aXJvbm1lbnRcIixcbiAgICAgICAgICBcIm5hdGl2ZVwiLFxuICAgICAgICAgIC4uLnRvb2xjaGFpbixcbiAgICAgICAgICBcIi0tXCIsXG4gICAgICAgICAgXCJub2RlXCIsXG4gICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaGVjay1jb25zdW1lcnMubXRzXCIpLFxuICAgICAgICAgIC4uLmNvbnN1bWVyLFxuICAgICAgICApO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNvdXJjZSA9IGpvaW4od29ya3NwYWNlLCByb290LCBcImJ1aWxkXCIsIFwiY29uc3VtZXItaW50ZWdyYXRpb25cIik7XG4gICAgICBjb25zdCBiZWZvcmUgPSByZXBvcnRTdGF0ZShzb3VyY2UpO1xuICAgICAgY29uc3QgZGVzdGluYXRpb24gPSBqb2luKFxuICAgICAgICByZXF1aXJlZChwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgXCJSVU5ORVJfVEVNUCBpcyByZXF1aXJlZFwiKSxcbiAgICAgICAgXCJjb25zdW1lci1pbnRlZ3JhdGlvblwiLFxuICAgICAgICBTdHJpbmcoaW5kZXgpLFxuICAgICAgKTtcbiAgICAgIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNsaShcImNoZWNrXCIsIFwiLS1yb2xlXCIsIFwiaW50ZWdyYXRpb25cIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWVudmlyb25tZW50XCIsIFwibmF0aXZlXCIsIFwiLS1uby1jYWNoZVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbHVyZSA9IGVycm9yRnJvbShlcnJvcik7XG4gICAgICB9XG4gICAgICB0cnkge1xuICAgICAgICBjb2xsZWN0UmVwb3J0cyhzb3VyY2UsIGRlc3RpbmF0aW9uLCBiZWZvcmUpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgaWYgKGZhaWx1cmUgIT09IHVuZGVmaW5lZClcbiAgICAgICAgICB0aHJvdyBuZXcgQWdncmVnYXRlRXJyb3IoXG4gICAgICAgICAgICBbZmFpbHVyZSwgZXJyb3JdLFxuICAgICAgICAgICAgYEludGVncmF0aW9uIGNoZWNrIGFuZCByZXBvcnQgY29sbGVjdGlvbiBmYWlsZWQ6ICR7ZXJyb3JNZXNzYWdlKGZhaWx1cmUpfTsgJHtlcnJvck1lc3NhZ2UoZXJyb3IpfWAsXG4gICAgICAgICAgICB7IGNhdXNlOiBlcnJvciB9LFxuICAgICAgICAgICk7XG4gICAgICAgIHRocm93IGVycm9yO1xuICAgICAgfVxuICAgICAgaWYgKGZhaWx1cmUgIT09IHVuZGVmaW5lZCkgdGhyb3cgZmFpbHVyZTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwicmVsZWFzZVwiKSB7XG4gICAgICAvLyBUaGUgcGxhdGZvcm3igJlzIG5hdGl2ZSBjYW5kaWRhdGUgaXMgYWxzbyB0aGUgaW5wdXQgdG8gaXRzIHJlbGVhc2UgdmVyaWZpY2F0aW9uLlxuICAgICAgY29uc3QgY2FuZGlkYXRlID0gcm9vdCA9PT0gXCIuXCIgPyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0lfQ0FORElEQVRFIDogdW5kZWZpbmVkO1xuICAgICAgaWYgKCFjYW5kaWRhdGUpIGNsaShcImNoZWNrXCIsIFwiLS1yb2xlXCIsIFwicmVsZWFzZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIGNvbnN0IGFydGlmYWN0cyA9IGpvaW4ocmVxdWlyZWQocHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAsIFwiUlVOTkVSX1RFTVAgaXMgcmVxdWlyZWRcIiksIFwicmVsZWFzZS1hcnRpZmFjdHNcIik7XG4gICAgICBta2RpclN5bmMoYXJ0aWZhY3RzLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGNvbnN0IHBhdGhWYXJpYWJsZXMgPSAoKSA9PlxuICAgICAgICByZWNvcmQoXG4gICAgICAgICAgcmVjb3JkKFxuICAgICAgICAgICAgSlNPTi5wYXJzZShcbiAgICAgICAgICAgICAgcnVuKFxuICAgICAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICAgICAgW1xuICAgICAgICAgICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgICAgICAgICBcInBhdGhzXCIsXG4gICAgICAgICAgICAgICAgICBcIi0tcGF0aFwiLFxuICAgICAgICAgICAgICAgICAgcm9vdCxcbiAgICAgICAgICAgICAgICAgIFwiLS1lbnZpcm9ubWVudFwiLFxuICAgICAgICAgICAgICAgICAgXCJuYXRpdmVcIixcbiAgICAgICAgICAgICAgICAgIC4uLnRvb2xjaGFpbixcbiAgICAgICAgICAgICAgICBdLFxuICAgICAgICAgICAgICAgIHdvcmtzcGFjZSxcbiAgICAgICAgICAgICAgICBwcm9jZXNzLmVudixcbiAgICAgICAgICAgICAgICB0cnVlLFxuICAgICAgICAgICAgICApLFxuICAgICAgICAgICAgKSxcbiAgICAgICAgICAgIFwiSW52YWxpZCBwcm9qZWN0IHBhdGhzXCIsXG4gICAgICAgICAgKS52YXJpYWJsZXMsXG4gICAgICAgICAgXCJNaXNzaW5nIHBhdGggdmFyaWFibGVzXCIsXG4gICAgICAgICk7XG4gICAgICBjb25zdCBkaXJlY3RvcnkgPSBjYW5kaWRhdGVcbiAgICAgICAgPyBqb2luKGNhbmRpZGF0ZSwgXCJ3b3JrYmVuY2gtYXJ0aWZhY3RzXCIpXG4gICAgICAgIDogc3RyaW5nKHBhdGhWYXJpYWJsZXMoKS5XT1JLQkVOQ0hfRElTVF9ESVIsIFwiTWlzc2luZyByZWxlYXNlIGRpcmVjdG9yeVwiKTtcbiAgICAgIGNvbnN0IGZvcm1hdCA9IHByb2Nlc3MucGxhdGZvcm0gPT09IFwibGludXhcIiA/IFwidGFyLmd6XCIgOiBcInppcFwiO1xuICAgICAgY29uc3QgeyB2ZXJpZnlQYWNrZWRSZWxlYXNlIH0gPSBjcmVhdGVSZXF1aXJlKGltcG9ydC5tZXRhLnVybCkoXG4gICAgICAgIFwiLi4vYnVuZGxlL3BhY2thZ2UuY2pzXCIsXG4gICAgICApIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvYXJ0aWZhY3RzL3BhY2thZ2UuanNcIik7XG4gICAgICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCB2ZXJpZnlQYWNrZWRSZWxlYXNlKFxuICAgICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgICBqb2luKGFydGlmYWN0cywgYCR7U3RyaW5nKGluZGV4KX0uJHtmb3JtYXR9YCksXG4gICAgICAgICAgZm9ybWF0LFxuICAgICAgICAgIGNhbmNlbGxhdGlvbi5zaWduYWwsXG4gICAgICAgICAgKGV4dHJhY3RlZCkgPT4ge1xuICAgICAgICAgICAgcnVuKFxuICAgICAgICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICAgICAgICBbXG4gICAgICAgICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgICAgICAgXCJjaGVja1wiLFxuICAgICAgICAgICAgICAgIFwiLS1yb2xlXCIsXG4gICAgICAgICAgICAgICAgXCJyZWxlYXNlLXZlcmlmeVwiLFxuICAgICAgICAgICAgICAgIFwiLS1wYXRoXCIsXG4gICAgICAgICAgICAgICAgcm9vdCxcbiAgICAgICAgICAgICAgICBcIi0tZW52aXJvbm1lbnRcIixcbiAgICAgICAgICAgICAgICBcIm5hdGl2ZVwiLFxuICAgICAgICAgICAgICAgIC4uLnRvb2xjaGFpbixcbiAgICAgICAgICAgICAgXSxcbiAgICAgICAgICAgICAgd29ya3NwYWNlLFxuICAgICAgICAgICAgICB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfQ0lfQ0FORElEQVRFOiB1bmRlZmluZWQsIFdPUktCRU5DSF9SRUxFQVNFX0FSVElGQUNUOiBleHRyYWN0ZWQgfSxcbiAgICAgICAgICAgICk7XG4gICAgICAgICAgfSxcbiAgICAgICAgKTtcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIGNhbmNlbGxhdGlvbi5jbG9zZSgpO1xuICAgICAgfVxuICAgICAgd3JpdGVGaWxlU3luYyhqb2luKGFydGlmYWN0cywgYCR7U3RyaW5nKGluZGV4KX0udHh0YCksIGAke3Jvb3R9XFxuYCk7XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcImVudmlyb25tZW50XCIpIHtcbiAgICAgIGNsaShcbiAgICAgICAgXCJjaS1jaGVja3NcIixcbiAgICAgICAgcm9vdCxcbiAgICAgICAgXCItLWVudmlyb25tZW50XCIsXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LkNIRUNLX0VOVklST05NRU5ULCBcIkNIRUNLX0VOVklST05NRU5UIGlzIHJlcXVpcmVkXCIpLFxuICAgICAgICBcIi0tbmV0d29ya1wiLFxuICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0lfQ0hFQ0tfTkVUV09SSyA/PyBcImFsbFwiLFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiY29tcGF0aWJpbGl0eVwiIHx8IG1vZGUgPT09IFwicHl0aG9uXCIpIHtcbiAgICAgIGNvbnN0IHJ1bnRpbWUgPSBtb2RlID09PSBcInB5dGhvblwiID8gXCJweXRob25cIiA6IHByb2Nlc3MuZW52LlJVTlRJTUU7XG4gICAgICBjb25zdCB2ZXJzaW9uID0gbW9kZSA9PT0gXCJweXRob25cIiA/IHByb2Nlc3MuZW52LlBZVEhPTl9WRVJTSU9OIDogcHJvY2Vzcy5lbnYuUlVOVElNRV9WRVJTSU9OO1xuICAgICAgaWYgKCFydW50aW1lIHx8ICFbXCJub2RlXCIsIFwicHl0aG9uXCIsIFwiZ29cIiwgXCJydXN0XCIsIFwiamF2YVwiLCBcInJ1YnlcIiwgXCJwaHBcIl0uaW5jbHVkZXMocnVudGltZSkgfHwgIXZlcnNpb24pXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcImNvbXBhdGliaWxpdHkgcmVxdWlyZXMgYSBydW50aW1lIGFuZCB2ZXJzaW9uXCIpO1xuICAgICAgcnVuKFxuICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwiY29tcGF0aWJpbGl0eS1leGVjXCIsIHJvb3QsIHJ1bnRpbWUsIHZlcnNpb24sIFwiLS1jaGVja3NcIl0sXG4gICAgICAgIHdvcmtzcGFjZSxcbiAgICAgICAgeyAuLi5wcm9jZXNzLmVudiwgQ0hFQ0tfUk9PVFM6IEpTT04uc3RyaW5naWZ5KFtyb290XSkgfSxcbiAgICAgICk7XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcImNvbXBpbGVyXCIgfHwgbW9kZSA9PT0gXCJjb21waWxlci1pbnN0YWxsXCIpIHtcbiAgICAgIGNvbnN0IHNlbGVjdGlvbiA9IFtcbiAgICAgICAgXCItLWNvbXBpbGVyXCIsXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LkNPTVBJTEVSLCBcIkNPTVBJTEVSIGlzIHJlcXVpcmVkXCIpLFxuICAgICAgICBcIi0tY29tcGlsZXItdmVyc2lvblwiLFxuICAgICAgICByZXF1aXJlZChwcm9jZXNzLmVudi5DT01QSUxFUl9WRVJTSU9OLCBcIkNPTVBJTEVSX1ZFUlNJT04gaXMgcmVxdWlyZWRcIiksXG4gICAgICBdO1xuICAgICAgaWYgKG1vZGUgPT09IFwiY29tcGlsZXItaW5zdGFsbFwiKSBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgLi4uc2VsZWN0aW9uKTtcbiAgICAgIGVsc2Uge1xuICAgICAgICBjb25zdCByb2xlczogdW5rbm93biA9IEpTT04ucGFyc2UocHJvY2Vzcy5lbnYuQ0hFQ0tfUk9MRVMgPz8gXCJbXVwiKTtcbiAgICAgICAgaWYgKCFpc1N0cmluZ0FycmF5KHJvbGVzKSB8fCAhcm9sZXMubGVuZ3RoIHx8IHJvbGVzLnNvbWUoKHJvbGUpID0+ICFjb21waWxlckNvbXBhdGliaWxpdHlSb2xlcy5pbmNsdWRlcyhyb2xlKSkpXG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiQ0hFQ0tfUk9MRVMgbXVzdCBsaXN0IGNvbXBpbGVyIGNvbXBhdGliaWxpdHkgcm9sZXNcIik7XG4gICAgICAgIGZvciAoY29uc3Qgcm9sZSBvZiByb2xlcykgY2xpKFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgcm9sZSwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWVudmlyb25tZW50XCIsIFwibmF0aXZlXCIsIC4uLnNlbGVjdGlvbik7XG4gICAgICB9XG4gICAgfSBlbHNlIHRocm93IG5ldyBFcnJvcihgdW5rbm93biBDSSBtb2RlOiAke21vZGV9YCk7XG4gICAgc3VjY2Vzc2Z1bC5wdXNoKHJvb3QpO1xuICB9IGNhdGNoIChlcnJvcikge1xuICAgIGZhaWxlZCA9IHRydWU7XG4gICAgY29uc29sZS5lcnJvcihgOjplcnJvcjo6JHtyb290fTogJHtlcnJvck1lc3NhZ2UoZXJyb3IpfWApO1xuICB9IGZpbmFsbHkge1xuICAgIGNvbnNvbGUubG9nKFwiOjplbmRncm91cDo6XCIpO1xuICB9XG59XG5pZiAoW1wibmF0aXZlXCIsIFwibmF0aXZlLWluc3RhbGxcIiwgXCJuYXRpdmUtY2hlY2tcIiwgXCJyZWxlYXNlXCJdLmluY2x1ZGVzKG1vZGUpICYmIHByb2Nlc3MuZW52LkdJVEhVQl9PVVRQVVQpXG4gIGFwcGVuZEZpbGVTeW5jKHByb2Nlc3MuZW52LkdJVEhVQl9PVVRQVVQsIGByb290cz0ke0pTT04uc3RyaW5naWZ5KHN1Y2Nlc3NmdWwpfVxcbmApO1xuaWYgKGZhaWxlZCkgcHJvY2Vzcy5leGl0Q29kZSA9IDE7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLGVBQWUsVUFBVSxRQUFRLFFBQVEsY0FBYyxpQkFBaUI7QUFDakYsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxnQkFBZ0IsV0FBVyxjQUFjLHFCQUFxQjtBQUN2RSxTQUFTLFlBQVk7QUFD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
