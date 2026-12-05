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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNvdmVyYWdlLXN1bW1hcnkubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHdyaXRlQXRvbWljIH0gZnJvbSBcIi4uLy4uL3J1bnRpbWUvZmlsZS1wdWJsaWNhdGlvbi5tanNcIjtcbmltcG9ydCB7IGVtaXRDaGVja0RldGFpbCB9IGZyb20gXCIuL2NoZWNrLWRldGFpbC1kYXRhLm1qc1wiO1xuaW1wb3J0IHR5cGUgeyBDb3ZlcmFnZU1hcCwgQ292ZXJhZ2VTdW1tYXJ5LCBUb3RhbHMgYXMgSXN0YW5idWxUb3RhbHMgfSBmcm9tIFwiaXN0YW5idWwtbGliLWNvdmVyYWdlXCI7XG4vLyBFbXB0eSBJc3RhbmJ1bCBzdW1tYXJpZXMgdXNlIFwiVW5rbm93blwiIGJlZm9yZSBhbnkgY292ZXJhZ2UgaXMgbWVyZ2VkLlxuZXhwb3J0IHR5cGUgVG90YWxzID0gT21pdDxJc3RhbmJ1bFRvdGFscywgXCJwY3RcIj4gJiB7IHBjdDogbnVtYmVyIHwgXCJVbmtub3duXCIgfTtcbmV4cG9ydCB0eXBlIE1ldHJpY05hbWUgPSBcImxpbmVzXCIgfCBcInN0YXRlbWVudHNcIiB8IFwiZnVuY3Rpb25zXCIgfCBcImJyYW5jaGVzXCI7XG5leHBvcnQgdHlwZSBNZXRyaWNDb3VudHMgPSBQaWNrPFRvdGFscywgXCJjb3ZlcmVkXCIgfCBcInRvdGFsXCI+ICYgeyBza2lwcGVkPzogbnVtYmVyIH07XG5leHBvcnQgdHlwZSBGaWxlU3VtbWFyeSA9IFBhcnRpYWw8UmVjb3JkPE1ldHJpY05hbWUsIE1ldHJpY0NvdW50cz4+O1xuZXhwb3J0IHR5cGUgQ292ZXJhZ2VEZXRhaWxNZXRyaWNzID0gUGFydGlhbDxSZWNvcmQ8TWV0cmljTmFtZSwgVG90YWxzPj47XG5leHBvcnQgdHlwZSBTdW1tYXJ5ID0gUmVjb3JkPHN0cmluZywgRmlsZVN1bW1hcnk+O1xuZXhwb3J0IGludGVyZmFjZSBTdW1tYXJ5T3B0aW9ucyB7XG4gIC8qKiBFbXB0eSB3aGVuIHRoZSBjYXB0dXJlZCB0cmVlIGhhZCBubyBiYXNlbGluZS4gKi9cbiAgY2FwdHVyZWRCYXNlbGluZT86IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgcmV2aXNpb24/OiBzdHJpbmc7XG4gIHJlcG9zaXRvcnk/OiBzdHJpbmc7XG4gIHdyaXRlU3VtbWFyeT86IGJvb2xlYW47XG4gIGpvYlN1bW1hcnk/OiBzdHJpbmc7XG4gIG5vdGljZT86IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgZ3JvdXA/OiAocGF0aDogc3RyaW5nKSA9PiBzdHJpbmc7XG4gIGhlYWRsaW5lR3JvdXA/OiBzdHJpbmc7XG59XG5pbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBjb3ZlcmFnZVJlcG9ydExpbWl0IH0gZnJvbSBcIi4vY292ZXJhZ2UtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyBhcHBlbmRGaWxlU3luYywgbHN0YXRTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGRpcm5hbWUsIGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCByZXNvbHZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBpc1JlY29yZCB9IGZyb20gXCIuLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcblxuZXhwb3J0IGNvbnN0IGNvdmVyYWdlTWV0cmljcyA9IFtcImxpbmVzXCIsIFwic3RhdGVtZW50c1wiLCBcImZ1bmN0aW9uc1wiLCBcImJyYW5jaGVzXCJdIGFzIGNvbnN0O1xuZXhwb3J0IHsgY292ZXJhZ2VTdW1tYXJ5UGF0aCB9IGZyb20gXCIuL2NvdmVyYWdlLWNvbnRyYWN0Lm1qc1wiO1xuXG5leHBvcnQgZnVuY3Rpb24gY292ZXJhZ2VQZXJjZW50YWdlKHsgY292ZXJlZCwgdG90YWwgfTogTWV0cmljQ291bnRzKTogVG90YWxzW1wicGN0XCJdIHtcbiAgcmV0dXJuIHRvdGFsID8gTWF0aC5mbG9vcigoY292ZXJlZCAqIDEwMDAwKSAvIHRvdGFsKSAvIDEwMCA6IFwiVW5rbm93blwiO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZGlzcGxheUNvdmVyYWdlUGVyY2VudGFnZShwZXJjZW50YWdlOiBUb3RhbHNbXCJwY3RcIl0pOiBzdHJpbmcge1xuICByZXR1cm4gdHlwZW9mIHBlcmNlbnRhZ2UgPT09IFwibnVtYmVyXCIgPyBgJHtTdHJpbmcocGVyY2VudGFnZSl9JWAgOiBcInVuYXZhaWxhYmxlXCI7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb3ZlcmFnZURlbHRhKGJlZm9yZTogVG90YWxzW1wicGN0XCJdIHwgdW5kZWZpbmVkLCBhZnRlcjogVG90YWxzW1wicGN0XCJdKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHR5cGVvZiBiZWZvcmUgIT09IFwibnVtYmVyXCIgfHwgdHlwZW9mIGFmdGVyICE9PSBcIm51bWJlclwiKSByZXR1cm4gdW5kZWZpbmVkO1xuICBjb25zdCBkZWx0YSA9IE1hdGgucm91bmQoKGFmdGVyIC0gYmVmb3JlKSAqIDEwMCkgLyAxMDA7XG4gIHJldHVybiBgJHtkZWx0YSA+IDAgPyBcIitcIiA6IFwiXCJ9JHtkZWx0YS50b0ZpeGVkKDIpfSBwcGA7XG59XG5cbmZ1bmN0aW9uIGNvdmVyYWdlQ291bnRzKHsgdG90YWwsIGNvdmVyZWQsIHNraXBwZWQgfTogTWV0cmljQ291bnRzKTogTWV0cmljQ291bnRzIHtcbiAgcmV0dXJuIHsgdG90YWwsIGNvdmVyZWQsIC4uLihza2lwcGVkID8geyBza2lwcGVkIH0gOiB7fSkgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvdmVyYWdlVG90YWxzKHN1bW1hcnk6IFN1bW1hcnksIHBhdGhzID0gT2JqZWN0LmtleXMoc3VtbWFyeSkpOiBGaWxlU3VtbWFyeSB7XG4gIGNvbnN0IHRvdGFsczogRmlsZVN1bW1hcnkgPSB7fTtcbiAgZm9yIChjb25zdCBwYXRoIG9mIHBhdGhzKSB7XG4gICAgY29uc3QgZmlsZSA9IHN1bW1hcnlbcGF0aF07XG4gICAgaWYgKCFmaWxlKSBjb250aW51ZTtcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2YgY292ZXJhZ2VNZXRyaWNzKSB7XG4gICAgICBjb25zdCBjb3VudHMgPSBmaWxlW25hbWVdO1xuICAgICAgaWYgKCFjb3VudHMpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgcHJldmlvdXMgPSB0b3RhbHNbbmFtZV07XG4gICAgICB0b3RhbHNbbmFtZV0gPSBjb3ZlcmFnZUNvdW50cyh7XG4gICAgICAgIGNvdmVyZWQ6IChwcmV2aW91cz8uY292ZXJlZCA/PyAwKSArIGNvdW50cy5jb3ZlcmVkLFxuICAgICAgICB0b3RhbDogKHByZXZpb3VzPy50b3RhbCA/PyAwKSArIGNvdW50cy50b3RhbCxcbiAgICAgICAgc2tpcHBlZDogKHByZXZpb3VzPy5za2lwcGVkID8/IDApICsgKGNvdW50cy5za2lwcGVkID8/IDApLFxuICAgICAgfSk7XG4gICAgfVxuICB9XG4gIHJldHVybiB0b3RhbHM7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ292ZXJhZ2VTdW1tYXJ5KHZhbHVlOiB1bmtub3duKTogU3VtbWFyeSB7XG4gIGlmICghaXNSZWNvcmQodmFsdWUpKSB0aHJvdyBuZXcgRXJyb3IoXCJpbnZhbGlkIGNvdmVyYWdlIHN1bW1hcnlcIik7XG4gIGNvbnN0IGZpbGVzOiBbc3RyaW5nLCBGaWxlU3VtbWFyeV1bXSA9IFtdO1xuICBmb3IgKGNvbnN0IFtmaWxlLCBkYXRhXSBvZiBPYmplY3QuZW50cmllcyh2YWx1ZSkpIHtcbiAgICAvLyBFeGlzdGluZyBjb21taXR0ZWQgYmFzZWxpbmVzIGFuZCB0b29sIHJlcG9ydHMgbWF5IGNhcnJ5IHRoZWlyIG93biBhZ2dyZWdhdGVzIGFuZCBwZXJjZW50YWdlcy5cbiAgICBpZiAoZmlsZSA9PT0gXCJ0b3RhbFwiKSBjb250aW51ZTtcbiAgICBpZiAoIWlzUmVjb3JkKGRhdGEpKSB0aHJvdyBuZXcgRXJyb3IoYGludmFsaWQgY292ZXJhZ2Ugc3VtbWFyeSBmb3IgJHtmaWxlfWApO1xuICAgIGNvbnN0IG1ldHJpY3M6IEZpbGVTdW1tYXJ5ID0ge307XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIGNvdmVyYWdlTWV0cmljcykge1xuICAgICAgY29uc3QgbWV0cmljID0gZGF0YVtuYW1lXTtcbiAgICAgIGlmIChtZXRyaWMgPT09IHVuZGVmaW5lZCkgY29udGludWU7XG4gICAgICBpZiAoXG4gICAgICAgICFpc1JlY29yZChtZXRyaWMpIHx8XG4gICAgICAgIHR5cGVvZiBtZXRyaWMudG90YWwgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKG1ldHJpYy50b3RhbCkgfHxcbiAgICAgICAgbWV0cmljLnRvdGFsIDwgMCB8fFxuICAgICAgICB0eXBlb2YgbWV0cmljLmNvdmVyZWQgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKG1ldHJpYy5jb3ZlcmVkKSB8fFxuICAgICAgICBtZXRyaWMuY292ZXJlZCA8IDAgfHxcbiAgICAgICAgbWV0cmljLmNvdmVyZWQgPiBtZXRyaWMudG90YWwgfHxcbiAgICAgICAgKG1ldHJpYy5za2lwcGVkICE9PSB1bmRlZmluZWQgJiZcbiAgICAgICAgICAodHlwZW9mIG1ldHJpYy5za2lwcGVkICE9PSBcIm51bWJlclwiIHx8ICFOdW1iZXIuaXNTYWZlSW50ZWdlcihtZXRyaWMuc2tpcHBlZCkgfHwgbWV0cmljLnNraXBwZWQgPCAwKSlcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBpbnZhbGlkICR7bmFtZX0gY292ZXJhZ2Ugc3VtbWFyeSBmb3IgJHtmaWxlfWApO1xuICAgICAgbWV0cmljc1tuYW1lXSA9IGNvdmVyYWdlQ291bnRzKHtcbiAgICAgICAgY292ZXJlZDogbWV0cmljLmNvdmVyZWQsXG4gICAgICAgIHRvdGFsOiBtZXRyaWMudG90YWwsXG4gICAgICAgIC4uLih0eXBlb2YgbWV0cmljLnNraXBwZWQgPT09IFwibnVtYmVyXCIgPyB7IHNraXBwZWQ6IG1ldHJpYy5za2lwcGVkIH0gOiB7fSksXG4gICAgICB9KTtcbiAgICB9XG4gICAgZmlsZXMucHVzaChbZmlsZSwgbWV0cmljc10pO1xuICB9XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoZmlsZXMpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplZFN1bW1hcnkobWFwOiBDb3ZlcmFnZU1hcCwgcm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IG1ldHJpY3MgPSAoc3VtbWFyeTogQ292ZXJhZ2VTdW1tYXJ5KTogRmlsZVN1bW1hcnkgPT5cbiAgICBPYmplY3QuZnJvbUVudHJpZXMoY292ZXJhZ2VNZXRyaWNzLm1hcCgobmFtZSkgPT4gW25hbWUsIGNvdmVyYWdlQ291bnRzKHN1bW1hcnlbbmFtZV0pXSkpO1xuICBjb25zdCBmaWxlcyA9IG1hcFxuICAgIC5maWxlcygpXG4gICAgLm1hcCgoZmlsZTogc3RyaW5nKTogW3N0cmluZywgRmlsZVN1bW1hcnldID0+IFtcbiAgICAgIHJlbGF0aXZlKHJvb3QsIGZpbGUpLnNwbGl0KHNlcCkuam9pbihcIi9cIiksXG4gICAgICBtZXRyaWNzKG1hcC5maWxlQ292ZXJhZ2VGb3IoZmlsZSkudG9TdW1tYXJ5KCkpLFxuICAgIF0pO1xuICBmaWxlcy5zb3J0KChbbGVmdF0sIFtyaWdodF0pID0+IChsZWZ0IDwgcmlnaHQgPyAtMSA6IGxlZnQgPiByaWdodCA/IDEgOiAwKSk7XG4gIGlmIChmaWxlcy5zb21lKChbZmlsZV0pID0+IGlzQWJzb2x1dGUoZmlsZSkgfHwgZmlsZSA9PT0gXCIuLlwiIHx8IGZpbGUuc3RhcnRzV2l0aChcIi4uL1wiKSkpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiY292ZXJhZ2Ugc291cmNlIG91dHNpZGUgcmVwb3J0IHJvb3RcIik7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoZmlsZXMpO1xufVxuXG5mdW5jdGlvbiBjb21wYXJlQ292ZXJhZ2UoY3VycmVudDogU3VtbWFyeSwgYmFzZWxpbmU/OiBTdW1tYXJ5LCBncm91cD86IFN1bW1hcnlPcHRpb25zW1wiZ3JvdXBcIl0pIHtcbiAgY29uc3QgdG90YWwgPSB7IGxhYmVsOiBcInRvdGFsXCIsIGJlZm9yZTogYmFzZWxpbmUgJiYgY292ZXJhZ2VUb3RhbHMoYmFzZWxpbmUpLCBhZnRlcjogY292ZXJhZ2VUb3RhbHMoY3VycmVudCkgfTtcbiAgY29uc3QgZmlsZXMgPSBiYXNlbGluZVxuICAgID8gWy4uLm5ldyBTZXQoWy4uLk9iamVjdC5rZXlzKGN1cnJlbnQpLCAuLi5PYmplY3Qua2V5cyhiYXNlbGluZSldKV0uc29ydCgpXG4gICAgOiBPYmplY3Qua2V5cyhjdXJyZW50KTtcbiAgY29uc3QgZ3JvdXBzID0gW3RvdGFsXTtcbiAgaWYgKGdyb3VwKSB7XG4gICAgY29uc3QgYnlHcm91cCA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmdbXT4oKTtcbiAgICBmb3IgKGNvbnN0IHBhdGggb2YgZmlsZXMpIHtcbiAgICAgIGNvbnN0IGxhYmVsID0gZ3JvdXAocGF0aCk7XG4gICAgICBjb25zdCBtZW1iZXJzID0gYnlHcm91cC5nZXQobGFiZWwpO1xuICAgICAgaWYgKG1lbWJlcnMpIG1lbWJlcnMucHVzaChwYXRoKTtcbiAgICAgIGVsc2UgYnlHcm91cC5zZXQobGFiZWwsIFtwYXRoXSk7XG4gICAgfVxuICAgIGZvciAoY29uc3QgW2xhYmVsLCBwYXRoc10gb2YgYnlHcm91cClcbiAgICAgIGdyb3Vwcy5wdXNoKHtcbiAgICAgICAgbGFiZWwsXG4gICAgICAgIGJlZm9yZTogYmFzZWxpbmUgJiYgY292ZXJhZ2VUb3RhbHMoYmFzZWxpbmUsIHBhdGhzKSxcbiAgICAgICAgYWZ0ZXI6IGNvdmVyYWdlVG90YWxzKGN1cnJlbnQsIHBhdGhzKSxcbiAgICAgIH0pO1xuICB9XG4gIGxldCBub3RpY2U6IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgaWYgKGJhc2VsaW5lKSB7XG4gICAgY29uc3QgY29tbW9uOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgYWRkZWQ6IHN0cmluZ1tdID0gW10sXG4gICAgICByZW1vdmVkOiBzdHJpbmdbXSA9IFtdO1xuICAgIGZvciAoY29uc3QgcGF0aCBvZiBmaWxlcykge1xuICAgICAgaWYgKCFPYmplY3QuaGFzT3duKGJhc2VsaW5lLCBwYXRoKSkgYWRkZWQucHVzaChwYXRoKTtcbiAgICAgIGVsc2UgaWYgKCFPYmplY3QuaGFzT3duKGN1cnJlbnQsIHBhdGgpKSByZW1vdmVkLnB1c2gocGF0aCk7XG4gICAgICBlbHNlIGNvbW1vbi5wdXNoKHBhdGgpO1xuICAgIH1cbiAgICBpZiAoYWRkZWQubGVuZ3RoIHx8IHJlbW92ZWQubGVuZ3RoKSB7XG4gICAgICBjb25zdCBiZWZvcmUgPSBjb3ZlcmFnZVRvdGFscyhiYXNlbGluZSwgY29tbW9uKSxcbiAgICAgICAgYWZ0ZXIgPSBjb3ZlcmFnZVRvdGFscyhjdXJyZW50LCBjb21tb24pO1xuICAgICAgY29uc3QgbWV0cmljID0gY292ZXJhZ2VNZXRyaWNzLmZpbmQoKG5hbWUpID0+IGJlZm9yZVtuYW1lXT8udG90YWwgJiYgYWZ0ZXJbbmFtZV0/LnRvdGFsKTtcbiAgICAgIG5vdGljZSA9IGBDb3ZlcmFnZSBmaWxlczogJHtTdHJpbmcoY29tbW9uLmxlbmd0aCl9IGNvbW1vbiwgJHtTdHJpbmcoYWRkZWQubGVuZ3RoKX0gYWRkZWQsICR7U3RyaW5nKHJlbW92ZWQubGVuZ3RoKX0gcmVtb3ZlZC5gO1xuICAgICAgaWYgKG1ldHJpYyAmJiBiZWZvcmVbbWV0cmljXSAmJiBhZnRlclttZXRyaWNdKVxuICAgICAgICBub3RpY2UgKz0gYCBDb21tb24gZmlsZXMsICR7bWV0cmljfTogJHtkaXNwbGF5Q292ZXJhZ2VQZXJjZW50YWdlKGNvdmVyYWdlUGVyY2VudGFnZShiZWZvcmVbbWV0cmljXSkpfSDihpIgJHtkaXNwbGF5Q292ZXJhZ2VQZXJjZW50YWdlKGNvdmVyYWdlUGVyY2VudGFnZShhZnRlclttZXRyaWNdKSl9LmA7XG4gICAgICBpZiAoY29tbW9uLmxlbmd0aCkgZ3JvdXBzLnB1c2goeyBsYWJlbDogXCJDb21tb24gZmlsZXNcIiwgYmVmb3JlLCBhZnRlciB9KTtcbiAgICAgIGlmIChhZGRlZC5sZW5ndGgpIGdyb3Vwcy5wdXNoKHsgbGFiZWw6IFwiQWRkZWQgZmlsZXNcIiwgYmVmb3JlOiB1bmRlZmluZWQsIGFmdGVyOiBjb3ZlcmFnZVRvdGFscyhjdXJyZW50LCBhZGRlZCkgfSk7XG4gICAgICBpZiAocmVtb3ZlZC5sZW5ndGgpIGdyb3Vwcy5wdXNoKHsgbGFiZWw6IFwiUmVtb3ZlZCBmaWxlc1wiLCBiZWZvcmU6IGNvdmVyYWdlVG90YWxzKGJhc2VsaW5lLCByZW1vdmVkKSwgYWZ0ZXI6IHt9IH0pO1xuICAgIH1cbiAgfVxuICByZXR1cm4geyBmaWxlczogYmFzZWxpbmUgPyBmaWxlcyA6IFtdLCBncm91cHMsIHRvdGFsLCBub3RpY2UgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvdmVyYWdlQ2hhbmdlKFxuICBjdXJyZW50OiBTdW1tYXJ5LFxuICBiYXNlbGluZTogU3VtbWFyeSB8IHVuZGVmaW5lZCxcbiAgcmV2aXNpb246IHN0cmluZyxcbiAgY29tcGFyaXNvbiA9IGNvbXBhcmVDb3ZlcmFnZShjdXJyZW50LCBiYXNlbGluZSksXG4pIHtcbiAgY29uc3Qgcm93cyA9IFtcbiAgICBcIiMjIENvdmVyYWdlIGNoYW5nZVwiLFxuICAgIFwiXCIsXG4gICAgYEJhc2VsaW5lOiAke3JldmlzaW9ufWAsXG4gICAgXCJcIixcbiAgICBcInwgU291cmNlIHwgTWV0cmljIHwgQmFzZWxpbmUgfCBDdXJyZW50IHwgQ2hhbmdlIHxcIixcbiAgICBcInwgLS0tIHwgLS0tIHwgLS0tIHwgLS0tIHwgLS0tIHxcIixcbiAgXTtcbiAgY29uc3QgZGlzcGxheSA9IChtZXRyaWM6IE1ldHJpY0NvdW50cyB8IHVuZGVmaW5lZCkgPT5cbiAgICBtZXRyaWNcbiAgICAgID8gYCR7ZGlzcGxheUNvdmVyYWdlUGVyY2VudGFnZShjb3ZlcmFnZVBlcmNlbnRhZ2UobWV0cmljKSl9ICgke1N0cmluZyhtZXRyaWMuY292ZXJlZCl9LyR7U3RyaW5nKG1ldHJpYy50b3RhbCl9KWBcbiAgICAgIDogXCLigJRcIjtcbiAgY29uc3QgY2hhbmdlcyA9IChiZWZvcmU6IE1ldHJpY0NvdW50cyB8IHVuZGVmaW5lZCwgYWZ0ZXI6IE1ldHJpY0NvdW50cyB8IHVuZGVmaW5lZCkgPT4ge1xuICAgIGlmICghYmVmb3JlKSByZXR1cm4gXCJhZGRlZFwiO1xuICAgIGlmICghYWZ0ZXIpIHJldHVybiBcInJlbW92ZWRcIjtcbiAgICByZXR1cm4gY292ZXJhZ2VEZWx0YShjb3ZlcmFnZVBlcmNlbnRhZ2UoYmVmb3JlKSwgY292ZXJhZ2VQZXJjZW50YWdlKGFmdGVyKSkgPz8gXCJ1bmF2YWlsYWJsZVwiO1xuICB9O1xuICBjb25zdCBhcHBlbmQgPSAoZmlsZTogc3RyaW5nLCBwcmlvcjogRmlsZVN1bW1hcnkgfCB1bmRlZmluZWQsIG5leHQ6IEZpbGVTdW1tYXJ5IHwgdW5kZWZpbmVkLCBhZ2dyZWdhdGU6IGJvb2xlYW4pID0+IHtcbiAgICBmb3IgKGNvbnN0IG5hbWUgb2YgY292ZXJhZ2VNZXRyaWNzKSB7XG4gICAgICBjb25zdCBiZWZvcmUgPSBwcmlvcj8uW25hbWVdO1xuICAgICAgY29uc3QgYWZ0ZXIgPSBuZXh0Py5bbmFtZV07XG4gICAgICBpZiAoIWJlZm9yZSAmJiAhYWZ0ZXIpIGNvbnRpbnVlO1xuICAgICAgaWYgKFxuICAgICAgICAhYWdncmVnYXRlICYmXG4gICAgICAgIGJlZm9yZSAmJlxuICAgICAgICBhZnRlciAmJlxuICAgICAgICAoW1wiY292ZXJlZFwiLCBcInRvdGFsXCIsIFwic2tpcHBlZFwiXSBhcyBjb25zdCkuZXZlcnkoKGtleSkgPT4gYmVmb3JlW2tleV0gPT09IGFmdGVyW2tleV0pXG4gICAgICApXG4gICAgICAgIGNvbnRpbnVlO1xuICAgICAgY29uc3Qgc291cmNlID0gZmlsZS5yZXBsYWNlQWxsKFwifFwiLCBcIlxcXFx8XCIpLnJlcGxhY2VBbGwoXCJcXG5cIiwgXCIgXCIpO1xuICAgICAgcm93cy5wdXNoKFxuICAgICAgICBgfCAke3NvdXJjZX0gfCAke25hbWV9IHwgJHtkaXNwbGF5KGJlZm9yZSl9IHwgJHtkaXNwbGF5KGFmdGVyKX0gfCAke2Jhc2VsaW5lID8gY2hhbmdlcyhiZWZvcmUsIGFmdGVyKSA6IFwidW5hdmFpbGFibGVcIn0gfGAsXG4gICAgICApO1xuICAgIH1cbiAgfTtcbiAgZm9yIChjb25zdCB7IGxhYmVsLCBiZWZvcmUsIGFmdGVyIH0gb2YgY29tcGFyaXNvbi5ncm91cHMpIGFwcGVuZChsYWJlbCwgYmVmb3JlLCBhZnRlciwgdHJ1ZSk7XG4gIGZvciAoY29uc3QgZmlsZSBvZiBjb21wYXJpc29uLmZpbGVzKSBhcHBlbmQoZmlsZSwgYmFzZWxpbmU/LltmaWxlXSwgY3VycmVudFtmaWxlXSwgZmFsc2UpO1xuICBpZiAoY29tcGFyaXNvbi5ub3RpY2UpIHJvd3Muc3BsaWNlKDQsIDAsIGNvbXBhcmlzb24ubm90aWNlLCBcIlwiKTtcbiAgaWYgKCFiYXNlbGluZSlcbiAgICByb3dzLnNwbGljZSgyLCAxLCBgTm8gY29tbWl0dGVkIGNvdmVyYWdlIHN1bW1hcnkgaXMgYXZhaWxhYmxlIGF0ICR7cmV2aXNpb259OyBjaGFuZ2VzIGNhbm5vdCBiZSBjb21wYXJlZC5gKTtcbiAgcmV0dXJuIHJvd3Muam9pbihcIlxcblwiKSArIFwiXFxuXCI7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZXBvcnRDb3ZlcmFnZUNoYW5nZShtYXA6IENvdmVyYWdlTWFwLCByb290OiBzdHJpbmcsIG91dHB1dDogc3RyaW5nLCBvcHRpb25zOiBTdW1tYXJ5T3B0aW9ucyA9IHt9KSB7XG4gIHJldHVybiByZXBvcnRTdW1tYXJ5Q2hhbmdlKG5vcm1hbGl6ZWRTdW1tYXJ5KG1hcCwgcm9vdCksIHJvb3QsIG91dHB1dCwgb3B0aW9ucyk7XG59XG5cbi8qKiBBIHN0YWdlZCB0cmVlIG93bnMgY3VycmVudCBmaWxlczsgaXRzIGNoZWNrb3V0IG93bnMgdGhlIGNvbW1pdHRlZCBjb21wYXJpc29uIGJhc2VsaW5lLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNvdmVyYWdlUmVwb3NpdG9yeShyZXBvc2l0b3J5OiBzdHJpbmcpIHtcbiAgcmV0dXJuIHByb2Nlc3MuZW52LldPUktCRU5DSF9FUEhFTUVSQUxfQ0hFQ0tPVVQgPT09IFwiMVwiICYmXG4gICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xPQ0FMX0NPTkZJR19ST09UICYmXG4gICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BST0pFQ1RfUk9PVCAmJlxuICAgIHJlc29sdmUocmVwb3NpdG9yeSkgPT09IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BST0pFQ1RfUk9PVClcbiAgICA/IHByb2Nlc3MuZW52LldPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVFxuICAgIDogcmVwb3NpdG9yeTtcbn1cblxuLyoqIENhcHR1cmUgb25seSByZXZpc2lvbiBtZXRhZGF0YSBiZWZvcmUgYSBzY29wZWQgY292ZXJhZ2UgY29tbWFuZCBsb3NlcyBhY2Nlc3NcbiAqIHRvIEdpdC4gQ29udGVudCBkaWdlc3RzIGluIHRoZSByZXBvcnQgaWRlbnRpZnkgdGhlIGJ5dGVzIGFjdHVhbGx5IG1lYXN1cmVkLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGNvdmVyYWdlQ2hlY2tvdXQocmVwb3NpdG9yeTogc3RyaW5nLCBpbmNsdWRlUGVuZGluZyA9IHRydWUpIHtcbiAgaWYgKCFpbmNsdWRlUGVuZGluZykge1xuICAgIC8vIExvY2FsIGNvdmVyYWdlIG5lZWRzIGEgY2FzZS1yZXN1bHRzIHJldmlzaW9uLCBidXQgb25seSBwdWJsaXNoZWQgbGluZVxuICAgIC8vIGV2aWRlbmNlIHJlY29yZHMgd29ya3RyZWUgc3RhdHVzLiBBdm9pZCB0cmF2ZXJzaW5nIHRoZSBlbnRpcmUgY2hlY2tvdXQuXG4gICAgY29uc3QgaGVhZCA9IHNwYXduU3luYyhcImdpdFwiLCBbXCJyZXYtcGFyc2VcIiwgXCItLXZlcmlmeVwiLCBcIi0tcXVpZXRcIiwgXCJIRUFEXCJdLCB7XG4gICAgICBjd2Q6IGNvdmVyYWdlUmVwb3NpdG9yeShyZXBvc2l0b3J5KSxcbiAgICAgIGVuY29kaW5nOiBcInV0ZjhcIixcbiAgICB9KTtcbiAgICByZXR1cm4geyBjaGVja291dDogaGVhZC5zdGF0dXMgPT09IDAgPyBoZWFkLnN0ZG91dC50cmltKCkgOiBudWxsLCBwZW5kaW5nOiBudWxsIH07XG4gIH1cbiAgY29uc3Qgc3RhdHVzID0gc3Bhd25TeW5jKFxuICAgIFwiZ2l0XCIsXG4gICAgW1wiLS1uby1vcHRpb25hbC1sb2Nrc1wiLCBcInN0YXR1c1wiLCBcIi0tcG9yY2VsYWluPXYyXCIsIFwiLS1icmFuY2hcIiwgXCItLW5vLWFoZWFkLWJlaGluZFwiLCBcIi0tdW50cmFja2VkLWZpbGVzPW5vcm1hbFwiXSxcbiAgICB7IGN3ZDogY292ZXJhZ2VSZXBvc2l0b3J5KHJlcG9zaXRvcnkpLCBlbmNvZGluZzogXCJ1dGY4XCIgfSxcbiAgKTtcbiAgaWYgKHN0YXR1cy5zdGF0dXMgIT09IDApIHJldHVybiB7IGNoZWNrb3V0OiBudWxsLCBwZW5kaW5nOiBudWxsIH07XG4gIHJldHVybiB7XG4gICAgY2hlY2tvdXQ6IC9eIyBicmFuY2hcXC5vaWQgKFswLTlhLWZdKykkL20uZXhlYyhzdGF0dXMuc3Rkb3V0KT8uWzFdID8/IG51bGwsXG4gICAgcGVuZGluZzogL15bMTJ1P10gL20udGVzdChzdGF0dXMuc3Rkb3V0KSxcbiAgfTtcbn1cblxuLy8gU3RhbmRhbG9uZSBzb3VyY2UgZXhwb3J0cyBoYXZlIG5vIGJhc2VsaW5lLiBDaGVjayBvbiBmYWlsdXJlIG9ubHksIHdpdGhvdXRcbi8vIHJlbHlpbmcgb24gdGhlIHdvcmRpbmcgb2YgYSBwYXJ0aWN1bGFyIEdpdCB2ZXJzaW9uIG9yIGxvY2FsZS5cbmZ1bmN0aW9uIGhhc0NoZWNrb3V0KHJvb3Q6IHN0cmluZykge1xuICBpZiAocHJvY2Vzcy5lbnYuR0lUX0RJUikgcmV0dXJuIHRydWU7XG4gIGZvciAobGV0IGRpciA9IHJlc29sdmUocm9vdCk7IDsgZGlyID0gZGlybmFtZShkaXIpKSB7XG4gICAgaWYgKGxzdGF0U3luYyhqb2luKGRpciwgXCIuZ2l0XCIpLCB7IHRocm93SWZOb0VudHJ5OiBmYWxzZSB9KSkgcmV0dXJuIHRydWU7XG4gICAgaWYgKGRpciA9PT0gZGlybmFtZShkaXIpKSByZXR1cm4gZmFsc2U7XG4gIH1cbn1cblxuLyoqIEJhdGNoIGZyYW1pbmcgZGlzdGluZ3Vpc2hlcyBhbiBhYnNlbnQgYmFzZWxpbmUgZnJvbSBhIGZhaWxlZCBHaXQgcmVhZC4gKi9cbmZ1bmN0aW9uIGNvbW1pdHRlZFN1bW1hcnkocm9vdDogc3RyaW5nLCByZXZpc2lvbjogc3RyaW5nLCBwYXRoOiBzdHJpbmcpIHtcbiAgY29uc3QgcmVxdWVzdCA9IHJldmlzaW9uICsgXCI6XCIgKyBwYXRoO1xuICBpZiAoL1tcXHJcXG5cXDBdLy50ZXN0KHJlcXVlc3QpKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIGNvdmVyYWdlIHN1bW1hcnkgcGF0aFwiKTtcbiAgY29uc3QgZ2l0ID0gc3Bhd25TeW5jKFwiZ2l0XCIsIFtcIi1DXCIsIHJvb3QsIFwiY2F0LWZpbGVcIiwgXCItLWJhdGNoXCJdLCB7XG4gICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCBHSVRfTk9fTEFaWV9GRVRDSDogXCIxXCIgfSxcbiAgICBpbnB1dDogcmVxdWVzdCArIFwiXFxuXCIsXG4gICAgbWF4QnVmZmVyOiBjb3ZlcmFnZVJlcG9ydExpbWl0ICsgNDA5NixcbiAgfSk7XG4gIGlmICgoZ2l0LmVycm9yIHx8IGdpdC5zdGF0dXMgIT09IDApICYmICFoYXNDaGVja291dChyb290KSkgcmV0dXJuO1xuICBpZiAoZ2l0LmVycm9yIHx8IGdpdC5zdGF0dXMgIT09IDApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ2Fubm90IHJlYWQgY29tbWl0dGVkIGNvdmVyYWdlIHN1bW1hcnkgYXQgXCIgKyByZXF1ZXN0LCB7XG4gICAgICBjYXVzZTogZ2l0LmVycm9yID8/IG5ldyBFcnJvcihnaXQuc3RkZXJyLnRvU3RyaW5nKCkudHJpbSgpKSxcbiAgICB9KTtcbiAgY29uc3QgZW5kID0gZ2l0LnN0ZG91dC5pbmRleE9mKDEwKTtcbiAgY29uc3QgaGVhZGVyID0gZ2l0LnN0ZG91dC50b1N0cmluZyhcInV0ZjhcIiwgMCwgZW5kKTtcbiAgaWYgKGhlYWRlciA9PT0gcmVxdWVzdCArIFwiIG1pc3NpbmdcIikgcmV0dXJuO1xuICBjb25zdCBzaXplID0gTnVtYmVyKC9eW2EtZjAtOV0rIGJsb2IgKFxcZCspJC8uZXhlYyhoZWFkZXIpPy5bMV0pO1xuICBpZiAoc2l6ZSA+IGNvdmVyYWdlUmVwb3J0TGltaXQgfHwgc2l6ZSAhPT0gZ2l0LnN0ZG91dC5sZW5ndGggLSBlbmQgLSAyKVxuICAgIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgb3Igb3ZlcnNpemVkIGNvbW1pdHRlZCBjb3ZlcmFnZSBzdW1tYXJ5XCIpO1xuICByZXR1cm4gZ2l0LnN0ZG91dC50b1N0cmluZyhcInV0ZjhcIiwgZW5kICsgMSwgZ2l0LnN0ZG91dC5sZW5ndGggLSAxKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlcG9ydFN1bW1hcnlDaGFuZ2UoY3VycmVudDogU3VtbWFyeSwgcm9vdDogc3RyaW5nLCBvdXRwdXQ6IHN0cmluZywgb3B0aW9uczogU3VtbWFyeU9wdGlvbnMgPSB7fSkge1xuICBjb25zdCByZXZpc2lvbiA9IG9wdGlvbnMucmV2aXNpb24gPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPVkVSQUdFX0JBU0UgPz8gXCJIRUFEXCI7XG4gIGlmICghcmV2aXNpb24gfHwgcmV2aXNpb24uc3RhcnRzV2l0aChcIi1cIikgfHwgL1tcXHJcXG46XS8udGVzdChyZXZpc2lvbikpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiaW52YWxpZCBjb3ZlcmFnZSBiYXNlbGluZSByZXZpc2lvblwiKTtcbiAgY29uc3QgcmVwb3NpdG9yeSA9IG9wdGlvbnMucmVwb3NpdG9yeSA/PyByb290O1xuICBjb25zdCBwYXRoID0gcmVsYXRpdmUocmVwb3NpdG9yeSwgb3V0cHV0KS5zcGxpdChzZXApLmpvaW4oXCIvXCIpO1xuICBjb25zdCBjb21taXR0ZWQgPVxuICAgIG9wdGlvbnMuY2FwdHVyZWRCYXNlbGluZSAhPT0gdW5kZWZpbmVkXG4gICAgICA/IG9wdGlvbnMuY2FwdHVyZWRCYXNlbGluZSB8fCB1bmRlZmluZWRcbiAgICAgIDogY29tbWl0dGVkU3VtbWFyeShjb3ZlcmFnZVJlcG9zaXRvcnkocmVwb3NpdG9yeSksIHJldmlzaW9uLCBwYXRoKTtcbiAgY29uc3QgYmFzZWxpbmUgPSBjb21taXR0ZWQgPT09IHVuZGVmaW5lZCA/IHVuZGVmaW5lZCA6IHJlYWRDb3ZlcmFnZVN1bW1hcnkoSlNPTi5wYXJzZShjb21taXR0ZWQpKTtcbiAgY29uc3QgY29tcGFyaXNvbiA9IGNvbXBhcmVDb3ZlcmFnZShjdXJyZW50LCBiYXNlbGluZSwgb3B0aW9ucy5ncm91cCk7XG4gIGNvbnN0IHsgYmVmb3JlOiB0b3RhbCwgYWZ0ZXI6IGFjdHVhbCB9ID0gY29tcGFyaXNvbi50b3RhbDtcbiAgaWYgKHRvdGFsKSB7XG4gICAgaWYgKCFPYmplY3Qua2V5cyh0b3RhbCkubGVuZ3RoIHx8IGNvdmVyYWdlTWV0cmljcy5zb21lKChtZXRyaWMpID0+IGFjdHVhbFttZXRyaWNdICYmICF0b3RhbFttZXRyaWNdKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcImludmFsaWQgY29tbWl0dGVkIGNvdmVyYWdlIHN1bW1hcnlcIik7XG4gIH1cbiAgY29uc3QgaGVhZGxpbmUgPSBjb21wYXJpc29uLmdyb3Vwcy5maW5kKCh7IGxhYmVsIH0pID0+IGxhYmVsID09PSBvcHRpb25zLmhlYWRsaW5lR3JvdXApO1xuICBjb25zdCBsaW5lcyA9IGhlYWRsaW5lPy5hZnRlci5saW5lcztcbiAgY29uc3QgaGVhZGxpbmVOb3RpY2UgPVxuICAgIGxpbmVzPy50b3RhbCAmJiBoZWFkbGluZVxuICAgICAgPyBgJHtoZWFkbGluZS5sYWJlbH0gbGluZSBjb3ZlcmFnZSAke2Rpc3BsYXlDb3ZlcmFnZVBlcmNlbnRhZ2UoY292ZXJhZ2VQZXJjZW50YWdlKGxpbmVzKSl9ICgke1N0cmluZyhsaW5lcy5jb3ZlcmVkKX0vJHtTdHJpbmcobGluZXMudG90YWwpfSkuYFxuICAgICAgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IG5vdGVzID0gW29wdGlvbnMubm90aWNlLCBoZWFkbGluZU5vdGljZV0uZmlsdGVyKEJvb2xlYW4pLmpvaW4oXCIgXCIpO1xuICBjb25zdCBwcmVzZW50YXRpb24gPVxuICAgIChub3RlcyA/IG5vdGVzICsgXCJcXG5cXG5cIiA6IFwiXCIpICtcbiAgICBgQ292ZXJhZ2Ugcm9vdDogJHtyZWxhdGl2ZShyZXBvc2l0b3J5LCByb290KS5zcGxpdChzZXApLmpvaW4oXCIvXCIpIHx8IFwiLlwifVxcblxcbmAgK1xuICAgIGNvdmVyYWdlQ2hhbmdlKGN1cnJlbnQsIGJhc2VsaW5lLCByZXZpc2lvbiwgY29tcGFyaXNvbik7XG4gIGNvbnN0IG5vdGljZSA9IFtub3RlcywgY29tcGFyaXNvbi5ub3RpY2VdLmZpbHRlcihCb29sZWFuKS5qb2luKFwiIFwiKTtcbiAgZW1pdENoZWNrRGV0YWlsKHtcbiAgICB2ZXJzaW9uOiAxLFxuICAgIGtpbmQ6IFwiY292ZXJhZ2VcIixcbiAgICByb290OiByZWxhdGl2ZShyZXBvc2l0b3J5LCByb290KS5zcGxpdChzZXApLmpvaW4oXCIvXCIpIHx8IFwiLlwiLFxuICAgIHJldmlzaW9uLFxuICAgIGN1cnJlbnQ6IGRldGFpbE1ldHJpY3MoYWN0dWFsKSxcbiAgICAuLi4odG90YWwgPyB7IGJhc2VsaW5lOiBkZXRhaWxNZXRyaWNzKHRvdGFsKSB9IDoge30pLFxuICAgIC4uLihub3RpY2UgPyB7IG5vdGljZSB9IDoge30pLFxuICB9KTtcbiAgY29uc29sZS5sb2cocHJlc2VudGF0aW9uKTtcbiAgY29uc3Qgam9iU3VtbWFyeSA9IG9wdGlvbnMuam9iU3VtbWFyeSA/PyBwcm9jZXNzLmVudi5HSVRIVUJfU1RFUF9TVU1NQVJZO1xuICBpZiAoam9iU3VtbWFyeSkgYXBwZW5kRmlsZVN5bmMoam9iU3VtbWFyeSwgcHJlc2VudGF0aW9uICsgXCJcXG5cIik7XG4gIGlmIChvcHRpb25zLndyaXRlU3VtbWFyeSAhPT0gZmFsc2UpIHdyaXRlQXRvbWljKG91dHB1dCwgSlNPTi5zdHJpbmdpZnkoY3VycmVudCwgbnVsbCwgMikgKyBcIlxcblwiKTtcbiAgcmV0dXJuIGN1cnJlbnQ7XG59XG5cbmZ1bmN0aW9uIGRldGFpbE1ldHJpY3Moc3VtbWFyeTogRmlsZVN1bW1hcnkpOiBDb3ZlcmFnZURldGFpbE1ldHJpY3Mge1xuICByZXR1cm4gT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgIE9iamVjdC5lbnRyaWVzKHN1bW1hcnkpLm1hcCgoW25hbWUsIGNvdW50c10pID0+IFtcbiAgICAgIG5hbWUsXG4gICAgICB7IC4uLmNvdW50cywgc2tpcHBlZDogY291bnRzLnNraXBwZWQgPz8gMCwgcGN0OiBjb3ZlcmFnZVBlcmNlbnRhZ2UoY291bnRzKSB9LFxuICAgIF0pLFxuICApO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyx1QkFBdUI7QUFvQmhDLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQVMsZ0JBQWdCLGlCQUFpQjtBQUMxQyxTQUFTLFNBQVMsWUFBWSxNQUFNLFVBQVUsU0FBUyxXQUFXO0FBQ2xFLFNBQVMsZ0JBQWdCO0FBRWxCLE1BQU0sa0JBQWtCLENBQUMsU0FBUyxjQUFjLGFBQWEsVUFBVTtBQUM5RSxTQUFTLDJCQUEyQjtBQUU3QixTQUFTLG1CQUFtQixFQUFFLFNBQVMsTUFBTSxHQUFnQztBQUNsRixTQUFPLFFBQVEsS0FBSyxNQUFPLFVBQVUsTUFBUyxLQUFLLElBQUksTUFBTTtBQUMvRDtBQUVPLFNBQVMsMEJBQTBCLFlBQW1DO0FBQzNFLFNBQU8sT0FBTyxlQUFlLFdBQVcsR0FBRyxPQUFPLFVBQVUsQ0FBQyxNQUFNO0FBQ3JFO0FBRU8sU0FBUyxjQUFjLFFBQW1DLE9BQTBDO0FBQ3pHLE1BQUksT0FBTyxXQUFXLFlBQVksT0FBTyxVQUFVLFNBQVUsUUFBTztBQUNwRSxRQUFNLFFBQVEsS0FBSyxPQUFPLFFBQVEsVUFBVSxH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TSxLQUFLLENBQUMsTUFBTSxNQUFNLENBQUM7QUFDakcsWUFBTSxJQUFJLE1BQU0sb0NBQW9DO0FBQUEsRUFDeEQ7QUFDQSxRQUFNLFdBQVcsV0FBVyxPQUFPLEtBQUssQ0FBQyxFQUFFLE1BQU0sTUFBTSxVQUFVLFFBQVEsYUFBYTtBQUN0RixRQUFNLFFBQVEsVUFBVSxNQUFNO0FBQzlCLFFBQU0saUJBQ0osT0FBTyxTQUFTLFdBQ1osR0FBRyxTQUFTLEtBQUssa0JBQWtCLDBCQUEwQixtQkFBbUIsS0FBSyxDQUFDLENBQUMsS0FBSyxPQUFPLE1BQU0sT0FBTyxDQUFDLElBQUksT0FBTyxNQUFNLEtBQUssQ0FBQyxPQUN4STtBQUNOLFFBQU0sUUFBUSxDQUFDLFFBQVEsUUFBUSxjQUFjLEVBQUUsT0FBTyxPQUFPLEVBQUUsS0FBSyxHQUFHO0FBQ3ZFLFFBQU0sZ0JBQ0gsUUFBUSxRQUFRLFNBQVMsTUFDMUIsa0JBQWtCLFNBQVMsWUFBWSxJQUFJLEVBQUUsTUFBTSxHQUFHLEVBQUUsS0FBSyxHQUFHLEtBQUssR0FBRztBQUFBO0FBQUEsSUFDeEUsZUFBZSxTQUFTLFVBQVUsVUFBVSxVQUFVO0FBQ3hELFFBQU0sU0FBUyxDQUFDLE9BQU8sV0FBVyxNQUFNLEVBQUUsT0FBTyxPQUFPLEVBQUUsS0FBSyxHQUFHO0FBQ2xFLGtCQUFnQjtBQUFBLElBQ2QsU0FBUztBQUFBLElBQ1QsTUFBTTtBQUFBLElBQ04sTUFBTSxTQUFTLFlBQVksSUFBSSxFQUFFLE1BQU0sR0FBRyxFQUFFLEtBQUssR0FBRyxLQUFLO0FBQUEsSUFDekQ7QUFBQSxJQUNBLFNBQVMsY0FBYyxNQUFNO0FBQUEsSUFDN0IsR0FBSSxRQUFRLEVBQUUsVUFBVSxjQUFjLEtBQUssRUFBRSxJQUFJLENBQUM7QUFBQSxJQUNsRCxHQUFJLFNBQVMsRUFBRSxPQUFPLElBQUksQ0FBQztBQUFBLEVBQzdCLENBQUM7QUFDRCxVQUFRLElBQUksWUFBWTtBQUN4QixRQUFNLGFBQWEsUUFBUSxjQUFjLFFBQVEsSUFBSTtBQUNyRCxNQUFJLFdBQVksZ0JBQWUsWUFBWSxlQUFlLElBQUk7QUFDOUQsTUFBSSxRQUFRLGlCQUFpQixNQUFPLGFBQVksUUFBUSxLQUFLLFVBQVUsU0FBUyxNQUFNLENBQUMsSUFBSSxJQUFJO0FBQy9GLFNBQU87QUFDVDtBQUVBLFNBQVMsY0FBYyxTQUE2QztBQUNsRSxTQUFPLE9BQU87QUFBQSxJQUNaLE9BQU8sUUFBUSxPQUFPLEVBQUUsSUFBSSxDQUFDLENBQUMsTUFBTSxNQUFNLE1BQU07QUFBQSxNQUM5QztBQUFBLE1BQ0EsRUFBRSxHQUFHLFFBQVEsU0FBUyxPQUFPLFdBQVcsR0FBRyxLQUFLLG1CQUFtQixNQUFNLEVBQUU7QUFBQSxJQUM3RSxDQUFDO0FBQUEsRUFDSDtBQUNGOyIsIm5hbWVzIjpbXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NvdmVyYWdlLXN1bW1hcnkubWpzIn0=
