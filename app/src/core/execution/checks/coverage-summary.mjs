// Generated from coverage-summary.mts; edit the TypeScript source.
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { emitCheckDetail } from "./check-detail-data.mjs";
import { spawnSync } from "node:child_process";
import { coverageReportLimit } from "./coverage-contract.mjs";
import { appendFileSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isRecord } from "../../runtime/values.mjs";
const coverageMetrics = ["lines", "statements", "functions", "branches"];
import { coverageSummaryPath } from "./coverage-contract.mjs";
function coveragePercentage({ covered, total }) {
  return total ? Math.floor(covered * 1e4 / total) / 100 : "Unknown";
}
function displayCoveragePercentage(percentage) {
  return typeof percentage === "number" ? `${String(percentage)}%` : "unavailable";
}
function coverageDelta(before, after) {
  if (typeof before !== "number" || typeof after !== "number") return void 0;
  const delta = Math.round((after - before) * 100) / 100;
  return `${delta > 0 ? "+" : ""}${delta.toFixed(2)} pp`;
}
function coverageCounts({ total, covered, skipped }) {
  return { total, covered, ...skipped ? { skipped } : {} };
}
function coverageTotals(summary, paths = Object.keys(summary)) {
  const totals = {};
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
        skipped: (previous?.skipped ?? 0) + (counts.skipped ?? 0)
      });
    }
  }
  return totals;
}
function readCoverageSummary(value) {
  if (!isRecord(value)) throw new Error("invalid coverage summary");
  const files = [];
  for (const [file, data] of Object.entries(value)) {
    if (file === "total") continue;
    if (!isRecord(data)) throw new Error(`invalid coverage summary for ${file}`);
    const metrics = {};
    for (const name of coverageMetrics) {
      const metric = data[name];
      if (metric === void 0) continue;
      if (!isRecord(metric) || typeof metric.total !== "number" || !Number.isSafeInteger(metric.total) || metric.total < 0 || typeof metric.covered !== "number" || !Number.isSafeInteger(metric.covered) || metric.covered < 0 || metric.covered > metric.total || metric.skipped !== void 0 && (typeof metric.skipped !== "number" || !Number.isSafeInteger(metric.skipped) || metric.skipped < 0))
        throw new Error(`invalid ${name} coverage summary for ${file}`);
      metrics[name] = coverageCounts({
        covered: metric.covered,
        total: metric.total,
        ...typeof metric.skipped === "number" ? { skipped: metric.skipped } : {}
      });
    }
    files.push([file, metrics]);
  }
  return Object.fromEntries(files);
}
function normalizedSummary(map, root) {
  const metrics = (summary) => Object.fromEntries(coverageMetrics.map((name) => [name, coverageCounts(summary[name])]));
  const files = map.files().map((file) => [
    relative(root, file).split(sep).join("/"),
    metrics(map.fileCoverageFor(file).toSummary())
  ]);
  files.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  if (files.some(([file]) => isAbsolute(file) || file === ".." || file.startsWith("../")))
    throw new Error("coverage source outside report root");
  return Object.fromEntries(files);
}
function compareCoverage(current, baseline, group) {
  const total = { label: "total", before: baseline && coverageTotals(baseline), after: coverageTotals(current) };
  const files = baseline ? [.../* @__PURE__ */ new Set([...Object.keys(current), ...Object.keys(baseline)])].sort() : Object.keys(current);
  const groups = [total];
  if (group) {
    const byGroup = /* @__PURE__ */ new Map();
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
        after: coverageTotals(current, paths)
      });
  }
  let notice;
  if (baseline) {
    const common = [], added = [], removed = [];
    for (const path of files) {
      if (!Object.hasOwn(baseline, path)) added.push(path);
      else if (!Object.hasOwn(current, path)) removed.push(path);
      else common.push(path);
    }
    if (added.length || removed.length) {
      const before = coverageTotals(baseline, common), after = coverageTotals(current, common);
      const metric = coverageMetrics.find((name) => before[name]?.total && after[name]?.total);
      notice = `Coverage files: ${String(common.length)} common, ${String(added.length)} added, ${String(removed.length)} removed.`;
      if (metric && before[metric] && after[metric])
        notice += ` Common files, ${metric}: ${displayCoveragePercentage(coveragePercentage(before[metric]))} \u2192 ${displayCoveragePercentage(coveragePercentage(after[metric]))}.`;
      if (common.length) groups.push({ label: "Common files", before, after });
      if (added.length) groups.push({ label: "Added files", before: void 0, after: coverageTotals(current, added) });
      if (removed.length) groups.push({ label: "Removed files", before: coverageTotals(baseline, removed), after: {} });
    }
  }
  return { files: baseline ? files : [], groups, total, notice };
}
function coverageChange(current, baseline, revision, comparison = compareCoverage(current, baseline)) {
  const rows = [
    "## Coverage change",
    "",
    `Baseline: ${revision}`,
    "",
    "| Source | Metric | Baseline | Current | Change |",
    "| --- | --- | --- | --- | --- |"
  ];
  const display = (metric) => metric ? `${displayCoveragePercentage(coveragePercentage(metric))} (${String(metric.covered)}/${String(metric.total)})` : "\u2014";
  const changes = (before, after) => {
    if (!before) return "added";
    if (!after) return "removed";
    return coverageDelta(coveragePercentage(before), coveragePercentage(after)) ?? "unavailable";
  };
  const append = (file, prior, next, aggregate) => {
    for (const name of coverageMetrics) {
      const before = prior?.[name];
      const after = next?.[name];
      if (!before && !after) continue;
      if (!aggregate && before && after && ["covered", "total", "skipped"].every((key) => before[key] === after[key]))
        continue;
      const source = file.replaceAll("|", "\\|").replaceAll("\n", " ");
      rows.push(
        `| ${source} | ${name} | ${display(before)} | ${display(after)} | ${baseline ? changes(before, after) : "unavailable"} |`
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
function reportCoverageChange(map, root, output, options = {}) {
  return reportSummaryChange(normalizedSummary(map, root), root, output, options);
}
function coverageRepository(repository) {
  return process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" && process.env.WORKBENCH_LOCAL_CONFIG_ROOT && process.env.WORKBENCH_PROJECT_ROOT && resolve(repository) === resolve(process.env.WORKBENCH_PROJECT_ROOT) ? process.env.WORKBENCH_LOCAL_CONFIG_ROOT : repository;
}
function coverageCheckout(repository, includePending = true) {
  if (!includePending) {
    const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      cwd: coverageRepository(repository),
      encoding: "utf8"
    });
    return { checkout: head.status === 0 ? head.stdout.trim() : null, pending: null };
  }
  const status = spawnSync(
    "git",
    ["--no-optional-locks", "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "--untracked-files=normal"],
    { cwd: coverageRepository(repository), encoding: "utf8" }
  );
  if (status.status !== 0) return { checkout: null, pending: null };
  return {
    checkout: /^# branch\.oid ([0-9a-f]+)$/m.exec(status.stdout)?.[1] ?? null,
    pending: /^[12u?] /m.test(status.stdout)
  };
}
function hasCheckout(root) {
  if (process.env.GIT_DIR) return true;
  for (let dir = resolve(root); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return true;
    if (dir === dirname(dir)) return false;
  }
}
function committedSummary(root, revision, path) {
  const request = revision + ":" + path;
  if (/[\r\n\0]/.test(request)) throw new Error("Invalid coverage summary path");
  const git = spawnSync("git", ["-C", root, "cat-file", "--batch"], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    input: request + "\n",
    maxBuffer: coverageReportLimit + 4096
  });
  if ((git.error || git.status !== 0) && !hasCheckout(root)) return;
  if (git.error || git.status !== 0)
    throw new Error("Cannot read committed coverage summary at " + request, {
      cause: git.error ?? new Error(git.stderr.toString().trim())
    });
  const end = git.stdout.indexOf(10);
  const header = git.stdout.toString("utf8", 0, end);
  if (header === request + " missing") return;
  const size = Number(/^[a-f0-9]+ blob (\d+)$/.exec(header)?.[1]);
  if (size > coverageReportLimit || size !== git.stdout.length - end - 2)
    throw new Error("Invalid or oversized committed coverage summary");
  return git.stdout.toString("utf8", end + 1, git.stdout.length - 1);
}
function reportSummaryChange(current, root, output, options = {}) {
  const revision = options.revision ?? process.env.WORKBENCH_COVERAGE_BASE ?? "HEAD";
  if (!revision || revision.startsWith("-") || /[\r\n:]/.test(revision))
    throw new Error("invalid coverage baseline revision");
  const repository = options.repository ?? root;
  const path = relative(repository, output).split(sep).join("/");
  const committed = options.capturedBaseline !== void 0 ? options.capturedBaseline || void 0 : committedSummary(coverageRepository(repository), revision, path);
  const baseline = committed === void 0 ? void 0 : readCoverageSummary(JSON.parse(committed));
  const comparison = compareCoverage(current, baseline, options.group);
  const { before: total, after: actual } = comparison.total;
  if (total) {
    if (!Object.keys(total).length || coverageMetrics.some((metric) => actual[metric] && !total[metric]))
      throw new Error("invalid committed coverage summary");
  }
  const headline = comparison.groups.find(({ label }) => label === options.headlineGroup);
  const lines = headline?.after.lines;
  const headlineNotice = lines?.total && headline ? `${headline.label} line coverage ${displayCoveragePercentage(coveragePercentage(lines))} (${String(lines.covered)}/${String(lines.total)}).` : void 0;
  const notes = [options.notice, headlineNotice].filter(Boolean).join(" ");
  const presentation = (notes ? notes + "\n\n" : "") + `Coverage root: ${relative(repository, root).split(sep).join("/") || "."}

` + coverageChange(current, baseline, revision, comparison);
  const notice = [notes, comparison.notice].filter(Boolean).join(" ");
  emitCheckDetail({
    version: 1,
    kind: "coverage",
    root: relative(repository, root).split(sep).join("/") || ".",
    revision,
    current: detailMetrics(actual),
    ...total ? { baseline: detailMetrics(total) } : {},
    ...notice ? { notice } : {}
  });
  console.log(presentation);
  const jobSummary = options.jobSummary ?? process.env.GITHUB_STEP_SUMMARY;
  if (jobSummary) appendFileSync(jobSummary, presentation + "\n");
  if (options.writeSummary !== false) writeAtomic(output, JSON.stringify(current, null, 2) + "\n");
  return current;
}
function detailMetrics(summary) {
  return Object.fromEntries(
    Object.entries(summary).map(([name, counts]) => [
      name,
      { ...counts, skipped: counts.skipped ?? 0, pct: coveragePercentage(counts) }
    ])
  );
}
export {
  coverageChange,
  coverageCheckout,
  coverageDelta,
  coverageMetrics,
  coveragePercentage,
  coverageRepository,
  coverageSummaryPath,
  coverageTotals,
  displayCoveragePercentage,
  normalizedSummary,
  readCoverageSummary,
  reportCoverageChange,
  reportSummaryChange
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNvdmVyYWdlLXN1bW1hcnkubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHdyaXRlQXRvbWljIH0gZnJvbSBcIi4uLy4uL3J1bnRpbWUvZmlsZS1wdWJsaWNhdGlvbi5tanNcIjtcbmltcG9ydCB7IGVtaXRDaGVja0RldGFpbCB9IGZyb20gXCIuL2NoZWNrLWRldGFpbC1kYXRhLm1qc1wiO1xuaW1wb3J0IHR5cGUgeyBDb3ZlcmFnZU1hcCwgQ292ZXJhZ2VTdW1tYXJ5LCBUb3RhbHMgYXMgSXN0YW5idWxUb3RhbHMgfSBmcm9tIFwiaXN0YW5idWwtbGliLWNvdmVyYWdlXCI7XG4vLyBFbXB0eSBJc3RhbmJ1bCBzdW1tYXJpZXMgdXNlIFwiVW5rbm93blwiIGJlZm9yZSBhbnkgY292ZXJhZ2UgaXMgbWVyZ2VkLlxuZXhwb3J0IHR5cGUgVG90YWxzID0gT21pdDxJc3RhbmJ1bFRvdGFscywgXCJwY3RcIj4gJiB7IHBjdDogbnVtYmVyIHwgXCJVbmtub3duXCIgfTtcbmV4cG9ydCB0eXBlIE1ldHJpY05hbWUgPSBcImxpbmVzXCIgfCBcInN0YXRlbWVudHNcIiB8IFwiZnVuY3Rpb25zXCIgfCBcImJyYW5jaGVzXCI7XG5leHBvcnQgdHlwZSBNZXRyaWNDb3VudHMgPSBQaWNrPFRvdGFscywgXCJjb3ZlcmVkXCIgfCBcInRvdGFsXCI+ICYgeyBza2lwcGVkPzogbnVtYmVyIH07XG5leHBvcnQgdHlwZSBGaWxlU3VtbWFyeSA9IFBhcnRpYWw8UmVjb3JkPE1ldHJpY05hbWUsIE1ldHJpY0NvdW50cz4+O1xuZXhwb3J0IHR5cGUgQ292ZXJhZ2VEZXRhaWxNZXRyaWNzID0gUGFydGlhbDxSZWNvcmQ8TWV0cmljTmFtZSwgVG90YWxzPj47XG5leHBvcnQgdHlwZSBTdW1tYXJ5ID0gUmVjb3JkPHN0cmluZywgRmlsZVN1bW1hcnk+O1xuZXhwb3J0IGludGVyZmFjZSBTdW1tYXJ5T3B0aW9ucyB7XG4gIC8qKiBFbXB0eSB3aGVuIHRoZSBjYXB0dXJlZCB0cmVlIGhhZCBubyBiYXNlbGluZS4gKi9cbiAgY2FwdHVyZWRCYXNlbGluZT86IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgcmV2aXNpb24/OiBzdHJpbmc7XG4gIHJlcG9zaXRvcnk/OiBzdHJpbmc7XG4gIHdyaXRlU3VtbWFyeT86IGJvb2xlYW47XG4gIGpvYlN1bW1hcnk/OiBzdHJpbmc7XG4gIG5vdGljZT86IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgZ3JvdXA/OiAocGF0aDogc3RyaW5nKSA9PiBzdHJpbmc7XG4gIGhlYWRsaW5lR3JvdXA/OiBzdHJpbmc7XG59XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBjb3ZlcmFnZVJlcG9ydExpbWl0IH0gZnJvbSBcIi4vY292ZXJhZ2UtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbHN0YXRTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGRpcm5hbWUsIGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCByZXNvbHZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBpc1JlY29yZCB9IGZyb20gXCIuLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcblxuZXhwb3J0IGNvbnN0IGNvdmVyYWdlTWV0cmljcyA9IFtcImxpbmVzXCIsIFwic3RhdGVtZW50c1wiLCBcImZ1bmN0aW9uc1wiLCBcImJyYW5jaGVzXCJdIGFzIGNvbnN0O1xuZXhwb3J0IHsgY292ZXJhZ2VTdW1tYXJ5UGF0aCB9IGZyb20gXCIuL2NvdmVyYWdlLWNvbnRyYWN0Lm1qc1wiO1xuXG5leHBvcnQgZnVuY3Rpb24gY292ZXJhZ2VQZXJjZW50YWdlKHsgY292ZXJlZCwgdG90YWwgfTogTWV0cmljQ291bnRzKTogVG90YWxzW1wicGN0XCJdIHtcbiAgcmV0dXJuIHRvdGFsID8gTWF0aC5mbG9vcigoY292ZXJlZCAqIDEwMDAwKSAvIHRvdGFsKSAvIDEwMCA6IFwiVW5rbm93blwiO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZGlzcGxheUNvdmVyYWdlUGVyY2VudGFnZShwZXJjZW50YWdlOiBUb3RhbHNbXCJwY3RcIl0pOiBzdHJpbmcge1xuICByZXR1cm4gdHlwZW9mIHBlcmNlbnRhZ2UgPT09IFwibnVtYmVyXCIgPyBgJHtTdHJpbmcocGVyY2VudGFnZSl9JWAgOiBcInVuYXZhaWxhYmxlXCI7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb3ZlcmFnZURlbHRhKGJlZm9yZTogVG90YWxzW1wicGN0XCJdIHwgdW5kZWZpbmVkLCBhZnRlcjogVG90YWxzW1wicGN0XCJdKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHR5cGVvZiBiZWZvcmUgIT09IFwibnVtYmVyXCIgfHwgdHlwZW9mIGFmdGVyICE9PSBcIm51bWJlclwiKSByZXR1cm4gdW5kZWZpbmVkO1xuICBjb25zdCBkZWx0YSA9IE1hdGgucm91bmQoKGFmdGVyIC0gYmVmb3JlKSAqIDEwMCkgLyAxMDA7XG4gIHJldHVybiBgJHtkZWx0YSA+IDAgPyBcIitcIiA6IFwiXCJ9JHtkZWx0YS50b0ZpeGVkKDIpfSBwcGA7XG59XG5cbmZ1bmN0aW9uIGNvdmVyYWdlQ291bnRzKHsgdG90YWwsIGNvdmVyZWQsIHNraXBwZWQgfTogTWV0cmljQ291bnRzKTogTWV0cmljQ291bnRzIHtcbiAgcmV0dXJuIHsgdG90YWwsIGNvdmVyZWQsIC4uLihza2lwcGVkID8geyBza2lwcGVkIH0gOiB7fSkgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvdmVyYWdlVG90YWxzKHN1bW1hcnk6IFN1bW1hcnksIHBhdGhzID0gT2JqZWN0LmtleXMoc3VtbWFyeSkpOiBGaWxlU3VtbWFyeSB7XG4gIGNvbnN0IHRvdGFsczogRmlsZVN1bW1hcnkgPSB7fTtcbiAgZm9yIChjb25zdCBwYXRoIG9mIHBhdGhzKSB7XG4gICAgY29uc3QgZmlsZSA9IHN1bW1hcnlbcGF0aF07XG4gICAgaWYgKCFmaWxlKSBjb250aW51ZTtcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2YgY292ZXJhZ2VNZXRyaWNzKSB7XG4gICAgICBjb25zdCBjb3VudHMgPSBmaWxlW25hbWVdO1xuICAgICAgaWYgKCFjb3VudHMpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgcHJldmlvdXMgPSB0b3RhbHNbbmFtZV07XG4gICAgICB0b3RhbHNbbmFtZV0gPSBjb3ZlcmFnZUNvdW50cyh7XG4gICAgICAgIGNvdmVyZWQ6IChwcmV2aW91cz8uY292ZXJlZCA/PyAwKSArIGNvdW50cy5jb3ZlcmVkLFxuICAgICAgICB0b3RhbDogKHByZXZpb3VzPy50b3RhbCA/PyAwKSArIGNvdW50cy50b3RhbCxcbiAgICAgICAgc2tpcHBlZDogKHByZXZpb3VzPy5za2lwcGVkID8/IDApICsgKGNvdW50cy5za2lwcGVkID8/IDApLFxuICAgICAgfSk7XG4gICAgfVxuICB9XG4gIHJldHVybiB0b3RhbHM7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ292ZXJhZ2VTdW1tYXJ5KHZhbHVlOiB1bmtub3duKTogU3VtbWFyeSB7XG4gIGlmICghaXNSZWNvcmQodmFsdWUpKSB0aHJvdyBuZXcgRXJyb3IoXCJpbnZhbGlkIGNvdmVyYWdlIHN1bW1hcnlcIik7XG4gIGNvbnN0IGZpbGVzOiBbc3RyaW5nLCBGaWxlU3VtbWFyeV1bXSA9IFtdO1xuICBmb3IgKGNvbnN0IFtmaWxlLCBkYXRhXSBvZiBPYmplY3QuZW50cmllcyh2YWx1ZSkpIHtcbiAgICAvLyBFeGlzdGluZyBjb21taXR0ZWQgYmFzZWxpbmVzIGFuZCB0b29sIHJlcG9ydHMgbWF5IGNhcnJ5IHRoZWlyIG93biBhZ2dyZWdhdGVzIGFuZCBwZXJjZW50YWdlcy5cbiAgICBpZiAoZmlsZSA9PT0gXCJ0b3RhbFwiKSBjb250aW51ZTtcbiAgICBpZiAoIWlzUmVjb3JkKGRhdGEpKSB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgY292ZXJhZ2Ugc3VtbWFyeSBmb3IgJHtmaWxlfWApO1xuICAgIGNvbnN0IG1ldHJpY3M6IEZpbGVTdW1tYXJ5ID0ge307XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIGNvdmVyYWdlTWV0cmljcykge1xuICAgICAgY29uc3QgbWV0cmljID0gZGF0YVtuYW1lXTtcbiAgICAgIGlmIChtZXRyaWMgPT09IHVuZGVmaW5lZCkgY29udGludWU7XG4gICAgICBpZiAoXG4gICAgICAgICFpc1JlY29yZChtZXRyaWMpIHx8XG4gICAgICAgIHR5cGVvZiBtZXRyaWMudG90YWwgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKG1ldHJpYy50b3RhbCkgfHxcbiAgICAgICAgbWV0cmljLnRvdGFsIDwgMCB8fFxuICAgICAgICB0eXBlb2YgbWV0cmljLmNvdmVyZWQgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKG1ldHJpYy5jb3ZlcmVkKSB8fFxuICAgICAgICBtZXRyaWMuY292ZXJlZCA8IDAgfHxcbiAgICAgICAgbWV0cmljLmNvdmVyZWQgPiBtZXRyaWMudG90YWwgfHxcbiAgICAgICAgKG1ldHJpYy5za2lwcGVkICE9PSB1bmRlZmluZWQgJiZcbiAgICAgICAgICAodHlwZW9mIG1ldHJpYy5za2lwcGVkICE9PSBcIm51bWJlclwiIHx8ICFOdW1iZXIuaXNTYWZlSW50ZWdlcihtZXRyaWMuc2tpcHBlZCkgfHwgbWV0cmljLnNraXBwZWQgPCAwKSlcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBpbnZhbGlkICR7bmFtZX0gY292ZXJhZ2Ugc3VtbWFyeSBmb3IgJHtmaWxlfWApO1xuICAgICAgbWV0cmljc1tuYW1lXSA9IGNvdmVyYWdlQ291bnRzKHtcbiAgICAgICAgY292ZXJlZDogbWV0cmljLmNvdmVyZWQsXG4gICAgICAgIHRvdGFsOiBtZXRyaWMudG90YWwsXG4gICAgICAgIC4uLih0eXBlb2YgbWV0cmljLnNraXBwZWQgPT09IFwibnVtYmVyXCIgPyB7IHNraXBwZWQ6IG1ldHJpYy5za2lwcGVkIH0gOiB7fSksXG4gICAgICB9KTtcbiAgICB9XG4gICAgZmlsZXMucHVzaChbZmlsZSwgbWV0cmljc10pO1xuICB9XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoZmlsZXMpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplZFN1bW1hcnkobWFwOiBDb3ZlcmFnZU1hcCwgcm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IG1ldHJpY3MgPSAoc3VtbWFyeTogQ292ZXJhZ2VTdW1tYXJ5KTogRmlsZVN1bW1hcnkgPT5cbiAgICBPYmplY3QuZnJvbUVudHJpZXMoY292ZXJhZ2VNZXRyaWNzLm1hcCgobmFtZSkgPT4gW25hbWUsIGNvdmVyYWdlQ291bnRzKHN1bW1hcnlbbmFtZV0pXSkpO1xuICBjb25zdCBmaWxlcyA9IG1hcFxuICAgIC5maWxlcygpXG4gICAgLm1hcCgoZmlsZSk6IFtzdHJpbmcsIEZpbGVTdW1tYXJ5XSA9PiBbXG4gICAgICByZWxhdGl2ZShyb290LCBmaWxlKS5zcGxpdChzZXApLmpvaW4oXCIvXCIpLFxuICAgICAgbWV0cmljcyhtYXAuZmlsZUNvdmVyYWdlRm9yKGZpbGUpLnRvU3VtbWFyeSgpKSxcbiAgICBdKTtcbiAgZmlsZXMuc29ydCgoW2xlZnRdLCBbcmlnaHRdKSA9PiAobGVmdCA8IHJpZ2h0ID8gLTEgOiBsZWZ0ID4gcmlnaHQgPyAxIDogMCkpO1xuICBpZiAoZmlsZXMuc29tZSgoW2ZpbGVdKSA9PiBpc0Fic29sdXRlKGZpbGUpIHx8IGZpbGUgPT09IFwiLi5cIiB8fCBmaWxlLnN0YXJ0c1dpdGgoXCIuLi9cIikpKVxuICAgIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIHNvdXJjZSBvdXRzaWRlIHJlcG9ydCByb290XCIpO1xuICByZXR1cm4gT2JqZWN0LmZyb21FbnRyaWVzKGZpbGVzKTtcbn1cblxuZnVuY3Rpb24gY29tcGFyZUNvdmVyYWdlKGN1cnJlbnQ6IFN1bW1hcnksIGJhc2VsaW5lPzogU3VtbWFyeSwgZ3JvdXA/OiBTdW1tYXJ5T3B0aW9uc1tcImdyb3VwXCJdKSB7XG4gIGNvbnN0IHRvdGFsID0geyBsYWJlbDogXCJ0b3RhbFwiLCBiZWZvcmU6IGJhc2VsaW5lICYmIGNvdmVyYWdlVG90YWxzKGJhc2VsaW5lKSwgYWZ0ZXI6IGNvdmVyYWdlVG90YWxzKGN1cnJlbnQpIH07XG4gIGNvbnN0IGZpbGVzID0gYmFzZWxpbmVcbiAgICA/IFsuLi5uZXcgU2V0KFsuLi5PYmplY3Qua2V5cyhjdXJyZW50KSwgLi4uT2JqZWN0LmtleXMoYmFzZWxpbmUpXSldLnNvcnQoKVxuICAgIDogT2JqZWN0LmtleXMoY3VycmVudCk7XG4gIGNvbnN0IGdyb3VwcyA9IFt0b3RhbF07XG4gIGlmIChncm91cCkge1xuICAgIGNvbnN0IGJ5R3JvdXAgPSBuZXcgTWFwPHN0cmluZywgc3RyaW5nW10+KCk7XG4gICAgZm9yIChjb25zdCBwYXRoIG9mIGZpbGVzKSB7XG4gICAgICBjb25zdCBsYWJlbCA9IGdyb3VwKHBhdGgpO1xuICAgICAgY29uc3QgbWVtYmVycyA9IGJ5R3JvdXAuZ2V0KGxhYmVsKTtcbiAgICAgIGlmIChtZW1iZXJzKSBtZW1iZXJzLnB1c2gocGF0aCk7XG4gICAgICBlbHNlIGJ5R3JvdXAuc2V0KGxhYmVsLCBbcGF0aF0pO1xuICAgIH1cbiAgICBmb3IgKGNvbnN0IFtsYWJlbCwgcGF0aHNdIG9mIGJ5R3JvdXApXG4gICAgICBncm91cHMucHVzaCh7XG4gICAgICAgIGxhYmVsLFxuICAgICAgICBiZWZvcmU6IGJhc2VsaW5lICYmIGNvdmVyYWdlVG90YWxzKGJhc2VsaW5lLCBwYXRocyksXG4gICAgICAgIGFmdGVyOiBjb3ZlcmFnZVRvdGFscyhjdXJyZW50LCBwYXRocyksXG4gICAgICB9KTtcbiAgfVxuICBsZXQgbm90aWNlOiBzdHJpbmcgfCB1bmRlZmluZWQ7XG4gIGlmIChiYXNlbGluZSkge1xuICAgIGNvbnN0IGNvbW1vbjogc3RyaW5nW10gPSBbXSxcbiAgICAgIGFkZGVkOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgcmVtb3ZlZDogc3RyaW5nW10gPSBbXTtcbiAgICBmb3IgKGNvbnN0IHBhdGggb2YgZmlsZXMpIHtcbiAgICAgIGlmICghT2JqZWN0Lmhhc093bihiYXNlbGluZSwgcGF0aCkpIGFkZGVkLnB1c2gocGF0aCk7XG4gICAgICBlbHNlIGlmICghT2JqZWN0Lmhhc093bihjdXJyZW50LCBwYXRoKSkgcmVtb3ZlZC5wdXNoKHBhdGgpO1xuICAgICAgZWxzZSBjb21tb24ucHVzaChwYXRoKTtcbiAgICB9XG4gICAgaWYgKGFkZGVkLmxlbmd0aCB8fCByZW1vdmVkLmxlbmd0aCkge1xuICAgICAgY29uc3QgYmVmb3JlID0gY292ZXJhZ2VUb3RhbHMoYmFzZWxpbmUsIGNvbW1vbiksXG4gICAgICAgIGFmdGVyID0gY292ZXJhZ2VUb3RhbHMoY3VycmVudCwgY29tbW9uKTtcbiAgICAgIGNvbnN0IG1ldHJpYyA9IGNvdmVyYWdlTWV0cmljcy5maW5kKChuYW1lKSA9PiBiZWZvcmVbbmFtZV0/LnRvdGFsICYmIGFmdGVyW25hbWVdPy50b3RhbCk7XG4gICAgICBub3RpY2UgPSBgQ292ZXJhZ2UgZmlsZXM6ICR7U3RyaW5nKGNvbW1vbi5sZW5ndGgpfSBjb21tb24sICR7U3RyaW5nKGFkZGVkLmxlbmd0aCl9IGFkZGVkLCAke1N0cmluZyhyZW1vdmVkLmxlbmd0aCl9IHJlbW92ZWQuYDtcbiAgICAgIGlmIChtZXRyaWMgJiYgYmVmb3JlW21ldHJpY10gJiYgYWZ0ZXJbbWV0cmljXSlcbiAgICAgICAgbm90aWNlICs9IGAgQ29tbW9uIGZpbGVzLCAke21ldHJpY306ICR7ZGlzcGxheUNvdmVyYWdlUGVyY2VudGFnZShjb3ZlcmFnZVBlcmNlbnRhZ2UoYmVmb3JlW21ldHJpY10pKX0g4oaSICR7ZGlzcGxheUNvdmVyYWdlUGVyY2VudGFnZShjb3ZlcmFnZVBlcmNlbnRhZ2UoYWZ0ZXJbbWV0cmljXSkpfS5gO1xuICAgICAgaWYgKGNvbW1vbi5sZW5ndGgpIGdyb3Vwcy5wdXNoKHsgbGFiZWw6IFwiQ29tbW9uIGZpbGVzXCIsIGJlZm9yZSwgYWZ0ZXIgfSk7XG4gICAgICBpZiAoYWRkZWQubGVuZ3RoKSBncm91cHMucHVzaCh7IGxhYmVsOiBcIkFkZGVkIGZpbGVzXCIsIGJlZm9yZTogdW5kZWZpbmVkLCBhZnRlcjogY292ZXJhZ2VUb3RhbHMoY3VycmVudCwgYWRkZWQpIH0pO1xuICAgICAgaWYgKHJlbW92ZWQubGVuZ3RoKSBncm91cHMucHVzaCh7IGxhYmVsOiBcIlJlbW92ZWQgZmlsZXNcIiwgYmVmb3JlOiBjb3ZlcmFnZVRvdGFscyhiYXNlbGluZSwgcmVtb3ZlZCksIGFmdGVyOiB7fSB9KTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIHsgZmlsZXM6IGJhc2VsaW5lID8gZmlsZXMgOiBbXSwgZ3JvdXBzLCB0b3RhbCwgbm90aWNlIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb3ZlcmFnZUNoYW5nZShcbiAgY3VycmVudDogU3VtbWFyeSxcbiAgYmFzZWxpbmU6IFN1bW1hcnkgfCB1bmRlZmluZWQsXG4gIHJldmlzaW9uOiBzdHJpbmcsXG4gIGNvbXBhcmlzb24gPSBjb21wYXJlQ292ZXJhZ2UoY3VycmVudCwgYmFzZWxpbmUpLFxuKSB7XG4gIGNvbnN0IHJvd3MgPSBbXG4gICAgXCIjIyBDb3ZlcmFnZSBjaGFuZ2VcIixcbiAgICBcIlwiLFxuICAgIGBCYXNlbGluZTogJHtyZXZpc2lvbn1gLFxuICAgIFwiXCIsXG4gICAgXCJ8IFNvdXJjZSB8IE1ldHJpYyB8IEJhc2VsaW5lIHwgQ3VycmVudCB8IENoYW5nZSB8XCIsXG4gICAgXCJ8IC0tLSB8IC0tLSB8IC0tLSB8IC0tLSB8IC0tLSB8XCIsXG4gIF07XG4gIGNvbnN0IGRpc3BsYXkgPSAobWV0cmljOiBNZXRyaWNDb3VudHMgfCB1bmRlZmluZWQpID0+XG4gICAgbWV0cmljXG4gICAgICA/IGAke2Rpc3BsYXlDb3ZlcmFnZVBlcmNlbnRhZ2UoY292ZXJhZ2VQZXJjZW50YWdlKG1ldHJpYykpfSAoJHtTdHJpbmcobWV0cmljLmNvdmVyZWQpfS8ke1N0cmluZyhtZXRyaWMudG90YWwpfSlgXG4gICAgICA6IFwi4oCUXCI7XG4gIGNvbnN0IGNoYW5nZXMgPSAoYmVmb3JlOiBNZXRyaWNDb3VudHMgfCB1bmRlZmluZWQsIGFmdGVyOiBNZXRyaWNDb3VudHMgfCB1bmRlZmluZWQpID0+IHtcbiAgICBpZiAoIWJlZm9yZSkgcmV0dXJuIFwiYWRkZWRcIjtcbiAgICBpZiAoIWFmdGVyKSByZXR1cm4gXCJyZW1vdmVkXCI7XG4gICAgcmV0dXJuIGNvdmVyYWdlRGVsdGEoY292ZXJhZ2VQZXJjZW50YWdlKGJlZm9yZSksIGNvdmVyYWdlUGVyY2VudGFnZShhZnRlcikpID8/IFwidW5hdmFpbGFibGVcIjtcbiAgfTtcbiAgY29uc3QgYXBwZW5kID0gKGZpbGU6IHN0cmluZywgcHJpb3I6IEZpbGVTdW1tYXJ5IHwgdW5kZWZpbmVkLCBuZXh0OiBGaWxlU3VtbWFyeSB8IHVuZGVmaW5lZCwgYWdncmVnYXRlOiBib29sZWFuKSA9PiB7XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIGNvdmVyYWdlTWV0cmljcykge1xuICAgICAgY29uc3QgYmVmb3JlID0gcHJpb3I/LltuYW1lXTtcbiAgICAgIGNvbnN0IGFmdGVyID0gbmV4dD8uW25hbWVdO1xuICAgICAgaWYgKCFiZWZvcmUgJiYgIWFmdGVyKSBjb250aW51ZTtcbiAgICAgIGlmIChcbiAgICAgICAgIWFnZ3JlZ2F0ZSAmJlxuICAgICAgICBiZWZvcmUgJiZcbiAgICAgICAgYWZ0ZXIgJiZcbiAgICAgICAgKFtcImNvdmVyZWRcIiwgXCJ0b3RhbFwiLCBcInNraXBwZWRcIl0gYXMgY29uc3QpLmV2ZXJ5KChrZXkpID0+IGJlZm9yZVtrZXldID09PSBhZnRlcltrZXldKVxuICAgICAgKVxuICAgICAgICBjb250aW51ZTtcbiAgICAgIGNvbnN0IHNvdXJjZSA9IGZpbGUucmVwbGFjZUFsbChcInxcIiwgXCJcXFxcfFwiKS5yZXBsYWNlQWxsKFwiXFxuXCIsIFwiIFwiKTtcbiAgICAgIHJvd3MucHVzaChcbiAgICAgICAgYHwgJHtzb3VyY2V9IHwgJHtuYW1lfSB8ICR7ZGlzcGxheShiZWZvcmUpfSB8ICR7ZGlzcGxheShhZnRlcil9IHwgJHtiYXNlbGluZSA/IGNoYW5nZXMoYmVmb3JlLCBhZnRlcikgOiBcInVuYXZhaWxhYmxlXCJ9IHxgLFxuICAgICAgKTtcbiAgICB9XG4gIH07XG4gIGZvciAoY29uc3QgeyBsYWJlbCwgYmVmb3JlLCBhZnRlciB9IG9mIGNvbXBhcmlzb24uZ3JvdXBzKSBhcHBlbmQobGFiZWwsIGJlZm9yZSwgYWZ0ZXIsIHRydWUpO1xuICBmb3IgKGNvbnN0IGZpbGUgb2YgY29tcGFyaXNvbi5maWxlcykgYXBwZW5kKGZpbGUsIGJhc2VsaW5lPy5bZmlsZV0sIGN1cnJlbnRbZmlsZV0sIGZhbHNlKTtcbiAgaWYgKGNvbXBhcmlzb24ubm90aWNlKSByb3dzLnNwbGljZSg0LCAwLCBjb21wYXJpc29uLm5vdGljZSwgXCJcIik7XG4gIGlmICghYmFzZWxpbmUpXG4gICAgcm93cy5zcGxpY2UoMiwgMSwgYE5vIGNvbW1pdHRlZCBjb3ZlcmFnZSBzdW1tYXJ5IGlzIGF2YWlsYWJsZSBhdCAke3JldmlzaW9ufTsgY2hhbmdlcyBjYW5ub3QgYmUgY29tcGFyZWQuYCk7XG4gIHJldHVybiByb3dzLmpvaW4oXCJcXG5cIikgKyBcIlxcblwiO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVwb3J0Q292ZXJhZ2VDaGFuZ2UobWFwOiBDb3ZlcmFnZU1hcCwgcm9vdDogc3RyaW5nLCBvdXRwdXQ6IHN0cmluZywgb3B0aW9uczogU3VtbWFyeU9wdGlvbnMgPSB7fSkge1xuICByZXR1cm4gcmVwb3J0U3VtbWFyeUNoYW5nZShub3JtYWxpemVkU3VtbWFyeShtYXAsIHJvb3QpLCByb290LCBvdXRwdXQsIG9wdGlvbnMpO1xufVxuXG4vKiogQSBzdGFnZWQgdHJlZSBvd25zIGN1cnJlbnQgZmlsZXM7IGl0cyBjaGVja291dCBvd25zIHRoZSBjb21taXR0ZWQgY29tcGFyaXNvbiBiYXNlbGluZS4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb3ZlcmFnZVJlcG9zaXRvcnkocmVwb3NpdG9yeTogc3RyaW5nKSB7XG4gIHJldHVybiBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRVBIRU1FUkFMX0NIRUNLT1VUID09PSBcIjFcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVCAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9QUk9KRUNUX1JPT1QgJiZcbiAgICByZXNvbHZlKHJlcG9zaXRvcnkpID09PSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9QUk9KRUNUX1JPT1QpXG4gICAgPyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTE9DQUxfQ09ORklHX1JPT1RcbiAgICA6IHJlcG9zaXRvcnk7XG59XG5cbi8qKiBDYXB0dXJlIG9ubHkgcmV2aXNpb24gbWV0YWRhdGEgYmVmb3JlIGEgc2NvcGVkIGNvdmVyYWdlIGNvbW1hbmQgbG9zZXMgYWNjZXNzXG4gKiB0byBHaXQuIENvbnRlbnQgZGlnZXN0cyBpbiB0aGUgcmVwb3J0IGlkZW50aWZ5IHRoZSBieXRlcyBhY3R1YWxseSBtZWFzdXJlZC4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjb3ZlcmFnZUNoZWNrb3V0KHJlcG9zaXRvcnk6IHN0cmluZywgaW5jbHVkZVBlbmRpbmcgPSB0cnVlKSB7XG4gIGlmICghaW5jbHVkZVBlbmRpbmcpIHtcbiAgICAvLyBMb2NhbCBjb3ZlcmFnZSBuZWVkcyBhIGNhc2UtcmVzdWx0cyByZXZpc2lvbiwgYnV0IG9ubHkgcHVibGlzaGVkIGxpbmVcbiAgICAvLyBldmlkZW5jZSByZWNvcmRzIHdvcmt0cmVlIHN0YXR1cy4gQXZvaWQgdHJhdmVyc2luZyB0aGUgZW50aXJlIGNoZWNrb3V0LlxuICAgIGNvbnN0IGhlYWQgPSBzcGF3blN5bmMoXCJnaXRcIiwgW1wicmV2LXBhcnNlXCIsIFwiLS12ZXJpZnlcIiwgXCItLXF1aWV0XCIsIFwiSEVBRFwiXSwge1xuICAgICAgY3dkOiBjb3ZlcmFnZVJlcG9zaXRvcnkocmVwb3NpdG9yeSksXG4gICAgICBlbmNvZGluZzogXCJ1dGY4XCIsXG4gICAgfSk7XG4gICAgcmV0dXJuIHsgY2hlY2tvdXQ6IGhlYWQuc3RhdHVzID09PSAwID8gaGVhZC5zdGRvdXQudHJpbSgpIDogbnVsbCwgcGVuZGluZzogbnVsbCB9O1xuICB9XG4gIGNvbnN0IHN0YXR1cyA9IHNwYXduU3luYyhcbiAgICBcImdpdFwiLFxuICAgIFtcIi0tbm8tb3B0aW9uYWwtbG9ja3NcIiwgXCJzdGF0dXNcIiwgXCItLXBvcmNlbGFpbj12MlwiLCBcIi0tYnJhbmNoXCIsIFwiLS1uby1haGVhZC1iZWhpbmRcIiwgXCItLXVudHJhY2tlZC1maWxlcz1ub3JtYWxcIl0sXG4gICAgeyBjd2Q6IGNvdmVyYWdlUmVwb3NpdG9yeShyZXBvc2l0b3J5KSwgZW5jb2Rpbmc6IFwidXRmOFwiIH0sXG4gICk7XG4gIGlmIChzdGF0dXMuc3RhdHVzICE9PSAwKSByZXR1cm4geyBjaGVja291dDogbnVsbCwgcGVuZGluZzogbnVsbCB9O1xuICByZXR1cm4ge1xuICAgIGNoZWNrb3V0OiAvXiMgYnJhbmNoXFwub2lkIChbMC05YS1mXSspJC9tLmV4ZWMoc3RhdHVzLnN0ZG91dCk/LlsxXSA/PyBudWxsLFxuICAgIHBlbmRpbmc6IC9eWzEydT9dIC9tLnRlc3Qoc3RhdHVzLnN0ZG91dCksXG4gIH07XG59XG5cbi8vIFN0YW5kYWxvbmUgc291cmNlIGV4cG9ydHMgaGF2ZSBubyBiYXNlbGluZS4gQ2hlY2sgb24gZmFpbHVyZSBvbmx5LCB3aXRob3V0XG4vLyByZWx5aW5nIG9uIHRoZSB3b3JkaW5nIG9mIGEgcGFydGljdWxhciBHaXQgdmVyc2lvbiBvciBsb2NhbGUuXG5mdW5jdGlvbiBoYXNDaGVja291dChyb290OiBzdHJpbmcpIHtcbiAgaWYgKHByb2Nlc3MuZW52LkdJVF9ESVIpIHJldHVybiB0cnVlO1xuICBmb3IgKGxldCBkaXIgPSByZXNvbHZlKHJvb3QpOyA7IGRpciA9IGRpcm5hbWUoZGlyKSkge1xuICAgIGlmIChsc3RhdFN5bmMoam9pbihkaXIsIFwiLmdpdFwiKSwgeyB0aHJvd0lmTm9FbnRyeTogZmFsc2UgfSkpIHJldHVybiB0cnVlO1xuICAgIGlmIChkaXIgPT09IGRpcm5hbWUoZGlyKSkgcmV0dXJuIGZhbHNlO1xuICB9XG59XG5cbi8qKiBCYXRjaCBmcmFtaW5nIGRpc3Rpbmd1aXNoZXMgYW4gYWJzZW50IGJhc2VsaW5lIGZyb20gYSBmYWlsZWQgR2l0IHJlYWQuICovXG5mdW5jdGlvbiBjb21taXR0ZWRTdW1tYXJ5KHJvb3Q6IHN0cmluZywgcmV2aXNpb246IHN0cmluZywgcGF0aDogc3RyaW5nKSB7XG4gIGNvbnN0IHJlcXVlc3QgPSByZXZpc2lvbiArIFwiOlwiICsgcGF0aDtcbiAgaWYgKC9bXFxyXFxuXFwwXS8udGVzdChyZXF1ZXN0KSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBjb3ZlcmFnZSBzdW1tYXJ5IHBhdGhcIik7XG4gIGNvbnN0IGdpdCA9IHNwYXduU3luYyhcImdpdFwiLCBbXCItQ1wiLCByb290LCBcImNhdC1maWxlXCIsIFwiLS1iYXRjaFwiXSwge1xuICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgR0lUX05PX0xBWllfRkVUQ0g6IFwiMVwiIH0sXG4gICAgaW5wdXQ6IHJlcXVlc3QgKyBcIlxcblwiLFxuICAgIG1heEJ1ZmZlcjogY292ZXJhZ2VSZXBvcnRMaW1pdCArIDQwOTYsXG4gIH0pO1xuICBpZiAoKGdpdC5lcnJvciB8fCBnaXQuc3RhdHVzICE9PSAwKSAmJiAhaGFzQ2hlY2tvdXQocm9vdCkpIHJldHVybjtcbiAgaWYgKGdpdC5lcnJvciB8fCBnaXQuc3RhdHVzICE9PSAwKVxuICAgIHRocm93IG5ldyBFcnJvcihcIkNhbm5vdCByZWFkIGNvbW1pdHRlZCBjb3ZlcmFnZSBzdW1tYXJ5IGF0IFwiICsgcmVxdWVzdCwge1xuICAgICAgY2F1c2U6IGdpdC5lcnJvciA/PyBuZXcgRXJyb3IoZ2l0LnN0ZGVyci50b1N0cmluZygpLnRyaW0oKSksXG4gICAgfSk7XG4gIGNvbnN0IGVuZCA9IGdpdC5zdGRvdXQuaW5kZXhPZigxMCk7XG4gIGNvbnN0IGhlYWRlciA9IGdpdC5zdGRvdXQudG9TdHJpbmcoXCJ1dGY4XCIsIDAsIGVuZCk7XG4gIGlmIChoZWFkZXIgPT09IHJlcXVlc3QgKyBcIiBtaXNzaW5nXCIpIHJldHVybjtcbiAgY29uc3Qgc2l6ZSA9IE51bWJlcigvXlthLWYwLTldKyBibG9iIChcXGQrKSQvLmV4ZWMoaGVhZGVyKT8uWzFdKTtcbiAgaWYgKHNpemUgPiBjb3ZlcmFnZVJlcG9ydExpbWl0IHx8IHNpemUgIT09IGdpdC5zdGRvdXQubGVuZ3RoIC0gZW5kIC0gMilcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG9yIG92ZXJzaXplZCBjb21taXR0ZWQgY292ZXJhZ2Ugc3VtbWFyeVwiKTtcbiAgcmV0dXJuIGdpdC5zdGRvdXQudG9TdHJpbmcoXCJ1dGY4XCIsIGVuZCArIDEsIGdpdC5zdGRvdXQubGVuZ3RoIC0gMSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZXBvcnRTdW1tYXJ5Q2hhbmdlKGN1cnJlbnQ6IFN1bW1hcnksIHJvb3Q6IHN0cmluZywgb3V0cHV0OiBzdHJpbmcsIG9wdGlvbnM6IFN1bW1hcnlPcHRpb25zID0ge30pIHtcbiAgY29uc3QgcmV2aXNpb24gPSBvcHRpb25zLnJldmlzaW9uID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9DT1ZFUkFHRV9CQVNFID8/IFwiSEVBRFwiO1xuICBpZiAoIXJldmlzaW9uIHx8IHJldmlzaW9uLnN0YXJ0c1dpdGgoXCItXCIpIHx8IC9bXFxyXFxuOl0vLnRlc3QocmV2aXNpb24pKVxuICAgIHRocm93IG5ldyBFcnJvcihcImludmFsaWQgY292ZXJhZ2UgYmFzZWxpbmUgcmV2aXNpb25cIik7XG4gIGNvbnN0IHJlcG9zaXRvcnkgPSBvcHRpb25zLnJlcG9zaXRvcnkgPz8gcm9vdDtcbiAgY29uc3QgcGF0aCA9IHJlbGF0aXZlKHJlcG9zaXRvcnksIG91dHB1dCkuc3BsaXQoc2VwKS5qb2luKFwiL1wiKTtcbiAgY29uc3QgY29tbWl0dGVkID1cbiAgICBvcHRpb25zLmNhcHR1cmVkQmFzZWxpbmUgIT09IHVuZGVmaW5lZFxuICAgICAgPyBvcHRpb25zLmNhcHR1cmVkQmFzZWxpbmUgfHwgdW5kZWZpbmVkXG4gICAgICA6IGNvbW1pdHRlZFN1bW1hcnkoY292ZXJhZ2VSZXBvc2l0b3J5KHJlcG9zaXRvcnkpLCByZXZpc2lvbiwgcGF0aCk7XG4gIGNvbnN0IGJhc2VsaW5lID0gY29tbWl0dGVkID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiByZWFkQ292ZXJhZ2VTdW1tYXJ5KEpTT04ucGFyc2UoY29tbWl0dGVkKSk7XG4gIGNvbnN0IGNvbXBhcmlzb24gPSBjb21wYXJlQ292ZXJhZ2UoY3VycmVudCwgYmFzZWxpbmUsIG9wdGlvbnMuZ3JvdXApO1xuICBjb25zdCB7IGJlZm9yZTogdG90YWwsIGFmdGVyOiBhY3R1YWwgfSA9IGNvbXBhcmlzb24udG90YWw7XG4gIGlmICh0b3RhbCkge1xuICAgIGlmICghT2JqZWN0LmtleXModG90YWwpLmxlbmd0aCB8fCBjb3ZlcmFnZU1ldHJpY3Muc29tZSgobWV0cmljKSA9PiBhY3R1YWxbbWV0cmljXSAmJiAhdG90YWxbbWV0cmljXSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJpbnZhbGlkIGNvbW1pdHRlZCBjb3ZlcmFnZSBzdW1tYXJ5XCIpO1xuICB9XG4gIGNvbnN0IGhlYWRsaW5lID0gY29tcGFyaXNvbi5ncm91cHMuZmluZCgoeyBsYWJlbCB9KSA9PiBsYWJlbCA9PT0gb3B0aW9ucy5oZWFkbGluZUdyb3VwKTtcbiAgY29uc3QgbGluZXMgPSBoZWFkbGluZT8uYWZ0ZXIubGluZXM7XG4gIGNvbnN0IGhlYWRsaW5lTm90aWNlID1cbiAgICBsaW5lcz8udG90YWwgJiYgaGVhZGxpbmVcbiAgICAgID8gYCR7aGVhZGxpbmUubGFiZWx9IGxpbmUgY292ZXJhZ2UgJHtkaXNwbGF5Q292ZXJhZ2VQZXJjZW50YWdlKGNvdmVyYWdlUGVyY2VudGFnZShsaW5lcykpfSAoJHtTdHJpbmcobGluZXMuY292ZXJlZCl9LyR7U3RyaW5nKGxpbmVzLnRvdGFsKX0pLmBcbiAgICAgIDogdW5kZWZpbmVkO1xuICBjb25zdCBub3RlcyA9IFtvcHRpb25zLm5vdGljZSwgaGVhZGxpbmVOb3RpY2VdLmZpbHRlcihCb29sZWFuKS5qb2luKFwiIFwiKTtcbiAgY29uc3QgcHJlc2VudGF0aW9uID1cbiAgICAobm90ZXMgPyBub3RlcyArIFwiXFxuXFxuXCIgOiBcIlwiKSArXG4gICAgYENvdmVyYWdlIHJvb3Q6ICR7cmVsYXRpdmUocmVwb3NpdG9yeSwgcm9vdCkuc3BsaXQoc2VwKS5qb2luKFwiL1wiKSB8fCBcIi5cIn1cXG5cXG5gICtcbiAgICBjb3ZlcmFnZUNoYW5nZShjdXJyZW50LCBiYXNlbGluZSwgcmV2aXNpb24sIGNvbXBhcmlzb24pO1xuICBjb25zdCBub3RpY2UgPSBbbm90ZXMsIGNvbXBhcmlzb24ubm90aWNlXS5maWx0ZXIoQm9vbGVhbikuam9pbihcIiBcIik7XG4gIGVtaXRDaGVja0RldGFpbCh7XG4gICAgdmVyc2lvbjogMSxcbiAgICBraW5kOiBcImNvdmVyYWdlXCIsXG4gICAgcm9vdDogcmVsYXRpdmUocmVwb3NpdG9yeSwgcm9vdCkuc3BsaXQoc2VwKS5qb2luKFwiL1wiKSB8fCBcIi5cIixcbiAgICByZXZpc2lvbixcbiAgICBjdXJyZW50OiBkZXRhaWxNZXRyaWNzKGFjdHVhbCksXG4gICAgLi4uKHRvdGFsID8geyBiYXNlbGluZTogZGV0YWlsTWV0cmljcyh0b3RhbCkgfSA6IHt9KSxcbiAgICAuLi4obm90aWNlID8geyBub3RpY2UgfSA6IHt9KSxcbiAgfSk7XG4gIGNvbnNvbGUubG9nKHByZXNlbnRhdGlvbik7XG4gIGNvbnN0IGpvYlN1bW1hcnkgPSBvcHRpb25zLmpvYlN1bW1hcnkgPz8gcHJvY2Vzcy5lbnYuR0lUSFVCX1NURVBfU1VNTUFSWTtcbiAgaWYgKGpvYlN1bW1hcnkpIGFwcGVuZEZpbGVTeW5jKGpvYlN1bW1hcnksIHByZXNlbnRhdGlvbiArIFwiXFxuXCIpO1xuICBpZiAob3B0aW9ucy53cml0ZVN1bW1hcnkgIT09IGZhbHNlKSB3cml0ZUF0b21pYyhvdXRwdXQsIEpTT04uc3RyaW5naWZ5KGN1cnJlbnQsIG51bGwsIDIpICsgXCJcXG5cIik7XG4gIHJldHVybiBjdXJyZW50O1xufVxuXG5mdW5jdGlvbiBkZXRhaWxNZXRyaWNzKHN1bW1hcnk6IEZpbGVTdW1tYXJ5KTogQ292ZXJhZ2VEZXRhaWxNZXRyaWNzIHtcbiAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhcbiAgICBPYmplY3QuZW50cmllcyhzdW1tYXJ5KS5tYXAoKFtuYW1lLCBjb3VudHNdKSA9PiBbXG4gICAgICBuYW1lLFxuICAgICAgeyAuLi5jb3VudHMsIHNraXBwZWQ6IGNvdW50cy5za2lwcGVkID8/IDAsIHBjdDogY292ZXJhZ2VQZXJjZW50YWdlKGNvdW50cykgfSxcbiAgICBdKSxcbiAgKTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsbUJBQW1CO0FBQzVCLFNBQVMsdUJBQXVCO0FBb0JoQyxTQUFTLGlCQUFpQjtBQUMxQixTQUFTLDJCQUEyQjtBQUNwQyxTQUFTLGdCQUFnQixpQkFBaUI7QUFDMUMsU0FBUyxTQUFTLFlBQVksTUFBTSxVQUFVLFNBQVMsV0FBVztBQUNsRSxTQUFTLGdCQUFnQjtBQUVsQixNQUFNLGtCQUFrQixDQUFDLFNBQVMsY0FBYyxhQUFhLFVBQVU7QUFDOUUsU0FBUywyQkFBMkI7QUFFN0IsU0FBUyxtQkFBbUIsRUFBRSxTQUFTLE1BQU0sR0FBZ0M7QUFDbEYsU0FBTyxRQUFRLEtBQUssTUFBTyxVQUFVLE1BQVMsS0FBSyxJQUFJLE1BQU07QUFDL0Q7QUFFTyxTQUFTLDBCQUEwQixZQUFtQztBQUMzRSxTQUFPLE9BQU8sZUFBZSxXQUFXLEdBQUcsT0FBTyxVQUFVLENBQUMsTUFBTTtBQUNyRTtBQUVPLFNBQVMsY0FBYyxRQUFtQyxPQUEwQztBQUN6RyxNQUFJLE9BQU8sV0FBVyxZQUFZLE9BQU8sVUFBVSxTQUFVLFFBQU87QUFDcEUsUUFBTSxRQUFRLEtBQUssT0FBTyxRQUFRLFVBQVUsR0FBRyxJQUFJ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QUFDLE1BQU0sTUFBTSxDQUFDO0FBQ2pHLFlBQU0sSUFBSSxNQUFNLG9DQUFvQztBQUFBLEVBQ3hEO0FBQ0EsUUFBTSxXQUFXLFdBQVcsT0FBTyxLQUFLLENBQUMsRUFBRSxNQUFNLE1BQU0sVUFBVSxRQUFRLGFBQWE7QUFDdEYsUUFBTSxRQUFRLFVBQVUsTUFBTTtBQUM5QixRQUFNLGlCQUNKLE9BQU8sU0FBUyxXQUNaLEdBQUcsU0FBUyxLQUFLLGtCQUFrQiwwQkFBMEIsbUJBQW1CLEtBQUssQ0FBQyxDQUFDLEtBQUssT0FBTyxNQUFNLE9BQU8sQ0FBQyxJQUFJLE9BQU8sTUFBTSxLQUFLLENBQUMsT0FDeEk7QUFDTixRQUFNLFFBQVEsQ0FBQyxRQUFRLFFBQVEsY0FBYyxFQUFFLE9BQU8sT0FBTyxFQUFFLEtBQUssR0FBRztBQUN2RSxRQUFNLGdCQUNILFFBQVEsUUFBUSxTQUFTLE1BQzFCLGtCQUFrQixTQUFTLFlBQVksSUFBSSxFQUFFLE1BQU0sR0FBRyxFQUFFLEtBQUssR0FBRyxLQUFLLEdBQUc7QUFBQTtBQUFBLElBQ3hFLGVBQWUsU0FBUyxVQUFVLFVBQVUsVUFBVTtBQUN4RCxRQUFNLFNBQVMsQ0FBQyxPQUFPLFdBQVcsTUFBTSxFQUFFLE9BQU8sT0FBTyxFQUFFLEtBQUssR0FBRztBQUNsRSxrQkFBZ0I7QUFBQSxJQUNkLFNBQVM7QUFBQSxJQUNULE1BQU07QUFBQSxJQUNOLE1BQU0sU0FBUyxZQUFZLElBQUksRUFBRSxNQUFNLEdBQUcsRUFBRSxLQUFLLEdBQUcsS0FBSztBQUFBLElBQ3pEO0FBQUEsSUFDQSxTQUFTLGNBQWMsTUFBTTtBQUFBLElBQzdCLEdBQUksUUFBUSxFQUFFLFVBQVUsY0FBYyxLQUFLLEVBQUUsSUFBSSxDQUFDO0FBQUEsSUFDbEQsR0FBSSxTQUFTLEVBQUUsT0FBTyxJQUFJLENBQUM7QUFBQSxFQUM3QixDQUFDO0FBQ0QsVUFBUSxJQUFJLFlBQVk7QUFDeEIsUUFBTSxhQUFhLFFBQVEsY0FBYyxRQUFRLElBQUk7QUFDckQsTUFBSSxXQUFZLGdCQUFlLFlBQVksZUFBZSxJQUFJO0FBQzlELE1BQUksUUFBUSxpQkFBaUIsTUFBTyxhQUFZLFFBQVEsS0FBSyxVQUFVLFNBQVMsTUFBTSxDQUFDLElBQUksSUFBSTtBQUMvRixTQUFPO0FBQ1Q7QUFFQSxTQUFTLGNBQWMsU0FBNkM7QUFDbEUsU0FBTyxPQUFPO0FBQUEsSUFDWixPQUFPLFFBQVEsT0FBTyxFQUFFLElBQUksQ0FBQyxDQUFDLE1BQU0sTUFBTSxNQUFNO0FBQUEsTUFDOUM7QUFBQSxNQUNBLEVBQUUsR0FBRyxRQUFRLFNBQVMsT0FBTyxXQUFXLEdBQUcsS0FBSyxtQkFBbUIsTUFBTSxFQUFFO0FBQUEsSUFDN0UsQ0FBQztBQUFBLEVBQ0g7QUFDRjsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jb3ZlcmFnZS1zdW1tYXJ5Lm1qcyJ9
