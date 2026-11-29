// Generated from ci-run.mts; edit the TypeScript source.
import { isStringArray, required, record, string, capturedText, errorFrom } from "../app/src/core/runtime/values.mjs";
import { errorMessage } from "../app/src/core/execution/ci/support/ci-results.mjs";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { compilerCompatibilityRoles } from "../app/src/core/execution/ci/support/ci-contract.mjs";
import { collectReports, reportState } from "../app/src/core/execution/ci/support/ci-reports.mjs";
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
    } else if (["native", "native-install", "native-check"].includes(mode)) {
      if (mode !== "native-check") {
        cli("tools", "install", "--path", root, "--exclude-tool", "miri", ...toolchain);
        if (process.env.WORKBENCH_PREPARED !== "1" && process.env.WORKBENCH_OFFLINE !== "1")
          cli("prepare", "--path", root, "--environment", "native", ...toolchain);
      }
      if (mode !== "native-install")
        cli("ci-checks", root, "--network", process.env.WORKBENCH_CI_CHECK_NETWORK ?? "all", ...toolchain);
    } else if (mode === "integration") {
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJ1bi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNTdHJpbmdBcnJheSwgcmVxdWlyZWQsIHJlY29yZCwgc3RyaW5nLCBjYXB0dXJlZFRleHQsIGVycm9yRnJvbSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLXJlc3VsdHMubWpzXCI7XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbWtkaXJTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgY3JlYXRlUmVxdWlyZSB9IGZyb20gXCJub2RlOm1vZHVsZVwiO1xuaW1wb3J0IHsgcHJvY2Vzc0NhbmNlbGxhdGlvbiB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS9vd25lZC1jaGlsZC5tanNcIjtcbmltcG9ydCB7IGNvbXBpbGVyQ29tcGF0aWJpbGl0eVJvbGVzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IGNvbGxlY3RSZXBvcnRzLCByZXBvcnRTdGF0ZSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktcmVwb3J0cy5tanNcIjtcblxuY29uc3Qgcm9vdHM6IHVua25vd24gPSBKU09OLnBhcnNlKHByb2Nlc3MuZW52LkNIRUNLX1JPT1RTID8/IFwiW11cIik7XG5pZiAoIWlzU3RyaW5nQXJyYXkocm9vdHMpIHx8ICFyb290cy5sZW5ndGggfHwgcm9vdHMuc29tZSgocm9vdCkgPT4gdHlwZW9mIHJvb3QgIT09IFwic3RyaW5nXCIgfHwgIXJvb3QpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST09UUyBtdXN0IGxpc3QgY29uZmlndXJlZCByb290c1wiKTtcbmNvbnN0IHdvcmtzcGFjZSA9IHByb2Nlc3MuY3dkKCk7XG4vLyBSZWdpc3RyYXRpb24gc3RheXMgcHJpdmF0ZS4gQ29udGFpbmVyIHN0YXRlIGJlbG9uZ3MgdG8gaXRzIGRpc3Bvc2FibGUgZmlsZXN5c3RlbSxcbi8vIHNvIGEgdGVybWluYXRlZCBndWVzdCBjYW5ub3QgbGVhdmUgdW5yZWFkYWJsZSBwcml2YXRlIGRpcmVjdG9yaWVzIGluIHVwbG9hZGVkIHJlcG9ydHMuXG5pZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX1RBUkdFVCAmJiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUClcbiAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1NUQVRFX0hPTUUgPSBqb2luKFxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9ERVZDT05UQUlORVIgPT09IFwiMVwiID8gdG1wZGlyKCkgOiBwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCxcbiAgICBcIndvcmtiZW5jaC1zdGF0ZVwiLFxuICApO1xuY29uc3QgZGlzdHJpYnV0aW9uID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UID8/IHdvcmtzcGFjZTtcbmNvbnN0IG1vZGUgPSByZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBDSSBtb2RlXCIpO1xuZnVuY3Rpb24gcnVuKGNvbW1hbmQ6IHN0cmluZywgYXJnczogc3RyaW5nW10sIGN3ZCA9IHdvcmtzcGFjZSwgZW52ID0gcHJvY2Vzcy5lbnYsIGNhcHR1cmUgPSBmYWxzZSkge1xuICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywge1xuICAgIGN3ZCxcbiAgICBlbnYsXG4gICAgZW5jb2Rpbmc6IFwidXRmOFwiLFxuICAgIHN0ZGlvOiBjYXB0dXJlID8gW1wiaWdub3JlXCIsIFwicGlwZVwiLCBcImluaGVyaXRcIl0gOiBcImluaGVyaXRcIixcbiAgfSk7XG4gIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYCR7Y29tbWFuZH0gZmFpbGVkOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0YXR1cyl9YCk7XG4gIHJldHVybiBjYXB0dXJlZFRleHQocmVzdWx0LnN0ZG91dCk7XG59XG5jb25zdCBjbGkgPSAoLi4uYXJnczogc3RyaW5nW10pID0+IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIC4uLmFyZ3NdKTtcbmNsaShcInByb2plY3RcIiwgXCJhZGRcIiwgd29ya3NwYWNlKTtcbmNvbnN0IHRvb2xjaGFpbiA9IHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTiA/IFtcIi0tdG9vbGNoYWluXCIsIHByb2Nlc3MuZW52LkNIRUNLX1RPT0xDSEFJTl0gOiBbXTtcbmxldCBmYWlsZWQgPSBmYWxzZTtcbmNvbnN0IHN1Y2Nlc3NmdWwgPSBbXTtcbmZvciAoY29uc3QgW2luZGV4LCByb290XSBvZiByb290cy5lbnRyaWVzKCkpIHtcbiAgY29uc29sZS5sb2coYDo6Z3JvdXA6OiR7bW9kZX06ICR7cm9vdH1gKTtcbiAgdHJ5IHtcbiAgICBpZiAobW9kZSA9PT0gXCJuYXRpdmUtdmVyaWZ5XCIpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNsaShcImltYWdlLXRvb2wtcHJvYmVcIiwgXCJuYXRpdmVcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLXNlbGVjdGVkLW9ubHlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICAvLyBBIHByZWNlZGluZyBjb250YWluZXIgbWF5IGhhdmUgdXNlZCBhIHRvb2wgYWJzZW50IGZyb20gdGhlIGZyZXNoIGltYWdlLlxuICAgICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWV4Y2x1ZGUtdG9vbFwiLCBcIm1pcmlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKFtcIm5hdGl2ZVwiLCBcIm5hdGl2ZS1pbnN0YWxsXCIsIFwibmF0aXZlLWNoZWNrXCJdLmluY2x1ZGVzKG1vZGUpKSB7XG4gICAgICAvLyBNaXJpIGlzIGFuIGV4cGxpY2l0bHkgc2VsZWN0ZWQgbWFudWFsIGNoZWNrLCBub3QgcGFydCBvZiB0aGUgb3JkaW5hcnkgQ0kgc3RhZ2UuXG4gICAgICBpZiAobW9kZSAhPT0gXCJuYXRpdmUtY2hlY2tcIikge1xuICAgICAgICBjbGkoXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWV4Y2x1ZGUtdG9vbFwiLCBcIm1pcmlcIiwgLi4udG9vbGNoYWluKTtcbiAgICAgICAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9QUkVQQVJFRCAhPT0gXCIxXCIgJiYgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX09GRkxJTkUgIT09IFwiMVwiKVxuICAgICAgICAgIGNsaShcInByZXBhcmVcIiwgXCItLXBhdGhcIiwgcm9vdCwgXCItLWVudmlyb25tZW50XCIsIFwibmF0aXZlXCIsIC4uLnRvb2xjaGFpbik7XG4gICAgICB9XG4gICAgICBpZiAobW9kZSAhPT0gXCJuYXRpdmUtaW5zdGFsbFwiKVxuICAgICAgICBjbGkoXCJjaS1jaGVja3NcIiwgcm9vdCwgXCItLW5ldHdvcmtcIiwgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NJX0NIRUNLX05FVFdPUksgPz8gXCJhbGxcIiwgLi4udG9vbGNoYWluKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiaW50ZWdyYXRpb25cIikge1xuICAgICAgY29uc3Qgc291cmNlID0gam9pbih3b3Jrc3BhY2UsIHJvb3QsIFwiYnVpbGRcIiwgXCJjb25zdW1lci1pbnRlZ3JhdGlvblwiKTtcbiAgICAgIGNvbnN0IGJlZm9yZSA9IHJlcG9ydFN0YXRlKHNvdXJjZSk7XG4gICAgICBjb25zdCBkZXN0aW5hdGlvbiA9IGpvaW4oXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LlJVTk5FUl9URU1QLCBcIlJVTk5FUl9URU1QIGlzIHJlcXVpcmVkXCIpLFxuICAgICAgICBcImNvbnN1bWVyLWludGVncmF0aW9uXCIsXG4gICAgICAgIFN0cmluZyhpbmRleCksXG4gICAgICApO1xuICAgICAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY2xpKFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgXCJpbnRlZ3JhdGlvblwiLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgXCItLW5vLWNhY2hlXCIsIC4uLnRvb2xjaGFpbik7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsdXJlID0gZXJyb3JGcm9tKGVycm9yKTtcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbGxlY3RSZXBvcnRzKHNvdXJjZSwgZGVzdGluYXRpb24sIGJlZm9yZSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBpZiAoZmFpbHVyZSAhPT0gdW5kZWZpbmVkKVxuICAgICAgICAgIHRocm93IG5ldyBBZ2dyZWdhdGVFcnJvcihcbiAgICAgICAgICAgIFtmYWlsdXJlLCBlcnJvcl0sXG4gICAgICAgICAgICBgSW50ZWdyYXRpb24gY2hlY2sgYW5kIHJlcG9ydCBjb2xsZWN0aW9uIGZhaWxlZDogJHtlcnJvck1lc3NhZ2UoZmFpbHVyZSl9OyAke2Vycm9yTWVzc2FnZShlcnJvcil9YCxcbiAgICAgICAgICAgIHsgY2F1c2U6IGVycm9yIH0sXG4gICAgICAgICAgKTtcbiAgICAgICAgdGhyb3cgZXJyb3I7XG4gICAgICB9XG4gICAgICBpZiAoZmFpbHVyZSAhPT0gdW5kZWZpbmVkKSB0aHJvdyBmYWlsdXJlO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgIC8vIFRoZSBwbGF0Zm9ybeKAmXMgbmF0aXZlIGNhbmRpZGF0ZSBpcyBhbHNvIHRoZSBpbnB1dCB0byBpdHMgcmVsZWFzZSB2ZXJpZmljYXRpb24uXG4gICAgICBjb25zdCBjYW5kaWRhdGUgPSByb290ID09PSBcIi5cIiA/IHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DQU5ESURBVEUgOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoIWNhbmRpZGF0ZSkgY2xpKFwiY2hlY2tcIiwgXCItLXJvbGVcIiwgXCJyZWxlYXNlXCIsIFwiLS1wYXRoXCIsIHJvb3QsIFwiLS1lbnZpcm9ubWVudFwiLCBcIm5hdGl2ZVwiLCAuLi50b29sY2hhaW4pO1xuICAgICAgY29uc3QgYXJ0aWZhY3RzID0gam9pbihyZXF1aXJlZChwcm9jZXNzLmVudi5SVU5ORVJfVEVNUCwgXCJSVU5ORVJfVEVNUCBpcyByZXF1aXJlZFwiKSwgXCJyZWxlYXNlLWFydGlmYWN0c1wiKTtcbiAgICAgIG1rZGlyU3luYyhhcnRpZmFjdHMsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29uc3QgcGF0aFZhcmlhYmxlcyA9ICgpID0+XG4gICAgICAgIHJlY29yZChcbiAgICAgICAgICByZWNvcmQoXG4gICAgICAgICAgICBKU09OLnBhcnNlKFxuICAgICAgICAgICAgICBydW4oXG4gICAgICAgICAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgICAgICAgICBbXG4gICAgICAgICAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICAgICAgICAgIFwicGF0aHNcIixcbiAgICAgICAgICAgICAgICAgIFwiLS1wYXRoXCIsXG4gICAgICAgICAgICAgICAgICByb290LFxuICAgICAgICAgICAgICAgICAgXCItLWVudmlyb25tZW50XCIsXG4gICAgICAgICAgICAgICAgICBcIm5hdGl2ZVwiLFxuICAgICAgICAgICAgICAgICAgLi4udG9vbGNoYWluLFxuICAgICAgICAgICAgICAgIF0sXG4gICAgICAgICAgICAgICAgd29ya3NwYWNlLFxuICAgICAgICAgICAgICAgIHByb2Nlc3MuZW52LFxuICAgICAgICAgICAgICAgIHRydWUsXG4gICAgICAgICAgICAgICksXG4gICAgICAgICAgICApLFxuICAgICAgICAgICAgXCJJbnZhbGlkIHByb2plY3QgcGF0aHNcIixcbiAgICAgICAgICApLnZhcmlhYmxlcyxcbiAgICAgICAgICBcIk1pc3NpbmcgcGF0aCB2YXJpYWJsZXNcIixcbiAgICAgICAgKTtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGNhbmRpZGF0ZVxuICAgICAgICA/IGpvaW4oY2FuZGlkYXRlLCBcIndvcmtiZW5jaC1hcnRpZmFjdHNcIilcbiAgICAgICAgOiBzdHJpbmcocGF0aFZhcmlhYmxlcygpLldPUktCRU5DSF9ESVNUX0RJUiwgXCJNaXNzaW5nIHJlbGVhc2UgZGlyZWN0b3J5XCIpO1xuICAgICAgY29uc3QgZm9ybWF0ID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJsaW51eFwiID8gXCJ0YXIuZ3pcIiA6IFwiemlwXCI7XG4gICAgICBjb25zdCB7IHZlcmlmeVBhY2tlZFJlbGVhc2UgfSA9IGNyZWF0ZVJlcXVpcmUoaW1wb3J0Lm1ldGEudXJsKShcbiAgICAgICAgXCIuLi9idW5kbGUvcGFja2FnZS5janNcIixcbiAgICAgICkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9hcnRpZmFjdHMvcGFja2FnZS5qc1wiKTtcbiAgICAgIGNvbnN0IGNhbmNlbGxhdGlvbiA9IHByb2Nlc3NDYW5jZWxsYXRpb24oKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHZlcmlmeVBhY2tlZFJlbGVhc2UoXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIGpvaW4oYXJ0aWZhY3RzLCBgJHtTdHJpbmcoaW5kZXgpfS4ke2Zvcm1hdH1gKSxcbiAgICAgICAgICBmb3JtYXQsXG4gICAgICAgICAgY2FuY2VsbGF0aW9uLnNpZ25hbCxcbiAgICAgICAgICAoZXh0cmFjdGVkKSA9PiB7XG4gICAgICAgICAgICBydW4oXG4gICAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICAgIFtcbiAgICAgICAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICAgICAgICBcImNoZWNrXCIsXG4gICAgICAgICAgICAgICAgXCItLXJvbGVcIixcbiAgICAgICAgICAgICAgICBcInJlbGVhc2UtdmVyaWZ5XCIsXG4gICAgICAgICAgICAgICAgXCItLXBhdGhcIixcbiAgICAgICAgICAgICAgICByb290LFxuICAgICAgICAgICAgICAgIFwiLS1lbnZpcm9ubWVudFwiLFxuICAgICAgICAgICAgICAgIFwibmF0aXZlXCIsXG4gICAgICAgICAgICAgICAgLi4udG9vbGNoYWluLFxuICAgICAgICAgICAgICBdLFxuICAgICAgICAgICAgICB3b3Jrc3BhY2UsXG4gICAgICAgICAgICAgIHsgLi4ucHJvY2Vzcy5lbnYsIFdPUktCRU5DSF9DSV9DQU5ESURBVEU6IHVuZGVmaW5lZCwgV09SS0JFTkNIX1JFTEVBU0VfQVJUSUZBQ1Q6IGV4dHJhY3RlZCB9LFxuICAgICAgICAgICAgKTtcbiAgICAgICAgICB9LFxuICAgICAgICApO1xuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgY2FuY2VsbGF0aW9uLmNsb3NlKCk7XG4gICAgICB9XG4gICAgICB3cml0ZUZpbGVTeW5jKGpvaW4oYXJ0aWZhY3RzLCBgJHtTdHJpbmcoaW5kZXgpfS50eHRgKSwgYCR7cm9vdH1cXG5gKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiZW52aXJvbm1lbnRcIikge1xuICAgICAgY2xpKFxuICAgICAgICBcImNpLWNoZWNrc1wiLFxuICAgICAgICByb290LFxuICAgICAgICBcIi0tZW52aXJvbm1lbnRcIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuQ0hFQ0tfRU5WSVJPTk1FTlQsIFwiQ0hFQ0tfRU5WSVJPTk1FTlQgaXMgcmVxdWlyZWRcIiksXG4gICAgICAgIFwiLS1uZXR3b3JrXCIsXG4gICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9DSV9DSEVDS19ORVRXT1JLID8/IFwiYWxsXCIsXG4gICAgICApO1xuICAgIH0gZWxzZSBpZiAobW9kZSA9PT0gXCJjb21wYXRpYmlsaXR5XCIgfHwgbW9kZSA9PT0gXCJweXRob25cIikge1xuICAgICAgY29uc3QgcnVudGltZSA9IG1vZGUgPT09IFwicHl0aG9uXCIgPyBcInB5dGhvblwiIDogcHJvY2Vzcy5lbnYuUlVOVElNRTtcbiAgICAgIGNvbnN0IHZlcnNpb24gPSBtb2RlID09PSBcInB5dGhvblwiID8gcHJvY2Vzcy5lbnYuUFlUSE9OX1ZFUlNJT04gOiBwcm9jZXNzLmVudi5SVU5USU1FX1ZFUlNJT047XG4gICAgICBpZiAoIXJ1bnRpbWUgfHwgIVtcIm5vZGVcIiwgXCJweXRob25cIiwgXCJnb1wiLCBcInJ1c3RcIiwgXCJqYXZhXCIsIFwicnVieVwiLCBcInBocFwiXS5pbmNsdWRlcyhydW50aW1lKSB8fCAhdmVyc2lvbilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiY29tcGF0aWJpbGl0eSByZXF1aXJlcyBhIHJ1bnRpbWUgYW5kIHZlcnNpb25cIik7XG4gICAgICBydW4oXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJjb21wYXRpYmlsaXR5LWV4ZWNcIiwgcm9vdCwgcnVudGltZSwgdmVyc2lvbiwgXCItLWNoZWNrc1wiXSxcbiAgICAgICAgd29ya3NwYWNlLFxuICAgICAgICB7IC4uLnByb2Nlc3MuZW52LCBDSEVDS19ST09UUzogSlNPTi5zdHJpbmdpZnkoW3Jvb3RdKSB9LFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKG1vZGUgPT09IFwiY29tcGlsZXJcIiB8fCBtb2RlID09PSBcImNvbXBpbGVyLWluc3RhbGxcIikge1xuICAgICAgY29uc3Qgc2VsZWN0aW9uID0gW1xuICAgICAgICBcIi0tY29tcGlsZXJcIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuQ09NUElMRVIsIFwiQ09NUElMRVIgaXMgcmVxdWlyZWRcIiksXG4gICAgICAgIFwiLS1jb21waWxlci12ZXJzaW9uXCIsXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LkNPTVBJTEVSX1ZFUlNJT04sIFwiQ09NUElMRVJfVkVSU0lPTiBpcyByZXF1aXJlZFwiKSxcbiAgICAgIF07XG4gICAgICBpZiAobW9kZSA9PT0gXCJjb21waWxlci1pbnN0YWxsXCIpIGNsaShcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCByb290LCAuLi5zZWxlY3Rpb24pO1xuICAgICAgZWxzZSB7XG4gICAgICAgIGNvbnN0IHJvbGVzOiB1bmtub3duID0gSlNPTi5wYXJzZShwcm9jZXNzLmVudi5DSEVDS19ST0xFUyA/PyBcIltdXCIpO1xuICAgICAgICBpZiAoIWlzU3RyaW5nQXJyYXkocm9sZXMpIHx8ICFyb2xlcy5sZW5ndGggfHwgcm9sZXMuc29tZSgocm9sZSkgPT4gIWNvbXBpbGVyQ29tcGF0aWJpbGl0eVJvbGVzLmluY2x1ZGVzKHJvbGUpKSlcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJDSEVDS19ST0xFUyBtdXN0IGxpc3QgY29tcGlsZXIgY29tcGF0aWJpbGl0eSByb2xlc1wiKTtcbiAgICAgICAgZm9yIChjb25zdCByb2xlIG9mIHJvbGVzKSBjbGkoXCJjaGVja1wiLCBcIi0tcm9sZVwiLCByb2xlLCBcIi0tcGF0aFwiLCByb290LCBcIi0tZW52aXJvbm1lbnRcIiwgXCJuYXRpdmVcIiwgLi4uc2VsZWN0aW9uKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgdGhyb3cgbmV3IEVycm9yKGB1bmtub3duIENJIG1vZGU6ICR7bW9kZX1gKTtcbiAgICBzdWNjZXNzZnVsLnB1c2gocm9vdCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgZmFpbGVkID0gdHJ1ZTtcbiAgICBjb25zb2xlLmVycm9yKGA6OmVycm9yOjoke3Jvb3R9OiAke2Vycm9yTWVzc2FnZShlcnJvcil9YCk7XG4gIH0gZmluYWxseSB7XG4gICAgY29uc29sZS5sb2coXCI6OmVuZGdyb3VwOjpcIik7XG4gIH1cbn1cbmlmIChbXCJuYXRpdmVcIiwgXCJuYXRpdmUtaW5zdGFsbFwiLCBcIm5hdGl2ZS1jaGVja1wiLCBcInJlbGVhc2VcIl0uaW5jbHVkZXMobW9kZSkgJiYgcHJvY2Vzcy5lbnYuR0lUSFVCX09VVFBVVClcbiAgYXBwZW5kRmlsZVN5bmMocHJvY2Vzcy5lbnYuR0lUSFVCX09VVFBVVCwgYHJvb3RzPSR7SlNPTi5zdHJpbmdpZnkoc3VjY2Vzc2Z1bCl9XFxuYCk7XG5pZiAoZmFpbGVkKSBwcm9jZXNzLmV4aXRDb2RlID0gMTtcbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsZUFBZSxVQUFVLFFBQVEsUUFBUSxjQUFjLGlCQUFpQjtBQUNqRixTQUFTLG9CQUFvQjtBQUM3QixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGdCQUFnQixXQUFXLHFCQUFxQjtBQUN6RCxTQUFTLFlBQVk7QUFDckIsU0FBUyxjQUFjO0FBQ3ZCLFNBQVMscUJBQXFCO0FBQzlCLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQVMsa0NBQWtDO0FBQzNDLFNBQVMsZ0JBQWdCLG1CQUFtQjtBQUU1QyxNQUFNLFFBQWlCLEtBQUssTUFBTSxRQUFRLElBQUksZUFBZSxJQUFJO0FBQ2pFLElBQUksQ0FBQyxjQUFjLEtBQUssS0FBSyxDQUFDLE1BQU0sVUFBVSxNQUFNLEtBQUssQ0FBQyxTQUFTLE9BQU8sU0FBUyxZQUFZLENBQUMsSUFBSTtBQUNsRyxRQUFNLElBQUksTUFBTSx3Q0FBd0M7QUFDMUQsTUFBTSxZQUFZLFFBQVEsSUFBSTtBQUc5QixJQUFJLFFBQVEsSUFBSSx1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
