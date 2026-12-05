import type { FileSummary, Summary, MetricName } from "../app/src/core/execution/checks/coverage-summary.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { mkdirSync } from "node:fs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { join } from "node:path";

const names: Record<string, MetricName> = { LINE: "lines", BRANCH: "branches", METHOD: "functions" };
function counters(xml: string) {
  const result: FileSummary = {};
  for (const match of xml.matchAll(/<counter type="([A-Z]+)" missed="(\d+)" covered="(\d+)"\s*\/>/g)) {
    const name = names[required(match[1], "Missing JaCoCo counter name")];
    if (!name) continue;
    const covered = Number(match[3]);
    const total = covered + Number(match[2]);
    if (result[name] || !Number.isSafeInteger(total)) throw new Error("Invalid JaCoCo counters");
    result[name] = { total, covered };
  }
  if (!result.lines) throw new Error("JaCoCo report has no line counters");
  return result;
}

/** Read only JaCoCo's generated report shape; never resolve its external DTD or other entities. */
export function javaCoverageSummary(xml: string): Summary {
  if (!/^<\?xml[^>]*>\s*(?:<!DOCTYPE report[^>]*>\s*)?<report\b/.test(xml)) throw new Error("Invalid JaCoCo report");
  const summary: Summary = {};
  for (const packageMatch of xml.matchAll(/<package name="([\w/$.]*)">([\s\S]*?)<\/package>/g)) {
    for (const file of required(packageMatch[2], "Missing JaCoCo package body").matchAll(
      /<sourcefile name="([\w$.-]+\.java)">([\s\S]*?)<\/sourcefile>/g,
    )) {
      const path = `src/main/java/${packageMatch[1] ? packageMatch[1] + "/" : ""}${String(file[1])}`;
      if (path.split("/").some((part) => part === "." || part === "..") || summary[path])
        throw new Error("Invalid JaCoCo source path");
      summary[path] = counters(required(file[2], "Missing JaCoCo file counters"));
    }
  }
  if (!Object.keys(summary).length) throw new Error("JaCoCo report has no source files");
  return Object.fromEntries(Object.entries(summary).sort(([a], [b]) => a.localeCompare(b)));
}
export function writeJavaCoverage(xml: string, root: string) {
  const summary = javaCoverageSummary(xml);
  const output = join(root, process.env.WORKBENCH_COVERAGE_DIR ?? "coverage");
  mkdirSync(output, { recursive: true });
  writeAtomic(join(output, "coverage-summary.json"), JSON.stringify(summary, null, 2) + "\n");
}
