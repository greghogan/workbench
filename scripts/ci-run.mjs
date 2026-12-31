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
const owner = process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" ? process.env.WORKBENCH_LOCAL_CONFIG_ROOT : void 0;
cli("project", "add", owner ?? workspace);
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJ1bi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNTdHJpbmdBcnJheSwgcmVxdWlyZWQsIHJlY29yZCwgc3RyaW5nLCBjYXB0dXJlZFRleHQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBjcmVhdGVSZXF1aXJlIH0gZnJvbSBcIm5vZGU6bW9kdWxlXCI7XG5pbXBvcnQgeyBwcm9jZXNzQ2FuY2VsbGF0aW9uIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qc1wiO1xuaW1wb3J0IHsgY29tcGlsZXJDb21wYXRpYmlsaXR5Um9sZXMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHtcbiAgY29sbGVjdFJlcG9ydHMsXG4gIHJlcG9ydFN0YXRlLFxuICB2ZXJpZnlEaWFnbm9zdGljQ2hlY2ssXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVwb3J0cy5tanNcIjtcblxuY29uc3Qgcm9vdHM6IHVua25vd24gPSBKU09OLnBhcnNlKHByb2Nlc3MuZW52LkNIRUNLX1JPT1RTID8/IFwiW11cIik7XG5pZiAoIWlzU3RyaW5nQXJyYXkocm9vdHMpIHx8ICFyb290cy5sZW5ndGggfHwgcm9vdHMuc29tZSgocm9vdCkgPT4gdHlwZW9mIHJvb3QgIT09IFwic3RyaW5nXCIgfHwgIXJvb3QpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST09UUyBtdXN0IGxpc3QgY29uZmlndXJlZCByb290c1wiKTtcbmNvbnN0IHdvcmtzcGFjZSA9IHByb2Nlc3MuY3dkKCk7XG4vLyBSZWdpc3RyYXRpb24gc3RheXMgcHJpdmF0ZS4gQ29udGFpbmVyIHN0YXRlIGJlbG9uZ3MgdG8gaXRzIGRpc3Bvc2FibGUgZmlsZXN5c3RlbSxcbi8vIHNvIGEgdGVybWluYXRlZCBndWVzdCBjYW5ub3QgbGVhdmUgdW5yZWFkYWJsZSBwcml2YXRlIGRpcmVjdG9yaWVzIGluIHVwbG9hZGVkIHJlcG9ydHMuXG5pZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX1RBUkdFVCAmJiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUClcbiAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1NUQVRFX0hPTUUgPSBqb2luKFxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9ERVZDT05UQUlORVIgPT09IFwiMVwiID8gdG1wZGlyKCkgOiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCxcbiAgICBcIndvcmtiZW5jaC1zdGF0ZVwiLFxuICApO1xuaWYgKHByb2Nlc3MuZW52LlJVTk5FUl9URU1QKSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0lfQ0hFQ0tfTE9HUyA/Pz0gam9pbihwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgXCJjaGVjay1sb2dzXCIpO1xuY29uc3QgZGlzdHJpYnV0aW9uID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UID8/IHdvcmtzcGFjZTtcbmNvbnN0IG1vZGUgPSByZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBDSSBtb2RlXCIpO1xuZnVuY3Rpb24gcnVuKGNvbW1hbmQ6IHN0cmluZywgYXJnczogc3RyaW5nW10sIGN3ZCA9IHdvcmtzcGFjZSwgZW52ID0gcHJvY2Vzcy5lbnYsIGNhcHR1cmUgPSBmYWxzZSkge1xuICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywge1xuICAgIGN3ZCxcbiAgICBlbnYsXG4gICAgZW5jb2Rpbmc6IFwidXRmOFwiLFxuICAgIHN0ZGlvOiBjYXB0dXJlID8gW1wiaWdub3JlXCIsIFwicGlwZVwiLCBcImluaGVyaXRcIl0gOiBcImluaGVyaXRcIixcbiAgfSk7XG4gIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7Y29tbWFuZH0gZmFpbGVkOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0YXR1cyl9YCk7XG4gIHJldHVybiBjYXB0dXJlZFRleHQocmVzdWx0LnN0ZG91dCk7XG59XG5jb25zdCBjbGkgPSAoLi4uYXJnczogc3RyaW5nW10pID0+IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIC4uLmFyZ3NdKTtcbi8vIERpc3Bvc2FibGUgc25hcHNob3RzIHVzZSB0aGVpciBhdXRob3JpemVkIGNoZWNrb3V0J3MgaWRlbnRpdHkgaW4gdGhlIHByaXZhdGUgQ0kgcmVnaXN0cnkuXG5jb25zdCBvd25lciA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9FUEhFTUVSQUxfQ0hFQ0tPVVQgPT09IFwiMVwiID8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xPQ0FMX0NPTkZJR19ST09UIDogdW5kZWZpbmVkO1xuY2xpKFwicHJvamVjdFwiLCBcImFkZFwiLCBvd25lciA/PyB3b3Jrc3BhY2UpO1xuY29uc3QgdG9vbGNoYWluID0gcHJvY2Vzcy5lbnYuQ0hFQ0tfVE9PTENIQUlOID8gW1wiLS10b29sY2hhaW5cIiwgcHJvY2Vzcy5lbnYuQ0hFQ0tfVE9PTENIQUlOXSA6IFtdO1xubGV0IGZhaWxlZCA9IGZhbHNlO1xuY29uc3Qgc3VjY2Vzc2Z1bCA9IFtdO1xuZm9yIChjb25zdCBbaW5kZXgsIHJvb3RdIG9mIHJvb3RzLmVudHJpZXMoKSkge1xuICBjb25zb2xlLmxvZyhgOjpncm91cDo6JHttb2RlfTogJHtyb290fWApO1xuICB0cnkge1xuICAgIGlmIChtb2RlID09PSBcIm5hdGl2ZS12ZXJpZnlcIikge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2xpKFwiaW1hZ2UtdG9vbC1wcm9iZVwiLCBcIm5hdGl2ZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tc2VsZWN0ZWQtb25seVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIC8vIEEgcHJlY2VkaW5nIGNvbnRhaW5lciBtYXkgaGF2ZSB1c2VkIGEgdG9vbCBhYnNlbnQgZnJvbSB0aGUgZnJlc2ggaW1hZ2UuXG4gICAgICAgIGNsaShcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZXhjbHVkZS10b29sXCIsIFwibWlyaVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJjb25zdW1lci1ydW50aW1lXCIpIHtcbiAgICAgIGNsaShcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tdG9vbFwiLCBcIm5vZGVcIik7XG4gICAgfSBlbHNlIGlmIChbXCJuYXRpdmVcIiwgXCJuYXRpdmUtaW5zdGFsbFwiLCBcIm5hdGl2ZS1jaGVja1wiXS5pbmNsdWRlcyhtb2RlKSkge1xuICAgICAgLy8gTWlyaSBpcyBhbiBleHBsaWNpdGx5IHNlbGVjdGVkIG1hbnVhbCBjaGVjaywgbm90IHBhcnQgb2YgdGhlIG9yZGluYXJ5IENJIHN0YWdlLlxuICAgICAgaWYgKG1vZGUgIT09IFwibmF0aXZlLWNoZWNrXCIpIHtcbiAgICAgICAgY2xpKFwidG9vbHNcIiwgXCJpbnN0YWxsXCIsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1leGNsdWRlLXRvb2xcIiwgXCJtaXJpXCIsIC4uLnRvb2xjaGFpbik7XG4gICAgICAgIGlmIChwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUFJFUEFSRUQgIT09IFwiMVwiICYmIHByb2Nlc3MuZW52LldPUktCRU5DSF9PRkZMSU5FICE9PSBcIjFcIilcbiAgICAgICAgICBjbGkoXCJwcmVwYXJlXCIsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgfVxuICAgICAgaWYgKG1vZGUgIT09IFwibmF0aXZlLWluc3RhbGxcIikge1xuICAgICAgICBjb25zdCBuYW1lID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX05BTUVEX0NIRUNLO1xuICAgICAgICBjb25zdCBuZXR3b3JrID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0NIRUNLX05FVFdPUksgPz8gXCJhbGxcIjtcbiAgICAgICAgY29uc3QgcmVwb3J0ID1cbiAgICAgICAgICBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCAmJiAobmFtZSB8fCBwcm9jZXNzLnBsYXRmb3JtICE9PSBcImxpbnV4XCIgfHwgbmV0d29yayAhPT0gXCJhbGxcIilcbiAgICAgICAgICAgID8gam9pbihwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgbmFtZSA/IFwiY2hlY2suanNvblwiIDogYGNoZWNrLSR7U3RyaW5nKGluZGV4KX0uanNvbmApXG4gICAgICAgICAgICA6IHVuZGVmaW5lZDtcbiAgICAgICAgY2xpKFxuICAgICAgICAgIFwiY2ktY2hlY2tzXCIsXG4gICAgICAgICAgcm9vdCxcbiAgICAgICAgICBcIi0tbmV0d29ya1wiLFxuICAgICAgICAgIG5ldHdvcmssXG4gICAgICAgICAgLi4udG9vbGNoYWluLFxuICAgICAgICAgIC4uLihuYW1lID8gW1wiLS1jaGVja1wiLCBuYW1lXSA6IFtdKSxcbiAgICAgICAgICAuLi4ocmVwb3J0ID8gW1wiLS1yZXBvcnRcIiwgcmVwb3J0XSA6IFtdKSxcbiAgICAgICAgKTtcbiAgICAgICAgaWYgKHJlcG9ydCAmJiBuYW1lKSB2ZXJpZnlEaWFnbm9zdGljQ2hlY2soSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVwb3J0LCBcInV0ZjhcIikpLCBuYW1lKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiaW50ZWdyYXRpb25cIikge1xuICAgICAgY29uc3QgY29uc3VtZXIgPSBwcm9jZXNzLmFyZ3Yuc2xpY2UoMyk7XG4gICAgICBpZiAoY29uc3VtZXIubGVuZ3RoKSB7XG4gICAgICAgIC8vIENvbnN1bWVyIGZpeHR1cmVzIGFjcXVpcmUgdGhlaXIgb3duIHBpbnMuIFRoZSBwcm9qZWN0IHNoZWxsIHdvdWxkIHJlcXVpcmVcbiAgICAgICAgLy8gZXZlcnkgdG9vbCBpbiB0aGUgcm9vdCBwcm9qZWN0IGJlZm9yZSB0aGUgZmlyc3QgZml4dHVyZSBldmVuIHN0YXJ0cy5cbiAgICAgICAgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJzY3JpcHRzL2NoZWNrLWNvbnN1bWVycy5tdHNcIiksIC4uLmNvbnN1bWVyXSwgam9pbih3b3Jrc3BhY2UsIHJvb3QpKTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBjb25zdCBzb3VyY2UgPSBqb2luKHdvcmtzcGFjZSwgcm9vdCwgXCJidWlsZFwiLCBcImNvbnN1bWVyLWludGVncmF0aW9uXCIpO1xuICAgICAgY29uc3QgYmVmb3JlID0gcmVwb3J0U3RhdGUoc291cmNlKTtcbiAgICAgIGNvbnN0IGRlc3RpbmF0aW9uID0gam9pbihcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuUlVOTkVSX1RFTVAsIFwiUlVOTkVSX1RFTVAgaXMgcmVxdWlyZWRcIiksXG4gICAgICAgIFwiY29uc3VtZXItaW50ZWdyYXRpb25cIixcbiAgICAgICAgU3RyaW5nKGluZGV4KSxcbiAgICAgICk7XG4gICAgICBsZXQgZmFpbHVyZTogRXJyb3IgfCB1bmRlZmluZWQ7XG4gICAgICB0cnkge1xuICAgICAgICBjbGkoXCJjaGVja1wiLCBcIi0tcm9sZVwiLCBcImludGVncmF0aW9uXCIsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiLCBcIi0tbm8tY2FjaGVcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWx1cmUgPSBlcnJvckZyb20oZXJyb3IpO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgY29sbGVjdFJlcG9ydHMoc291cmNlLCBkZXN0aW5hdGlvbiwgYmVmb3JlKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGlmIChmYWlsdXJlICE9PSB1bmRlZmluZWQpXG4gICAgICAgICAgdGhyb3cgbmV3IEFnZ3JlZ2F0ZUVycm9yKFxuICAgICAgICAgICAgW2ZhaWx1cmUsIGVycm9yXSxcbiAgICAgICAgICAgIGBJbnRlZ3JhdGlvbiBjaGVjayBhbmQgcmVwb3J0IGNvbGxlY3Rpb24gZmFpbGVkOiAke2Vycm9yTWVzc2FnZShmYWlsdXJlKX07ICR7ZXJyb3JNZXNzYWdlKGVycm9yKX1gLFxuICAgICAgICAgICAgeyBjYXVzZTogZXJyb3IgfSxcbiAgICAgICAgICApO1xuICAgICAgICB0aHJvdyBlcnJvcjtcbiAgICAgIH1cbiAgICAgIGlmIChmYWlsdXJlICE9PSB1bmRlZmluZWQpIHRocm93IGZhaWx1cmU7XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgLy8gVGhlIHBsYXRmb3Jt4oCZcyBuYXRpdmUgY2FuZGlkYXRlIGlzIGFsc28gdGhlIGlucHV0IHRvIGl0cyByZWxlYXNlIHZlcmlmaWNhdGlvbi5cbiAgICAgIGNvbnN0IGNhbmRpZGF0ZSA9IHJvb3QgPT09IFwiLlwiID8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0NBTkRJREFURSA6IHVuZGVmaW5lZDtcbiAgICAgIGlmICghY2FuZGlkYXRlKSB7XG4gICAgICAgIC8vIFN1cmZhY2UgcGhhc2UgdGltaW5ncyBldmVuIHdoZW4gdGhlIFdpbmRvd3MgcmVsZWFzZSBjaGVjayBzdWNjZWVkcy5cbiAgICAgICAgY29uc3QgZGlhZ25vc3RpY3MgPSBwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgcm9vdCA9PT0gXCJleGFtcGxlcy9sYW5ndWFnZXMvcnVzdFwiID8gW1wiLS12ZXJib3NlXCJdIDogW107XG4gICAgICAgIGNsaShcImNoZWNrXCIsIFwiLS1yb2xlXCIsIFwicmVsZWFzZVwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4udG9vbGNoYWluLCAuLi5kaWFnbm9zdGljcyk7XG4gICAgICB9XG4gICAgICBjb25zdCBhcnRpZmFjdHMgPSBqb2luKHJlcXVpcmVkKHByb2Nlc3MuZW52LlJVTk5FUl9URU1QLCBcIlJVTk5FUl9URU1QIGlzIHJlcXVpcmVkXCIpLCBcInJlbGVhc2UtYXJ0aWZhY3RzXCIpO1xuICAgICAgbWtkaXJTeW5jKGFydGlmYWN0cywgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb25zdCBwYXRoVmFyaWFibGVzID0gKCkgPT5cbiAgICAgICAgcmVjb3JkKFxuICAgICAgICAgIHJlY29yZChcbiAgICAgICAgICAgIEpTT04ucGFyc2UoXG4gICAgICAgICAgICAgIHJ1bihcbiAgICAgICAgICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICAgICAgICAgIFtcbiAgICAgICAgICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgICAgICAgICAgXCJwYXRoc1wiLFxuICAgICAgICAgICAgICAgICAgXCItLXBhdGhcIixcbiAgICAgICAgICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgICAgICAgICBcIi0tZW52aXJvbm1lbnRcIixcbiAgICAgICAgICAgICAgICAgIFwibmF0aXZlXCIsXG4gICAgICAgICAgICAgICAgICAuLi50b29sY2hhaW4sXG4gICAgICAgICAgICAgICAgXSxcbiAgICAgICAgICAgICAgICB3b3Jrc3BhY2UsXG4gICAgICAgICAgICAgICAgcHJvY2Vzcy5lbnYsXG4gICAgICAgICAgICAgICAgdHJ1ZSxcbiAgICAgICAgICAgICAgKSxcbiAgICAgICAgICAgICksXG4gICAgICAgICAgICBcIkludmFsaWQgcHJvamVjdCBwYXRoc1wiLFxuICAgICAgICAgICkudmFyaWFibGVzLFxuICAgICAgICAgIFwiTWlzc2luZyBwYXRoIHZhcmlhYmxlc1wiLFxuICAgICAgICApO1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gY2FuZGlkYXRlXG4gICAgICAgID8gam9pbihjYW5kaWRhdGUsIFwid29ya2JlbmNoLWFydGlmYWN0c1wiKVxuICAgICAgICA6IHN0cmluZyhwYXRoVmFyaWFibGVzKCkuV09SS0JFTkNIX0RJU1RfRElSLCBcIk1pc3NpbmcgcmVsZWFzZSBkaXJlY3RvcnlcIik7XG4gICAgICBjb25zdCBmb3JtYXQgPSBwcm9jZXNzLnBsYXRmb3JtID09PSBcImxpbnV4XCIgPyBcInRhci5nelwiIDogXCJ6aXBcIjtcbiAgICAgIGNvbnN0IHsgdmVyaWZ5UGFja2VkUmVsZWFzZSB9ID0gY3JlYXRlUmVxdWlyZShpbXBvcnQubWV0YS51cmwpKFxuICAgICAgICBcIi4uL2J1bmRsZS9wYWNrYWdlLmNqc1wiLFxuICAgICAgKSBhcyB0eXBlb2YgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9wYWNrYWdlLmpzXCIpO1xuICAgICAgY29uc3QgY2FuY2VsbGF0aW9uID0gcHJvY2Vzc0NhbmNlbGxhdGlvbigpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdmVyaWZ5UGFja2VkUmVsZWFzZShcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgam9pbihhcnRpZmFjdHMsIGAke1N0cmluZyhpbmRleCl9LiR7Zm9ybWF0fWApLFxuICAgICAgICAgIGZvcm1hdCxcbiAgICAgICAgICBjYW5jZWxsYXRpb24uc2lnbmFsLFxuICAgICAgICAgIChleHRyYWN0ZWQpID0+IHtcbiAgICAgICAgICAgIHJ1bihcbiAgICAgICAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgICAgICAgW1xuICAgICAgICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgICAgICAgIFwiY2hlY2tcIixcbiAgICAgICAgICAgICAgICBcIi0tcm9sZVwiLFxuICAgICAgICAgICAgICAgIFwicmVsZWFzZS12ZXJpZnlcIixcbiAgICAgICAgICAgICAgICBcIi0tcGF0aFwiLFxuICAgICAgICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgICAgICAgXCItLWVudmlyb25tZW50XCIsXG4gICAgICAgICAgICAgICAgXCJuYXRpdmVcIixcbiAgICAgICAgICAgICAgICAuLi50b29sY2hhaW4sXG4gICAgICAgICAgICAgIF0sXG4gICAgICAgICAgICAgIHdvcmtzcGFjZSxcbiAgICAgICAgICAgICAgeyAuLi5wcm9jZXNzLmVudiwgV09SS0JFTkNIX0NJX0NBTkRJREFURTogdW5kZWZpbmVkLCBXT1JLQkVOQ0hfUkVMRUFTRV9BUlRJRkFDVDogZXh0cmFjdGVkIH0sXG4gICAgICAgICAgICApO1xuICAgICAgICAgIH0sXG4gICAgICAgICk7XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBjYW5jZWxsYXRpb24uY2xvc2UoKTtcbiAgICAgIH1cbiAgICAgIHdyaXRlRmlsZVN5bmMoam9pbihhcnRpZmFjdHMsIGAke1N0cmluZyhpbmRleCl9LnR4dGApLCBgJHtyb290fVxcbmApO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJlbnZpcm9ubWVudFwiKSB7XG4gICAgICBjbGkoXG4gICAgICAgIFwiY2ktY2hlY2tzXCIsXG4gICAgICAgIHJvb3QsXG4gICAgICAgIFwiLS1lbnZpcm9ubWVudFwiLFxuICAgICAgICByZXF1aXJlZChwcm9jZXNzLmVudi5DSEVDS19FTlZJUk9OTUVOVCwgXCJDSEVDS19FTlZJUk9OTUVOVCBpcyByZXF1aXJlZFwiKSxcbiAgICAgICAgXCItLW5ldHdvcmtcIixcbiAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0NIRUNLX05FVFdPUksgPz8gXCJhbGxcIixcbiAgICAgICk7XG4gICAgfSBlbHNlIGlmIChtb2RlID09PSBcImNvbXBhdGliaWxpdHlcIiB8fCBtb2RlID09PSBcInB5dGhvblwiKSB7XG4gICAgICBjb25zdCBydW50aW1lID0gbW9kZSA9PT0gXCJweXRob25cIiA/IFwicHl0aG9uXCIgOiBwcm9jZXNzLmVudi5SVU5USU1FO1xuICAgICAgY29uc3QgdmVyc2lvbiA9IG1vZGUgPT09IFwicHl0aG9uXCIgPyBwcm9jZXNzLmVudi5QWVRIT05fVkVSU0lPTiA6IHByb2Nlc3MuZW52LlJVTlRJTUVfVkVSU0lPTjtcbiAgICAgIGlmICghcnVudGltZSB8fCAhW1wibm9kZVwiLCBcInB5dGhvblwiLCBcImdvXCIsIFwicnVzdFwiLCBcImphdmFcIiwgXCJydWJ5XCIsIFwicGhwXCJdLmluY2x1ZGVzKHJ1bnRpbWUpIHx8ICF2ZXJzaW9uKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJjb21wYXRpYmlsaXR5IHJlcXVpcmVzIGEgcnVudGltZSBhbmQgdmVyc2lvblwiKTtcbiAgICAgIHJ1bihcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcImNvbXBhdGliaWxpdHktZXhlY1wiLCByb290LCBydW50aW1lLCB2ZXJzaW9uLCBcIi0tY2hlY2tzXCJdLFxuICAgICAgICB3b3Jrc3BhY2UsXG4gICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIENIRUNLX1JPT1RTOiBKU09OLnN0cmluZ2lmeShbcm9vdF0pIH0sXG4gICAgICApO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJjb21waWxlclwiIHx8IG1vZGUgPT09IFwiY29tcGlsZXItaW5zdGFsbFwiKSB7XG4gICAgICBjb25zdCBzZWxlY3Rpb24gPSBbXG4gICAgICAgIFwiLS1jb21waWxlclwiLFxuICAgICAgICByZXF1aXJlZChwcm9jZXNzLmVudi5DT01QSUxFUiwgXCJDT01QSUxFUiBpcyByZXF1aXJlZFwiKSxcbiAgICAgICAgXCItLWNvbXBpbGVyLXZlcnNpb25cIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuQ09NUElMRVJfVkVSU0lPTiwgXCJDT01QSUxFUl9WRVJTSU9OIGlzIHJlcXVpcmVkXCIpLFxuICAgICAgXTtcbiAgICAgIGlmIChtb2RlID09PSBcImNvbXBpbGVyLWluc3RhbGxcIikge1xuICAgICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgLi4uc2VsZWN0aW9uKTtcbiAgICAgICAgaWYgKHByb2Nlc3MucGxhdGZvcm0gPT09IFwibGludXhcIilcbiAgICAgICAgICBjbGkoXCJpbWFnZS10b29sLXByb2JlXCIsIFwibmF0aXZlXCIsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1zZWxlY3RlZC1vbmx5XCIsIFwiLS1pbnNwZWN0LWFiaVwiLCAuLi5zZWxlY3Rpb24pO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgY29uc3Qgcm9sZXM6IHVua25vd24gPSBKU09OLnBhcnNlKHByb2Nlc3MuZW52LkNIRUNLX1JPTEVTID8/IFwiW11cIik7XG4gICAgICAgIGlmICghaXNTdHJpbmdBcnJheShyb2xlcykgfHwgIXJvbGVzLmxlbmd0aCB8fCByb2xlcy5zb21lKChyb2xlKSA9PiAhY29tcGlsZXJDb21wYXRpYmlsaXR5Um9sZXMuaW5jbHVkZXMocm9sZSkpKVxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIkNIRUNLX1JPTEVTIG11c3QgbGlzdCBjb21waWxlciBjb21wYXRpYmlsaXR5IHJvbGVzXCIpO1xuICAgICAgICBmb3IgKGNvbnN0IHJvbGUgb2Ygcm9sZXMpIGNsaShcImNoZWNrXCIsIFwiLS1yb2xlXCIsIHJvbGUsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiLCAuLi5zZWxlY3Rpb24pO1xuICAgICAgfVxuICAgIH0gZWxzZSB0aHJvdyBuZXcgRXJyb3IoYHVua25vd24gQ0kgbW9kZTogJHttb2RlfWApO1xuICAgIHN1Y2Nlc3NmdWwucHVzaChyb290KTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBmYWlsZWQgPSB0cnVlO1xuICAgIGNvbnNvbGUuZXJyb3IoYDo6ZXJyb3I6OiR7cm9vdH06ICR7ZXJyb3JNZXNzYWdlKGVycm9yKX1gKTtcbiAgfSBmaW5hbGx5IHtcbiAgICBjb25zb2xlLmxvZyhcIjo6ZW5kZ3JvdXA6OlwiKTtcbiAgfVxufVxuaWYgKFtcIm5hdGl2ZVwiLCBcIm5hdGl2ZS1pbnN0YWxsXCIsIFwibmF0aXZlLWNoZWNrXCIsIFwicmVsZWFzZVwiXS5pbmNsdWRlcyhtb2RlKSAmJiBwcm9jZXNzLmVudi5HSVRIVUJfT1VUUFVUKVxuICBhcHBlbmRGaWxlU3luYyhwcm9jZXNzLmVudi5HSVRIVUJfT1VUUFVULCBgcm9vdHM9JHtKU09OLnN0cmluZ2lmeShzdWNjZXNzZnVsKX1cXG5gKTtcbmlmIChmYWlsZWQpIHByb2Nlc3MuZXhpdENvZGUgPSAxO1xuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxlQUFlLFVBQVUsUUFBUSxRQUFRLGNBQWMsaUJBQWlCO0FBQ2pGLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsZ0JBQWdCLFdBQVcsY0FBYyxxQkFBcUI7QUFDdkUsU0FBUyxZQUFZO0FBQ3JCLFNBQVMsY0FBYztBQUN2QixTQUFTLHFCQUFxQjtBQUM5QixTQUFTLDJCQUEyQjtBQUNwQyxTQUFTLGtDQUFrQztBQUMzQztBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFFUCxNQUFNLFFBQWlCLEtBQUssTUFBTSxRQUFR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QUFDaEU7QUFBQSxRQUNFLFFBQVE7QUFBQSxRQUNSLENBQUMsS0FBSyxjQUFjLG1CQUFtQixHQUFHLHNCQUFzQixNQUFNLFNBQVMsU0FBUyxVQUFVO0FBQUEsUUFDbEc7QUFBQSxRQUNBLEVBQUUsR0FBRyxRQUFRLEtBQUssYUFBYSxLQUFLLFVBQVUsQ0FBQyxJQUFJLENBQUMsRUFBRTtBQUFBLE1BQ3hEO0FBQUEsSUFDRixXQUFXLFNBQVMsY0FBYyxTQUFTLG9CQUFvQjtBQUM3RCxZQUFNLFlBQVk7QUFBQSxRQUNoQjtBQUFBLFFBQ0EsU0FBUyxRQUFRLElBQUksVUFBVSxzQkFBc0I7QUFBQSxRQUNyRDtBQUFBLFFBQ0EsU0FBUyxRQUFRLElBQUksa0JBQWtCLDhCQUE4QjtBQUFBLE1BQ3ZFO0FBQ0EsVUFBSSxTQUFTLG9CQUFvQjtBQUMvQixZQUFJLFNBQVMsV0FBVyxVQUFVLE1BQU0sR0FBRyxTQUFTO0FBQ3BELFlBQUksUUFBUSxhQUFhO0FBQ3ZCLGNBQUksb0JBQW9CLFVBQVUsVUFBVSxNQUFNLG1CQUFtQixpQkFBaUIsR0FBRyxTQUFTO0FBQUEsTUFDdEcsT0FBTztBQUNMLGNBQU0sUUFBaUIsS0FBSyxNQUFNLFFBQVEsSUFBSSxlQUFlLElBQUk7QUFDakUsWUFBSSxDQUFDLGNBQWMsS0FBSyxLQUFLLENBQUMsTUFBTSxVQUFVLE1BQU0sS0FBSyxDQUFDLFNBQVMsQ0FBQywyQkFBMkIsU0FBUyxJQUFJLENBQUM7QUFDM0csZ0JBQU0sSUFBSSxNQUFNLG9EQUFvRDtBQUN0RSxtQkFBVyxRQUFRLE1BQU8sS0FBSSxTQUFTLFVBQVUsTUFBTSxVQUFVLE1BQU0saUJBQWlCLFVBQVUsR0FBRyxTQUFTO0FBQUEsTUFDaEg7QUFBQSxJQUNGLE1BQU8sT0FBTSxJQUFJLE1BQU0sb0JBQW9CLElBQUksRUFBRTtBQUNqRCxlQUFXLEtBQUssSUFBSTtBQUFBLEVBQ3RCLFNBQVMsT0FBTztBQUNkLGFBQVM7QUFDVCxZQUFRLE1BQU0sWUFBWSxJQUFJLEtBQUssYUFBYSxLQUFLLENBQUMsRUFBRTtBQUFBLEVBQzFELFVBQUU7QUFDQSxZQUFRLElBQUksY0FBYztBQUFBLEVBQzVCO0FBQ0Y7QUFDQSxJQUFJLENBQUMsVUFBVSxrQkFBa0IsZ0JBQWdCLFNBQVMsRUFBRSxTQUFTLElBQUksS0FBSyxRQUFRLElBQUk7QUFDeEYsaUJBQWUsUUFBUSxJQUFJLGVBQWUsU0FBUyxLQUFLLFVBQVUsVUFBVSxDQUFDO0FBQUEsQ0FBSTtBQUNuRixJQUFJLE9BQVEsU0FBUSxXQUFXOyIsIm5hbWVzIjpbXSwiZmlsZSI6InNjcmlwdHMvY2ktcnVuLm1qcyJ9
