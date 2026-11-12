import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { publishDirectory } from "../app/src/core/runtime/directory-publication.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.js";
import { emitCheckDetail } from "../app/src/core/execution/checks/check-detail-data.mjs";
import { SaxesParser } from "saxes";
export interface JavaModuleReports {
  id: string;
  path: string;
  reports: string;
}
export interface JavaTestRun {
  role: string;
  startedAt: string;
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: string;
  tests?: string;
  profiles?: readonly string[];
  jacocoSha256?: string;
  context?: {
    toolchain: { java?: string; tools?: string };
    modules: { path: string; inputsSha256: string }[];
  };
}

/** Retain one complete report set; a failed or missing run never borrows evidence from its predecessor. */
export function retainJavaTestReports(
  reports: string,
  root: string,
  run: JavaTestRun,
  modules: readonly JavaModuleReports[] = [],
): string[] {
  const coverage = join(root, "coverage"),
    destination = join(
      coverage,
      run.role === "diagnostic" ? "java-diagnostic" : run.role === "coverage" ? "java-coverage" : "surefire",
    );
  for (const path of [coverage, destination])
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink())
      throw new Error(`Java test reports must not traverse a symbolic link: ${path}`);
  mkdirSync(coverage, { recursive: true });
  const transaction = mkdtempSync(join(coverage, ".surefire-"));
  const incoming = join(transaction, "incoming"),
    previous = join(transaction, "previous");
  let published = false;
  const failures: string[] = [];
  try {
    mkdirSync(incoming);
    const copyReports = (source: string, destination: string) => {
      if (!lstatSync(source, { throwIfNoEntry: false })) return;
      if (lstatSync(source).isSymbolicLink()) throw new Error("Java test reports must not be symbolic links");
      for (const entry of readdirSync(source, { recursive: true, withFileTypes: true }))
        if (entry.isSymbolicLink()) throw new Error("Java test reports must not contain symbolic links");
      cpSync(source, destination, { recursive: true });
    };
    // A reactor can run tests in a provider even when the selected module never ran.
    const selected = modules.find((module) => module.reports === reports) ?? { id: "java", path: ".", reports };
    const identities = new Set<string>();
    const retainedModules = [selected, ...modules.filter((module) => module !== selected)].map((module) => {
      if (!/^[A-Za-z0-9_+.-]+$/.test(module.id) || [".", ".."].includes(module.id) || identities.has(module.id))
        throw new Error("Invalid or repeated Java report module identity");
      identities.add(module.id);
      const destination = module === selected ? incoming : join(incoming, "modules", module.id);
      copyReports(module.reports, destination);
      return { id: module.id, path: module.path, ...summarizeReports(destination, module.path, failures) };
    });
    const primary = retainedModules[0];
    if (!primary) throw new Error("Missing selected module");
    const failed = run.status !== 0 || !!run.signal || !!run.error;
    const invalid = retainedModules.some((module) => module.problems.length > 0 || module.failures || module.errors);
    const outcome = !retainedModules.some((module) => module.available)
      ? "missing"
      : failed
        ? "failed"
        : !primary.available || invalid || (run.role === "coverage" && !run.jacocoSha256)
          ? "incomplete"
          : "passed";
    const runId = randomUUID();
    writeFileSync(
      join(incoming, ".workbench-run.json"),
      JSON.stringify(
        {
          schema: 1,
          runId,
          ...run,
          modules: retainedModules,
          finishedAt: new Date().toISOString(),
          outcome,
        },
        null,
        2,
      ) + "\n",
    );
    publishDirectory(incoming, destination, previous);
    published = true;
    if (primary.available && !primary.problems.length) {
      const { tests, failures: failedTests, errors, skipped } = primary;
      emitCheckDetail({
        version: 1,
        kind: "tests",
        runId,
        profiles: run.profiles ?? [],
        tests,
        failures: failedTests,
        errors,
        skipped,
        reasons: primary.skipReasons.slice(0, 8),
      });
    }
    if (!failed && outcome !== "passed")
      throw new Error(
        `Java ${run.role} evidence ${outcome}: ${
          !primary.available
            ? "missing selected module Surefire reports"
            : invalid
              ? (failures[0] ?? "invalid or failing test suite")
              : "missing fresh JaCoCo report"
        }`,
      );
    return failures;
  } finally {
    if (published || !existsSync(previous)) rmSync(transaction, { recursive: true, force: true });
  }
}

/** Count all suites. Limit examples in the terminal independently of persisted evidence. */
function summarizeReports(directory: string, module: string, excerpts: string[]) {
  const result = {
    available: false,
    tests: 0,
    failures: 0,
    errors: 0,
    skipped: 0,
    skipReasons: [] as string[],
    problems: [] as string[],
  };
  if (!existsSync(directory)) return result;
  const excerpt = (text: string) => {
    if (excerpts.length < 8) excerpts.push(module + ": " + text);
  };
  for (const file of readdirSync(directory)
    .filter((name) => name.endsWith(".xml"))
    .sort()) {
    result.available = true;
    try {
      const suite = readSuite(join(directory, file), excerpt);
      for (const field of ["tests", "failures", "errors", "skipped"] as const) result[field] += suite[field];
      for (const reason of suite.skipReasons) result.skipReasons.push(reason);
    } catch (error) {
      const reason = file + ": " + (error instanceof Error ? error.message.slice(0, 256) : "invalid XML");
      result.problems.push(reason);
      excerpt(reason);
    }
  }
  return result;
}

function readSuite(path: string, excerpt: (message: string) => void) {
  const parser = new SaxesParser();
  const totals = { tests: 0, failures: 0, errors: 0, skipped: 0, skipReasons: [] as string[] };
  let depth = 0,
    test = "",
    cause = "",
    collecting = false;
  parser.on("doctype", () => {
    throw new Error("test reports cannot contain document types");
  });
  parser.on("opentag", (tag) => {
    depth++;
    if (depth === 1) {
      if (tag.name !== "testsuite") throw new Error("expected a Surefire testsuite");
      for (const field of ["tests", "failures", "errors", "skipped"] as const) {
        const text = tag.attributes[field] ?? (field === "tests" ? "" : "0");
        if (!/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error("invalid " + field + " count");
        totals[field] = Number(text);
      }
      if (totals.failures + totals.skipped + totals.errors > totals.tests) throw new Error("inconsistent test totals");
    }
    if (tag.name === "testcase") test = [tag.attributes.classname, tag.attributes.name].filter(Boolean).join("#");
    if (tag.name === "failure" || tag.name === "error" || tag.name === "skipped") {
      collecting = true;
      cause = (tag.attributes.message ?? tag.attributes.type ?? "").slice(0, 512);
    }
  });
  const append = (text: string) => {
    if (collecting && cause.length < 512) cause += " " + text.slice(0, 512 - cause.length);
  };
  parser.on("text", append);
  parser.on("cdata", append);
  parser.on("closetag", (tag) => {
    depth--;
    if (tag.name === "failure" || tag.name === "error" || tag.name === "skipped") {
      const message = (test + ": " + (cause.trim() || "reason unavailable")).replace(/\s+/g, " ").slice(0, 512);
      if (tag.name === "skipped") totals.skipReasons.push(message);
      else excerpt(message);
      collecting = false;
    }
  });
  parser.write(readBoundedFile(path, 2 * 1024 * 1024, "Java test report").toString("utf8")).close();
  return totals;
}
