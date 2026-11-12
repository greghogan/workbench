import { createHash } from "node:crypto";
import { isMainScript } from "./script-entry.mjs";
import { emitCheckDetail } from "../app/src/core/execution/checks/check-detail-data.mjs";
import { clipped } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { required, record, records } from "../app/src/core/runtime/values.mjs";
import {
  type Summary,
  type FileSummary,
  coverageMetrics,
  reportSummaryChange,
  readCoverageSummary as parseSummary,
} from "../app/src/core/execution/checks/coverage-summary.mjs";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.js";
import { writeNew } from "../app/src/core/runtime/file-publication.mjs";
import { ownedPath } from "../app/src/core/runtime/paths.js";

export function retainCoverageReports(root: string, directory: string, step: string, freshSince: number): void {
  if (!/^[1-9]\d*$/.test(step)) throw new Error("Invalid coverage report step");
  for (const name of ["report.json", "profile.out", "jacoco.xml", "lcov.info"]) {
    const path = ownedPath(root, `coverage/${name}`);
    if (!existsSync(path) || statSync(path).mtimeMs < freshSince) continue;
    const bytes = readBoundedFile(path, 64 * 1024 ** 2, "coverage report");
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeNew(ownedPath(directory, `coverage-${step}.${name}`), bytes, 0o600);
    if (name === "jacoco.xml") {
      const tests = ownedPath(root, "coverage/java-coverage/.workbench-run.json");
      if (!existsSync(tests) || statSync(tests).mtimeMs < freshSince) continue;
      const contents = readBoundedFile(tests, 64 * 1024 ** 2, "Java coverage test evidence");
      if (
        record(JSON.parse(contents.toString("utf8")), "Java test evidence").jacocoSha256 !==
        createHash("sha256").update(bytes).digest("hex")
      )
        throw new Error("JaCoCo report and test evidence belong to different runs");
      writeNew(ownedPath(directory, `coverage-${step}.tests.json`), contents, 0o600);
    }
  }
}

export function readCoverageSummary(root: string, repository = root, freshSince?: number): Summary | undefined {
  // Reports can retain deleted source entries; resolve their existing ancestors as well as live files.
  const canonical = (path: string): string => {
    try {
      return realpathSync.native(path);
    } catch (error) {
      const parent = dirname(path);
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === path) throw error;
      return join(canonical(parent), basename(path));
    }
  };
  root = canonical(resolve(root));
  repository = canonical(resolve(repository));
  const available = (path: string) =>
    existsSync(path) && (freshSince === undefined || statSync(path).mtimeMs >= freshSince);
  const source = (path: string) => {
    if (path.startsWith("/work/")) path = join(repository, path.slice(6));
    const normalized = relative(root, canonical(resolve(root, path)));
    if (normalized === ".." || normalized.startsWith(`..${sep}`))
      throw new Error(`coverage source outside root: ${path}`);
    return normalized.split(sep).join("/");
  };
  const metric = (covered: number, total: number) => ({
    total,
    covered,
    skipped: 0,
    pct: total ? Math.floor((covered / total) * 10000) / 100 : 100,
  });
  const summary: Summary = {};
  const raw = join(root, "coverage/report.json");
  const profile = join(root, "coverage/profile.out");
  const vitest = join(root, "coverage/coverage-summary.json");
  if (available(raw)) {
    const data = record(JSON.parse(readFileSync(raw, "utf8")), "Invalid coverage report");
    const llvm = data.data === undefined ? undefined : records(data.data, "Invalid LLVM reports")[0];
    const count = (value: unknown): number => {
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid coverage count");
      return value;
    };
    if (llvm?.totals) {
      const values = (raw: unknown): FileSummary => {
        const value = record(raw, "Invalid LLVM counts");
        return Object.fromEntries(
          coverageMetrics
            .filter((name) => value[name])
            .map((name) => [
              name,
              metric(
                count(record(value[name], "Coverage metric").covered),
                count(record(value[name], "Coverage metric").count),
              ),
            ]),
        );
      };
      summary.total = values(llvm.totals);
      for (const file of records(llvm.files, "Invalid LLVM files")) {
        if (typeof file.filename !== "string") throw new Error("Invalid coverage path");
        summary[source(file.filename)] = values(file.summary);
      }
    } else if (data.totals && data.files) {
      const values = (raw: unknown): FileSummary => {
        const value = record(raw, "Invalid Python counts");
        return {
          lines: metric(count(value.covered_lines), count(value.num_statements)),
          branches: metric(count(value.covered_branches), count(value.num_branches)),
        };
      };
      summary.total = values(data.totals);
      for (const [path, file] of Object.entries(record(data.files, "Invalid Python files")))
        summary[source(path)] = values(record(file, "Invalid Python file").summary);
    } else throw new Error("unsupported coverage/report.json format");
  } else if (available(profile)) {
    const module = /^module\s+(\S+)/m.exec(readFileSync(join(root, "go.mod"), "utf8"))?.[1];
    if (!module) throw new Error("coverage needs the Go module path");
    const blocks = new Map<string, { path: string; total: number; covered: boolean | undefined }>();
    for (const line of readFileSync(profile, "utf8").trim().split("\n").slice(1)) {
      const match = /^(.*):(\d+\.\d+,\d+\.\d+) (\d+) (\d+)$/.exec(line);
      if (!match?.[1]?.startsWith(module + "/")) throw new Error(`invalid Go coverage block: ${line}`);
      const key = `${match[1]}:${String(match[2])}`;
      blocks.set(key, {
        path: source(match[1].slice(module.length + 1)),
        total: Number(match[3]),
        covered: Number(match[4]) > 0 || blocks.get(key)?.covered,
      });
    }
    for (const block of blocks.values()) {
      const value = summary[block.path]?.statements ?? metric(0, 0);
      summary[block.path] = {
        statements: metric(value.covered + (block.covered ? block.total : 0), value.total + block.total),
      };
    }
    const values = Object.values(summary).map((file) => required(file.statements, "Missing Go statement coverage"));
    summary.total = {
      statements: metric(
        values.reduce((total, value) => total + value.covered, 0),
        values.reduce((total, value) => total + value.total, 0),
      ),
    };
  } else if (available(vitest)) {
    const data = parseSummary(JSON.parse(readFileSync(vitest, "utf8")));
    for (const [path, value] of Object.entries(data))
      summary[path === "total" ? path : source(path)] = Object.fromEntries(
        coverageMetrics.filter((name) => value[name]).map((name) => [name, value[name]]),
      );
  } else return undefined;
  if (!summary.total || !Object.values(summary.total).some((value) => value.total > 0))
    throw new Error("coverage summary has no measured code");
  return {
    total: summary.total,
    ...Object.fromEntries(
      Object.entries(summary)
        .filter(([path]) => path !== "total")
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
    ),
  };
}

if (isMainScript(import.meta.url)) {
  const root = process.cwd();
  const repository = process.env.WORKBENCH_PROJECT_ROOT ?? root;
  const failed = Number(process.argv[2] ?? 0) !== 0;
  const since = process.argv[3] ? Number(process.argv[3]) : undefined;
  try {
    const retention = process.argv.indexOf("--retain");
    if (retention >= 0 && process.env.WORKBENCH_BUILD_DIR && since !== undefined) {
      const run = process.argv[retention + 1] ?? "",
        step = process.argv[retention + 2] ?? "";
      if (!/^[a-f0-9-]{36}$/.test(run)) throw new Error("Invalid coverage report run");
      retainCoverageReports(root, ownedPath(process.env.WORKBENCH_BUILD_DIR, `check-logs/${run}`), step, since);
    }
    const summary = readCoverageSummary(root, repository, since);
    if (summary) {
      mkdirSync(join(root, "coverage"), { recursive: true });
      reportSummaryChange(summary, root, join(root, "coverage/coverage-summary.json"), {
        repository,
        ...(process.argv.includes("--no-job-summary") ? { jobSummary: "" } : {}),
        writeSummary: !failed,
        notice: failed ? "Coverage checks failed; these results may be partial." : undefined,
      });
    } else {
      emitCheckDetail({
        version: 1,
        kind: "coverage-unavailable",
        root,
        reason: "the configured command produced no fresh supported coverage report.",
      });
      console.log("Coverage change unavailable: the configured command produced no fresh supported coverage report.");
    }
  } catch (error) {
    emitCheckDetail({
      version: 1,
      kind: "coverage-unavailable",
      root,
      reason: `coverage summary failed: ${clipped(error instanceof Error ? error.message : "invalid coverage report", 2048).text}`,
    });
    throw error;
  }
}
