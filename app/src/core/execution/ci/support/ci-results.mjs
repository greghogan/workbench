// Generated from ci-results.mts; edit the TypeScript source.
import { writeDiagnosticText } from "../../../diagnostics/diagnostics.mjs";
import { appendBrowserTimings } from "./ci-browser-timings.mjs";
import { describeError } from "../../../diagnostics/diagnostic-errors.mjs";
import { isRecord as object } from "../../../runtime/values.mjs";
const consumerPhases = ["consumer prepare", "consumer check", "consumer cleanup"];
function recordCIPhase(timings, phase, started) {
  timings.push({ phase, milliseconds: Math.round(performance.now() - started) });
}
async function measureCIPhase(timings, phase, action) {
  const started = performance.now();
  try {
    return await action();
  } finally {
    recordCIPhase(timings, phase, started);
  }
}
async function reportConsumerPhase(run, phase, execute) {
  const outcomes = run.consumer ??= {};
  try {
    const result = await measureCIPhase(run.timings ??= [], phase, execute);
    outcomes[phase] = "passed";
    return result;
  } catch (failure) {
    outcomes[phase] = "failed";
    throw failure;
  }
}
function consumerPhaseSummary(run) {
  return consumerPhases.filter(
    (phase) => phase === "consumer check" || Object.hasOwn(run.consumer ?? {}, "consumer prepare") || Object.hasOwn(run.consumer ?? {}, "consumer cleanup")
  ).map((phase) => `- ${phase}: ${run.consumer?.[phase] ?? "did not start"}`);
}
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { collectReports, reportState } from "./ci-reports.mjs";
const errorMessage = describeError;
const reportDirectory = (reports, id) => join(reports, createHash("sha256").update(id).digest("hex").slice(0, 24));
function createRunReport(ids, reports) {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error("CI requires unique selected target IDs");
  return {
    version: 1,
    targets: ids.map((id) => ({
      id,
      success: false,
      error: "Target was not executed",
      report: reportDirectory(reports, id)
    })),
    errors: []
  };
}
function parseRunReport(value, ids, reports) {
  const text = (entry) => typeof entry === "string" && entry.length > 0;
  const keys = (entry, allowed) => Object.keys(entry).every((key) => allowed.includes(key));
  function invalid() {
    throw new Error("Container produced invalid target results");
  }
  const outcomeKeys = ["success", "error", "report", "started", "finished"];
  const outcome = (result) => {
    const { success, error, report, started, finished } = result;
    const timestamp = (value2) => text(value2) && Number.isFinite(Date.parse(value2)) && new Date(value2).toISOString() === value2.replace(/(T[0-9]{2}:[0-9]{2}:[0-9]{2})Z$/, "$1.000Z");
    if (typeof success !== "boolean" || !text(report)) invalid();
    if (success ? error !== void 0 || !timestamp(started) || !timestamp(finished) : !text(error)) invalid();
    if (started !== void 0 && !timestamp(started)) invalid();
    if (finished !== void 0 && (!timestamp(started) || !timestamp(finished) || Date.parse(finished) < Date.parse(started)))
      invalid();
    return {
      success,
      report,
      ...typeof error === "string" ? { error } : {},
      ...started === void 0 ? {} : { started },
      ...finished === void 0 ? {} : { finished }
    };
  };
  if (!object(value) || !keys(value, ["version", "targets", "errors", "timings", "consumer"]) || value.version !== 1 || !Array.isArray(value.targets) || !Array.isArray(value.errors))
    invalid();
  const seen = /* @__PURE__ */ new Set();
  const targets = [];
  for (const result of value.targets) {
    if (!object(result) || !keys(result, ["id", "partitions", ...outcomeKeys]) || !text(result.id) || !ids.includes(result.id) || seen.has(result.id))
      invalid();
    const id = result.id;
    seen.add(id);
    const target = { id, ...outcome(result), report: reportDirectory(reports, id) };
    if (result.partitions !== void 0) {
      const partitions = result.partitions;
      if (!Array.isArray(partitions) || !partitions.length || partitions.length > 2) invalid();
      target.partitions = partitions.map((phase, index) => {
        if (!object(phase) || !keys(phase, ["network", "checks", ...outcomeKeys]) || phase.network !== "offline" && phase.network !== "online" || partitions.length === 2 && phase.network !== (index === 0 ? "offline" : "online") || !Array.isArray(phase.checks) || !phase.checks.length || new Set(phase.checks).size !== phase.checks.length || !phase.checks.every(text))
          invalid();
        const network = phase.network;
        const directory = ids.length === 1 ? target.report : reports;
        return {
          ...outcome(phase),
          network,
          checks: phase.checks,
          report: reportDirectory(join(directory, network), id)
        };
      });
      if (target.success && target.partitions.some((phase) => !phase.success)) invalid();
    }
    targets.push(target);
  }
  if (seen.size !== ids.length) invalid();
  const errors = [];
  for (const error of value.errors) {
    if (!object(error) || !keys(error, ["phase", "message"]) || !text(error.phase) || !text(error.message)) invalid();
    errors.push({ phase: error.phase, message: error.message });
  }
  let timings;
  if (value.timings !== void 0) {
    if (!Array.isArray(value.timings)) invalid();
    timings = value.timings.map((entry) => {
      if (!object(entry) || !keys(entry, ["phase", "milliseconds"]) || !text(entry.phase) || typeof entry.milliseconds !== "number" || !Number.isSafeInteger(entry.milliseconds) || entry.milliseconds < 0)
        invalid();
      return { phase: entry.phase, milliseconds: entry.milliseconds };
    });
  }
  let consumer;
  if (value.consumer !== void 0) {
    if (!object(value.consumer) || !keys(value.consumer, [...consumerPhases])) invalid();
    consumer = {};
    for (const phase of consumerPhases) {
      if (!Object.hasOwn(value.consumer, phase)) continue;
      const state = value.consumer[phase];
      if (state !== "passed" && state !== "failed") invalid();
      consumer[phase] = state;
    }
  }
  return {
    version: 1,
    targets,
    errors,
    ...consumer ? { consumer } : {},
    ...timings === void 0 ? {} : { timings }
  };
}
function writeRunReport(path, report) {
  const temporary = `${path}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(report, null, 2));
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
function targetReporter(run, id, coverage) {
  const result = run.targets.find((entry) => entry.id === id);
  if (!result) throw new Error(`Unselected CI target: ${id}`);
  let before;
  return {
    begin: () => {
      result.started = (/* @__PURE__ */ new Date()).toISOString();
      result.success = false;
      delete result.error;
      mkdirSync(result.report, { recursive: true });
      before = reportState(coverage);
      return result.report;
    },
    pass: () => {
      result.success = true;
    },
    fail: (error) => {
      result.success = false;
      result.error = errorMessage(error);
      if (before === void 0) run.errors.push({ phase: `reports:${id}`, message: result.error });
      writeDiagnosticText(`${id}: ${result.error}`);
    },
    finish: () => {
      if (before !== void 0) {
        try {
          collectReports(coverage, join(result.report, "coverage"), before, true);
          appendBrowserTimings(join(result.report, "coverage"), id);
        } catch (error) {
          const message = errorMessage(error);
          run.errors.push({ phase: `reports:${id}`, message });
          result.success = false;
          result.error = [result.error, `Report collection failed: ${message}`].filter(Boolean).join("; ");
        }
      }
      result.finished = (/* @__PURE__ */ new Date()).toISOString();
    }
  };
}
function runReportedTarget(run, id, coverage, action) {
  const attempt = targetReporter(run, id, coverage);
  try {
    action(attempt.begin());
    attempt.pass();
  } catch (error) {
    attempt.fail(error);
  } finally {
    attempt.finish();
  }
}
async function runReportedTargetAsync(run, id, coverage, action) {
  const attempt = targetReporter(run, id, coverage);
  try {
    await action(attempt.begin());
    attempt.pass();
  } catch (error) {
    attempt.fail(error);
  } finally {
    attempt.finish();
  }
}
function runSucceeded(run) {
  return (!run.consumer || run.consumer["consumer check"] === "passed" && !Object.values(run.consumer).includes("failed") && (run.consumer["consumer prepare"] === void 0 || run.consumer["consumer cleanup"] === "passed")) && !run.errors.length && run.targets.length > 0 && run.targets.every((target) => target.success);
}
function targetDurations(run) {
  return run.targets.flatMap(({ id, started, finished }) => {
    if (!started || !finished) return [];
    const milliseconds = Date.parse(finished) - Date.parse(started);
    return Number.isFinite(milliseconds) && milliseconds >= 0 ? [{ id, milliseconds }] : [];
  }).sort((a, b) => b.milliseconds - a.milliseconds || a.id.localeCompare(b.id));
}
function runFailures(result) {
  return [
    ...result.targets.filter((target) => !target.success).map((target) => `${target.id}: ${target.error ?? "operation failed"}; reports: ${target.report}`),
    ...result.errors.map(({ phase, message }) => `${phase}: ${message}`)
  ];
}
function runSummary(run, reports) {
  const passed = run.targets.filter((target) => target.success).length;
  const longest = targetDurations(run)[0];
  const detail = longest && run.targets.length > 1 ? " Longest target: " + longest.id.replace(/[^a-zA-Z0-9_.+/-]/g, "_") + " (" + (longest.milliseconds / 1e3).toFixed(1) + " s)." : "";
  return `Local CI: ${String(passed)}/${String(run.targets.length)} Linux x64 targets passed; ${String(run.errors.length)} infrastructure errors. Reports: ${reports}${detail}`;
}
export {
  consumerPhaseSummary,
  createRunReport,
  errorMessage,
  measureCIPhase,
  parseRunReport,
  recordCIPhase,
  reportConsumerPhase,
  reportDirectory,
  runFailures,
  runReportedTarget,
  runReportedTargetAsync,
  runSucceeded,
  runSummary,
  targetDurations,
  writeRunReport
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJlc3VsdHMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHdyaXRlRGlhZ25vc3RpY1RleHQgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpY3MubWpzXCI7XG5pbXBvcnQgeyBhcHBlbmRCcm93c2VyVGltaW5ncyB9IGZyb20gXCIuL2NpLWJyb3dzZXItdGltaW5ncy5tanNcIjtcbmltcG9ydCB7IGRlc2NyaWJlRXJyb3IgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5pbXBvcnQgeyBpc1JlY29yZCBhcyBvYmplY3QgfSBmcm9tIFwiLi4vLi4vLi4vcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbnRlcmZhY2UgQ2hlY2tPdXRjb21lIHtcbiAgc3VjY2VzczogYm9vbGVhbjtcbiAgZXJyb3I/OiBzdHJpbmc7XG4gIHJlcG9ydDogc3RyaW5nO1xuICBzdGFydGVkPzogc3RyaW5nO1xuICBmaW5pc2hlZD86IHN0cmluZztcbn1cbmV4cG9ydCBpbnRlcmZhY2UgVGFyZ2V0UmVzdWx0IGV4dGVuZHMgQ2hlY2tPdXRjb21lIHtcbiAgaWQ6IHN0cmluZztcbiAgcGFydGl0aW9ucz86IChDaGVja091dGNvbWUgJiB7IG5ldHdvcms6IFwib2ZmbGluZVwiIHwgXCJvbmxpbmVcIjsgY2hlY2tzOiBzdHJpbmdbXSB9KVtdO1xufVxuZXhwb3J0IGludGVyZmFjZSBJbmZyYXN0cnVjdHVyZUVycm9yIHtcbiAgcGhhc2U6IHN0cmluZztcbiAgbWVzc2FnZTogc3RyaW5nO1xufVxuY29uc3QgY29uc3VtZXJQaGFzZXMgPSBbXCJjb25zdW1lciBwcmVwYXJlXCIsIFwiY29uc3VtZXIgY2hlY2tcIiwgXCJjb25zdW1lciBjbGVhbnVwXCJdIGFzIGNvbnN0O1xuZXhwb3J0IHR5cGUgQ29uc3VtZXJQaGFzZSA9ICh0eXBlb2YgY29uc3VtZXJQaGFzZXMpW251bWJlcl07XG50eXBlIFBoYXNlT3V0Y29tZSA9IFwicGFzc2VkXCIgfCBcImZhaWxlZFwiO1xuZXhwb3J0IGludGVyZmFjZSBSdW5SZXBvcnQge1xuICB2ZXJzaW9uOiAxO1xuICB0YXJnZXRzOiBUYXJnZXRSZXN1bHRbXTtcbiAgZXJyb3JzOiBJbmZyYXN0cnVjdHVyZUVycm9yW107XG4gIHRpbWluZ3M/OiBDSVBoYXNlVGltaW5nW107XG4gIGNvbnN1bWVyPzogUGFydGlhbDxSZWNvcmQ8Q29uc3VtZXJQaGFzZSwgUGhhc2VPdXRjb21lPj47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ0lQaGFzZVRpbWluZyB7XG4gIHBoYXNlOiBzdHJpbmc7XG4gIG1pbGxpc2Vjb25kczogbnVtYmVyO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVjb3JkQ0lQaGFzZSh0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIHN0YXJ0ZWQ6IG51bWJlcik6IHZvaWQge1xuICB0aW1pbmdzLnB1c2goeyBwaGFzZSwgbWlsbGlzZWNvbmRzOiBNYXRoLnJvdW5kKHBlcmZvcm1hbmNlLm5vdygpIC0gc3RhcnRlZCkgfSk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBtZWFzdXJlQ0lQaGFzZTxUPih0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIGFjdGlvbjogKCkgPT4gUHJvbWlzZTxUPik6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdGFydGVkID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gIHRyeSB7XG4gICAgcmV0dXJuIGF3YWl0IGFjdGlvbigpO1xuICB9IGZpbmFsbHkge1xuICAgIHJlY29yZENJUGhhc2UodGltaW5ncywgcGhhc2UsIHN0YXJ0ZWQpO1xuICB9XG59XG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVwb3J0Q29uc3VtZXJQaGFzZTxUPihcbiAgcnVuOiBSdW5SZXBvcnQsXG4gIHBoYXNlOiBDb25zdW1lclBoYXNlLFxuICBleGVjdXRlOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IG91dGNvbWVzID0gKHJ1bi5jb25zdW1lciA/Pz0ge30pO1xuICB0cnkge1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IG1lYXN1cmVDSVBoYXNlKChydW4udGltaW5ncyA/Pz0gW10pLCBwaGFzZSwgZXhlY3V0ZSk7XG4gICAgb3V0Y29tZXNbcGhhc2VdID0gXCJwYXNzZWRcIjtcbiAgICByZXR1cm4gcmVzdWx0O1xuICB9IGNhdGNoIChmYWlsdXJlKSB7XG4gICAgb3V0Y29tZXNbcGhhc2VdID0gXCJmYWlsZWRcIjtcbiAgICB0aHJvdyBmYWlsdXJlO1xuICB9XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb25zdW1lclBoYXNlU3VtbWFyeShydW46IFJ1blJlcG9ydCk6IHN0cmluZ1tdIHtcbiAgcmV0dXJuIGNvbnN1bWVyUGhhc2VzXG4gICAgLmZpbHRlcihcbiAgICAgIChwaGFzZSkgPT5cbiAgICAgICAgcGhhc2UgPT09IFwiY29uc3VtZXIgY2hlY2tcIiB8fFxuICAgICAgICBPYmplY3QuaGFzT3duKHJ1bi5jb25zdW1lciA/PyB7fSwgXCJjb25zdW1lciBwcmVwYXJlXCIpIHx8XG4gICAgICAgIE9iamVjdC5oYXNPd24ocnVuLmNvbnN1bWVyID8/IHt9LCBcImNvbnN1bWVyIGNsZWFudXBcIiksXG4gICAgKVxuICAgIC5tYXAoKHBoYXNlKSA9PiBgLSAke3BoYXNlfTogJHtydW4uY29uc3VtZXI/LltwaGFzZV0gPz8gXCJkaWQgbm90IHN0YXJ0XCJ9YCk7XG59XG5cbmltcG9ydCB7IG1rZGlyU3luYywgcmVuYW1lU3luYywgcm1TeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBjb2xsZWN0UmVwb3J0cywgcmVwb3J0U3RhdGUgfSBmcm9tIFwiLi9jaS1yZXBvcnRzLm1qc1wiO1xuaW1wb3J0IHR5cGUgeyBCaW5hcnlMaWtlIH0gZnJvbSBcImNyeXB0b1wiO1xuXG5leHBvcnQgY29uc3QgZXJyb3JNZXNzYWdlID0gZGVzY3JpYmVFcnJvcjtcbmV4cG9ydCBjb25zdCByZXBvcnREaXJlY3RvcnkgPSAocmVwb3J0czogc3RyaW5nLCBpZDogQmluYXJ5TGlrZSkgPT5cbiAgam9pbihyZXBvcnRzLCBjcmVhdGVIYXNoKFwic2hhMjU2XCIpLnVwZGF0ZShpZCkuZGlnZXN0KFwiaGV4XCIpLnNsaWNlKDAsIDI0KSk7XG5cbmV4cG9ydCBmdW5jdGlvbiBjcmVhdGVSdW5SZXBvcnQoaWRzOiBzdHJpbmdbXSwgcmVwb3J0czogc3RyaW5nKTogUnVuUmVwb3J0IHtcbiAgaWYgKCFpZHMubGVuZ3RoIHx8IG5ldyBTZXQoaWRzKS5zaXplICE9PSBpZHMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJDSSByZXF1aXJlcyB1bmlxdWUgc2VsZWN0ZWQgdGFyZ2V0IElEc1wiKTtcbiAgcmV0dXJuIHtcbiAgICB2ZXJzaW9uOiAxLFxuICAgIHRhcmdldHM6IGlkcy5tYXAoKGlkKSA9PiAoe1xuICAgICAgaWQsXG4gICAgICBzdWNjZXNzOiBmYWxzZSxcbiAgICAgIGVycm9yOiBcIlRhcmdldCB3YXMgbm90IGV4ZWN1dGVkXCIsXG4gICAgICByZXBvcnQ6IHJlcG9ydERpcmVjdG9yeShyZXBvcnRzLCBpZCksXG4gICAgfSkpLFxuICAgIGVycm9yczogW10sXG4gIH07XG59XG5cbi8qKiBWYWxpZGF0ZSB0aGUgZW50aXJlIGd1ZXN0IGNvbnRyYWN0IGJlZm9yZSBhY2NlcHRpbmcgYW55IG9mIGl0cyBvdXRjb21lcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwYXJzZVJ1blJlcG9ydCh2YWx1ZTogdW5rbm93biwgaWRzOiBzdHJpbmdbXSwgcmVwb3J0czogc3RyaW5nKTogUnVuUmVwb3J0IHtcbiAgY29uc3QgdGV4dCA9IChlbnRyeTogdW5rbm93bik6IGVudHJ5IGlzIHN0cmluZyA9PiB0eXBlb2YgZW50cnkgPT09IFwic3RyaW5nXCIgJiYgZW50cnkubGVuZ3RoID4gMDtcbiAgY29uc3Qga2V5cyA9IChlbnRyeTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4sIGFsbG93ZWQ6IHN0cmluZ1tdKSA9PlxuICAgIE9iamVjdC5rZXlzKGVudHJ5KS5ldmVyeSgoa2V5KSA9PiBhbGxvd2VkLmluY2x1ZGVzKGtleSkpO1xuICBmdW5jdGlvbiBpbnZhbGlkKCk6IG5ldmVyIHtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDb250YWluZXIgcHJvZHVjZWQgaW52YWxpZCB0YXJnZXQgcmVzdWx0c1wiKTtcbiAgfVxuICBjb25zdCBvdXRjb21lS2V5cyA9IFtcInN1Y2Nlc3NcIiwgXCJlcnJvclwiLCBcInJlcG9ydFwiLCBcInN0YXJ0ZWRcIiwgXCJmaW5pc2hlZFwiXTtcbiAgY29uc3Qgb3V0Y29tZSA9IChyZXN1bHQ6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogQ2hlY2tPdXRjb21lID0+IHtcbiAgICBjb25zdCB7IHN1Y2Nlc3MsIGVycm9yLCByZXBvcnQsIHN0YXJ0ZWQsIGZpbmlzaGVkIH0gPSByZXN1bHQ7XG4gICAgY29uc3QgdGltZXN0YW1wID0gKHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgc3RyaW5nID0+XG4gICAgICB0ZXh0KHZhbHVlKSAmJlxuICAgICAgTnVtYmVyLmlzRmluaXRlKERhdGUucGFyc2UodmFsdWUpKSAmJlxuICAgICAgbmV3IERhdGUodmFsdWUpLnRvSVNPU3RyaW5nKCkgPT09IHZhbHVlLnJlcGxhY2UoLyhUWzAtOV17Mn06WzAtOV17Mn06WzAtOV17Mn0pWiQvLCBcIiQxLjAwMFpcIik7XG4gICAgaWYgKHR5cGVvZiBzdWNjZXNzICE9PSBcImJvb2xlYW5cIiB8fCAhdGV4dChyZXBvcnQpKSBpbnZhbGlkKCk7XG4gICAgaWYgKHN1Y2Nlc3MgPyBlcnJvciAhPT0gdW5kZWZpbmVkIHx8ICF0aW1lc3RhbXAoc3RhcnRlZCkgfHwgIXRpbWVzdGFtcChmaW5pc2hlZCkgOiAhdGV4dChlcnJvcikpIGludmFsaWQoKTtcbiAgICBpZiAoc3RhcnRlZCAhPT0gdW5kZWZpbmVkICYmICF0aW1lc3RhbXAoc3RhcnRlZCkpIGludmFsaWQoKTtcbiAgICBpZiAoXG4gICAgICBmaW5pc2hlZCAhPT0gdW5kZWZpbmVkICYmXG4gICAgICAoIXRpbWVzdGFtcChzdGFydGVkKSB8fCAhdGltZXN0YW1wKGZpbmlzaGVkKSB8fCBEYXRlLnBhcnNlKGZpbmlzaGVkKSA8IERhdGUucGFyc2Uoc3RhcnRlZCkpXG4gICAgKVxuICAgICAgaW52YWxpZCgpO1xuICAgIHJldHVybiB7XG4gICAgICBzdWNjZXNzLFxuICAgICAgcmVwb3J0LFxuICAgICAgLi4uKHR5cGVvZiBlcnJvciA9PT0gXCJzdHJpbmdcIiA/IHsgZXJyb3IgfSA6IHt9KSxcbiAgICAgIC4uLihzdGFydGVkID09PSB1bmRlZmluZWQgPyB7fSA6IHsgc3RhcnRlZCB9KSxcbiAgICAgIC4uLihmaW5pc2hlZCA9PT0gdW5kZWZpbmVkID8ge30gOiB7IGZpbmlzaGVkIH0pLFxuICAgIH07XG4gIH07XG4gIGlmIChcbiAgICAhb2JqZWN0KHZhbHVlKSB8fFxuICAgICFrZXlzKHZhbHVlLCBbXCJ2ZXJzaW9uXCIsIFwidGFyZ2V0c1wiLCBcImVycm9yc1wiLCBcInRpbWluZ3NcIiwgXCJjb25zdW1lclwiXSkgfHxcbiAgICB2YWx1ZS52ZXJzaW9uICE9PSAxIHx8XG4gICAgIUFycmF5LmlzQXJyYXkodmFsdWUudGFyZ2V0cykgfHxcbiAgICAhQXJyYXkuaXNBcnJheSh2YWx1ZS5lcnJvcnMpXG4gIClcbiAgICBpbnZhbGlkKCk7XG4gIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgdGFyZ2V0czogVGFyZ2V0UmVzdWx0W10gPSBbXTtcbiAgZm9yIChjb25zdCByZXN1bHQgb2YgdmFsdWUudGFyZ2V0cykge1xuICAgIGlmIChcbiAgICAgICFvYmplY3QocmVzdWx0KSB8fFxuICAgICAgIWtleXMocmVzdWx0LCBbXCJpZFwiLCBcInBhcnRpdGlvbnNcIiwgLi4ub3V0Y29tZUtleXNdKSB8fFxuICAgICAgIXRleHQocmVzdWx0LmlkKSB8fFxuICAgICAgIWlkcy5pbmNsdWRlcyhyZXN1bHQuaWQpIHx8XG4gICAgICBzZWVuLmhhcyhyZXN1bHQuaWQpXG4gICAgKVxuICAgICAgaW52YWxpZCgpO1xuICAgIGNvbnN0IGlkID0gcmVzdWx0LmlkO1xuICAgIHNlZW4uYWRkKGlkKTtcbiAgICBjb25zdCB0YXJnZXQ6IFRhcmdldFJlc3VsdCA9IHsgaWQsIC4uLm91dGNvbWUocmVzdWx0KSwgcmVwb3J0OiByZXBvcnREaXJlY3RvcnkocmVwb3J0cywgaWQpIH07XG4gICAgaWYgKHJlc3VsdC5wYXJ0aXRpb25zICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGNvbnN0IHBhcnRpdGlvbnMgPSByZXN1bHQucGFydGl0aW9ucztcbiAgICAgIGlmICghQXJyYXkuaXNBcnJheShwYXJ0aXRpb25zKSB8fCAhcGFydGl0aW9ucy5sZW5ndGggfHwgcGFydGl0aW9ucy5sZW5ndGggPiAyKSBpbnZhbGlkKCk7XG4gICAgICB0YXJnZXQucGFydGl0aW9ucyA9IHBhcnRpdGlvbnMubWFwKChwaGFzZTogdW5rbm93biwgaW5kZXgpID0+IHtcbiAgICAgICAgaWYgKFxuICAgICAgICAgICFvYmplY3QocGhhc2UpIHx8XG4gICAgICAgICAgIWtleXMocGhhc2UsIFtcIm5ldHdvcmtcIiwgXCJjaGVja3NcIiwgLi4ub3V0Y29tZUtleXNdKSB8fFxuICAgICAgICAgIChwaGFzZS5uZXR3b3JrICE9PSBcIm9mZmxpbmVcIiAmJiBwaGFzZS5uZXR3b3JrICE9PSBcIm9ubGluZVwiKSB8fFxuICAgICAgICAgIChwYXJ0aXRpb25zLmxlbmd0aCA9PT0gMiAmJiBwaGFzZS5uZXR3b3JrICE9PSAoaW5kZXggPT09IDAgPyBcIm9mZmxpbmVcIiA6IFwib25saW5lXCIpKSB8fFxuICAgICAgICAgICFBcnJheS5pc0FycmF5KHBoYXNlLmNoZWNrcykgfHxcbiAgICAgICAgICAhcGhhc2UuY2hlY2tzLmxlbmd0aCB8fFxuICAgICAgICAgIG5ldyBTZXQocGhhc2UuY2hlY2tzKS5zaXplICE9PSBwaGFzZS5jaGVja3MubGVuZ3RoIHx8XG4gICAgICAgICAgIXBoYXNlLmNoZWNrcy5ldmVyeSh0ZXh0KVxuICAgICAgICApXG4gICAgICAgICAgaW52YWxpZCgpO1xuICAgICAgICBjb25zdCBuZXR3b3JrID0gcGhhc2UubmV0d29yaztcbiAgICAgICAgY29uc3QgZGlyZWN0b3J5ID0gaWRzLmxlbmd0aCA9PT0gMSA/IHRhcmdldC5yZXBvcnQgOiByZXBvcnRzO1xuICAgICAgICByZXR1cm4ge1xuICAgICAgICAgIC4uLm91dGNvbWUocGhhc2UpLFxuICAgICAgICAgIG5ldHdvcmssXG4gICAgICAgICAgY2hlY2tzOiBwaGFzZS5jaGVja3MsXG4gICAgICAgICAgcmVwb3J0OiByZXBvcnREaXJlY3Rvcnkoam9pbihkaXJlY3RvcnksIG5ldHdvcmspLCBpZCksXG4gICAgICAgIH07XG4gICAgICB9KTtcbiAgICAgIGlmICh0YXJnZXQuc3VjY2VzcyAmJiB0YXJnZXQucGFydGl0aW9ucy5zb21lKChwaGFzZSkgPT4gIXBoYXNlLnN1Y2Nlc3MpKSBpbnZhbGlkKCk7XG4gICAgfVxuICAgIHRhcmdldHMucHVzaCh0YXJnZXQpO1xuICB9XG4gIGlmIChzZWVuLnNpemUgIT09IGlkcy5sZW5ndGgpIGludmFsaWQoKTtcbiAgY29uc3QgZXJyb3JzOiBJbmZyYXN0cnVjdHVyZUVycm9yW10gPSBbXTtcbiAgZm9yIChjb25zdCBlcnJvciBvZiB2YWx1ZS5lcnJvcnMpIHtcbiAgICBpZiAoIW9iamVjdChlcnJvcikgfHwgIWtleXMoZXJyb3IsIFtcInBoYXNlXCIsIFwibWVzc2FnZVwiXSkgfHwgIXRleHQoZXJyb3IucGhhc2UpIHx8ICF0ZXh0KGVycm9yLm1lc3NhZ2UpKSBpbnZhbGlkKCk7XG4gICAgZXJyb3JzLnB1c2goeyBwaGFzZTogZXJyb3IucGhhc2UsIG1lc3NhZ2U6IGVycm9yLm1lc3NhZ2UgfSk7XG4gIH1cbiAgbGV0IHRpbWluZ3M6IENJUGhhc2VUaW1pbmdbXSB8IHVuZGVmaW5lZDtcbiAgaWYgKHZhbHVlLnRpbWluZ3MgIT09IHVuZGVmaW5lZCkge1xuICAgIGlmICghQXJyYXkuaXNBcnJheSh2YWx1ZS50aW1pbmdzKSkgaW52YWxpZCgpO1xuICAgIHRpbWluZ3MgPSB2YWx1ZS50aW1pbmdzLm1hcCgoZW50cnk6IHVua25vd24pID0+IHtcbiAgICAgIGlmIChcbiAgICAgICAgIW9iamVjdChlbnRyeSkgfHxcbiAgICAgICAgIWtleXMoZW50cnksIFtcInBoYXNlXCIsIFwibWlsbGlzZWNvbmRzXCJdKSB8fFxuICAgICAgICAhdGV4dChlbnRyeS5waGFzZSkgfHxcbiAgICAgICAgdHlwZW9mIGVudHJ5Lm1pbGxpc2Vjb25kcyAhPT0gXCJudW1iZXJcIiB8fFxuICAgICAgICAhTnVtYmVyLmlzU2FmZUludGVnZXIoZW50cnkubWlsbGlzZWNvbmRzKSB8fFxuICAgICAgICBlbnRyeS5taWxsaXNlY29uZHMgPCAwXG4gICAgICApXG4gICAgICAgIGludmFsaWQoKTtcbiAgICAgIHJldHVybiB7IHBoYXNlOiBlbnRyeS5waGFzZSwgbWlsbGlzZWNvbmRzOiBlbnRyeS5taWxsaXNlY29uZHMgfTtcbiAgICB9KTtcbiAgfVxuICBsZXQgY29uc3VtZXI6IFJ1blJlcG9ydFtcImNvbnN1bWVyXCJdO1xuICBpZiAodmFsdWUuY29uc3VtZXIgIT09IHVuZGVmaW5lZCkge1xuICAgIGlmICghb2JqZWN0KHZhbHVlLmNvbnN1bWVyKSB8fCAha2V5cyh2YWx1ZS5jb25zdW1lciwgWy4uLmNvbnN1bWVyUGhhc2VzXSkpIGludmFsaWQoKTtcbiAgICBjb25zdW1lciA9IHt9O1xuICAgIGZvciAoY29uc3QgcGhhc2Ugb2YgY29uc3VtZXJQaGFzZXMpIHtcbiAgICAgIGlmICghT2JqZWN0Lmhhc093bih2YWx1ZS5jb25zdW1lciwgcGhhc2UpKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHN0YXRlID0gdmFsdWUuY29uc3VtZXJbcGhhc2VdO1xuICAgICAgaWYgKHN0YXRlICE9PSBcInBhc3NlZFwiICYmIHN0YXRlICE9PSBcImZhaWxlZFwiKSBpbnZhbGlkKCk7XG4gICAgICBjb25zdW1lcltwaGFzZV0gPSBzdGF0ZTtcbiAgICB9XG4gIH1cbiAgcmV0dXJuIHtcbiAgICB2ZXJzaW9uOiAxLFxuICAgIHRhcmdldHMsXG4gICAgZXJyb3JzLFxuICAgIC4uLihjb25zdW1lciA/IHsgY29uc3VtZXIgfSA6IHt9KSxcbiAgICAuLi4odGltaW5ncyA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHRpbWluZ3MgfSksXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB3cml0ZVJ1blJlcG9ydChwYXRoOiBzdHJpbmcsIHJlcG9ydDogUnVuUmVwb3J0KTogdm9pZCB7XG4gIGNvbnN0IHRlbXBvcmFyeSA9IGAke3BhdGh9LiR7U3RyaW5nKHByb2Nlc3MucGlkKX0udG1wYDtcbiAgdHJ5IHtcbiAgICB3cml0ZUZpbGVTeW5jKHRlbXBvcmFyeSwgSlNPTi5zdHJpbmdpZnkocmVwb3J0LCBudWxsLCAyKSk7XG4gICAgcmVuYW1lU3luYyh0ZW1wb3JhcnksIHBhdGgpO1xuICB9IGZpbmFsbHkge1xuICAgIHJtU3luYyh0ZW1wb3JhcnksIHsgZm9yY2U6IHRydWUgfSk7XG4gIH1cbn1cblxuLyoqIEtlZXAgc3luY2hyb25vdXMgbG9jYWwgYWRhcHRlcnMgYW5kIGFzeW5jaHJvbm91cyBob3N0ZWQgYWRhcHRlcnMgb24gb25lIGV2aWRlbmNlIGxpZmVjeWNsZS4gKi9cbmZ1bmN0aW9uIHRhcmdldFJlcG9ydGVyKHJ1bjogUnVuUmVwb3J0LCBpZDogc3RyaW5nLCBjb3ZlcmFnZTogc3RyaW5nKSB7XG4gIGNvbnN0IHJlc3VsdCA9IHJ1bi50YXJnZXRzLmZpbmQoKGVudHJ5KSA9PiBlbnRyeS5pZCA9PT0gaWQpO1xuICBpZiAoIXJlc3VsdCkgdGhyb3cgbmV3IEVycm9yKGBVbnNlbGVjdGVkIENJIHRhcmdldDogJHtpZH1gKTtcbiAgbGV0IGJlZm9yZTogUmV0dXJuVHlwZTx0eXBlb2YgcmVwb3J0U3RhdGU+IHwgdW5kZWZpbmVkO1xuICByZXR1cm4ge1xuICAgIGJlZ2luOiAoKSA9PiB7XG4gICAgICByZXN1bHQuc3RhcnRlZCA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKTtcbiAgICAgIHJlc3VsdC5zdWNjZXNzID0gZmFsc2U7XG4gICAgICBkZWxldGUgcmVzdWx0LmVycm9yO1xuICAgICAgbWtkaXJTeW5jKHJlc3VsdC5yZXBvcnQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgYmVmb3JlID0gcmVwb3J0U3RhdGUoY292ZXJhZ2UpO1xuICAgICAgcmV0dXJuIHJlc3VsdC5yZXBvcnQ7XG4gICAgfSxcbiAgICBwYXNzOiAoKSA9PiB7XG4gICAgICByZXN1bHQuc3VjY2VzcyA9IHRydWU7XG4gICAgfSxcbiAgICBmYWlsOiAoZXJyb3I6IHVua25vd24pID0+IHtcbiAgICAgIHJlc3VsdC5zdWNjZXNzID0gZmFsc2U7XG4gICAgICByZXN1bHQuZXJyb3IgPSBlcnJvck1lc3NhZ2UoZXJyb3IpO1xuICAgICAgaWYgKGJlZm9yZSA9PT0gdW5kZWZpbmVkKSBydW4uZXJyb3JzLnB1c2goeyBwaGFzZTogYHJlcG9ydHM6JHtpZH1gLCBtZXNzYWdlOiByZXN1bHQuZXJyb3IgfSk7XG4gICAgICB3cml0ZURpYWdub3N0aWNUZXh0KGAke2lkfTogJHtyZXN1bHQuZXJyb3J9YCk7XG4gICAgfSxcbiAgICBmaW5pc2g6ICgpID0+IHtcbiAgICAgIGlmIChiZWZvcmUgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGNvbGxlY3RSZXBvcnRzKGNvdmVyYWdlLCBqb2luKHJlc3VsdC5yZXBvcnQsIFwiY292ZXJhZ2VcIiksIGJlZm9yZSwgdHJ1ZSk7XG4gICAgICAgICAgYXBwZW5kQnJvd3NlclRpbWluZ3Moam9pbihyZXN1bHQucmVwb3J0LCBcImNvdmVyYWdlXCIpLCBpZCk7XG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgICAgY29uc3QgbWVzc2FnZSA9IGVycm9yTWVzc2FnZShlcnJvcik7XG4gICAgICAgICAgcnVuLmVycm9ycy5wdXNoKHsgcGhhc2U6IGByZXBvcnRzOiR7aWR9YCwgbWVzc2FnZSB9KTtcbiAgICAgICAgICByZXN1bHQuc3VjY2VzcyA9IGZhbHNlO1xuICAgICAgICAgIHJlc3VsdC5lcnJvciA9IFtyZXN1bHQuZXJyb3IsIGBSZXBvcnQgY29sbGVjdGlvbiBmYWlsZWQ6ICR7bWVzc2FnZX1gXS5maWx0ZXIoQm9vbGVhbikuam9pbihcIjsgXCIpO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXN1bHQuZmluaXNoZWQgPSBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCk7XG4gICAgfSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1blJlcG9ydGVkVGFyZ2V0KFxuICBydW46IFJ1blJlcG9ydCxcbiAgaWQ6IHN0cmluZyxcbiAgY292ZXJhZ2U6IHN0cmluZyxcbiAgYWN0aW9uOiAocmVwb3J0OiBzdHJpbmcpID0+IHZvaWQsXG4pOiB2b2lkIHtcbiAgY29uc3QgYXR0ZW1wdCA9IHRhcmdldFJlcG9ydGVyKHJ1biwgaWQsIGNvdmVyYWdlKTtcbiAgdHJ5IHtcbiAgICBhY3Rpb24oYXR0ZW1wdC5iZWdpbigpKTtcbiAgICBhdHRlbXB0LnBhc3MoKTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBhdHRlbXB0LmZhaWwoZXJyb3IpO1xuICB9IGZpbmFsbHkge1xuICAgIGF0dGVtcHQuZmluaXNoKCk7XG4gIH1cbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1blJlcG9ydGVkVGFyZ2V0QXN5bmMoXG4gIHJ1bjogUnVuUmVwb3J0LFxuICBpZDogc3RyaW5nLFxuICBjb3ZlcmFnZTogc3RyaW5nLFxuICBhY3Rpb246IChyZXBvcnQ6IHN0cmluZykgPT4gUHJvbWlzZTx2b2lkPixcbik6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBhdHRlbXB0ID0gdGFyZ2V0UmVwb3J0ZXIocnVuLCBpZCwgY292ZXJhZ2UpO1xuICB0cnkge1xuICAgIGF3YWl0IGFjdGlvbihhdHRlbXB0LmJlZ2luKCkpO1xuICAgIGF0dGVtcHQucGFzcygpO1xuICB9IGNhdGNoIChlcnJvcikge1xuICAgIGF0dGVtcHQuZmFpbChlcnJvcik7XG4gIH0gZmluYWxseSB7XG4gICAgYXR0ZW1wdC5maW5pc2goKTtcbiAgfVxufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVuU3VjY2VlZGVkKHJ1bjogUnVuUmVwb3J0KTogYm9vbGVhbiB7XG4gIHJldHVybiAoXG4gICAgKCFydW4uY29uc3VtZXIgfHxcbiAgICAgIChydW4uY29uc3VtZXJbXCJjb25zdW1lciBjaGVja1wiXSA9PT0gXCJwYXNzZWRcIiAmJlxuICAgICAgICAhT2JqZWN0LnZhbHVlcyhydW4uY29uc3VtZXIpLmluY2x1ZGVzKFwiZmFpbGVkXCIpICYmXG4gICAgICAgIChydW4uY29uc3VtZXJbXCJjb25zdW1lciBwcmVwYXJlXCJdID09PSB1bmRlZmluZWQgfHwgcnVuLmNvbnN1bWVyW1wiY29uc3VtZXIgY2xlYW51cFwiXSA9PT0gXCJwYXNzZWRcIikpKSAmJlxuICAgICFydW4uZXJyb3JzLmxlbmd0aCAmJlxuICAgIHJ1bi50YXJnZXRzLmxlbmd0aCA+IDAgJiZcbiAgICBydW4udGFyZ2V0cy5ldmVyeSgodGFyZ2V0KSA9PiB0YXJnZXQuc3VjY2VzcylcbiAgKTtcbn1cblxuLyoqIEEgdGFyZ2V0J3MgZWxhcHNlZCBzcGFuIGluY2x1ZGVzIHdhaXRzLiBQYXJhbGxlbCBzcGFucyBjYW5ub3QgYmUgYWRkZWQgdG8gZXN0aW1hdGUgd2FsbCB0aW1lLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHRhcmdldER1cmF0aW9ucyhydW46IFJ1blJlcG9ydCkge1xuICByZXR1cm4gcnVuLnRhcmdldHNcbiAgICAuZmxhdE1hcCgoeyBpZCwgc3RhcnRlZCwgZmluaXNoZWQgfSkgPT4ge1xuICAgICAgaWYgKCFzdGFydGVkIHx8ICFmaW5pc2hlZCkgcmV0dXJuIFtdO1xuICAgICAgY29uc3QgbWlsbGlzZWNvbmRzID0gRGF0ZS5wYXJzZShmaW5pc2hlZCkgLSBEYXRlLnBhcnNlKHN0YXJ0ZWQpO1xuICAgICAgcmV0dXJuIE51bWJlci5pc0Zpbml0ZShtaWxsaXNlY29uZHMpICYmIG1pbGxpc2Vjb25kcyA+PSAwID8gW3sgaWQsIG1pbGxpc2Vjb25kcyB9XSA6IFtdO1xuICAgIH0pXG4gICAgLnNvcnQoKGEsIGIpID0+IGIubWlsbGlzZWNvbmRzIC0gYS5taWxsaXNlY29uZHMgfHwgYS5pZC5sb2NhbGVDb21wYXJlKGIuaWQpKTtcbn1cblxuLyoqIEEgZmFpbGVkIHRhcmdldCBtYXkgYWxzbyBoYXZlIGluZGVwZW5kZW50IGNvbGxlY3Rpb24gYW5kIGNsZWFudXAgZmFpbHVyZXMuXG4gKiBLZWVwIGJvdGggYW5kIHBvaW50IHRvIHRoZSB0YXJnZXQncyByZXRhaW5lZCBldmlkZW5jZSBvbiBlaXRoZXIgcHJvdmlkZXIuICovXG5leHBvcnQgZnVuY3Rpb24gcnVuRmFpbHVyZXMocmVzdWx0OiBSdW5SZXBvcnQpOiBzdHJpbmdbXSB7XG4gIHJldHVybiBbXG4gICAgLi4ucmVzdWx0LnRhcmdldHNcbiAgICAgIC5maWx0ZXIoKHRhcmdldCkgPT4gIXRhcmdldC5zdWNjZXNzKVxuICAgICAgLm1hcCgodGFyZ2V0KSA9PiBgJHt0YXJnZXQuaWR9OiAke3RhcmdldC5lcnJvciA/PyBcIm9wZXJhdGlvbiBmYWlsZWRcIn07IHJlcG9ydHM6ICR7dGFyZ2V0LnJlcG9ydH1gKSxcbiAgICAuLi5yZXN1bHQuZXJyb3JzLm1hcCgoeyBwaGFzZSwgbWVzc2FnZSB9KSA9PiBgJHtwaGFzZX06ICR7bWVzc2FnZX1gKSxcbiAgXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1blN1bW1hcnkocnVuOiBSdW5SZXBvcnQsIHJlcG9ydHM6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IHBhc3NlZCA9IHJ1bi50YXJnZXRzLmZpbHRlcigodGFyZ2V0KSA9PiB0YXJnZXQuc3VjY2VzcykubGVuZ3RoO1xuICBjb25zdCBsb25nZXN0ID0gdGFyZ2V0RHVyYXRpb25zKHJ1bilbMF07XG4gIGNvbnN0IGRldGFpbCA9XG4gICAgbG9uZ2VzdCAmJiBydW4udGFyZ2V0cy5sZW5ndGggPiAxXG4gICAgICA/IFwiIExvbmdlc3QgdGFyZ2V0OiBcIiArXG4gICAgICAgIGxvbmdlc3QuaWQucmVwbGFjZSgvW15hLXpBLVowLTlfLisvLV0vZywgXCJfXCIpICtcbiAgICAgICAgXCIgKFwiICtcbiAgICAgICAgKGxvbmdlc3QubWlsbGlzZWNvbmRzIC8gMTAwMCkudG9GaXhlZCgxKSArXG4gICAgICAgIFwiIHMpLlwiXG4gICAgICA6IFwiXCI7XG4gIHJldHVybiBgTG9jYWwgQ0k6ICR7U3RyaW5nKHBhc3NlZCl9LyR7U3RyaW5nKHJ1bi50YXJnZXRzLmxlbmd0aCl9IExpbnV4IHg2NCB0YXJnZXRzIHBhc3NlZDsgJHtTdHJpbmcocnVuLmVycm9ycy5sZW5ndGgpfSBpbmZyYXN0cnVjdHVyZSBlcnJvcnMuIFJlcG9ydHM6ICR7cmVwb3J0c30ke2RldGFpbH1gO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUywyQkFBMkI7QUFDcEMsU0FBUyw0QkFBNEI7QUFDckMsU0FBUyxxQkFBcUI7QUFDOUIsU0FBUyxZQUFZLGNBQWM7QUFnQm5DLE1BQU0saUJBQWlCLENBQUMsb0JBQW9CLGtCQUFrQixrQkFBa0I7QUFnQnpFLFNBQVMsY0FBYyxTQUEwQixPQUFlLFNBQXVCO0FBQzVGLFVBQVEsS0FBSyxFQUFFLE9BQU8sY0FBYyxLQUFLLE1BQU0sWUFBWSxJQUFJLElBQUksT0FBTyxFQUFFLENBQUM7QUFDL0U7QUFFQSxlQUFzQixlQUFrQixTQUEwQixPQUFlLFFBQXNDO0FBQ3JILFFBQU0sVUFBVSxZQUFZLElBQUk7QUFDaEMsTUFBSTtBQUNGLFdBQU8sTUFBTSxPQUFPO0FBQUEsRUFDdEIsVUFBRTtBQUNBLGtCQUFjLFNBQVMsT0FBTyxPQUFPO0FBQUEsRUFDdkM7QUFDRjtBQUNBLGVBQXNCLG9CQUNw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
