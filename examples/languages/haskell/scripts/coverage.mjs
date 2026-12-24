import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

const [, , hpc, cabal, build, scratch, ...command] = process.argv;
const checkout = process.cwd();
if (!hpc || !cabal || !build || !scratch || command[0] !== "test") {
  throw new Error("Run Haskell coverage through the configured Workbench test suite");
}

function files(root, suffix) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(suffix))
    .map((entry) => join(entry.parentPath, entry.name));
}

for (const file of files(build, ".tix")) rmSync(file);
execFileSync(cabal, command, {
  cwd: scratch,
  env: { ...process.env, WORKBENCH_HPC_PREFIX: join(scratch, "cli-") },
  stdio: "inherit",
});

const coverage = new Map();
const hpcDirectories = new Set();
const modules = new Map();
let expressionCount = 0;
// Include every instrumented library and executable source, even when its
// module does not occur in any of the runtime's .tix files.
for (const mix of files(build, ".mix")) {
  const parent = dirname(mix);
  const mixRoot = parent.endsWith("/mix") || parent.endsWith("\\mix") ? parent : dirname(parent);
  if (!mixRoot.replaceAll("\\", "/").endsWith("/vanilla/mix")) continue;
  hpcDirectories.add(mixRoot);
  const contents = readFileSync(mix, "utf8");
  const recorded = /^Mix "([^"]+)"/.exec(contents)?.[1];
  if (!recorded) throw new Error(`Invalid HPC source metadata: ${mix}`);
  // The first field uses Haskell string escaping. Decode doubled Windows separators before resolving it.
  const source = relative(checkout, resolve(checkout, recorded.replaceAll("\\\\", "\\"))).replaceAll("\\", "/");
  if (isAbsolute(source) || source.startsWith("../")) throw new Error(`HPC source escapes the project: ${source}`);
  if (!/^(?:app|src)\//.test(source)) continue;
  const module = relative(mixRoot, mix).replaceAll("\\", "/").slice(0, -".mix".length);
  const lines = coverage.get(source) ?? new Map();
  coverage.set(source, lines);
  if (modules.has(module) && modules.get(module) !== source) throw new Error("Ambiguous HPC module: " + module);
  modules.set(module, source);
  for (const match of contents.matchAll(/\((\d+):\d+-\d+:\d+,ExpBox (?:True|False)\)/g)) {
    if (!lines.has(Number(match[1]))) lines.set(Number(match[1]), false);
    expressionCount += 1;
  }
}

for (const source of ["app", "src"].flatMap((root) => files(join(checkout, root), ".hs"))) {
  const path = relative(checkout, source).replaceAll("\\", "/");
  if (!coverage.has(path)) throw new Error(`Missing HPC instrumentation for shipped module: ${path}`);
}

const cli = files(scratch, ".tix");
const tests = files(build, ".tix");
for (const example of ["words", "empty", "usage", "extra"]) {
  if (!cli.includes(join(scratch, `cli-${example}.tix`))) {
    throw new Error(`Missing CLI coverage for the ${example} invocation`);
  }
}
if (!tests.length) throw new Error("Missing Cabal test coverage");
const directories = [...hpcDirectories].map((path) => `--hpcdir=${path}`);
const expressions = new Map();
for (const tix of [...cli, ...tests]) {
  const entries = execFileSync(hpc, ["show", tix, ...directories], {
    cwd: scratch,
    encoding: "utf8",
    maxBuffer: 16 * 1024 ** 2,
  });
  for (const row of entries.trim().split(/\r?\n/)) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+):\d+-\d+:\d+\s+ExpBox (?:True|False)$/.exec(row);
    if (!match) {
      if (/\bExpBox\b/.test(row)) throw new Error("Unrecognized HPC expression report: " + row);
      continue;
    }
    const [, index, ticks, module, line] = match;
    const source = modules.get(module);
    if (!source) continue;
    const measured = coverage.get(source);
    if (!measured.has(Number(line)))
      throw new Error("HPC expression lacks matching instrumentation: " + source + ":" + line);
    const key = `${module}:${index}`;
    const hit = Number(ticks) > 0;
    expressions.set(key, expressions.get(key) || hit);
    if (hit) measured.set(Number(line), true);
  }
}

const result = Object.fromEntries(
  [...coverage]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([source, lines]) => [
      source,
      { lines: { covered: [...lines.values()].filter(Boolean).length, total: lines.size } },
    ]),
);
for (const path of Object.keys(result)) {
  const length = readFileSync(path, "utf8").split(/\r?\n/).length;
  if ([...coverage.get(path).keys()].some((number) => number <= 0 || number > length))
    throw new Error("Invalid HPC line in " + path);
}
const total = Object.values(result).reduce((sum, { lines }) => sum + lines.total, 0);
if (!total || !expressions.size) throw new Error("HPC produced no shipped expression coverage");
const covered = Object.values(result).reduce((sum, { lines }) => sum + lines.covered, 0);
const expressionHits = [...expressions.values()].filter(Boolean).length;
console.log(`HPC expression boxes: ${expressionHits}/${expressionCount}; source lines: ${covered}/${total}`);
const counters = join(build, "workbench-hpc");
mkdirSync(counters, { recursive: true });
for (const file of cli) copyFileSync(file, join(counters, basename(file)));
const output = process.env.WORKBENCH_COVERAGE_DIR ?? "coverage";
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "coverage-summary.json"), JSON.stringify(result, null, 2) + "\n");
