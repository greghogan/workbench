import { reportCIFailure } from "./ci-errors.mts";
import { isMainScript } from "./script-entry.mjs";
import { record, string } from "../app/src/core/runtime/values.mjs";
import { errorMessage } from "../app/src/core/execution/ci/support/ci-results.mjs";
import { matrixJobGroups } from "./ci-plan-contract.mts";

interface JobResult {
  result?: string;
}

/** A skipped job is successful only when the planner intentionally produced no work for it. */
export function aggregateCI(needs: Record<string, JobResult>, matrix: unknown) {
  return checkGroups(needs, matrixJobGroups(matrix));
}

function checkGroups(needs: Record<string, JobResult>, expected: Record<string, boolean>) {
  const failures = [];
  for (const name of new Set([
    "plan",
    "validation",
    "candidate",
    "security",
    "engineering",
    ...Object.keys(expected),
    ...Object.keys(needs),
  ])) {
    const result = needs[name]?.result;
    const wanted = !Object.hasOwn(expected, name) || expected[name];
    if (wanted ? result !== "success" : result !== "skipped")
      failures.push(`${name}: ${result ?? "missing"} (expected ${wanted ? "success" : "skipped"})`);
  }
  return failures;
}

export function statusCI(environment = process.env) {
  let failures;
  try {
    const raw = record(JSON.parse(environment.WORKBENCH_CI_NEEDS ?? "null"), "expected job results");
    const needs: Record<string, JobResult> = Object.fromEntries(
      Object.entries(raw).map(([name, value]) => {
        const entry = record(value, "Invalid job result");
        return [name, { result: string(entry.result, "Invalid job status") }];
      }),
    );
    const groups = record(JSON.parse(environment.WORKBENCH_CI_GROUPS ?? "null"), "Missing CI group requirements");
    const required: Record<string, boolean> = {};
    for (const [name, enabled] of Object.entries(groups)) {
      if (typeof enabled !== "boolean") throw new Error("Invalid requirement for " + name);
      required[name] = enabled;
    }
    failures = checkGroups(needs, required);
  } catch (error) {
    failures = [`CI status input: ${errorMessage(error)}`];
  }
  for (const failure of failures) reportCIFailure("Required CI job", new Error(failure));
  if (!failures.length) console.log("Every configured check and validation passed.");
  return failures;
}

if (isMainScript(import.meta.url)) process.exitCode = statusCI().length ? 1 : 0;
