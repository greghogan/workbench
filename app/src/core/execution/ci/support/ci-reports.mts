import { record, records } from "../../../runtime/values.mjs";
import { cpSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

export function ciCoverageEnvironment(root: string, report: string): Record<string, string> {
  return { WORKBENCH_CI_COVERAGE_ROOT: resolve(root), WORKBENCH_CI_COVERAGE_OUTPUT: join(report, "coverage") };
}

/** Nested checks on other roots keep their own outputs. */
export function ciCoverageOutput(root: string): string | undefined {
  const directory = process.env.WORKBENCH_CI_COVERAGE_OUTPUT;
  const selected = process.env.WORKBENCH_CI_COVERAGE_ROOT;
  return directory && isAbsolute(directory) && selected === resolve(root) ? directory : undefined;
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
