import { coverageArea, applicationSource } from "./coverage-evidence.mjs";
import { createHash } from "node:crypto";
import { isMainScript } from "./script-entry.mjs";
import { emitCheckDetail } from "../app/src/core/execution/checks/check-detail-data.mjs";
import { clipped } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { record, records } from "../app/src/core/runtime/values.mjs";
import {
  type Summary,
  type FileSummary,
  coverageMetrics,
  coverageTotals,
  reportSummaryChange,
  readCoverageSummary as parseSummary,
} from "../app/src/core/execution/checks/coverage-summary.mjs";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.js";
import { writeAtomic, writeNew } from "../app/src/core/runtime/file-publication.mjs";
import { ownedPath } from "../app/src/core/runtime/paths.js";
import {
  coverageReportLimit,
  coverageSummaryName,
  coverageSummaryPath,
  javaCoverageEvidence,
  normalizedCoverageReports,
  rawCoverageReports,
} from "../app/src/core/execution/checks/coverage-contract.mjs";

const reportNames = [coverageSummaryName, ...rawCoverageReports, javaCoverageEvidence];

function reportStamp(directory: string, name: string): string | null {
  const info = lstatSync(ownedPath(directory, name), { bigint: true, throwIfNoEntry: false });
  if (info && !info.isFile()) throw new Error("Coverage output must be a regular file: " + name);
  return info ? [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":") : null;
}

function fingerprints(directory: string) {
  return Object.fromEntries(reportNames.map((name) => [name, reportStamp(directory, name)]));
}

function stepDirectory(root: string, run: string, step: string) {
  if (!/^[a-f0-9-]{36}$/.test(run) || !/^[1-9]\d*$/.test(step)) throw new Error("Invalid coverage run or step");
  return ownedPath(root, `coverage/.workbench-${run}-${step}`);
}

function stepLogs(run: string) {
  const output = process.env.WORKBENCH_BUILD_DIR;
  if (!output || !isAbsolute(output)) throw new Error("Coverage collection requires an owned check build directory");
  return ownedPath(output, `check-logs/${run}`);
}

export function retainCoverageReports(
  root: string,
  directory: string,
  step: string,
  freshSince: number,
  reportPath = (name: string) => ownedPath(root, "coverage/" + name),
): void {
  if (!/^[1-9]\d*$/.test(step)) throw new Error("Invalid coverage report step");
  for (const name of rawCoverageReports) {
    const path = reportPath(name);
    if (!path || !existsSync(path) || statSync(path).mtimeMs < freshSince) continue;
    const bytes = readBoundedFile(path, coverageReportLimit, "coverage report");
    const tests = name === "jacoco.xml" ? reportPath(javaCoverageEvidence) : undefined;
    let contents: Buffer | undefined;
    if (tests && existsSync(tests) && statSync(tests).mtimeMs >= freshSince) {
      contents = readBoundedFile(tests, coverageReportLimit, "Java coverage test evidence");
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

export function readCoverageSummary(
  root: string,
  repository = root,
  freshSince?: number,
  reportPath: (name: string) => string | undefined = (name) => ownedPath(root, "coverage/" + name),
): Summary | undefined {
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
  const available = (path: string | undefined): path is string =>
    path !== undefined && existsSync(path) && (freshSince === undefined || statSync(path).mtimeMs >= freshSince);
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
  const files: [string, FileSummary][] = [];
  const seen = new Set<string>();
  const add = (path: string, values: FileSummary) => {
    const name = source(path);
    if (seen.has(name)) throw new Error("Duplicate coverage source: " + name);
    seen.add(name);
    files.push([name, values]);
  };
  const read = (path: string) => readBoundedFile(path, coverageReportLimit, "coverage report").toString("utf8");
  const raw = reportPath("report.json");
  const profile = reportPath("profile.out");
  const vitest = reportPath(coverageSummaryName);
  if (available(raw)) {
    const data = record(JSON.parse(read(raw)), "Invalid coverage report");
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
        add(file.filename, values(file.summary));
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
        add(path, values(record(file, "Invalid Python file").summary));
    } else throw new Error("unsupported coverage/report.json format");
  } else if (available(profile)) {
    const module = /^module\s+(\S+)/m.exec(readFileSync(join(root, "go.mod"), "utf8"))?.[1];
    if (!module) throw new Error("coverage needs the Go module path");
    // A file can appear in several packages' profiles. Merge each block once and
    // resolve the source path once per file, even on a network checkout.
    const files = new Map<string, Map<string, { total: number; covered: boolean }>>();
    for (const line of read(profile).trim().split(/\r?\n/).slice(1)) {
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
      add(name.slice(module.length + 1), { statements: metric(covered, total) });
    }
  } else if (available(vitest)) {
    const data = parseSummary(JSON.parse(read(vitest)));
    for (const [path, value] of Object.entries(data)) add(path, value);
  } else return undefined;
  const summary: Summary = Object.fromEntries(files);
  if (!Object.values(coverageTotals(summary)).some((value) => value.total > 0))
    throw new Error("coverage summary has no measured code");
  return Object.fromEntries(
    Object.entries(summary).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
}

if (isMainScript(import.meta.url)) {
  const root = process.cwd();
  const args = process.argv.slice(2);
  if (args[0] === "--begin") {
    const run = args[1] ?? "",
      step = args[2] ?? "";
    const directory = stepDirectory(root, run, step);
    const logs = stepLogs(run);
    const legacy = join(root, "coverage");
    const previous = fingerprints(legacy);
    const existingDirectory = existsSync(legacy);
    mkdirSync(legacy, { recursive: true });
    mkdirSync(directory, { mode: 0o700 });
    mkdirSync(join(directory, "reports"), { mode: 0o700 });
    mkdirSync(logs, { recursive: true, mode: 0o700 });
    if (previous[coverageSummaryName])
      writeNew(
        ownedPath(logs, ".coverage-" + step + ".previous"),
        readBoundedFile(ownedPath(legacy, coverageSummaryName), coverageReportLimit, "previous coverage summary"),
        0o600,
      );
    writeNew(ownedPath(logs, ".coverage-" + step + ".json"), JSON.stringify({ existingDirectory, ...previous }), 0o600);
    process.exit(0);
  }
  const repository = process.env.WORKBENCH_PROJECT_ROOT ?? root;
  const failed = Number(process.argv[2] ?? 0) !== 0;
  const since = process.argv[3] ? Number(process.argv[3]) : undefined;
  let directory: string | undefined;
  let receipt: string | undefined;
  let retainedSummary: string | undefined;
  let priorSummary: string | undefined;
  let restoreSummary: (() => void) | undefined;
  let removeEmptyCoverage = false;
  let failure: unknown;
  try {
    const run = args.indexOf("--step");
    let reportPath: ((name: string) => string | undefined) | undefined;
    let selectedReport: string | undefined;
    if (run >= 0) {
      const id = args[run + 1] ?? "";
      const step = args[run + 2] ?? "";
      directory = stepDirectory(root, id, step);
      const logs = stepLogs(id);
      receipt = ownedPath(logs, `.coverage-${step}.json`);
      const workspace = directory;
      const legacy = join(root, "coverage");
      const previous = record(
        JSON.parse(readBoundedFile(receipt, 4096, "coverage step receipt").toString("utf8")),
        "Invalid coverage step",
      );
      removeEmptyCoverage = previous.existingDirectory === false;
      const observed = fingerprints(legacy);
      const previousStamp = previous[coverageSummaryName];
      const observedStamp = observed[coverageSummaryName];
      priorSummary = ownedPath(logs, ".coverage-" + step + ".previous");
      if (previousStamp !== observedStamp) {
        const backup = priorSummary;
        restoreSummary = () => {
          const unchanged = () => {
            if (reportStamp(legacy, coverageSummaryName) !== observedStamp)
              throw new Error("Coverage summary changed while retaining evidence; preserving the current file");
          };
          const file = ownedPath(legacy, coverageSummaryName);
          unchanged();
          if (previousStamp === null) rmSync(file, { force: true });
          else
            writeAtomic(
              file,
              readBoundedFile(backup, coverageReportLimit, "previous coverage summary"),
              undefined,
              unchanged,
            );
        };
      }
      const required = args[run + 3];
      reportPath = (name) => {
        const file = ownedPath(workspace, "reports/" + name);
        if (existsSync(file)) return file;
        return observed[name] && observed[name] !== previous[name] ? ownedPath(legacy, name) : undefined;
      };
      if (required && required !== "-") {
        if (!normalizedCoverageReports.some((name) => name === required))
          throw new Error("Unsupported required coverage report: " + required);
        if (!reportPath(required) && !failed)
          throw new Error("Coverage check did not produce its required report: " + required);
        if (reportPath(required)) selectedReport = required;
      }
      retainCoverageReports(root, logs, step, 0, (name) => reportPath?.(name) ?? "");
      retainedSummary = ownedPath(logs, `coverage-${step}.${coverageSummaryName}`);
    }
    const summary = readCoverageSummary(
      root,
      repository,
      since,
      selectedReport ? (name) => (name === selectedReport ? reportPath?.(name) : undefined) : reportPath,
    );
    if (summary) {
      if (retainedSummary) writeNew(retainedSummary, JSON.stringify(summary) + "\n", 0o600);
      mkdirSync(join(root, "coverage"), { recursive: true });
      const captured = process.env.WORKBENCH_CHECK_BASELINE;
      reportSummaryChange(summary, root, join(root, coverageSummaryPath), {
        capturedBaseline: captured
          ? readBoundedFile(captured, coverageReportLimit, "captured coverage baseline").toString("utf8")
          : undefined,
        repository,
        ...(process.argv.includes("--application-coverage")
          ? { group: coverageArea, headlineGroup: applicationSource }
          : {}),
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
    failure = error;
  }
  await settleCleanup(
    [
      () => {
        if (failed || failure !== undefined) restoreSummary?.();
        if (receipt) rmSync(receipt, { force: true });
        if (priorSummary) rmSync(priorSummary, { force: true });
      },
      () => {
        if (directory) rmSync(directory, { recursive: true, force: true });
        if (removeEmptyCoverage)
          try {
            rmdirSync(join(root, "coverage"));
          } catch (error) {
            if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          }
      },
    ],
    failure,
  );
}
