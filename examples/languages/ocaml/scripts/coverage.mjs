import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [build, dune = "dune", reporter = "bisect-ppx-report", jobs] = process.argv.slice(2);
if (!build) throw new Error("Pass the selected Dune build directory.");
const temporary = mkdtempSync(join(tmpdir(), "workbench-ocaml-coverage-"));
const minimumLineCoverage = 90;

function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, BISECT_FILE: join(temporary, "bisect") },
    stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status}).`);
  return result.stdout;
}

function shippedSources(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory()) return shippedSources(path);
    return entry.isFile() && /\.(?:ml|mll|mly)$/.test(entry.name) ? [path] : [];
  });
}

try {
  run(dune, [
    "runtest",
    "--root",
    ".",
    "--no-config",
    "--build-dir",
    resolve(build),
    "--profile",
    "coverage",
    "--instrument-with",
    "bisect_ppx",
    "--force",
    ...(jobs ? ["-j", jobs] : []),
  ]);

  const expected = [...shippedSources("bin"), ...shippedSources("lib")].sort();
  const reporterArgs = ["--coverage-path", temporary, ...expected.flatMap((source) => ["--expect", source])];
  const points = run(reporter, ["summary", "--per-file", ...reporterArgs], true);
  process.stdout.write(points);

  const coveralls = join(temporary, "coveralls.json");
  run(reporter, ["coveralls", coveralls, ...reporterArgs]);
  const report = JSON.parse(readFileSync(coveralls, "utf8"));
  if (!Array.isArray(report?.source_files)) throw new Error("Expected a Bisect_ppx file report");
  const metrics = new Map();
  for (const { name, coverage } of report.source_files) {
    const source = name.replaceAll("\\", "/");
    if (!expected.includes(source) || metrics.has(source)) {
      throw new Error(`Unexpected coverage source: ${source}`);
    }
    if (!Array.isArray(coverage) || coverage.length > readFileSync(source, "utf8").split(/\r?\n/).length)
      throw new Error("Invalid Bisect_ppx source extent: " + source);
    const measured = coverage.filter((hits) => hits !== null);
    if (measured.some((hits) => !Number.isSafeInteger(hits) || hits < 0)) {
      throw new Error(`Invalid coverage count: ${source}`);
    }
    metrics.set(source, {
      lines: { total: measured.length, covered: measured.filter((hits) => hits > 0).length },
    });
  }
  for (const source of expected) {
    if (!metrics.has(source)) throw new Error(`Missing coverage source: ${source}`);
  }

  const output = process.env.WORKBENCH_COVERAGE_DIR ?? "coverage";
  mkdirSync(output, { recursive: true });
  const summary = Object.fromEntries(expected.map((source) => [source, metrics.get(source)]));
  writeFileSync(join(output, "coverage-summary.json"), JSON.stringify(summary, null, 2) + "\n");
  let total = 0;
  let covered = 0;
  for (const entry of metrics.values()) {
    total += entry.lines.total;
    covered += entry.lines.covered;
  }
  if (total === 0 || covered * 100 < minimumLineCoverage * total) {
    throw new Error(`OCaml line coverage ${covered}/${total} is below ${minimumLineCoverage}%.`);
  }
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
