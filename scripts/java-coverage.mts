import { mkdirSync } from "node:fs";
import { join, posix } from "node:path";
import { SaxesParser } from "saxes";
import type { FileSummary, Summary, MetricName } from "../app/src/core/execution/checks/coverage-summary.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { regularTree } from "../app/src/core/runtime/tree-inventory.js";

const names: ReadonlyMap<string, MetricName> = new Map([
  ["LINE", "lines"],
  ["BRANCH", "branches"],
  ["METHOD", "functions"],
]);

function coverageSourceIndex(paths: Iterable<string>) {
  const byName = new Map<string, string[]>();
  for (const path of paths) {
    const name = posix.basename(path);
    const existing = byName.get(name);
    if (existing) existing.push(path);
    else byName.set(name, [path]);
  }
  return (parent: string, name: string) => {
    const logicalPath = parent ? parent + "/" + name : name;
    const candidates = byName.get(name) ?? [];
    const matching = parent ? candidates.filter((path) => path.endsWith("/" + logicalPath)) : [];
    const matches = matching.length ? matching : candidates;
    if (matches.length !== 1)
      throw new Error(
        "JaCoCo source " + logicalPath + (matches.length ? " matches multiple staged sources" : " was not staged"),
      );
    return required(matches[0], "Missing staged source path");
  };
}

/** JaCoCo provides a package and basename. Resolve them against the source files Maven actually received. */
export function javaCoverageSummary(xml: string, paths: Iterable<string>): Summary {
  const resolveSource = coverageSourceIndex(paths);
  const summary: Summary = {};
  const stack: string[] = [];
  let packageName: string | undefined;
  let file: { path: string; counters: FileSummary } | undefined;
  const xmlParser = new SaxesParser({ xmlns: false });
  xmlParser.on("doctype", (type) => {
    // Saxes never opens external identifiers. Accept only JaCoCo's generator declaration.
    if (!/^\s*report\s+PUBLIC\s+["']-\/\/JACOCO\/\/DTD Report 1\.1\/\/EN["']\s+["']report\.dtd["']\s*$/.test(type))
      throw new Error("Unexpected JaCoCo document type");
  });
  xmlParser.on("opentag", ({ name, attributes }) => {
    const parent = stack.at(-1);
    if (parent === undefined && name !== "report") throw new Error("Invalid JaCoCo report root");
    if (name === "package" && (parent === "report" || parent === "group")) {
      const value = attributes.name;
      if (packageName !== undefined || value === undefined || (value !== "" && value.split("/").some(unsafeSegment)))
        throw new Error("Invalid JaCoCo package path");
      packageName = value;
    } else if (name === "sourcefile" && parent === "package" && packageName !== undefined) {
      const value = attributes.name;
      if (!value || unsafeSegment(value) || !/\.(?:java|kt)$/.test(value))
        throw new Error("Invalid JaCoCo source path");
      const path = resolveSource(packageName, value);
      if (Object.hasOwn(summary, path)) throw new Error("Duplicate JaCoCo source " + path);
      file = { path, counters: {} };
    } else if (name === "counter" && parent === "sourcefile" && file) {
      const metric = names.get(attributes.type ?? "");
      if (metric) {
        const covered = counter(attributes.covered);
        const total = covered + counter(attributes.missed);
        if (file.counters[metric] || !Number.isSafeInteger(total)) throw new Error("Invalid JaCoCo counters");
        file.counters[metric] = { covered, total };
      }
    }
    stack.push(name);
  });
  xmlParser.on("closetag", ({ name }) => {
    stack.pop();
    if (name === "sourcefile" && stack.at(-1) === "package" && file) {
      if (!file.counters.lines) throw new Error("JaCoCo report has no line counters for " + file.path);
      summary[file.path] = file.counters;
      file = undefined;
    } else if (name === "package" && (stack.at(-1) === "report" || stack.at(-1) === "group")) {
      packageName = undefined;
    }
  });
  xmlParser.write(xml).close();
  if (!Object.keys(summary).length) throw new Error("JaCoCo report has no source files");
  return Object.fromEntries(Object.entries(summary).sort(([a], [b]) => a.localeCompare(b)));
}

function unsafeSegment(value: string): boolean {
  return !value || value === "." || value === ".." || /[/\\:\s]/.test(value);
}
function counter(value: string | undefined) {
  if (!value || !/^\d+$/.test(value)) throw new Error("Invalid JaCoCo count");
  return Number(value);
}

export async function writeJavaCoverage(xml: string, root: string, staged: string) {
  const paths: string[] = [];
  for await (const entry of regularTree(join(staged, "src"))) {
    if (entry.file && /\.(?:java|kt)$/.test(entry.name)) paths.push("src/" + entry.name);
  }
  const summary = javaCoverageSummary(xml, paths);
  const output = join(root, process.env.WORKBENCH_COVERAGE_DIR ?? "coverage");
  mkdirSync(output, { recursive: true });
  writeAtomic(join(output, "coverage-summary.json"), JSON.stringify(summary, null, 2) + "\n");
}
