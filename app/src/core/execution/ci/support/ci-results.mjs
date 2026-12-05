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
  return consumerPhases.map((phase) => `- ${phase}: ${run.consumer?.[phase] ?? "did not start"}`);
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
    const timestamp = (value2) => text(value2) && Number.isFinite(Date.parse(value2));
    if (typeof success !== "boolean" || !text(report)) invalid();
    if (success ? error !== void 0 || !timestamp(started) || !timestamp(finished) : !text(error)) invalid();
    if (started !== void 0 && !timestamp(started)) invalid();
    if (finished !== void 0 && (started === void 0 || !timestamp(finished))) invalid();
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
        if (!object(phase) || !keys(phase, ["network", "checks", ...outcomeKeys]) || phase.network !== "offline" && phase.network !== "online" || partitions.length === 2 && phase.network !== (index === 0 ? "offline" : "online") || !Array.isArray(phase.checks) || !phase.checks.every(text))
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
  return !run.errors.length && run.targets.length > 0 && run.targets.every((target) => target.success);
}
function runSummary(run, reports) {
  const passed = run.targets.filter((target) => target.success).length;
  return `Local CI: ${String(passed)}/${String(run.targets.length)} Linux x64 targets passed; ${String(run.errors.length)} infrastructure errors. Reports: ${reports}`;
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
  runReportedTarget,
  runReportedTargetAsync,
  runSucceeded,
  runSummary,
  writeRunReport
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJlc3VsdHMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHdyaXRlRGlhZ25vc3RpY1RleHQgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpY3MubWpzXCI7XG5pbXBvcnQgeyBhcHBlbmRCcm93c2VyVGltaW5ncyB9IGZyb20gXCIuL2NpLWJyb3dzZXItdGltaW5ncy5tanNcIjtcbmltcG9ydCB7IGRlc2NyaWJlRXJyb3IgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5pbXBvcnQgeyBpc1JlY29yZCBhcyBvYmplY3QgfSBmcm9tIFwiLi4vLi4vLi4vcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbnRlcmZhY2UgQ2hlY2tPdXRjb21lIHtcbiAgc3VjY2VzczogYm9vbGVhbjtcbiAgZXJyb3I/OiBzdHJpbmc7XG4gIHJlcG9ydDogc3RyaW5nO1xuICBzdGFydGVkPzogc3RyaW5nO1xuICBmaW5pc2hlZD86IHN0cmluZztcbn1cbmV4cG9ydCBpbnRlcmZhY2UgVGFyZ2V0UmVzdWx0IGV4dGVuZHMgQ2hlY2tPdXRjb21lIHtcbiAgaWQ6IHN0cmluZztcbiAgcGFydGl0aW9ucz86IChDaGVja091dGNvbWUgJiB7IG5ldHdvcms6IFwib2ZmbGluZVwiIHwgXCJvbmxpbmVcIjsgY2hlY2tzOiBzdHJpbmdbXSB9KVtdO1xufVxuZXhwb3J0IGludGVyZmFjZSBJbmZyYXN0cnVjdHVyZUVycm9yIHtcbiAgcGhhc2U6IHN0cmluZztcbiAgbWVzc2FnZTogc3RyaW5nO1xufVxuY29uc3QgY29uc3VtZXJQaGFzZXMgPSBbXCJjb25zdW1lciBwcmVwYXJlXCIsIFwiY29uc3VtZXIgY2hlY2tcIiwgXCJjb25zdW1lciBjbGVhbnVwXCJdIGFzIGNvbnN0O1xuZXhwb3J0IHR5cGUgQ29uc3VtZXJQaGFzZSA9ICh0eXBlb2YgY29uc3VtZXJQaGFzZXMpW251bWJlcl07XG50eXBlIFBoYXNlT3V0Y29tZSA9IFwicGFzc2VkXCIgfCBcImZhaWxlZFwiO1xuZXhwb3J0IGludGVyZmFjZSBSdW5SZXBvcnQge1xuICB2ZXJzaW9uOiAxO1xuICB0YXJnZXRzOiBUYXJnZXRSZXN1bHRbXTtcbiAgZXJyb3JzOiBJbmZyYXN0cnVjdHVyZUVycm9yW107XG4gIHRpbWluZ3M/OiBDSVBoYXNlVGltaW5nW107XG4gIGNvbnN1bWVyPzogUGFydGlhbDxSZWNvcmQ8Q29uc3VtZXJQaGFzZSwgUGhhc2VPdXRjb21lPj47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ0lQaGFzZVRpbWluZyB7XG4gIHBoYXNlOiBzdHJpbmc7XG4gIG1pbGxpc2Vjb25kczogbnVtYmVyO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVjb3JkQ0lQaGFzZSh0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIHN0YXJ0ZWQ6IG51bWJlcik6IHZvaWQge1xuICB0aW1pbmdzLnB1c2goeyBwaGFzZSwgbWlsbGlzZWNvbmRzOiBNYXRoLnJvdW5kKHBlcmZvcm1hbmNlLm5vdygpIC0gc3RhcnRlZCkgfSk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBtZWFzdXJlQ0lQaGFzZTxUPih0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIGFjdGlvbjogKCkgPT4gUHJvbWlzZTxUPik6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdGFydGVkID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gIHRyeSB7XG4gICAgcmV0dXJuIGF3YWl0IGFjdGlvbigpO1xuICB9IGZpbmFsbHkge1xuICAgIHJlY29yZENJUGhhc2UodGltaW5ncywgcGhhc2UsIHN0YXJ0ZWQpO1xuICB9XG59XG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcmVwb3J0Q29uc3VtZXJQaGFzZTxUPihcbiAgcnVuOiBSdW5SZXBvcnQsXG4gIHBoYXNlOiBDb25zdW1lclBoYXNlLFxuICBleGVjdXRlOiAoKSA9PiBQcm9taXNlPFQ+LFxuKTogUHJvbWlzZTxUPiB7XG4gIGNvbnN0IG91dGNvbWVzID0gKHJ1bi5jb25zdW1lciA/Pz0ge30pO1xuICB0cnkge1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IG1lYXN1cmVDSVBoYXNlKChydW4udGltaW5ncyA/Pz0gW10pLCBwaGFzZSwgZXhlY3V0ZSk7XG4gICAgb3V0Y29tZXNbcGhhc2VdID0gXCJwYXNzZWRcIjtcbiAgICByZXR1cm4gcmVzdWx0O1xuICB9IGNhdGNoIChmYWlsdXJlKSB7XG4gICAgb3V0Y29tZXNbcGhhc2VdID0gXCJmYWlsZWRcIjtcbiAgICB0aHJvdyBmYWlsdXJlO1xuICB9XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb25zdW1lclBoYXNlU3VtbWFyeShydW46IFJ1blJlcG9ydCk6IHN0cmluZ1tdIHtcbiAgcmV0dXJuIGNvbnN1bWVyUGhhc2VzLm1hcCgocGhhc2UpID0+IGAtICR7cGhhc2V9OiAke3J1bi5jb25zdW1lcj8uW3BoYXNlXSA/PyBcImRpZCBub3Qgc3RhcnRcIn1gKTtcbn1cblxuaW1wb3J0IHsgbWtkaXJTeW5jLCByZW5hbWVTeW5jLCBybVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IGNvbGxlY3RSZXBvcnRzLCByZXBvcnRTdGF0ZSB9IGZyb20gXCIuL2NpLXJlcG9ydHMubWpzXCI7XG5pbXBvcnQgdHlwZSB7IEJpbmFyeUxpa2UgfSBmcm9tIFwiY3J5cHRvXCI7XG5cbmV4cG9ydCBjb25zdCBlcnJvck1lc3NhZ2UgPSBkZXNjcmliZUVycm9yO1xuZXhwb3J0IGNvbnN0IHJlcG9ydERpcmVjdG9yeSA9IChyZXBvcnRzOiBzdHJpbmcsIGlkOiBCaW5hcnlMaWtlKSA9PlxuICBqb2luKHJlcG9ydHMsIGNyZWF0ZUhhc2goXCJzaGEyNTZcIikudXBkYXRlKGlkKS5kaWdlc3QoXCJoZXhcIikuc2xpY2UoMCwgMjQpKTtcblxuZXhwb3J0IGZ1bmN0aW9uIGNyZWF0ZVJ1blJlcG9ydChpZHM6IHN0cmluZ1tdLCByZXBvcnRzOiBzdHJpbmcpOiBSdW5SZXBvcnQge1xuICBpZiAoIWlkcy5sZW5ndGggfHwgbmV3IFNldChpZHMpLnNpemUgIT09IGlkcy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcIkNJIHJlcXVpcmVzIHVuaXF1ZSBzZWxlY3RlZCB0YXJnZXQgSURzXCIpO1xuICByZXR1cm4ge1xuICAgIHZlcnNpb246IDEsXG4gICAgdGFyZ2V0czogaWRzLm1hcCgoaWQpID0+ICh7XG4gICAgICBpZCxcbiAgICAgIHN1Y2Nlc3M6IGZhbHNlLFxuICAgICAgZXJyb3I6IFwiVGFyZ2V0IHdhcyBub3QgZXhlY3V0ZWRcIixcbiAgICAgIHJlcG9ydDogcmVwb3J0RGlyZWN0b3J5KHJlcG9ydHMsIGlkKSxcbiAgICB9KSksXG4gICAgZXJyb3JzOiBbXSxcbiAgfTtcbn1cblxuLyoqIFZhbGlkYXRlIHRoZSBlbnRpcmUgZ3Vlc3QgY29udHJhY3QgYmVmb3JlIGFjY2VwdGluZyBhbnkgb2YgaXRzIG91dGNvbWVzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlUnVuUmVwb3J0KHZhbHVlOiB1bmtub3duLCBpZHM6IHN0cmluZ1tdLCByZXBvcnRzOiBzdHJpbmcpOiBSdW5SZXBvcnQge1xuICBjb25zdCB0ZXh0ID0gKGVudHJ5OiB1bmtub3duKTogZW50cnkgaXMgc3RyaW5nID0+IHR5cGVvZiBlbnRyeSA9PT0gXCJzdHJpbmdcIiAmJiBlbnRyeS5sZW5ndGggPiAwO1xuICBjb25zdCBrZXlzID0gKGVudHJ5OiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiwgYWxsb3dlZDogc3RyaW5nW10pID0+XG4gICAgT2JqZWN0LmtleXMoZW50cnkpLmV2ZXJ5KChrZXkpID0+IGFsbG93ZWQuaW5jbHVkZXMoa2V5KSk7XG4gIGZ1bmN0aW9uIGludmFsaWQoKTogbmV2ZXIge1xuICAgIHRocm93IG5ldyBFcnJvcihcIkNvbnRhaW5lciBwcm9kdWNlZCBpbnZhbGlkIHRhcmdldCByZXN1bHRzXCIpO1xuICB9XG4gIGNvbnN0IG91dGNvbWVLZXlzID0gW1wic3VjY2Vzc1wiLCBcImVycm9yXCIsIFwicmVwb3J0XCIsIFwic3RhcnRlZFwiLCBcImZpbmlzaGVkXCJdO1xuICBjb25zdCBvdXRjb21lID0gKHJlc3VsdDogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pOiBDaGVja091dGNvbWUgPT4ge1xuICAgIGNvbnN0IHsgc3VjY2VzcywgZXJyb3IsIHJlcG9ydCwgc3RhcnRlZCwgZmluaXNoZWQgfSA9IHJlc3VsdDtcbiAgICBjb25zdCB0aW1lc3RhbXAgPSAodmFsdWU6IHVua25vd24pOiB2YWx1ZSBpcyBzdHJpbmcgPT4gdGV4dCh2YWx1ZSkgJiYgTnVtYmVyLmlzRmluaXRlKERhdGUucGFyc2UodmFsdWUpKTtcbiAgICBpZiAodHlwZW9mIHN1Y2Nlc3MgIT09IFwiYm9vbGVhblwiIHx8ICF0ZXh0KHJlcG9ydCkpIGludmFsaWQoKTtcbiAgICBpZiAoc3VjY2VzcyA/IGVycm9yICE9PSB1bmRlZmluZWQgfHwgIXRpbWVzdGFtcChzdGFydGVkKSB8fCAhdGltZXN0YW1wKGZpbmlzaGVkKSA6ICF0ZXh0KGVycm9yKSkgaW52YWxpZCgpO1xuICAgIGlmIChzdGFydGVkICE9PSB1bmRlZmluZWQgJiYgIXRpbWVzdGFtcChzdGFydGVkKSkgaW52YWxpZCgpO1xuICAgIGlmIChmaW5pc2hlZCAhPT0gdW5kZWZpbmVkICYmIChzdGFydGVkID09PSB1bmRlZmluZWQgfHwgIXRpbWVzdGFtcChmaW5pc2hlZCkpKSBpbnZhbGlkKCk7XG4gICAgcmV0dXJuIHtcbiAgICAgIHN1Y2Nlc3MsXG4gICAgICByZXBvcnQsXG4gICAgICAuLi4odHlwZW9mIGVycm9yID09PSBcInN0cmluZ1wiID8geyBlcnJvciB9IDoge30pLFxuICAgICAgLi4uKHN0YXJ0ZWQgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBzdGFydGVkIH0pLFxuICAgICAgLi4uKGZpbmlzaGVkID09PSB1bmRlZmluZWQgPyB7fSA6IHsgZmluaXNoZWQgfSksXG4gICAgfTtcbiAgfTtcbiAgaWYgKFxuICAgICFvYmplY3QodmFsdWUpIHx8XG4gICAgIWtleXModmFsdWUsIFtcInZlcnNpb25cIiwgXCJ0YXJnZXRzXCIsIFwiZXJyb3JzXCIsIFwidGltaW5nc1wiLCBcImNvbnN1bWVyXCJdKSB8fFxuICAgIHZhbHVlLnZlcnNpb24gIT09IDEgfHxcbiAgICAhQXJyYXkuaXNBcnJheSh2YWx1ZS50YXJnZXRzKSB8fFxuICAgICFBcnJheS5pc0FycmF5KHZhbHVlLmVycm9ycylcbiAgKVxuICAgIGludmFsaWQoKTtcbiAgY29uc3Qgc2VlbiA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCB0YXJnZXRzOiBUYXJnZXRSZXN1bHRbXSA9IFtdO1xuICBmb3IgKGNvbnN0IHJlc3VsdCBvZiB2YWx1ZS50YXJnZXRzKSB7XG4gICAgaWYgKFxuICAgICAgIW9iamVjdChyZXN1bHQpIHx8XG4gICAgICAha2V5cyhyZXN1bHQsIFtcImlkXCIsIFwicGFydGl0aW9uc1wiLCAuLi5vdXRjb21lS2V5c10pIHx8XG4gICAgICAhdGV4dChyZXN1bHQuaWQpIHx8XG4gICAgICAhaWRzLmluY2x1ZGVzKHJlc3VsdC5pZCkgfHxcbiAgICAgIHNlZW4uaGFzKHJlc3VsdC5pZClcbiAgICApXG4gICAgICBpbnZhbGlkKCk7XG4gICAgY29uc3QgaWQgPSByZXN1bHQuaWQ7XG4gICAgc2Vlbi5hZGQoaWQpO1xuICAgIGNvbnN0IHRhcmdldDogVGFyZ2V0UmVzdWx0ID0geyBpZCwgLi4ub3V0Y29tZShyZXN1bHQpLCByZXBvcnQ6IHJlcG9ydERpcmVjdG9yeShyZXBvcnRzLCBpZCkgfTtcbiAgICBpZiAocmVzdWx0LnBhcnRpdGlvbnMgIT09IHVuZGVmaW5lZCkge1xuICAgICAgY29uc3QgcGFydGl0aW9ucyA9IHJlc3VsdC5wYXJ0aXRpb25zO1xuICAgICAgaWYgKCFBcnJheS5pc0FycmF5KHBhcnRpdGlvbnMpIHx8ICFwYXJ0aXRpb25zLmxlbmd0aCB8fCBwYXJ0aXRpb25zLmxlbmd0aCA+IDIpIGludmFsaWQoKTtcbiAgICAgIHRhcmdldC5wYXJ0aXRpb25zID0gcGFydGl0aW9ucy5tYXAoKHBoYXNlOiB1bmtub3duLCBpbmRleCkgPT4ge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgIW9iamVjdChwaGFzZSkgfHxcbiAgICAgICAgICAha2V5cyhwaGFzZSwgW1wibmV0d29ya1wiLCBcImNoZWNrc1wiLCAuLi5vdXRjb21lS2V5c10pIHx8XG4gICAgICAgICAgKHBoYXNlLm5ldHdvcmsgIT09IFwib2ZmbGluZVwiICYmIHBoYXNlLm5ldHdvcmsgIT09IFwib25saW5lXCIpIHx8XG4gICAgICAgICAgKHBhcnRpdGlvbnMubGVuZ3RoID09PSAyICYmIHBoYXNlLm5ldHdvcmsgIT09IChpbmRleCA9PT0gMCA/IFwib2ZmbGluZVwiIDogXCJvbmxpbmVcIikpIHx8XG4gICAgICAgICAgIUFycmF5LmlzQXJyYXkocGhhc2UuY2hlY2tzKSB8fFxuICAgICAgICAgICFwaGFzZS5jaGVja3MuZXZlcnkodGV4dClcbiAgICAgICAgKVxuICAgICAgICAgIGludmFsaWQoKTtcbiAgICAgICAgY29uc3QgbmV0d29yayA9IHBoYXNlLm5ldHdvcms7XG4gICAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGlkcy5sZW5ndGggPT09IDEgPyB0YXJnZXQucmVwb3J0IDogcmVwb3J0cztcbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAuLi5vdXRjb21lKHBoYXNlKSxcbiAgICAgICAgICBuZXR3b3JrLFxuICAgICAgICAgIGNoZWNrczogcGhhc2UuY2hlY2tzLFxuICAgICAgICAgIHJlcG9ydDogcmVwb3J0RGlyZWN0b3J5KGpvaW4oZGlyZWN0b3J5LCBuZXR3b3JrKSwgaWQpLFxuICAgICAgICB9O1xuICAgICAgfSk7XG4gICAgICBpZiAodGFyZ2V0LnN1Y2Nlc3MgJiYgdGFyZ2V0LnBhcnRpdGlvbnMuc29tZSgocGhhc2UpID0+ICFwaGFzZS5zdWNjZXNzKSkgaW52YWxpZCgpO1xuICAgIH1cbiAgICB0YXJnZXRzLnB1c2godGFyZ2V0KTtcbiAgfVxuICBpZiAoc2Vlbi5zaXplICE9PSBpZHMubGVuZ3RoKSBpbnZhbGlkKCk7XG4gIGNvbnN0IGVycm9yczogSW5mcmFzdHJ1Y3R1cmVFcnJvcltdID0gW107XG4gIGZvciAoY29uc3QgZXJyb3Igb2YgdmFsdWUuZXJyb3JzKSB7XG4gICAgaWYgKCFvYmplY3QoZXJyb3IpIHx8ICFrZXlzKGVycm9yLCBbXCJwaGFzZVwiLCBcIm1lc3NhZ2VcIl0pIHx8ICF0ZXh0KGVycm9yLnBoYXNlKSB8fCAhdGV4dChlcnJvci5tZXNzYWdlKSkgaW52YWxpZCgpO1xuICAgIGVycm9ycy5wdXNoKHsgcGhhc2U6IGVycm9yLnBoYXNlLCBtZXNzYWdlOiBlcnJvci5tZXNzYWdlIH0pO1xuICB9XG4gIGxldCB0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10gfCB1bmRlZmluZWQ7XG4gIGlmICh2YWx1ZS50aW1pbmdzICE9PSB1bmRlZmluZWQpIHtcbiAgICBpZiAoIUFycmF5LmlzQXJyYXkodmFsdWUudGltaW5ncykpIGludmFsaWQoKTtcbiAgICB0aW1pbmdzID0gdmFsdWUudGltaW5ncy5tYXAoKGVudHJ5OiB1bmtub3duKSA9PiB7XG4gICAgICBpZiAoXG4gICAgICAgICFvYmplY3QoZW50cnkpIHx8XG4gICAgICAgICFrZXlzKGVudHJ5LCBbXCJwaGFzZVwiLCBcIm1pbGxpc2Vjb25kc1wiXSkgfHxcbiAgICAgICAgIXRleHQoZW50cnkucGhhc2UpIHx8XG4gICAgICAgIHR5cGVvZiBlbnRyeS5taWxsaXNlY29uZHMgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKGVudHJ5Lm1pbGxpc2Vjb25kcykgfHxcbiAgICAgICAgZW50cnkubWlsbGlzZWNvbmRzIDwgMFxuICAgICAgKVxuICAgICAgICBpbnZhbGlkKCk7XG4gICAgICByZXR1cm4geyBwaGFzZTogZW50cnkucGhhc2UsIG1pbGxpc2Vjb25kczogZW50cnkubWlsbGlzZWNvbmRzIH07XG4gICAgfSk7XG4gIH1cbiAgbGV0IGNvbnN1bWVyOiBSdW5SZXBvcnRbXCJjb25zdW1lclwiXTtcbiAgaWYgKHZhbHVlLmNvbnN1bWVyICE9PSB1bmRlZmluZWQpIHtcbiAgICBpZiAoIW9iamVjdCh2YWx1ZS5jb25zdW1lcikgfHwgIWtleXModmFsdWUuY29uc3VtZXIsIFsuLi5jb25zdW1lclBoYXNlc10pKSBpbnZhbGlkKCk7XG4gICAgY29uc3VtZXIgPSB7fTtcbiAgICBmb3IgKGNvbnN0IHBoYXNlIG9mIGNvbnN1bWVyUGhhc2VzKSB7XG4gICAgICBpZiAoIU9iamVjdC5oYXNPd24odmFsdWUuY29uc3VtZXIsIHBoYXNlKSkgY29udGludWU7XG4gICAgICBjb25zdCBzdGF0ZSA9IHZhbHVlLmNvbnN1bWVyW3BoYXNlXTtcbiAgICAgIGlmIChzdGF0ZSAhPT0gXCJwYXNzZWRcIiAmJiBzdGF0ZSAhPT0gXCJmYWlsZWRcIikgaW52YWxpZCgpO1xuICAgICAgY29uc3VtZXJbcGhhc2VdID0gc3RhdGU7XG4gICAgfVxuICB9XG4gIHJldHVybiB7XG4gICAgdmVyc2lvbjogMSxcbiAgICB0YXJnZXRzLFxuICAgIGVycm9ycyxcbiAgICAuLi4oY29uc3VtZXIgPyB7IGNvbnN1bWVyIH0gOiB7fSksXG4gICAgLi4uKHRpbWluZ3MgPT09IHVuZGVmaW5lZCA/IHt9IDogeyB0aW1pbmdzIH0pLFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gd3JpdGVSdW5SZXBvcnQocGF0aDogc3RyaW5nLCByZXBvcnQ6IFJ1blJlcG9ydCk6IHZvaWQge1xuICBjb25zdCB0ZW1wb3JhcnkgPSBgJHtwYXRofS4ke1N0cmluZyhwcm9jZXNzLnBpZCl9LnRtcGA7XG4gIHRyeSB7XG4gICAgd3JpdGVGaWxlU3luYyh0ZW1wb3JhcnksIEpTT04uc3RyaW5naWZ5KHJlcG9ydCwgbnVsbCwgMikpO1xuICAgIHJlbmFtZVN5bmModGVtcG9yYXJ5LCBwYXRoKTtcbiAgfSBmaW5hbGx5IHtcbiAgICBybVN5bmModGVtcG9yYXJ5LCB7IGZvcmNlOiB0cnVlIH0pO1xuICB9XG59XG5cbi8qKiBLZWVwIHN5bmNocm9ub3VzIGxvY2FsIGFkYXB0ZXJzIGFuZCBhc3luY2hyb25vdXMgaG9zdGVkIGFkYXB0ZXJzIG9uIG9uZSBldmlkZW5jZSBsaWZlY3ljbGUuICovXG5mdW5jdGlvbiB0YXJnZXRSZXBvcnRlcihydW46IFJ1blJlcG9ydCwgaWQ6IHN0cmluZywgY292ZXJhZ2U6IHN0cmluZykge1xuICBjb25zdCByZXN1bHQgPSBydW4udGFyZ2V0cy5maW5kKChlbnRyeSkgPT4gZW50cnkuaWQgPT09IGlkKTtcbiAgaWYgKCFyZXN1bHQpIHRocm93IG5ldyBFcnJvcihgVW5zZWxlY3RlZCBDSSB0YXJnZXQ6ICR7aWR9YCk7XG4gIGxldCBiZWZvcmU6IFJldHVyblR5cGU8dHlwZW9mIHJlcG9ydFN0YXRlPiB8IHVuZGVmaW5lZDtcbiAgcmV0dXJuIHtcbiAgICBiZWdpbjogKCkgPT4ge1xuICAgICAgcmVzdWx0LnN0YXJ0ZWQgPSBuZXcgRGF0ZSgpLnRvSVNPU3RyaW5nKCk7XG4gICAgICByZXN1bHQuc3VjY2VzcyA9IGZhbHNlO1xuICAgICAgZGVsZXRlIHJlc3VsdC5lcnJvcjtcbiAgICAgIG1rZGlyU3luYyhyZXN1bHQucmVwb3J0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGJlZm9yZSA9IHJlcG9ydFN0YXRlKGNvdmVyYWdlKTtcbiAgICAgIHJldHVybiByZXN1bHQucmVwb3J0O1xuICAgIH0sXG4gICAgcGFzczogKCkgPT4ge1xuICAgICAgcmVzdWx0LnN1Y2Nlc3MgPSB0cnVlO1xuICAgIH0sXG4gICAgZmFpbDogKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgICByZXN1bHQuc3VjY2VzcyA9IGZhbHNlO1xuICAgICAgcmVzdWx0LmVycm9yID0gZXJyb3JNZXNzYWdlKGVycm9yKTtcbiAgICAgIGlmIChiZWZvcmUgPT09IHVuZGVmaW5lZCkgcnVuLmVycm9ycy5wdXNoKHsgcGhhc2U6IGByZXBvcnRzOiR7aWR9YCwgbWVzc2FnZTogcmVzdWx0LmVycm9yIH0pO1xuICAgICAgd3JpdGVEaWFnbm9zdGljVGV4dChgJHtpZH06ICR7cmVzdWx0LmVycm9yfWApO1xuICAgIH0sXG4gICAgZmluaXNoOiAoKSA9PiB7XG4gICAgICBpZiAoYmVmb3JlICE9PSB1bmRlZmluZWQpIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBjb2xsZWN0UmVwb3J0cyhjb3ZlcmFnZSwgam9pbihyZXN1bHQucmVwb3J0LCBcImNvdmVyYWdlXCIpLCBiZWZvcmUsIHRydWUpO1xuICAgICAgICAgIGFwcGVuZEJyb3dzZXJUaW1pbmdzKGpvaW4ocmVzdWx0LnJlcG9ydCwgXCJjb3ZlcmFnZVwiKSwgaWQpO1xuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICAgIGNvbnN0IG1lc3NhZ2UgPSBlcnJvck1lc3NhZ2UoZXJyb3IpO1xuICAgICAgICAgIHJ1bi5lcnJvcnMucHVzaCh7IHBoYXNlOiBgcmVwb3J0czoke2lkfWAsIG1lc3NhZ2UgfSk7XG4gICAgICAgICAgcmVzdWx0LnN1Y2Nlc3MgPSBmYWxzZTtcbiAgICAgICAgICByZXN1bHQuZXJyb3IgPSBbcmVzdWx0LmVycm9yLCBgUmVwb3J0IGNvbGxlY3Rpb24gZmFpbGVkOiAke21lc3NhZ2V9YF0uZmlsdGVyKEJvb2xlYW4pLmpvaW4oXCI7IFwiKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgcmVzdWx0LmZpbmlzaGVkID0gbmV3IERhdGUoKS50b0lTT1N0cmluZygpO1xuICAgIH0sXG4gIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydW5SZXBvcnRlZFRhcmdldChcbiAgcnVuOiBSdW5SZXBvcnQsXG4gIGlkOiBzdHJpbmcsXG4gIGNvdmVyYWdlOiBzdHJpbmcsXG4gIGFjdGlvbjogKHJlcG9ydDogc3RyaW5nKSA9PiB2b2lkLFxuKTogdm9pZCB7XG4gIGNvbnN0IGF0dGVtcHQgPSB0YXJnZXRSZXBvcnRlcihydW4sIGlkLCBjb3ZlcmFnZSk7XG4gIHRyeSB7XG4gICAgYWN0aW9uKGF0dGVtcHQuYmVnaW4oKSk7XG4gICAgYXR0ZW1wdC5wYXNzKCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgYXR0ZW1wdC5mYWlsKGVycm9yKTtcbiAgfSBmaW5hbGx5IHtcbiAgICBhdHRlbXB0LmZpbmlzaCgpO1xuICB9XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5SZXBvcnRlZFRhcmdldEFzeW5jKFxuICBydW46IFJ1blJlcG9ydCxcbiAgaWQ6IHN0cmluZyxcbiAgY292ZXJhZ2U6IHN0cmluZyxcbiAgYWN0aW9uOiAocmVwb3J0OiBzdHJpbmcpID0+IFByb21pc2U8dm9pZD4sXG4pOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgYXR0ZW1wdCA9IHRhcmdldFJlcG9ydGVyKHJ1biwgaWQsIGNvdmVyYWdlKTtcbiAgdHJ5IHtcbiAgICBhd2FpdCBhY3Rpb24oYXR0ZW1wdC5iZWdpbigpKTtcbiAgICBhdHRlbXB0LnBhc3MoKTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBhdHRlbXB0LmZhaWwoZXJyb3IpO1xuICB9IGZpbmFsbHkge1xuICAgIGF0dGVtcHQuZmluaXNoKCk7XG4gIH1cbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1blN1Y2NlZWRlZChydW46IFJ1blJlcG9ydCk6IGJvb2xlYW4ge1xuICByZXR1cm4gIXJ1bi5lcnJvcnMubGVuZ3RoICYmIHJ1bi50YXJnZXRzLmxlbmd0aCA+IDAgJiYgcnVuLnRhcmdldHMuZXZlcnkoKHRhcmdldCkgPT4gdGFyZ2V0LnN1Y2Nlc3MpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVuU3VtbWFyeShydW46IFJ1blJlcG9ydCwgcmVwb3J0czogc3RyaW5nKTogc3RyaW5nIHtcbiAgY29uc3QgcGFzc2VkID0gcnVuLnRhcmdldHMuZmlsdGVyKCh0YXJnZXQpID0+IHRhcmdldC5zdWNjZXNzKS5sZW5ndGg7XG4gIHJldHVybiBgTG9jYWwgQ0k6ICR7U3RyaW5nKHBhc3NlZCl9LyR7U3RyaW5nKHJ1bi50YXJnZXRzLmxlbmd0aCl9IExpbnV4IHg2NCB0YXJnZXRzIHBhc3NlZDsgJHtTdHJpbmcocnVuLmVycm9ycy5sZW5ndGgpfSBpbmZyYXN0cnVjdHVyZSBlcnJvcnMuIFJlcG9ydHM6ICR7cmVwb3J0c31gO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUywyQkFBMkI7QUFDcEMsU0FBUyw0QkFBNEI7QUFDckMsU0FBUyxxQkFBcUI7QUFDOUIsU0FBUyxZQUFZLGNBQWM7QUFnQm5DLE1BQU0saUJBQWlCLENBQUMsb0JBQW9CLGtCQUFrQixrQkFBa0I7QUFnQnpFLFNBQVMsY0FBYyxTQUEwQixPQUFlLFNBQXVCO0FBQzVGLFVBQVEsS0FBSyxFQUFFLE9BQU8sY0FBYyxLQUFLLE1BQU0sWUFBWSxJQUFJLElBQUksT0FBTyxFQUFFLENBQUM7QUFDL0U7QUFFQSxlQUFzQixlQUFrQixTQUEwQixPQUFlLFFBQXNDO0FBQ3JILFFBQU0sVUFBVSxZQUFZLElBQUk7QUFDaEMsTUFBSTtBQUNGLFdBQU8sTUFBTSxPQUFPO0FBQUEsRUFDdEIsVUFBRTtBQUNBLGtCQUFjLFNBQVMsT0FBTyxPQUFPO0FBQUEsRUFDdkM7QUFDRjtBQUNBLGVBQXNCLG9CQUNwQixLQUNBLE9BQ0EsU0FDWTtBQUNaLFFBQU0sV0FBWSxJQUFJLGFBQWEsQ0FBQztBQUNwQyxNQUFJO0FBQ0YsVUFBTSxTQUFTLE1BQU0sZUFBZ0IsSUFBSSxZQUFZLENBQUMsR0FBSSxPQUFPLE9BQU87QUFDeEUsYUFBUyxLQUFLLElBQUk7QUFDbEIsV0FBTztBQUFBLEVBQ1QsU0FBUyxTQUFTO0FBQ2hCLGFBQVMsS0FBSyxJQUFJO0FBQ2xCLFVBQU07QUFBQSxFQUNSO0FBQ0Y7QUFFTyxTQUFTLHFCQUFxQixLQUEwQjtBQUM3RCxTQUFPLGVBQWUsSUFBSSxDQUFDLFVBQVUsS0FBSyxLQUFLLEtBQUssSUFBSSxXQUFXLEtBQUssS0FBSyxlQUFlLEVBQUU7QUFDaEc7QUFFQSxTQUFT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QUFBQSxJQUNBLFFBQVEsTUFBTTtBQUNaLFVBQUksV0FBVyxRQUFXO0FBQ3hCLFlBQUk7QUFDRix5QkFBZSxVQUFVLEtBQUssT0FBTyxRQUFRLFVBQVUsR0FBRyxRQUFRLElBQUk7QUFDdEUsK0JBQXFCLEtBQUssT0FBTyxRQUFRLFVBQVUsR0FBRyxFQUFFO0FBQUEsUUFDMUQsU0FBUyxPQUFPO0FBQ2QsZ0JBQU0sVUFBVSxhQUFhLEtBQUs7QUFDbEMsY0FBSSxPQUFPLEtBQUssRUFBRSxPQUFPLFdBQVcsRUFBRSxJQUFJLFFBQVEsQ0FBQztBQUNuRCxpQkFBTyxVQUFVO0FBQ2pCLGlCQUFPLFFBQVEsQ0FBQyxPQUFPLE9BQU8sNkJBQTZCLE9BQU8sRUFBRSxFQUFFLE9BQU8sT0FBTyxFQUFFLEtBQUssSUFBSTtBQUFBLFFBQ2pHO0FBQUEsTUFDRjtBQUNBLGFBQU8sWUFBVyxvQkFBSSxLQUFLLEdBQUUsWUFBWTtBQUFBLElBQzNDO0FBQUEsRUFDRjtBQUNGO0FBRU8sU0FBUyxrQkFDZCxLQUNBLElBQ0EsVUFDQSxRQUNNO0FBQ04sUUFBTSxVQUFVLGVBQWUsS0FBSyxJQUFJLFFBQVE7QUFDaEQsTUFBSTtBQUNGLFdBQU8sUUFBUSxNQUFNLENBQUM7QUFDdEIsWUFBUSxLQUFLO0FBQUEsRUFDZixTQUFTLE9BQU87QUFDZCxZQUFRLEtBQUssS0FBSztBQUFBLEVBQ3BCLFVBQUU7QUFDQSxZQUFRLE9BQU87QUFBQSxFQUNqQjtBQUNGO0FBRUEsZUFBc0IsdUJBQ3BCLEtBQ0EsSUFDQSxVQUNBLFFBQ2U7QUFDZixRQUFNLFVBQVUsZUFBZSxLQUFLLElBQUksUUFBUTtBQUNoRCxNQUFJO0FBQ0YsVUFBTSxPQUFPLFFBQVEsTUFBTSxDQUFDO0FBQzVCLFlBQVEsS0FBSztBQUFBLEVBQ2YsU0FBUyxPQUFPO0FBQ2QsWUFBUSxLQUFLLEtBQUs7QUFBQSxFQUNwQixVQUFFO0FBQ0EsWUFBUSxPQUFPO0FBQUEsRUFDakI7QUFDRjtBQUVPLFNBQVMsYUFBYSxLQUF5QjtBQUNwRCxTQUFPLENBQUMsSUFBSSxPQUFPLFVBQVUsSUFBSSxRQUFRLFNBQVMsS0FBSyxJQUFJLFFBQVEsTUFBTSxDQUFDLFdBQVcsT0FBTyxPQUFPO0FBQ3JHO0FBRU8sU0FBUyxXQUFXLEtBQWdCLFNBQXlCO0FBQ2xFLFFBQU0sU0FBUyxJQUFJLFFBQVEsT0FBTyxDQUFDLFdBQVcsT0FBTyxPQUFPLEVBQUU7QUFDOUQsU0FBTyxhQUFhLE9BQU8sTUFBTSxDQUFDLElBQUksT0FBTyxJQUFJLFFBQVEsTUFBTSxDQUFDLDhCQUE4QixPQUFPLElBQUksT0FBTyxNQUFNLENBQUMsb0NBQW9DLE9BQU87QUFDcEs7IiwibmFtZXMiOlsidmFsdWUiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1yZXN1bHRzLm1qcyJ9
