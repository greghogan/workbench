import { writeAtomic } from "../../runtime/file-publication.mjs";
import { emitCheckDetail } from "./check-detail-data.mjs";
import type { CoverageMap, CoverageSummary, Totals as IstanbulTotals } from "istanbul-lib-coverage";
// Empty Istanbul summaries use "Unknown" before any coverage is merged.
export type Totals = Omit<IstanbulTotals, "pct"> & { pct: number | "Unknown" };
export type MetricName = "lines" | "statements" | "functions" | "branches";
export type MetricCounts = Pick<Totals, "covered" | "total"> & { skipped?: number };
export type FileSummary = Partial<Record<MetricName, MetricCounts>>;
export type CoverageDetailMetrics = Partial<Record<MetricName, Totals>>;
export type Summary = Record<string, FileSummary>;
export interface SummaryOptions {
  /** Empty when the captured tree had no baseline. */
  capturedBaseline?: string | undefined;
  revision?: string;
  repository?: string;
  writeSummary?: boolean;
  jobSummary?: string;
  notice?: string | undefined;
  group?: (path: string) => string;
  headlineGroup?: string;
}
import { spawnSync } from "node:child_process";
import { coverageReportLimit } from "./coverage-contract.mjs";
import { appendFileSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../../runtime/values.mjs";

export const coverageMetrics = ["lines", "statements", "functions", "branches"] as const;
export { coverageSummaryPath } from "./coverage-contract.mjs";

export function coveragePercentage({ covered, total }: MetricCounts): Totals["pct"] {
  return total ? Math.floor((covered * 10000) / total) / 100 : "Unknown";
}

export function displayCoveragePercentage(percentage: Totals["pct"]): string {
  return typeof percentage === "number" ? `${String(percentage)}%` : "unavailable";
}

export function coverageDelta(before: Totals["pct"] | undefined, after: Totals["pct"]): string | undefined {
  if (typeof before !== "number" || typeof after !== "number") return undefined;
  const delta = Math.round((after - before) * 100) / 100;
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)} pp`;
}

function coverageCounts({ total, covered, skipped }: MetricCounts): MetricCounts {
  return { total, covered, ...(skipped ? { skipped } : {}) };
}

export function coverageTotals(summary: Summary, paths = Object.keys(summary)): FileSummary {
  const totals: FileSummary = {};
  for (const path of paths) {
    const file = summary[path];
    if (!file) continue;
    for (const name of coverageMetrics) {
      const counts = file[name];
      if (!counts) continue;
      const previous = totals[name];
      totals[name] = coverageCounts({
        covered: (previous?.covered ?? 0) + counts.covered,
        total: (previous?.total ?? 0) + counts.total,
        skipped: (previous?.skipped ?? 0) + (counts.skipped ?? 0),
      });
    }
  }
  return totals;
}

export function readCoverageSummary(value: unknown): Summary {
  if (!isRecord(value)) throw new Error("invalid coverage summary");
  const files: [string, FileSummary][] = [];
  for (const [file, data] of Object.entries(value)) {
    // Existing committed baselines and tool reports may carry their own aggregates and percentages.
    if (file === "total") continue;
    if (!isRecord(data)) throw new Error(`invalid coverage summary for ${file}`);
    const metrics: FileSummary = {};
    for (const name of coverageMetrics) {
      const metric = data[name];
      if (metric === undefined) continue;
      if (
        !isRecord(metric) ||
        typeof metric.total !== "number" ||
        !Number.isSafeInteger(metric.total) ||
        metric.total < 0 ||
        typeof metric.covered !== "number" ||
        !Number.isSafeInteger(metric.covered) ||
        metric.covered < 0 ||
        metric.covered > metric.total ||
        (metric.skipped !== undefined &&
          (typeof metric.skipped !== "number" || !Number.isSafeInteger(metric.skipped) || metric.skipped < 0))
      )
        throw new Error(`invalid ${name} coverage summary for ${file}`);
      metrics[name] = coverageCounts({
        covered: metric.covered,
        total: metric.total,
        ...(typeof metric.skipped === "number" ? { skipped: metric.skipped } : {}),
      });
    }
    files.push([file, metrics]);
  }
  return Object.fromEntries(files);
}

export function normalizedSummary(map: CoverageMap, root: string) {
  const metrics = (summary: CoverageSummary): FileSummary =>
    Object.fromEntries(coverageMetrics.map((name) => [name, coverageCounts(summary[name])]));
  const files = map
    .files()
    .map((file: string): [string, FileSummary] => [
      relative(root, file).split(sep).join("/"),
      metrics(map.fileCoverageFor(file).toSummary()),
    ]);
  files.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  if (files.some(([file]) => isAbsolute(file) || file === ".." || file.startsWith("../")))
    throw new Error("coverage source outside report root");
  return Object.fromEntries(files);
}

function compareCoverage(current: Summary, baseline?: Summary, group?: SummaryOptions["group"]) {
  const total = { label: "total", before: baseline && coverageTotals(baseline), after: coverageTotals(current) };
  const files = baseline
    ? [...new Set([...Object.keys(current), ...Object.keys(baseline)])].sort()
    : Object.keys(current);
  const groups = [total];
  if (group) {
    const byGroup = new Map<string, string[]>();
    for (const path of files) {
      const label = group(path);
      const members = byGroup.get(label);
      if (members) members.push(path);
      else byGroup.set(label, [path]);
    }
    for (const [label, paths] of byGroup)
      groups.push({
        label,
        before: baseline && coverageTotals(baseline, paths),
        after: coverageTotals(current, paths),
      });
  }
  let notice: string | undefined;
  if (baseline) {
    const common: string[] = [],
      added: string[] = [],
      removed: string[] = [];
    for (const path of files) {
      if (!Object.hasOwn(baseline, path)) added.push(path);
      else if (!Object.hasOwn(current, path)) removed.push(path);
      else common.push(path);
    }
    if (added.length || removed.length) {
      const before = coverageTotals(baseline, common),
        after = coverageTotals(current, common);
      const metric = coverageMetrics.find((name) => before[name]?.total && after[name]?.total);
      notice = `Coverage files: ${String(common.length)} common, ${String(added.length)} added, ${String(removed.length)} removed.`;
      if (metric && before[metric] && after[metric])
        notice += ` Common files, ${metric}: ${displayCoveragePercentage(coveragePercentage(before[metric]))} → ${displayCoveragePercentage(coveragePercentage(after[metric]))}.`;
      if (common.length) groups.push({ label: "Common files", before, after });
      if (added.length) groups.push({ label: "Added files", before: undefined, after: coverageTotals(current, added) });
      if (removed.length) groups.push({ label: "Removed files", before: coverageTotals(baseline, removed), after: {} });
    }
  }
  return { files: baseline ? files : [], groups, total, notice };
}

export function coverageChange(
  current: Summary,
  baseline: Summary | undefined,
  revision: string,
  comparison = compareCoverage(current, baseline),
) {
  const rows = [
    "## Coverage change",
    "",
    `Baseline: ${revision}`,
    "",
    "| Source | Metric | Baseline | Current | Change |",
    "| --- | --- | --- | --- | --- |",
  ];
  const display = (metric: MetricCounts | undefined) =>
    metric
      ? `${displayCoveragePercentage(coveragePercentage(metric))} (${String(metric.covered)}/${String(metric.total)})`
      : "—";
  const changes = (before: MetricCounts | undefined, after: MetricCounts | undefined) => {
    if (!before) return "added";
    if (!after) return "removed";
    return coverageDelta(coveragePercentage(before), coveragePercentage(after)) ?? "unavailable";
  };
  const append = (file: string, prior: FileSummary | undefined, next: FileSummary | undefined, aggregate: boolean) => {
    for (const name of coverageMetrics) {
      const before = prior?.[name];
      const after = next?.[name];
      if (!before && !after) continue;
      if (
        !aggregate &&
        before &&
        after &&
        (["covered", "total", "skipped"] as const).every((key) => before[key] === after[key])
      )
        continue;
      const source = file.replaceAll("|", "\\|").replaceAll("\n", " ");
      rows.push(
        `| ${source} | ${name} | ${display(before)} | ${display(after)} | ${baseline ? changes(before, after) : "unavailable"} |`,
      );
    }
  };
  for (const { label, before, after } of comparison.groups) append(label, before, after, true);
  for (const file of comparison.files) append(file, baseline?.[file], current[file], false);
  if (comparison.notice) rows.splice(4, 0, comparison.notice, "");
  if (!baseline)
    rows.splice(2, 1, `No committed coverage summary is available at ${revision}; changes cannot be compared.`);
  return rows.join("\n") + "\n";
}

export function reportCoverageChange(map: CoverageMap, root: string, output: string, options: SummaryOptions = {}) {
  return reportSummaryChange(normalizedSummary(map, root), root, output, options);
}

/** A staged tree owns current files; its checkout owns the committed comparison baseline. */
export function coverageRepository(repository: string) {
  return process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" &&
    process.env.WORKBENCH_LOCAL_CONFIG_ROOT &&
    process.env.WORKBENCH_PROJECT_ROOT &&
    resolve(repository) === resolve(process.env.WORKBENCH_PROJECT_ROOT)
    ? process.env.WORKBENCH_LOCAL_CONFIG_ROOT
    : repository;
}

/** Capture only revision metadata before a scoped coverage command loses access
 * to Git. Content digests in the report identify the bytes actually measured. */
export function coverageCheckout(repository: string, includePending = true) {
  if (!includePending) {
    // Local coverage needs a case-results revision, but only published line
    // evidence records worktree status. Avoid traversing the entire checkout.
    const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      cwd: coverageRepository(repository),
      encoding: "utf8",
    });
    return { checkout: head.status === 0 ? head.stdout.trim() : null, pending: null };
  }
  const status = spawnSync(
    "git",
    ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "--untracked-files=normal"],
    { cwd: coverageRepository(repository), encoding: "utf8" },
  );
  if (status.status !== 0) return { checkout: null, pending: null };
  return {
    checkout: /^# branch\.oid ([0-9a-f]+)$/m.exec(status.stdout)?.[1] ?? null,
    pending: /^[12u?] /m.test(status.stdout),
  };
}

// Standalone source exports have no baseline. Check on failure only, without
// relying on the wording of a particular Git version or locale.
function hasCheckout(root: string) {
  if (process.env.GIT_DIR) return true;
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return true;
    if (dir === dirname(dir)) return false;
  }
}

/** Batch framing distinguishes an absent baseline from a failed Git read. */
function committedSummary(root: string, revision: string, path: string) {
  const request = revision + ":" + path;
  if (/[\r\n\0]/.test(request)) throw new Error("Invalid coverage summary path");
  const git = spawnSync("git", ["-C", root, "cat-file", "--batch"], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    input: request + "\n",
    maxBuffer: coverageReportLimit + 4096,
  });
  if ((git.error || git.status !== 0) && !hasCheckout(root)) return;
  if (git.error || git.status !== 0)
    throw new Error("Cannot read committed coverage summary at " + request, {
      cause: git.error ?? new Error(git.stderr.toString().trim()),
    });
  const end = git.stdout.indexOf(10);
  const header = git.stdout.toString("utf8", 0, end);
  if (header === request + " missing") return;
  const size = Number(/^[a-f0-9]+ blob (\d+)$/.exec(header)?.[1]);
  if (size > coverageReportLimit || size !== git.stdout.length - end - 2)
    throw new Error("Invalid or oversized committed coverage summary");
  return git.stdout.toString("utf8", end + 1, git.stdout.length - 1);
}

export function reportSummaryChange(current: Summary, root: string, output: string, options: SummaryOptions = {}) {
  const revision = options.revision ?? process.env.WORKBENCH_COVERAGE_BASE ?? "HEAD";
  if (!revision || revision.startsWith("-") || /[\r\n:]/.test(revision))
    throw new Error("invalid coverage baseline revision");
  const repository = options.repository ?? root;
  const path = relative(repository, output).split(sep).join("/");
  const committed =
    options.capturedBaseline !== undefined
      ? options.capturedBaseline || undefined
      : committedSummary(coverageRepository(repository), revision, path);
  const baseline = committed === undefined ? undefined : readCoverageSummary(JSON.parse(committed));
  const comparison = compareCoverage(current, baseline, options.group);
  const { before: total, after: actual } = comparison.total;
  if (total) {
    if (!Object.keys(total).length || coverageMetrics.some((metric) => actual[metric] && !total[metric]))
      throw new Error("invalid committed coverage summary");
  }
  const headline = comparison.groups.find(({ label }) => label === options.headlineGroup);
  const lines = headline?.after.lines;
  const headlineNotice =
    lines?.total && headline
      ? `${headline.label} line coverage ${displayCoveragePercentage(coveragePercentage(lines))} (${String(lines.covered)}/${String(lines.total)}).`
      : undefined;
  const notes = [options.notice, headlineNotice].filter(Boolean).join(" ");
  const presentation =
    (notes ? notes + "\n\n" : "") +
    `Coverage root: ${relative(repository, root).split(sep).join("/") || "."}\n\n` +
    coverageChange(current, baseline, revision, comparison);
  const notice = [notes, comparison.notice].filter(Boolean).join(" ");
  emitCheckDetail({
    version: 1,
    kind: "coverage",
    root: relative(repository, root).split(sep).join("/") || ".",
    revision,
    current: detailMetrics(actual),
    ...(total ? { baseline: detailMetrics(total) } : {}),
    ...(notice ? { notice } : {}),
  });
  console.log(presentation);
  const jobSummary = options.jobSummary ?? process.env.GITHUB_STEP_SUMMARY;
  if (jobSummary) appendFileSync(jobSummary, presentation + "\n");
  if (options.writeSummary !== false) writeAtomic(output, JSON.stringify(current, null, 2) + "\n");
  return current;
}

function detailMetrics(summary: FileSummary): CoverageDetailMetrics {
  return Object.fromEntries(
    Object.entries(summary).map(([name, counts]) => [
      name,
      { ...counts, skipped: counts.skipped ?? 0, pct: coveragePercentage(counts) },
    ]),
  );
}
