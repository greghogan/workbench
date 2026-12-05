import type { CITarget } from "../ci-targets.js";
import type { RunReport } from "./ci-results.mjs";
import { writeAtomic } from "../../../runtime/file-publication.mjs";
import { isStringArray, record, records } from "../../../runtime/values.mjs";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export function ciEvidenceEnvironment(root: string, report: string, paths?: readonly string[]): Record<string, string> {
  return {
    WORKBENCH_CI_COVERAGE_ROOT: resolve(root),
    WORKBENCH_CI_COVERAGE_OUTPUT: join(report, "coverage"),
    WORKBENCH_CI_COVERAGE_PATHS: paths ? JSON.stringify(paths) : "",
    ...(process.env.GITHUB_SHA ? { WORKBENCH_CI_COVERAGE_REVISION: process.env.GITHUB_SHA } : {}),
    WORKBENCH_CI_CHECK_LOGS: join(report, "check-logs"),
  };
}

/** Only roots selected by this CI operation publish into its report directory. */
/** A native packaging runner receives the verified collector in bundle/.
 * The initial candidate builder generates it from the checkout instead. */
export function workflowCollector(root: string) {
  const activated = join(root, "bundle/workflow-coverage.mjs");
  return existsSync(activated) ? activated : join(root, "scripts/workflow-coverage.mjs");
}

export function ciCoverageOutput(root: string): string | undefined {
  const {
    WORKBENCH_CI_COVERAGE_OUTPUT: directory,
    WORKBENCH_CI_COVERAGE_ROOT: selected,
    WORKBENCH_CI_COVERAGE_PATHS: paths,
  } = process.env;
  if (!directory || !isAbsolute(directory) || !selected || !isAbsolute(selected)) return;
  const subproject = relative(selected, resolve(root));
  if (!subproject) return directory;
  if (!paths || isAbsolute(subproject) || subproject === ".." || subproject.startsWith(`..${sep}`)) return;
  const roots: unknown = JSON.parse(paths);
  return isStringArray(roots) && roots.includes(subproject.split(sep).join("/"))
    ? join(directory, subproject)
    : undefined;
}

/** Compare filesystem revisions, including identical content freshly written by a target. */
export function reportState(directory: string): Record<string, string> {
  const state = {};
  const visit = (path: string) => {
    const info = lstatSync(path, { bigint: true });
    if (info.isDirectory()) {
      for (const name of readdirSync(path)) visit(join(path, name));
    } else if (info.isFile()) {
      Object.defineProperty(state, relative(directory, path), {
        // Ownership repair in managed launchers changes ctime even for stale reports.
        value: [info.dev, info.ino, info.size, info.mtimeNs].join(":"),
        enumerable: true,
      });
    } else throw new Error(`${path}: CI reports must contain only real files and directories`);
  };
  if (lstatSync(directory, { throwIfNoEntry: false })) visit(directory);
  return state;
}

/** Previous targets' reports and saved baselines are not evidence from this execution. */
export function collectReports(
  directory: string,
  destination: string,
  before: Record<string, string>,
  preserveRetained = false,
): void {
  for (const [name, revision] of Object.entries(reportState(directory))) {
    if (before[name] === revision) continue;
    const output = join(destination, name);
    mkdirSync(dirname(output), { recursive: true });
    cpSync(join(directory, name), output, { force: !preserveRetained });
  }
}

export function verifyDiagnosticCheck(report: unknown, name: string): void {
  const evidence = record(report, "Invalid focused check report");
  if (
    evidence.success !== true ||
    !records(evidence.runs, "Missing focused check runs").some(
      (run) =>
        !run.reused &&
        records(run.checks, "Missing focused check results").some(
          (check) => check.name === name && check.status === "passed" && typeof check.started === "string",
        ),
    )
  )
    throw new Error(`Focused CI has no passing execution for '${name}'`);
}

/** A configured target becomes qualification evidence only when this run actually finishes it. */
export function writeCheckQualification(
  directory: string,
  revision: string,
  operation: string,
  targets: readonly CITarget[],
  run: RunReport,
): void {
  const valid = run.errors.length === 0;
  const results = new Map(run.targets.map((target) => [target.id, target]));
  writeAtomic(
    join(directory, "check-qualification.json"),
    JSON.stringify(
      {
        version: 1,
        revision,
        operation,
        run: process.env.GITHUB_RUN_ID,
        attempt: process.env.GITHUB_RUN_ATTEMPT,
        targets: targets.map(({ id, path, os, architecture, environment, kind }) => {
          const result = results.get(id);
          // An emitted success followed by a worker or cleanup failure cannot qualify the candidate.
          const status = result?.finished ? (result.success && valid ? "passed" : "failed") : "not-run";
          return { id, path, os, architecture, environment, kind, status };
        }),
        ...(run.consumer ? { consumer: run.consumer } : {}),
        errors: run.errors,
      },
      null,
      2,
    ) + "\n",
  );
}
