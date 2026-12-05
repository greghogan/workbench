import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { runBrowserIntegration } from "../app/test/integration/browser/runner.mts";
import { runBrowserFixtureService } from "../app/test/integration/browser/fixture-service.mts";
import { isMainScript } from "./script-entry.mjs";
import { ciCoverageOutput } from "../app/src/core/execution/ci/support/ci-reports.mjs";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
} from "../app/src/core/diagnostics/diagnostics.mjs";
async function main() {
  const distribution = resolve(import.meta.dirname, "..");
  if (process.argv[2] === "--fixture-service")
    return runBrowserFixtureService(distribution, process.argv[3] === "--demo");
  const output = ciCoverageOutput(distribution);
  const collector = join(distribution, "bundle/workflow-coverage.mjs");
  if (
    output &&
    process.env.WORKBENCH_CI_COVERAGE_REVISION &&
    !process.env.WORKBENCH_WORKFLOW_COVERAGE_CHILD &&
    !process.argv.includes("--scenario") &&
    existsSync(collector)
  ) {
    const child = spawnSync(
      process.execPath,
      [
        collector,
        "run",
        "--workflow",
        "browser-integration",
        "--output",
        join(output, "browser-line-coverage.json"),
        "--",
        process.execPath,
        ...process.argv.slice(1),
      ],
      { stdio: "inherit" },
    );
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
    return;
  }
  return runBrowserIntegration(distribution, fileURLToPath(import.meta.url));
}

if (isMainScript(import.meta.url)) {
  await main().catch((error: unknown) => {
    diagnostic(
      LogLevel.Error,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Failed,
      { command: "browser-integration" },
      error,
    );
    process.exitCode = 1;
  });
}
