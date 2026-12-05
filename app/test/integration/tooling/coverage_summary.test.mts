import { gitNullConfiguration } from "../../../src/core/runtime/windows-host.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import coverage from "istanbul-lib-coverage";
import { test, vi } from "vitest";
import {
  coverageChange,
  coverageRepository,
  normalizedSummary,
  readCoverageSummary,
  reportCoverageChange,
} from "../../../src/core/execution/checks/coverage-summary.mjs";

const fileCoverage = (path: string, count: number) => ({
  path,
  statementMap: { 0: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } } },
  fnMap: {
    0: {
      name: "value",
      decl: { start: { line: 1, column: 0 }, end: { line: 1, column: 5 } },
      loc: { start: { line: 1, column: 0 }, end: { line: 1, column: 10 } },
      line: 1,
    },
  },
  branchMap: {},
  s: { 0: count },
  f: { 0: count },
  b: {},
});

test("coverage changes use relative paths and report regressions, additions, removals, and an absent baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-summary-"));
  try {
    const map = (entries: [string, number][]) =>
      coverage.createCoverageMap(
        Object.fromEntries(
          entries.map(([file, count]) => {
            const path = join(root, "src", required(file, "Fixture value file"));
            return [path, fileCoverage(path, required(count, "Fixture value count"))];
          }),
        ),
      );
    const before = normalizedSummary(
      map([
        ["z.ts", 1],
        ["removed.ts", 1],
      ]),
      root,
    );
    const after = normalizedSummary(
      map([
        ["z.ts", 0],
        ["added.ts", 1],
      ]),
      root,
    );
    assert.deepEqual(Object.keys(after), ["src/added.ts", "src/z.ts"]);
    assert.deepEqual(after["src/added.ts"]?.lines, { total: 1, covered: 1 });
    assert.equal(JSON.stringify(after).includes(root), false);
    const delta = coverageChange(after, before, "HEAD");
    assert.match(delta, /1 common, 1 added, 1 removed/);
    assert.match(delta, /Common files.*lines.*-100.00 pp/);
    assert.match(delta, /Added files.*lines.*100%/);
    assert.match(delta, /Removed files.*lines.*100%/);
    assert.match(delta, /src\/z.ts \| lines \| 100% \(1\/1\) \| 0% \(0\/1\) \| -100.00 pp/);
    assert.match(delta, /src\/added.ts.*added/);
    assert.match(delta, /src\/removed.ts.*removed/);
    assert.match(coverageChange(after, undefined, "HEAD"), /No committed coverage summary.*HEAD/);
    assert.match(coverageChange(after, after, "HEAD"), /total \| lines.*0.00 pp/);
    assert.equal(coverageChange(after, after, "HEAD").includes("src/z.ts"), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coverage presents the selected committed baseline in console output and the CI job summary", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-summary-git-"));
  const consoleOutput = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: gitNullConfiguration,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Coverage fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Coverage fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  try {
    mkdirSync(join(root, "coverage"));
    const source = join(root, "src/value.ts");
    const map = (count: number) => coverage.createCoverageMap({ [source]: fileCoverage(source, count) });
    const summaryPath = join(root, "coverage/coverage-summary.json");
    const jobSummary = join(root, "job-summary.md");
    git("init", "-q");
    const legacy = {
      total: { lines: { covered: 1, total: 1, skipped: 0, pct: 100 } },
      "src/value.ts": {
        lines: { covered: 1, total: 1, skipped: 0, pct: 100 },
        statements: { covered: 1, total: 1, skipped: 0, pct: 100 },
        functions: { covered: 1, total: 1, skipped: 0, pct: 100 },
        branches: { covered: 0, total: 0, skipped: 0, pct: 100 },
      },
    };
    assert.deepEqual(readCoverageSummary(legacy), normalizedSummary(map(1), root));
    writeFileSync(summaryPath, JSON.stringify(legacy));
    git("add", "coverage/coverage-summary.json");
    git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "Coverage baseline");
    const revision = git("rev-parse", "HEAD");
    // An uncommitted or previously generated summary must not replace the committed comparison baseline.
    writeFileSync(summaryPath, JSON.stringify(normalizedSummary(map(0), root)));
    reportCoverageChange(map(0), root, summaryPath, { revision, jobSummary });
    assert.match(
      String(required(consoleOutput.mock.calls.at(-1), "Expected fixture value: consoleOutput.mock.calls.at(-1)")[0]),
      /-100.00 pp/,
    );
    assert.match(readFileSync(jobSummary, "utf8"), new RegExp(revision));
    assert.match(readFileSync(jobSummary, "utf8"), /-100.00 pp/);
    assert.equal(
      required(
        (JSON.parse(readFileSync(summaryPath, "utf8")) as Record<string, { lines: { covered: number } }>)[
          "src/value.ts"
        ],
        "Covered source summary",
      ).lines.covered,
      0,
    );
    assert.throws(
      () => reportCoverageChange(map(0), root, summaryPath, { revision: "--help" }),
      /invalid coverage baseline/,
    );
    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, ".git"), "gitdir: unavailable\n");
    assert.throws(
      () => reportCoverageChange(coverage.createCoverageMap({}), broken, join(broken, "coverage.json")),
      /Cannot read committed coverage summary/,
    );
    const snapshot = join(root, "snapshot");
    mkdirSync(join(snapshot, "coverage"), { recursive: true });
    vi.stubEnv("WORKBENCH_EPHEMERAL_CHECKOUT", "1");
    vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", root);
    vi.stubEnv("WORKBENCH_PROJECT_ROOT", snapshot);
    const stagedMap = coverage.createCoverageMap({
      [join(snapshot, "src/value.ts")]: fileCoverage(join(snapshot, "src/value.ts"), 0),
    });
    reportCoverageChange(stagedMap, snapshot, join(snapshot, "coverage/coverage-summary.json"), { jobSummary: "" });
    assert.match(
      String(required(consoleOutput.mock.calls.at(-1), "Expected fixture value: consoleOutput.mock.calls.at(-1)")[0]),
      /-100.00 pp/,
    );
    assert.doesNotMatch(
      String(required(consoleOutput.mock.calls.at(-1), "Expected fixture value: consoleOutput.mock.calls.at(-1)")[0]),
      /No committed coverage/,
    );
    assert.equal(coverageRepository(snapshot), root);
    assert.equal(coverageRepository(join(root, "unrelated-fixture")), join(root, "unrelated-fixture"));
  } finally {
    vi.unstubAllEnvs();
    consoleOutput.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test("the application coverage headline excludes tooling even without a committed baseline", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-source-coverage-"));
  const consoleOutput = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const jobSummary = join(root, "job-summary.md");
  try {
    vi.stubEnv("WORKBENCH_CHECK_BASELINE", undefined);
    const files = [
      fileCoverage(join(root, "app/src/covered.ts"), 1),
      fileCoverage(join(root, "app/src/uncovered.ts"), 0),
      fileCoverage(join(root, "scripts/covered.mts"), 1),
    ];
    const map = coverage.createCoverageMap(Object.fromEntries(files.map((entry) => [entry.path, entry])));
    reportCoverageChange(map, root, join(root, "coverage.json"), {
      group: (path) => (path.startsWith("app/src/") ? "Application source" : "Tooling"),
      headlineGroup: "Application source",
      jobSummary,
    });
    const headline = /Application source line coverage 50% \(1\/2\)/;
    assert.match(readFileSync(jobSummary, "utf8"), headline);
    assert.match(String(consoleOutput.mock.calls[0]?.[0]), headline);
    assert.match(readFileSync(jobSummary, "utf8"), /total \| lines \| — \| 66\.66% \(2\/3\)/);
  } finally {
    vi.unstubAllEnvs();
    consoleOutput.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
