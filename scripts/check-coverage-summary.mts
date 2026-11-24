import { createHash } from "node:crypto";
import { isMainScript } from "./script-entry.mjs";
import { emitCheckDetail } from "../app/src/core/execution/checks/check-detail-data.mjs";
import { clipped } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { record, records } from "../app/src/core/runtime/values.mjs";
import {
  type Summary,
  type FileSummary,
  coverageMetrics,
  coverageTotals,
  reportSummaryChange,
  readCoverageSummary as parseSummary,
} from "../app/src/core/execution/checks/coverage-summary.mjs";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.js";
import { writeNew } from "../app/src/core/runtime/file-publication.mjs";
import { ownedPath } from "../app/src/core/runtime/paths.js";

export function retainCoverageReports(root: string, directory: string, step: string, freshSince: number): void {
  if (!/^[1-9]\d*$/.test(step)) throw new Error("Invalid coverage report step");
  for (const name of ["report.json", "profile.out", "jacoco.xml", "lcov.info"]) {
    const path = ownedPath(root, `coverage/${name}`);
    if (!existsSync(path) || statSync(path).mtimeMs < freshSince) continue;
    const bytes = readBoundedFile(path, 64 * 1024 ** 2, "coverage report");
    const tests = name === "jacoco.xml" ? ownedPath(root, "coverage/java-coverage/.workbench-run.json") : undefined;
    let contents: Buffer | undefined;
    if (tests && existsSync(tests) && statSync(tests).mtimeMs >= freshSince) {
      contents = readBoundedFile(tests, 64 * 1024 ** 2, "Java coverage test evidence");
      if (
        record(JSON.parse(contents.toString("utf8")), "Java test evidence").jacocoSha256 !==
        createHash("sha256").update(bytes).digest("hex")
      )
        throw new Error("JaCoCo report and test evidence belong to different runs");
    }
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeNew(ownedPath(directory, `coverage-${step}.${name}`), bytes, 0o600);
    if (contents) writeNew(ownedPath(directory, `coverage-${step}.tests.json`), contents, 0o600);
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
    if (isAbsolute(normalized) || normalized === ".." || normalized.startsWith(`..${sep}`))
      throw new Error(`coverage source outside root: ${path}`);
    return normalized.split(sep).join("/");
  };
  const metric = (covered: unknown, total: unknown) => {
    if (
      typeof covered !== "number" ||
      typeof total !== "number" ||
      !Number.isSafeInteger(covered) ||
      !Number.isSafeInteger(total) ||
      covered < 0 ||
      covered > total
    )
      throw new Error("Invalid coverage count");
    return { total, covered };
  };
  const summary: Summary = {};
  const raw = join(root, "coverage/report.json");
  const profile = join(root, "coverage/profile.out");
  const vitest = join(root, "coverage/coverage-summary.json");
  if (available(raw)) {
    const data = record(JSON.parse(readFileSync(raw, "utf8")), "Invalid coverage report");
    const llvm = data.data === undefined ? undefined : records(data.data, "Invalid LLVM reports")[0];
    if (llvm?.totals) {
      const values = (raw: unknown): FileSummary => {
        const value = record(raw, "Invalid LLVM counts");
        return Object.fromEntries(
          coverageMetrics
            .filter((name) => value[name])
            .map((name) => {
              const counts = record(value[name], "Coverage metric");
              return [name, metric(counts.covered, counts.count)];
            }),
        );
      };
      for (const file of records(llvm.files, "Invalid LLVM files")) {
        if (typeof file.filename !== "string") throw new Error("Invalid coverage path");
        summary[source(file.filename)] = values(file.summary);
      }
    } else if (data.totals && data.files) {
      const values = (raw: unknown): FileSummary => {
        const value = record(raw, "Invalid Python counts");
        return {
          lines: metric(value.covered_lines, value.num_statements),
          ...("covered_branches" in value || "num_branches" in value
            ? { branches: metric(value.covered_branches, value.num_branches) }
            : {}),
        };
      };
      for (const [path, file] of Object.entries(record(data.files, "Invalid Python files")))
        summary[source(path)] = values(record(file, "Invalid Python file").summary);
    } else throw new Error("unsupported coverage/report.json format");
  } else if (available(profile)) {
    const module = /^module\s+(\S+)/m.exec(readFileSync(join(root, "go.mod"), "utf8"))?.[1];
    if (!module) throw new Error("coverage needs the Go module path");
    // A file can appear in several packages' profiles. Merge each block once and
    // resolve the source path once per file, even on a network checkout.
    const files = new Map<string, Map<string, { total: number; covered: boolean }>>();
    for (const line of readFileSync(profile, "utf8").trim().split(/\r?\n/).slice(1)) {
      const match = /^(.*):(\d+\.\d+,\d+\.\d+) (\d+) (\d+)$/.exec(line);
      const name = match?.[1],
        span = match?.[2];
      if (!match || !name?.startsWith(module + "/") || !span) throw new Error(`invalid Go coverage block: ${line}`);
      let blocks = files.get(name);
      if (!blocks) {
        blocks = new Map();
        files.set(name, blocks);
      }
      const previous = blocks.get(span);
      const total = Number(match[3]);
      if (previous && previous.total !== total) throw new Error(`conflicting Go coverage counts for ${name}:${span}`);
      blocks.set(span, { total, covered: Number(match[4]) > 0 || !!previous?.covered });
    }
    for (const [name, blocks] of files) {
      let covered = 0,
        total = 0;
      for (const block of blocks.values()) {
        if (block.covered) covered += block.total;
        total += block.total;
      }
      summary[source(name.slice(module.length + 1))] = { statements: metric(covered, total) };
    }
  } else if (available(vitest)) {
    const data = parseSummary(JSON.parse(readFileSync(vitest, "utf8")));
    for (const [path, value] of Object.entries(data)) summary[source(path)] = value;
  } else return undefined;
  if (!Object.values(coverageTotals(summary)).some((value) => value.total > 0))
    throw new Error("coverage summary has no measured code");
  return Object.fromEntries(
    Object.entries(summary).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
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
