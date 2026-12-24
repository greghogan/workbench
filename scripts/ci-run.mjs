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
if (process.env.RUNNER_TEMP) process.env.WORKBENCH_CI_CHECK_LOGS ??= join(process.env.RUNNER_TEMP, "check-logs");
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
        run(process.execPath, [join(distribution, "scripts/check-consumers.mts"), ...consumer], join(workspace, root));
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
      if (!candidate) {
        const diagnostics = process.platform === "win32" && root === "examples/languages/rust" ? ["--verbose"] : [];
        cli("check", "--role", "release", "--path", root, "--environment", "native", ...toolchain, ...diagnostics);
      }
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
      if (mode === "compiler-install") {
        cli("tools", "install", "--path", root, ...selection);
        if (process.platform === "linux")
          cli("image-tool-probe", "native", "--path", root, "--selected-only", "--inspect-abi", ...selection);
      } else {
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJ1bi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNTdHJpbmdBcnJheSwgcmVxdWlyZWQsIHJlY29yZCwgc3RyaW5nLCBjYXB0dXJlZFRleHQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBjcmVhdGVSZXF1aXJlIH0gZnJvbSBcIm5vZGU6bW9kdWxlXCI7XG5pbXBvcnQgeyBwcm9jZXNzQ2FuY2VsbGF0aW9uIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qc1wiO1xuaW1wb3J0IHsgY29tcGlsZXJDb21wYXRpYmlsaXR5Um9sZXMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHtcbiAgY29sbGVjdFJlcG9ydHMsXG4gIHJlcG9ydFN0YXRlLFxuICB2ZXJpZnlEaWFnbm9zdGljQ2hlY2ssXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVwb3J0cy5tanNcIjtcblxuY29uc3Qgcm9vdHM6IHVua25vd24gPSBKU09OLnBhcnNlKHByb2Nlc3MuZW52LkNIRUNLX1JPT1RTID8/IFwiW11cIik7XG5pZiAoIWlzU3RyaW5nQXJyYXkocm9vdHMpIHx8ICFyb290cy5sZW5ndGggfHwgcm9vdHMuc29tZSgocm9vdCkgPT4gdHlwZW9mIHJvb3QgIT09IFwic3RyaW5nXCIgfHwgIXJvb3QpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST09UUyBtdXN0IGxpc3QgY29uZmlndXJlZCByb290c1wiKTtcbmNvbnN0IHdvcmtzcGFjZSA9IHByb2Nlc3MuY3dkKCk7XG4vLyBSZWdpc3RyYXRpb24gc3RheXMgcHJpdmF0ZS4gQ29udGFpbmVyIHN0YXRlIGJlbG9uZ3MgdG8gaXRzIGRpc3Bvc2FibGUgZmlsZXN5c3RlbSxcbi8vIHNvIGEgdGVybWluYXRlZCBndWVzdCBjYW5ub3QgbGVhdmUgdW5yZWFkYWJsZSBwcml2YXRlIGRpcmVjdG9yaWVzIGluIHVwbG9hZGVkIHJlcG9ydHMuXG5pZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX1RBUkdFVCAmJiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUClcbiAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1NUQVRFX0hPTUUgPSBqb2luKFxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9ERVZDT05UQUlORVIgPT09IFwiMVwiID8gdG1wZGlyKCkgOiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCxcbiAgICBcIndvcmtiZW5jaC1zdGF0ZVwiLFxuICApO1xuaWYgKHByb2Nlc3MuZW52LlJVTk5FUl9URU1QKSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0lfQ0hFQ0tfTE9HUyA/Pz0gam9pbihwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgXCJjaGVjay1sb2dzXCIpO1xuY29uc3QgZGlzdHJpYnV0aW9uID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UID8/IHdvcmtzcGFjZTtcbmNvbnN0IG1vZGUgPSByZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBDSSBtb2RlXCIpO1xuZnVuY3Rpb24gcnVuKGNvbW1hbmQ6IHN0cmluZywgYXJnczogc3RyaW5nW10sIGN3ZCA9IHdvcmtzcGFjZSwgZW52ID0gcHJvY2Vzcy5lbnYsIGNhcHR1cmUgPSBmYWxzZSkge1xuICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywge1xuICAgIGN3ZCxcbiAgICBlbnYsXG4gICAgZW5jb2Rpbmc6IFwidXRmOFwiLFxuICAgIHN0ZGlvOiBjYXB0dXJlID8gW1wiaWdub3JlXCIsIFwicGlwZVwiLCBcImluaGVyaXRcIl0gOiBcImluaGVyaXRcIixcbiAgfSk7XG4gIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7Y29tbWFuZH0gZmFpbGVkOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0YXR1cyl9YCk7XG4gIHJldHVybiBjYXB0dXJlZFRleHQocmVzdWx0LnN0ZG91dCk7XG59XG5jb25zdCBjbGkgPSAoLi4uYXJnczogc3RyaW5nW10pID0+IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIC4uLmFyZ3NdKTtcbmNsaShcInByb2plY3RcIiwgXCJhZGRcIiwgd29ya3NwYWNlKTtcbmNvbnN0IHRvb2xjaGFpbiA9IHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTiA/IFtcIi0tdG9vbGNoYWluXCIsIHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTl0gOiBbXTtcbmxldCBmYWlsZWQgPSBmYWxzZTtcbmNvbnN0IHN1Y2Nlc3NmdWwgPSBbXTtcbmZvciAoY29uc3QgW2luZGV4LCByb290XSBvZiByb290cy5lbnRyaWVzKCkpIHtcbiAgY29uc29sZS5sb2coYDo6Z3JvdXA6OiR7bW9kZX06ICR7cm9vdH1gKTtcbiAgdHJ5IHtcbiAgICBpZiAobW9kZSA9PT0gXCJuYXRpdmUtdmVyaWZ5XCIpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNsaShcImltYWdlLXRvb2wtcHJvYmVcIiwgXCJuYXRpdmVcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLXNlbGVjdGVkLW9ubHlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvLyBBIHByZWNlZGluZyBjb250YWluZXIgbWF5IGhhdmUgdXNlZCBhIHRvb2wgYWJzZW50IGZyb20gdGhlIGZyZXNoIGltYWdlLlxuICAgICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWV4Y2x1ZGUtdG9vbFwiLCBcIm1pcmlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiY29uc3VtZXItcnVudGltZVwiKSB7XG4gICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLXRvb2xcIiwgXCJub2RlXCIpO1xuICAgIH0gZWxzZSBpZiAoW1wibmF0aXZlXCIsIFwibmF0aXZlLWluc3RhbGxcIiwgXCJuYXRpdmUtY2hlY2tcIl0uaW5jbHVkZXMobW9kZSkpIHtcbiAgICAgIC8vIE1pcmkgaXMgYW4gZXhwbGljaXRseSBzZWxlY3RlZCBtYW51YWwgY2hlY2ssIG5vdCBwYXJ0IG9mIHRoZSBvcmRpbmFyeSBDSSBzdGFnZS5cbiAgICAgIGlmIChtb2RlICE9PSBcIm5hdGl2ZS1jaGVja1wiKSB7XG4gICAgICAgIGNsaShcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZXhjbHVkZS10b29sXCIsIFwibWlyaVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgICBpZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BSRVBBUkVEICE9PSBcIjFcIiAmJiBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfT0ZGTElORSAhPT0gXCIxXCIpXG4gICAgICAgICAgY2xpKFwicHJlcGFyZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH1cbiAgICAgIGlmIChtb2RlICE9PSBcIm5hdGl2ZS1pbnN0YWxsXCIpIHtcbiAgICAgICAgY29uc3QgbmFtZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9OQU1FRF9DSEVDSztcbiAgICAgICAgY29uc3QgbmV0d29yayA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DSEVDS19ORVRXT1JLID8/IFwiYWxsXCI7XG4gICAgICAgIGNvbnN0IHJlcG9ydCA9XG4gICAgICAgICAgcHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAgJiYgKG5hbWUgfHwgcHJvY2Vzcy5wbGF0Zm9ybSAhPT0gXCJsaW51eFwiIHx8IG5ldHdvcmsgIT09IFwiYWxsXCIpXG4gICAgICAgICAgICA/IGpvaW4ocHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAsIG5hbWUgPyBcImNoZWNrLmpzb25cIiA6IGBjaGVjay0ke1N0cmluZyhpbmRleCl9Lmpzb25gKVxuICAgICAgICAgICAgOiB1bmRlZmluZWQ7XG4gICAgICAgIGNsaShcbiAgICAgICAgICBcImNpLWNoZWNrc1wiLFxuICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgXCItLW5ldHdvcmtcIixcbiAgICAgICAgICBuZXR3b3JrLFxuICAgICAgICAgIC4uLnRvb2xjaGFpbixcbiAgICAgICAgICAuLi4obmFtZSA/IFtcIi0tY2hlY2tcIiwgbmFtZV0gOiBbXSksXG4gICAgICAgICAgLi4uKHJlcG9ydCA/IFtcIi0tcmVwb3J0XCIsIHJlcG9ydF0gOiBbXSksXG4gICAgICAgICk7XG4gICAgICAgIGlmIChyZXBvcnQgJiYgbmFtZSkgdmVyaWZ5RGlhZ25vc3RpY0NoZWNrKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKHJlcG9ydCwgXCJ1dGY4XCIpKSwgbmFtZSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcImludGVncmF0aW9uXCIpIHtcbiAgICAgIGNvbnN0IGNvbnN1bWVyID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDMpO1xuICAgICAgaWYgKGNvbnN1bWVyLmxlbmd0aCkge1xuICAgICAgICAvLyBDb25zdW1lciBmaXh0dXJlcyBhY3F1aXJlIHRoZWlyIG93biBwaW5zLiBUaGUgcHJvamVjdCBzaGVsbCB3b3VsZCByZXF1aXJlXG4gICAgICAgIC8vIGV2ZXJ5IHRvb2wgaW4gdGhlIHJvb3QgcHJvamVjdCBiZWZvcmUgdGhlIGZpcnN0IGZpeHR1cmUgZXZlbiBzdGFydHMuXG4gICAgICAgIHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaGVjay1jb25zdW1lcnMubXRzXCIpLCAuLi5jb25zdW1lcl0sIGpvaW4od29ya3NwYWNlLCByb290KSk7XG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgfVxuICAgICAgY29uc3Qgc291cmNlID0gam9pbih3b3Jrc3BhY2UsIHJvb3QsIFwiYnVpbGRcIiwgXCJjb25zdW1lci1pbnRlZ3JhdGlvblwiKTtcbiAgICAgIGNvbnN0IGJlZm9yZSA9IHJlcG9ydFN0YXRlKHNvdXJjZSk7XG4gICAgICBjb25zdCBkZXN0aW5hdGlvbiA9IGpvaW4oXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LlJVTk5FUl9URU1QLCBcIlJVTk5FUl9URU1QIGlzIHJlcXVpcmVkXCIpLFxuICAgICAgICBcImNvbnN1bWVyLWludGVncmF0aW9uXCIsXG4gICAgICAgIFN0cmluZyhpbmRleCksXG4gICAgICApO1xuICAgICAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2xpKFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgXCJpbnRlZ3JhdGlvblwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgXCItLW5vLWNhY2hlXCIsIC4uLnRvb2xjaGFpbik7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsdXJlID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbGxlY3RSZXBvcnRzKHNvdXJjZSwgZGVzdGluYXRpb24sIGJlZm9yZSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBpZiAoZmFpbHVyZSAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAgIHRocm93IG5ldyBBZ2dyZWdhdGVFcnJvcihcbiAgICAgICAgICAgIFtmYWlsdXJlLCBlcnJvcl0sXG4gICAgICAgICAgICBgSW50ZWdyYXRpb24gY2hlY2sgYW5kIHJlcG9ydCBjb2xsZWN0aW9uIGZhaWxlZDogJHtlcnJvck1lc3NhZ2UoZmFpbHVyZSl9OyAke2Vycm9yTWVzc2FnZShlcnJvcil9YCxcbiAgICAgICAgICAgIHsgY2F1c2U6IGVycm9yIH0sXG4gICAgICAgICAgKTtcbiAgICAgICAgdGhyb3cgZXJyb3I7XG4gICAgICB9XG4gICAgICBpZiAoZmFpbHVyZSAhPT0gdW5kZWZpbmVkKSB0aHJvdyBmYWlsdXJlO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgIC8vIFRoZSBwbGF0Zm9ybeKAmXMgbmF0aXZlIGNhbmRpZGF0ZSBpcyBhbHNvIHRoZSBpbnB1dCB0byBpdHMgcmVsZWFzZSB2ZXJpZmljYXRpb24uXG4gICAgICBjb25zdCBjYW5kaWRhdGUgPSByb290ID09PSBcIi5cIiA/IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DQU5ESURBVEUgOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoIWNhbmRpZGF0ZSkge1xuICAgICAgICAvLyBTdXJmYWNlIHBoYXNlIHRpbWluZ3MgZXZlbiB3aGVuIHRoZSBXaW5kb3dzIHJlbGVhc2UgY2hlY2sgc3VjY2VlZHMuXG4gICAgICAgIGNvbnN0IGRpYWdub3N0aWNzID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIHJvb3QgPT09IFwiZXhhbXBsZXMvbGFuZ3VhZ2VzL3J1c3RcIiA/IFtcIi0tdmVyYm9zZVwiXSA6IFtdO1xuICAgICAgICBjbGkoXCJjaGVja1wiLCBcIi0tcm9sZVwiLCBcInJlbGVhc2VcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWVudmlyb25tZW50XCIsIFwibmF0aXZlXCIsIC4uLnRvb2xjaGFpbiwgLi4uZGlhZ25vc3RpY3MpO1xuICAgICAgfVxuICAgICAgY29uc3QgYXJ0aWZhY3RzID0gam9pbihyZXF1aXJlZChwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgXCJSVU5ORVJfVEVNUCBpcyByZXF1aXJlZFwiKSwgXCJyZWxlYXNlLWFydGlmYWN0c1wiKTtcbiAgICAgIG1rZGlyU3luYyhhcnRpZmFjdHMsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29uc3QgcGF0aFZhcmlhYmxlcyA9ICgpID0+XG4gICAgICAgIHJlY29yZChcbiAgICAgICAgICByZWNvcmQoXG4gICAgICAgICAgICBKU09OLnBhcnNlKFxuICAgICAgICAgICAgICBydW4oXG4gICAgICAgICAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgICAgICAgICBbXG4gICAgICAgICAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICAgICAgICAgIFwicGF0aHNcIixcbiAgICAgICAgICAgICAgICAgIFwiLS1wYXRoXCIsXG4gICAgICAgICAgICAgICAgICByb290LFxuICAgICAgICAgICAgICAgICAgXCItLWVudmlyb25tZW50XCIsXG4gICAgICAgICAgICAgICAgICBcIm5hdGl2ZVwiLFxuICAgICAgICAgICAgICAgICAgLi4udG9vbGNoYWluLFxuICAgICAgICAgICAgICAgIF0sXG4gICAgICAgICAgICAgICAgd29ya3NwYWNlLFxuICAgICAgICAgICAgICAgIHByb2Nlc3MuZW52LFxuICAgICAgICAgICAgICAgIHRydWUsXG4gICAgICAgICAgICAgICksXG4gICAgICAgICAgICApLFxuICAgICAgICAgICAgXCJJbnZhbGlkIHByb2plY3QgcGF0aHNcIixcbiAgICAgICAgICApLnZhcmlhYmxlcyxcbiAgICAgICAgICBcIk1pc3NpbmcgcGF0aCB2YXJpYWJsZXNcIixcbiAgICAgICAgKTtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGNhbmRpZGF0ZVxuICAgICAgICA/IGpvaW4oY2FuZGlkYXRlLCBcIndvcmtiZW5jaC1hcnRpZmFjdHNcIilcbiAgICAgICAgOiBzdHJpbmcocGF0aFZhcmlhYmxlcygpLldPUktCRU5DSF9ESVNUX0RJUiwgXCJNaXNzaW5nIHJlbGVhc2UgZGlyZWN0b3J5XCIpO1xuICAgICAgY29uc3QgZm9ybWF0ID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJsaW51eFwiID8gXCJ0YXIuZ3pcIiA6IFwiemlwXCI7XG4gICAgICBjb25zdCB7IHZlcmlmeVBhY2tlZFJlbGVhc2UgfSA9IGNyZWF0ZVJlcXVpcmUoaW1wb3J0Lm1ldGEudXJsKShcbiAgICAgICAgXCIuLi9idW5kbGUvcGFja2FnZS5janNcIixcbiAgICAgICkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9hcnRpZmFjdHMvcGFja2FnZS5qc1wiKTtcbiAgICAgIGNvbnN0IGNhbmNlbGxhdGlvbiA9IHByb2Nlc3NDYW5jZWxsYXRpb24oKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHZlcmlmeVBhY2tlZFJlbGVhc2UoXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIGpvaW4oYXJ0aWZhY3RzLCBgJHtTdHJpbmcoaW5kZXgpfS4ke2Zvcm1hdH1gKSxcbiAgICAgICAgICBmb3JtYXQsXG4gICAgICAgICAgY2FuY2VsbGF0aW9uLnNpZ25hbCxcbiAgICAgICAgICAoZXh0cmFjdGVkKSA9PiB7XG4gICAgICAgICAgICBydW4oXG4gICAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICAgIFtcbiAgICAgICAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICAgICAgICBcImNoZWNrXCIsXG4gICAgICAgICAgICAgICAgXCItLXJvbGVcIixcbiAgICAgICAgICAgICAgICBcInJlbGVhc2UtdmVyaWZ5XCIsXG4gICAgICAgICAgICAgICAgXCItLXBhdGhcIixcbiAgICAgICAgICAgICAgICByb290LFxuICAgICAgICAgICAgICAgIFwiLS1lbnZpcm9ubWVudFwiLFxuICAgICAgICAgICAgICAgIFwibmF0aXZlXCIsXG4gICAgICAgICAgICAgICAgLi4udG9vbGNoYWluLFxuICAgICAgICAgICAgICBdLFxuICAgICAgICAgICAgICB3b3Jrc3BhY2UsXG4gICAgICAgICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIFdPUktCRU5DSF9DSV9DQU5ESURBVEU6IHVuZGVmaW5lZCwgV09SS0JFTkNIX1JFTEVBU0VfQVJUSUZBQ1Q6IGV4dHJhY3RlZCB9LFxuICAgICAgICAgICAgKTtcbiAgICAgICAgICB9LFxuICAgICAgICApO1xuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgY2FuY2VsbGF0aW9uLmNsb3NlKCk7XG4gICAgICB9XG4gICAgICB3cml0ZUZpbGVTeW5jKGpvaW4oYXJ0aWZhY3RzLCBgJHtTdHJpbmcoaW5kZXgpfS50eHRgKSwgYCR7cm9vdH1cXG5gKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiZW52aXJvbm1lbnRcIikge1xuICAgICAgY2xpKFxuICAgICAgICBcImNpLWNoZWNrc1wiLFxuICAgICAgICByb290LFxuICAgICAgICBcIi0tZW52aXJvbm1lbnRcIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuQ0hFQ0tfRU5WSVJPTk1FTlQsIFwiQ0hFQ0tfRU5WSVJPTk1FTlQgaXMgcmVxdWlyZWRcIiksXG4gICAgICAgIFwiLS1uZXR3b3JrXCIsXG4gICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DSEVDS19ORVRXT1JLID8/IFwiYWxsXCIsXG4gICAgICApO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJjb21wYXRpYmlsaXR5XCIgfHwgbW9kZSA9PT0gXCJweXRob25cIikge1xuICAgICAgY29uc3QgcnVudGltZSA9IG1vZGUgPT09IFwicHl0aG9uXCIgPyBcInB5dGhvblwiIDogcHJvY2Vzcy5lbnYuUlVOVElNRTtcbiAgICAgIGNvbnN0IHZlcnNpb24gPSBtb2RlID09PSBcInB5dGhvblwiID8gcHJvY2Vzcy5lbnYuUFlUSE9OX1ZFUlNJT04gOiBwcm9jZXNzLmVudi5SVU5USU1FX1ZFUlNJT047XG4gICAgICBpZiAoIXJ1bnRpbWUgfHwgIVtcIm5vZGVcIiwgXCJweXRob25cIiwgXCJnb1wiLCBcInJ1c3RcIiwgXCJqYXZhXCIsIFwicnVieVwiLCBcInBocFwiXS5pbmNsdWRlcyhydW50aW1lKSB8fCAhdmVyc2lvbilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiY29tcGF0aWJpbGl0eSByZXF1aXJlcyBhIHJ1bnRpbWUgYW5kIHZlcnNpb25cIik7XG4gICAgICBydW4oXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJjb21wYXRpYmlsaXR5LWV4ZWNcIiwgcm9vdCwgcnVudGltZSwgdmVyc2lvbiwgXCItLWNoZWNrc1wiXSxcbiAgICAgICAgd29ya3NwYWNlLFxuICAgICAgICB7IC4uLnByb2Nlc3MuZW52LCBDSEVDS19ST09UUzogSlNPTi5zdHJpbmdpZnkoW3Jvb3RdKSB9LFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiY29tcGlsZXJcIiB8fCBtb2RlID09PSBcImNvbXBpbGVyLWluc3RhbGxcIikge1xuICAgICAgY29uc3Qgc2VsZWN0aW9uID0gW1xuICAgICAgICBcIi0tY29tcGlsZXJcIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuQ09NUElMRVIsIFwiQ09NUElMRVIgaXMgcmVxdWlyZWRcIiksXG4gICAgICAgIFwiLS1jb21waWxlci12ZXJzaW9uXCIsXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LkNPTVBJTEVSX1ZFUlNJT04sIFwiQ09NUElMRVJfVkVSU0lPTiBpcyByZXF1aXJlZFwiKSxcbiAgICAgIF07XG4gICAgICBpZiAobW9kZSA9PT0gXCJjb21waWxlci1pbnN0YWxsXCIpIHtcbiAgICAgICAgY2xpKFwidG9vbHNcIiwgXCJpbnN0YWxsXCIsIFwiLS1wYXRoXCIsIHJvb3QsIC4uLnNlbGVjdGlvbik7XG4gICAgICAgIGlmIChwcm9jZXNzLnBsYXRmb3JtID09PSBcImxpbnV4XCIpXG4gICAgICAgICAgY2xpKFwiaW1hZ2UtdG9vbC1wcm9iZVwiLCBcIm5hdGl2ZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tc2VsZWN0ZWQtb25seVwiLCBcIi0taW5zcGVjdC1hYmlcIiwgLi4uc2VsZWN0aW9uKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGNvbnN0IHJvbGVzOiB1bmtub3duID0gSlNPTi5wYXJzZShwcm9jZXNzLmVudi5DSEVDS19ST0xFUyA/PyBcIltdXCIpO1xuICAgICAgICBpZiAoIWlzU3RyaW5nQXJyYXkocm9sZXMpIHx8ICFyb2xlcy5sZW5ndGggfHwgcm9sZXMuc29tZSgocm9sZSkgPT4gIWNvbXBpbGVyQ29tcGF0aWJpbGl0eVJvbGVzLmluY2x1ZGVzKHJvbGUpKSlcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST0xFUyBtdXN0IGxpc3QgY29tcGlsZXIgY29tcGF0aWJpbGl0eSByb2xlc1wiKTtcbiAgICAgICAgZm9yIChjb25zdCByb2xlIG9mIHJvbGVzKSBjbGkoXCJjaGVja1wiLCBcIi0tcm9sZVwiLCByb2xlLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4uc2VsZWN0aW9uKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgdGhyb3cgbmV3IEVycm9yKGB1bmtub3duIENJIG1vZGU6ICR7bW9kZX1gKTtcbiAgICBzdWNjZXNzZnVsLnB1c2gocm9vdCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgZmFpbGVkID0gdHJ1ZTtcbiAgICBjb25zb2xlLmVycm9yKGA6OmVycm9yOjoke3Jvb3R9OiAke2Vycm9yTWVzc2FnZShlcnJvcil9YCk7XG4gIH0gZmluYWxseSB7XG4gICAgY29uc29sZS5sb2coXCI6OmVuZGdyb3VwOjpcIik7XG4gIH1cbn1cbmlmIChbXCJuYXRpdmVcIiwgXCJuYXRpdmUtaW5zdGFsbFwiLCBcIm5hdGl2ZS1jaGVja1wiLCBcInJlbGVhc2VcIl0uaW5jbHVkZXMobW9kZSkgJiYgcHJvY2Vzcy5lbnYuR0lUSFVCX09VVFBVVClcbiAgYXBwZW5kRmlsZVN5bmMocHJvY2Vzcy5lbnYuR0lUSFVCX09VVFBVVCwgYHJvb3RzPSR7SlNPTi5zdHJpbmdpZnkoc3VjY2Vzc2Z1bCl9XFxuYCk7XG5pZiAoZmFpbGVkKSBwcm9jZXNzLmV4aXRDb2RlID0gMTtcbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsZUFBZSxVQUFVLFFBQVEsUUFBUSxjQUFjLGlCQUFpQjtBQUNqRixTQUFTLG9CQUFvQjtBQUM3QixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGdCQUFnQixXQUFXLGNBQWMscUJBQXFCO0FBQ3ZFLFNBQVMsWUFBWTtBQUNyQixTQUFTLGNBQWM7QUFDdkIsU0FBUyxxQkFBcUI7QUFDOUIsU0FBUywyQkFBMkI7QUFDcEMsU0FBUyxrQ0FBa0M7QUFDM0M7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBRVAsTUFBTSxRQUFpQixLQUFLLE1BQU0sUUFBUSxJQUFJLGVBQWUsSUFBSTtBQUNqRSxJQUFJLENBQUMsY0FBYyxLQUFLLEtBQUssQ0FBQyxNQUFNLFVBQVUsTUFBTSxLQUFLLENBQUMsU0FBUyxPQUFPLFNBQVMsWUFBWSxDQUFDLElBQUk7QUFDbEcsUUFBTSxJQUFJLE1BQU0sd0NBQXdDO0FBQzFELE1BQU0sWUFBWSxRQUFRLElBQUk7QUFHOUIsSUFBSSxRQUFRLElBQUksdUJBQXVCLFFBQVEsSUFBSTtBQUNqRCxVQUFRLElBQUksdUJBQXVCO0FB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
