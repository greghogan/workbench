import { pathToFileURL } from "node:url";
import { clipped } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { mkdirSync, mkdtempSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { availableParallelism, platform, release, arch } from "node:os";
import { performance } from "node:perf_hooks";
import { workingReviewTree } from "../app/src/core/git/git-snapshot.ts";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { withEngineeringRun, withEngineeringReport } from "../app/src/core/artifacts/engineering-run.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import {
  profileCases,
  isProfileCase,
  decodeMeasurement,
  type ProfileResult,
  type ProfileSample,
} from "./profile-model.mjs";

/** Compare the captured Git trees rather than rereading files that may have changed during profiling. */
async function sourceComparison(base: string, tree: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["--no-replace-objects", ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  const before = git("rev-parse", "--verify", "--end-of-options", base + "^{tree}").trim();
  const ts = await import("typescript");
  const totals = { application: { added: 0, removed: 0 }, tests: { added: 0, removed: 0 } };
  interface Routine {
    path: string;
    name: string;
    lines: number;
  }
  const current: Routine[] = [];
  const implementations = new Map<string, { before: Routine[]; after: Routine[] }>();
  function scan(revision: string, path: string, when: "before" | "after") {
    const contents = git("cat-file", "blob", revision);
    const source = ts.createSourceFile(path, contents, ts.ScriptTarget.Latest, false);
    function visit(node: import("typescript").Node) {
      if (
        (ts.isFunctionDeclaration(node) ||
          ts.isMethodDeclaration(node) ||
          ts.isArrowFunction(node) ||
          ts.isFunctionExpression(node)) &&
        node.body
      ) {
        const start = source.getLineAndCharacterOfPosition(node.getStart(source)).line;
        const end = source.getLineAndCharacterOfPosition(node.getEnd()).line;
        const routine = {
          path,
          name: node.name?.getText(source) ?? "line " + String(start + 1),
          lines: end - start + 1,
        };
        if (when === "after") current.push(routine);
        if (routine.lines >= 8) {
          const body = node.body.getText(source);
          const matches = implementations.get(body) ?? { before: [], after: [] };
          matches[when].push(routine);
          implementations.set(body, matches);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const fields = git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--raw",
    "--no-abbrev",
    "--numstat",
    "-z",
    before,
    tree,
    "--",
    "app/src",
    "app/test",
    "scripts",
  ).split("\0");
  const changed = new Map<string, { prior: string; current: string }>();
  for (let i = 0; i < fields.length; i++) {
    const row = fields[i];
    if (!row) continue;
    if (row.startsWith(":")) {
      const [, , prior, current] = row.split(" ");
      const path = fields[++i];
      if (path && prior && current) changed.set(path, { prior, current });
      continue;
    }
    const [added, removed, ...parts] = row.split("\t");
    const path = parts.join("\t");
    if (!/\.(?:tsx?|mts|cts)$/.test(path) || added === "-" || removed === "-") continue;
    const tests = path.startsWith("app/test/");
    const total = tests ? totals.tests : totals.application;
    total.added += Number(added);
    total.removed += Number(removed);
    if (tests) continue;
    const file = changed.get(path);
    if (!file) throw new Error("Missing source identity for " + path);
    if (!/^0+$/.test(file.prior)) scan(file.prior, path, "before");
    if (!/^0+$/.test(file.current)) scan(file.current, path, "after");
  }
  return {
    before,
    tree,
    totals,
    longestChangedRoutines: current.sort((a, b) => b.lines - a.lines).slice(0, 10),
    fewerCopiesInChangedFiles: [...implementations.values()].filter(
      ({ before, after }) => before.length > 1 && before.length > after.length,
    ),
  };
}

const { values } = parseArgs({
  options: {
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    output: { type: "string" },
    compare: { type: "string" },
  },
});
const selected = [...new Set(values.case ?? profileCases)],
  samples = Number(values.samples);
if (!Number.isSafeInteger(samples) || samples < 1 || samples > 20 || !selected.length || !selected.every(isProfileCase))
  throw new Error("Select named profiling cases and 1–20 unprofiled samples");
const parent =
  values.output ?? (process.env.WORKBENCH_BUILD_DIR ? join(process.env.WORKBENCH_BUILD_DIR, "profiles") : undefined);
if (!parent) throw new Error("Use a configured Workbench shell/check or select --output for profiling captures");
mkdirSync(parent, { recursive: true });
const directory = mkdtempSync(join(resolve(parent), "capture-")),
  results: ProfileResult[] = [];
const sourceTree = workingReviewTree(process.cwd());
const report = {
  status: "running" as "running" | "passed" | "failed",
  error: "",
  schema_version: 1,
  sourceTree,
  ...(values.compare ? { structure: await sourceComparison(values.compare, sourceTree) } : {}),
  node: process.version,
  platform: platform(),
  architecture: arch(),
  osRelease: release(),
  cpus: availableParallelism(),
  results,
  limits:
    "Samples use fresh processes and existing filesystem caches. Resource counters exclude subprocesses; block counters do not count all network-filesystem requests. Profiled timings are separate from unprofiled samples. No speedup is claimed.",
};
const save = () => {
  writeAtomic(join(directory, "report.json"), JSON.stringify(report, null, 2) + "\n");
};
console.log(`Profiling evidence: ${join(directory, "report.json")}`);
await withEngineeringReport(report, save, async () => {
  await withEngineeringRun(resolve(parent), "profile", async (job) => {
    for (const kind of selected) {
      const result: ProfileResult = { kind, samples: [] };
      results.push(result);
      for (let index = 0; index <= samples; index++) {
        const profiled = index === samples,
          destination = join(directory, kind, String(index));
        mkdirSync(destination, { recursive: true });
        const measurementFile = join(destination, "measurement.json"),
          start = performance.now();
        const sample: ProfileSample = { profiled, wallMs: 0, status: "failed", captures: [] };
        result.samples.push(sample);
        try {
          const entry = kind === "startup" ? ["bin/workbench.mjs", "--help"] : ["scripts/profile-case.mjs", kind];
          const outcome = await job.command(
            process.execPath,
            [
              "--import",
              pathToFileURL(resolve("scripts/profile-measurement.mjs")).href,
              ...(profiled
                ? ["--cpu-prof", `--cpu-prof-dir=${destination}`, "--heap-prof", `--heap-prof-dir=${destination}`]
                : []),
              ...entry,
            ],
            {
              capture: true,
              limit: 4 * 1024 * 1024,
              env: {
                ...process.env,
                WORKBENCH_EPHEMERAL_CHECKOUT: "1",
                WORKBENCH_PROFILE_MEASUREMENT: measurementFile,
                WORKBENCH_PROFILE_PID: undefined,
              },
            },
          );
          sample.process = { status: outcome.status, signal: outcome.signal };
          const failure = processFailure(`Workbench profiling: ${kind}`, outcome, outcome);
          if (failure) throw failure;
          sample.measurement = decodeMeasurement(
            JSON.parse(readBoundedFile(measurementFile, 65536, "profiling measurement").toString("utf8")),
          );
          if (
            profiled &&
            (!readdirSync(destination).some((path) => path.endsWith(".cpuprofile")) ||
              !readdirSync(destination).some((path) => path.endsWith(".heapprofile")))
          )
            throw new Error("Node produced no complete CPU/heap profiling evidence");
          sample.status = "passed";
        } catch (failure) {
          sample.error = clipped(String(failure)).text;
          throw failure;
        } finally {
          sample.wallMs = performance.now() - start;
          sample.captures = readdirSync(destination).map((name) => ({
            path: relative(directory, join(destination, name)),
            bytes: statSync(join(destination, name)).size,
          }));
          save();
        }
      }
    }
    if (workingReviewTree(process.cwd()) !== report.sourceTree)
      throw new Error("Profiling source changed during capture; results identify the starting snapshot only");
  });
});
