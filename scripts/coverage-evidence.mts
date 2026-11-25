import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import type { CoverageMap } from "istanbul-lib-coverage";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { isRecord, record, string } from "../app/src/core/runtime/values.mjs";

export interface SourceLines {
  sha256: string;
  executable: number[];
  covered: number[];
}

export interface CoverageEvidence {
  version: 1;
  source?: { checkout: string | null; inventory: string; pending: boolean | null };
  revision: string;
  target: string;
  workflow: string;
  collector: string;
  files: Record<string, SourceLines>;
}

type Identity = Omit<CoverageEvidence, "version" | "files">;
export const coverageHash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export const coverageRoots = [
  "src",
  "app/src",
  "app/test/integration/consumers",
  "app/test/integration/browser",
  "scripts",
  "bin",
];

/** Match authored sources, including JSX, but never TypeScript declaration files. */
export function measurableSource(path: string) {
  return (
    coverageRoots.some((prefix) => path.startsWith(prefix + "/")) &&
    /\.(?:[cm]?[tj]s|[jt]sx)$/.test(path) &&
    !/\.d\.[cm]?ts$/.test(path)
  );
}
export const coverageCaseId = (file: string, test: string) => coverageHash(JSON.stringify([file, test]));
export function inventoryDigest(files: Record<string, SourceLines>) {
  return coverageHash(
    JSON.stringify(
      Object.keys(files)
        .sort()
        .map((name) => [name, files[name]?.sha256]),
    ),
  );
}

export function coverageTarget(): string {
  if (process.env.WORKBENCH_CI_COVERAGE_TARGET) return process.env.WORKBENCH_CI_COVERAGE_TARGET;
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  return [os, process.arch, process.env.CHECK_ENVIRONMENT ?? "native"].join("-");
}

function sourceName(root: string, path: string): string {
  const name = relative(root, path).split(sep).join("/");
  relativePath(name, "Coverage source");
  return name;
}

function relativePath(name: string, context: string): void {
  if (isAbsolute(name) || /[\\:]/.test(name) || name.split("/").some((part) => !part || part === "." || part === ".."))
    throw new Error(`${context}: invalid relative path`);
  for (let index = 0; index < name.length; index++) {
    if (name.charCodeAt(index) < 32) throw new Error(`${context}: invalid relative path`);
  }
}

export function lineEvidence(map: CoverageMap, root: string, identity: Identity): CoverageEvidence {
  const files: Record<string, SourceLines> = Object.create(null) as Record<string, SourceLines>;
  for (const path of map.files().sort()) {
    const name = sourceName(root, path);
    const counts = Object.entries(map.fileCoverageFor(path).getLineCoverage())
      .map(([line, count]) => [Number(line), count] as const)
      .sort(([left], [right]) => left - right);
    if (counts.length)
      files[name] = {
        sha256: coverageHash(readFileSync(path)),
        executable: counts.map(([line]) => line),
        covered: counts.filter(([, count]) => count > 0).map(([line]) => line),
      };
  }
  return { version: 1, ...identity, files };
}

export function publishCoverageGap(path: string, workflow: string, revision: string | undefined, message: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(
    path + ".unavailable.json",
    JSON.stringify({ revision, workflow, target: coverageTarget(), message }) + "\n",
    0o600,
  );
}

export function publishCoverageEvidence(path: string, evidence: CoverageEvidence): void {
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, JSON.stringify(evidence) + "\n", 0o600);
}

function sourceLines(value: unknown): SourceLines {
  const entry = record(value, "Invalid coverage line record");
  const lines = (numbers: unknown): number[] => {
    if (
      !Array.isArray(numbers) ||
      !numbers.every(
        (line: unknown, index) =>
          typeof line === "number" && Number.isSafeInteger(line) && line > (index ? Number(numbers[index - 1]) : 0),
      )
    )
      throw new Error("Coverage line numbers must be ascending positive integers");
    return numbers as number[];
  };
  const sha256 = string(entry.sha256, "Missing coverage source digest");
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Invalid coverage source digest");
  const executable = lines(entry.executable),
    covered = lines(entry.covered);
  const known = new Set(executable);
  if (covered.some((line) => !known.has(line))) throw new Error("Covered lines must be executable");
  return { sha256, executable, covered };
}

export function readCoverageEvidence(value: unknown): CoverageEvidence {
  const evidence = record(value, "Invalid workflow coverage evidence");
  if (evidence.version !== 1 || !isRecord(evidence.files)) throw new Error("Invalid workflow coverage contract");
  const files = Object.fromEntries(
    Object.entries(evidence.files).map(([name, file]) => {
      relativePath(name, "Coverage source");
      return [name, sourceLines(file)];
    }),
  );
  const source =
    evidence.source === undefined ? undefined : record(evidence.source, "Invalid coverage source identity");
  if (
    source &&
    (source.inventory !== inventoryDigest(files) ||
      (source.pending !== null && typeof source.pending !== "boolean") ||
      (source.checkout !== null && typeof source.checkout !== "string"))
  )
    throw new Error("Invalid coverage source inventory");
  return {
    ...(source
      ? {
          source: {
            checkout: source.checkout === null ? null : string(source.checkout, "Missing checkout"),
            inventory: inventoryDigest(files),
            pending: source.pending === null ? null : source.pending === true,
          },
        }
      : {}),
    version: 1,
    revision: string(evidence.revision, "Missing coverage revision"),
    target: string(evidence.target, "Missing coverage target"),
    workflow: string(evidence.workflow, "Missing coverage workflow"),
    collector: string(evidence.collector, "Missing coverage collector"),
    files,
  };
}

function lineUnion() {
  const files = new Map<string, { sha256: string; executable: Set<number>; covered: Set<number> }>();
  return {
    add(name: string, file: SourceLines) {
      const entry = files.get(name) ?? {
        sha256: file.sha256,
        executable: new Set<number>(),
        covered: new Set<number>(),
      };
      if (entry.sha256 !== file.sha256) throw new Error(`Coverage source changed: ${name}`);
      for (const line of file.executable) entry.executable.add(line);
      for (const line of file.covered) entry.covered.add(line);
      files.set(name, entry);
    },
    result(): Record<string, SourceLines> {
      return Object.fromEntries(
        [...files]
          .sort(([left], [right]) => (left < right ? -1 : Number(left > right)))
          .map(([name, entry]) => [
            name,
            {
              sha256: entry.sha256,
              executable: [...entry.executable].sort((a, b) => a - b),
              covered: [...entry.covered].sort((a, b) => a - b),
            },
          ]),
      );
    },
  };
}

export function combineCoverageEvidence(reports: Iterable<CoverageEvidence>, revision: string, root: string) {
  const union = lineUnion();
  const targets = new Map<string, ReturnType<typeof lineUnion>>();
  const gate = lineUnion();
  // One owner per line. Repeating the same workflow on another host cannot take ownership away.
  const owners = new Map<string, Map<number, string | null>>();
  const contributions = new Map<string, number>();
  const measurements: (Identity & { summary: ReturnType<typeof summarizeLineEvidence> })[] = [];
  const sources = new Map<string, { digest: string; lines: number }>();
  const checkout = realpathSync.native(root);
  for (const report of reports) {
    if (report.revision !== revision) throw new Error("Coverage evidence belongs to a different revision");
    const { workflow, collector } = report;
    measurements.push({
      revision,
      workflow,
      collector,
      target: report.target,
      ...(report.source ? { source: report.source } : {}),
      summary: summarizeLineEvidence(report.files),
    });
    contributions.set(workflow, 0);
    const target = targets.get(report.target) ?? lineUnion();
    for (const [name, file] of Object.entries(report.files)) {
      let source = sources.get(name);
      if (!source) {
        relativePath(name, "Coverage source");
        const path = realpathSync.native(join(checkout, name));
        if (sourceName(checkout, path) !== name) throw new Error("Coverage source is redirected: " + name);
        const bytes = readFileSync(path);
        let lines = bytes.length && bytes.at(-1) !== 10 ? 1 : 0;
        for (let offset = bytes.indexOf(10); offset !== -1; offset = bytes.indexOf(10, offset + 1)) lines++;
        source = { digest: coverageHash(bytes), lines };
        sources.set(name, source);
      }
      if (source.digest !== file.sha256) throw new Error("Coverage source changed: " + name);
      if ((file.executable.at(-1) ?? 0) > source.lines)
        throw new Error(
          report.target + " " + workflow + ": coverage exceeds " + name + " (" + String(source.lines) + " lines)",
        );
      target.add(name, file);
      union.add(name, file);
      if (report.workflow === "application-gate") gate.add(name, file);
      const hits = owners.get(name) ?? new Map<number, string | null>();
      for (const line of file.covered) {
        const current = hits.get(line);
        if (current === undefined) hits.set(line, workflow);
        else if (current !== workflow) hits.set(line, null);
      }
      owners.set(name, hits);
    }
    targets.set(report.target, target);
  }
  for (const lines of owners.values())
    for (const owner of lines.values())
      if (owner !== null) contributions.set(owner, (contributions.get(owner) ?? 0) + 1);
  const total = union.result();
  const gateFiles = gate.result();
  return {
    version: 1,
    revision,
    gate: summarizeLineEvidence(gateFiles),
    subsystems: summarizeLineEvidence(total, subsystem),
    gateSubsystems: summarizeLineEvidence(gateFiles, subsystem),
    measurements,
    workflows: [...contributions]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([workflow, exclusiveLines]) => ({ workflow, exclusiveLines })),
    total,
    targets: Object.fromEntries([...targets].map(([name, target]) => [name, target.result()])),
  };
}

export const applicationSource = "Application source";

export function coverageArea(path: string): string {
  if (path.startsWith("app/src/")) return applicationSource;
  if (path.startsWith("app/test/integration/")) return "Integration runners";
  return "Tooling";
}

function subsystem(path: string) {
  if (!path.startsWith("app/src/")) return coverageArea(path);
  const [, , area, component] = path.split("/");
  return area === "cli" ? "cli" : [area, component].join("/");
}
export function summarizeLineEvidence(files: Record<string, SourceLines>, classify = coverageArea) {
  const areas = new Map<string, { covered: number; uncovered: number }>();
  for (const [path, { covered, executable }] of Object.entries(files)) {
    const area = classify(path);
    const counts = areas.get(area) ?? { covered: 0, uncovered: 0 };
    counts.covered += covered.length;
    counts.uncovered += executable.length - covered.length;
    areas.set(area, counts);
  }
  return Object.fromEntries(areas);
}

/** Use new-side hunk coordinates. Only measured lines can contribute to these advisory counts. */
export function changedLineReader(files: Record<string, SourceLines>) {
  const unavailable = new Set<string>(),
    outside = new Set<string>();
  const changes: Record<string, { covered: number[]; uncovered: number[] }> = Object.create(null) as Record<
    string,
    { covered: number[]; uncovered: number[] }
  >;
  let source: string | undefined;
  let header = false;
  let cursor = 0;
  let hits = new Set<number>();
  function accept(line: string) {
    if (line.startsWith("diff --git ")) {
      source = undefined;
      header = true;
    }
    if (header && line.startsWith("+++ ")) {
      const name = line.slice(4).replace(/\t$/, "");
      // Git quotes double quotes and backslashes even with core.quotePath=false.
      let decoded = name;
      if (name.startsWith('"b/')) {
        try {
          decoded = JSON.parse(name) as string;
        } catch {
          // Git's octal quoting is used for paths outside the coverage source contract.
          decoded = "";
        }
      }
      source = decoded.startsWith("b/") ? decoded.slice(2) : undefined;
      cursor = 0;
      hits = new Set(source && Object.hasOwn(files, source) ? files[source]?.covered : []);
      header = false;
    }
    if (!source) return;
    const range = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!range) return;
    const first = Number(range[1]),
      end = first + Number(range[2] ?? 1);
    if (!Object.hasOwn(files, source)) {
      if (end > first) {
        const eligible = measurableSource(source);
        (eligible ? unavailable : outside).add(source);
      }
      return;
    }
    const file = files[source];
    if (!file) return;
    const entry = (changes[source] ??= { covered: [], uncovered: [] });
    // Git emits ordered, non-overlapping new-side ranges. Visit each executable line once.
    while (cursor < file.executable.length) {
      const line = file.executable[cursor];
      if (line === undefined || line >= end) break;
      cursor++;
      if (line < first) continue;
      (hits.has(line) ? entry.covered : entry.uncovered).push(line);
    }
  }
  // Ignore patch bodies, including unbounded single-line files. Git paths and
  // hunk coordinates fit in the retained prefix even when hunk context is long.
  let prefix = "";
  function write(chunk: string) {
    let start = 0;
    while (start < chunk.length) {
      const end = chunk.indexOf("\n", start);
      const stop = end === -1 ? chunk.length : end;
      if (prefix.length < 65536) prefix += chunk.slice(start, Math.min(stop, start + 65536 - prefix.length));
      if (end === -1) return;
      accept(prefix);
      prefix = "";
      start = end + 1;
    }
  }
  return {
    write,
    finish() {
      if (prefix) accept(prefix);
      return { changed: changes, unmeasured: [...unavailable], outside: [...outside] };
    },
  };
}

export function publishCaseOutcomes(
  results: Record<string, unknown>,
  workspace: string,
  output: string,
  revision: string | undefined,
) {
  const suites = results.testResults as {
    name: string;
    assertionResults: { status: string; title: string; fullName?: string; meta?: { prerequisite?: string } }[];
  }[];
  const cases = suites.flatMap((file) =>
    file.assertionResults.map((test) => ({
      file: relative(workspace, file.name).replaceAll("\\", "/"),
      test: test.fullName ?? test.title,
      status: test.status,
      ...(test.meta?.prerequisite ? { prerequisite: test.meta.prerequisite } : {}),
    })),
  );
  const skipped = cases.filter((test) => test.status === "skipped" || test.status === "pending");
  const passed = cases.filter((test) => test.status === "passed").map(({ file, test }) => coverageCaseId(file, test));
  writeAtomic(
    join(output, "skipped-tests.json"),
    JSON.stringify(
      { revision, target: coverageTarget(), tests: skipped, passed, workflow: "application-gate" },
      null,
      2,
    ) + "\n",
  );

  return skipped;
}
