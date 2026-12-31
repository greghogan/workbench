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
  verifyDiagnosticCheck,
} from "../app/src/core/execution/ci/support/ci-reports.mjs";

const roots: unknown = JSON.parse(process.env.CHECK_ROOTS ?? "[]");
if (!isStringArray(roots) || !roots.length || roots.some((root) => typeof root !== "string" || !root))
  throw new Error("CHECK_ROOTS must list configured roots");
const workspace = process.cwd();
// Registration stays private. Container state belongs to its disposable filesystem,
// so a terminated guest cannot leave unreadable private directories in uploaded reports.
if (process.env.WORKBENCH_CI_TARGET && process.env.RUNNER_TEMP)
  process.env.WORKBENCH_STATE_HOME = join(
    process.env.WORKBENCH_DEVCONTAINER === "1" ? tmpdir() : process.env.RUNNER_TEMP,
    "workbench-state",
  );
if (process.env.RUNNER_TEMP) process.env.WORKBENCH_CI_CHECK_LOGS ??= join(process.env.RUNNER_TEMP, "check-logs");
const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT ?? workspace;
const mode = required(process.argv[2], "Missing CI mode");
function run(command: string, args: string[], cwd = workspace, env = process.env, capture = false) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error || result.status !== 0)
    throw new Error(`${command} failed: ${String(result.error ?? result.status)}`);
  return capturedText(result.stdout);
}
const cli = (...args: string[]) => run(process.execPath, [join(distribution, "bin/workbench.mjs"), ...args]);
// Disposable snapshots use their authorized checkout's identity in the private CI registry.
const owner = process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" ? process.env.WORKBENCH_LOCAL_CONFIG_ROOT : undefined;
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
        // A preceding container may have used a tool absent from the fresh image.
        cli("tools", "install", "--path", root, "--exclude-tool", "miri", ...toolchain);
      }
    } else if (mode === "consumer-runtime") {
      cli("tools", "install", "--path", root, "--tool", "node");
    } else if (["native", "native-install", "native-check"].includes(mode)) {
      // Miri is an explicitly selected manual check, not part of the ordinary CI stage.
      if (mode !== "native-check") {
        cli("tools", "install", "--path", root, "--exclude-tool", "miri", ...toolchain);
        if (process.env.WORKBENCH_PREPARED !== "1" && process.env.WORKBENCH_OFFLINE !== "1")
          cli("prepare", "--path", root, "--environment", "native", ...toolchain);
      }
      if (mode !== "native-install") {
        const name = process.env.WORKBENCH_CI_NAMED_CHECK;
        const network = process.env.WORKBENCH_CI_CHECK_NETWORK ?? "all";
        const report =
          process.env.RUNNER_TEMP && (name || process.platform !== "linux" || network !== "all")
            ? join(process.env.RUNNER_TEMP, name ? "check.json" : `check-${String(index)}.json`)
            : undefined;
        cli(
          "ci-checks",
          root,
          "--network",
          network,
          ...toolchain,
          ...(name ? ["--check", name] : []),
          ...(report ? ["--report", report] : []),
        );
        if (report && name) verifyDiagnosticCheck(JSON.parse(readFileSync(report, "utf8")), name);
      }
    } else if (mode === "integration") {
      const consumer = process.argv.slice(3);
      if (consumer.length) {
        // Consumer fixtures acquire their own pins. The project shell would require
        // every tool in the root project before the first fixture even starts.
        run(process.execPath, [join(distribution, "scripts/check-consumers.mts"), ...consumer], join(workspace, root));
        continue;
      }
      const source = join(workspace, root, "build", "consumer-integration");
      const before = reportState(source);
      const destination = join(
        required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"),
        "consumer-integration",
        String(index),
      );
      let failure: Error | undefined;
      try {
        cli("check", "--role", "integration", "--path", root, "--environment", "native", "--no-cache", ...toolchain);
      } catch (error) {
        failure = errorFrom(error);
      }
      try {
        collectReports(source, destination, before);
      } catch (error) {
        if (failure !== undefined)
          throw new AggregateError(
            [failure, error],
            `Integration check and report collection failed: ${errorMessage(failure)}; ${errorMessage(error)}`,
            { cause: error },
          );
        throw error;
      }
      if (failure !== undefined) throw failure;
    } else if (mode === "release") {
      // The platform’s native candidate is also the input to its release verification.
      const candidate = root === "." ? process.env.WORKBENCH_CI_CANDIDATE : undefined;
      if (!candidate) {
        // Surface phase timings even when the Windows release check succeeds.
        const diagnostics = process.platform === "win32" && root === "examples/languages/rust" ? ["--verbose"] : [];
        cli("check", "--role", "release", "--path", root, "--environment", "native", ...toolchain, ...diagnostics);
      }
      const artifacts = join(required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"), "release-artifacts");
      mkdirSync(artifacts, { recursive: true });
      const pathVariables = () =>
        record(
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
                  ...toolchain,
                ],
                workspace,
                process.env,
                true,
              ),
            ),
            "Invalid project paths",
          ).variables,
          "Missing path variables",
        );
      const directory = candidate
        ? join(candidate, "workbench-artifacts")
        : string(pathVariables().WORKBENCH_DIST_DIR, "Missing release directory");
      const format = process.platform === "linux" ? "tar.gz" : "zip";
      const { verifyPackedRelease } = createRequire(import.meta.url)(
        "../bundle/package.cjs",
      ) as typeof import("../app/src/core/artifacts/package.js");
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
                ...toolchain,
              ],
              workspace,
              { ...process.env, WORKBENCH_CI_CANDIDATE: undefined, WORKBENCH_RELEASE_ARTIFACT: extracted },
            );
          },
        );
      } finally {
        cancellation.close();
      }
      writeFileSync(join(artifacts, `${String(index)}.txt`), `${root}\n`);
    } else if (mode === "environment") {
      cli(
        "ci-checks",
        root,
        "--environment",
        required(process.env.CHECK_ENVIRONMENT, "CHECK_ENVIRONMENT is required"),
        "--network",
        process.env.WORKBENCH_CI_CHECK_NETWORK ?? "all",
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
        { ...process.env, CHECK_ROOTS: JSON.stringify([root]) },
      );
    } else if (mode === "compiler" || mode === "compiler-install") {
      const selection = [
        "--compiler",
        required(process.env.COMPILER, "COMPILER is required"),
        "--compiler-version",
        required(process.env.COMPILER_VERSION, "COMPILER_VERSION is required"),
      ];
      if (mode === "compiler-install") {
        cli("tools", "install", "--path", root, ...selection);
        if (process.platform === "linux")
          cli("image-tool-probe", "native", "--path", root, "--selected-only", "--inspect-abi", ...selection);
      } else {
        const roles: unknown = JSON.parse(process.env.CHECK_ROLES ?? "[]");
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
  appendFileSync(process.env.GITHUB_OUTPUT, `roots=${JSON.stringify(successful)}\n`);
if (failed) process.exitCode = 1;
