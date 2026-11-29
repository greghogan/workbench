// Generated from ci-results.mts; edit the TypeScript source.
import { writeDiagnosticText } from "../../../diagnostics/diagnostics.mjs";
import { appendBrowserTimings } from "./ci-browser-timings.mjs";
import { describeError } from "../../../diagnostics/diagnostic-errors.mjs";
import { isRecord as object } from "../../../runtime/values.mjs";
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
  if (!object(value) || !keys(value, ["version", "targets", "errors", "timings"]) || value.version !== 1 || !Array.isArray(value.targets) || !Array.isArray(value.errors))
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
  return {
    version: 1,
    targets,
    errors,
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
  createRunReport,
  errorMessage,
  measureCIPhase,
  parseRunReport,
  recordCIPhase,
  reportDirectory,
  runReportedTarget,
  runReportedTargetAsync,
  runSucceeded,
  runSummary,
  writeRunReport
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLXJlc3VsdHMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHdyaXRlRGlhZ25vc3RpY1RleHQgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpY3MubWpzXCI7XG5pbXBvcnQgeyBhcHBlbmRCcm93c2VyVGltaW5ncyB9IGZyb20gXCIuL2NpLWJyb3dzZXItdGltaW5ncy5tanNcIjtcbmltcG9ydCB7IGRlc2NyaWJlRXJyb3IgfSBmcm9tIFwiLi4vLi4vLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5pbXBvcnQgeyBpc1JlY29yZCBhcyBvYmplY3QgfSBmcm9tIFwiLi4vLi4vLi4vcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbnRlcmZhY2UgQ2hlY2tPdXRjb21lIHtcbiAgc3VjY2VzczogYm9vbGVhbjtcbiAgZXJyb3I/OiBzdHJpbmc7XG4gIHJlcG9ydDogc3RyaW5nO1xuICBzdGFydGVkPzogc3RyaW5nO1xuICBmaW5pc2hlZD86IHN0cmluZztcbn1cbmV4cG9ydCBpbnRlcmZhY2UgVGFyZ2V0UmVzdWx0IGV4dGVuZHMgQ2hlY2tPdXRjb21lIHtcbiAgaWQ6IHN0cmluZztcbiAgcGFydGl0aW9ucz86IChDaGVja091dGNvbWUgJiB7IG5ldHdvcms6IFwib2ZmbGluZVwiIHwgXCJvbmxpbmVcIjsgY2hlY2tzOiBzdHJpbmdbXSB9KVtdO1xufVxuZXhwb3J0IGludGVyZmFjZSBJbmZyYXN0cnVjdHVyZUVycm9yIHtcbiAgcGhhc2U6IHN0cmluZztcbiAgbWVzc2FnZTogc3RyaW5nO1xufVxuZXhwb3J0IGludGVyZmFjZSBSdW5SZXBvcnQge1xuICB2ZXJzaW9uOiAxO1xuICB0YXJnZXRzOiBUYXJnZXRSZXN1bHRbXTtcbiAgZXJyb3JzOiBJbmZyYXN0cnVjdHVyZUVycm9yW107XG4gIHRpbWluZ3M/OiBDSVBoYXNlVGltaW5nW107XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ0lQaGFzZVRpbWluZyB7XG4gIHBoYXNlOiBzdHJpbmc7XG4gIG1pbGxpc2Vjb25kczogbnVtYmVyO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVjb3JkQ0lQaGFzZSh0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIHN0YXJ0ZWQ6IG51bWJlcik6IHZvaWQge1xuICB0aW1pbmdzLnB1c2goeyBwaGFzZSwgbWlsbGlzZWNvbmRzOiBNYXRoLnJvdW5kKHBlcmZvcm1hbmNlLm5vdygpIC0gc3RhcnRlZCkgfSk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBtZWFzdXJlQ0lQaGFzZTxUPih0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10sIHBoYXNlOiBzdHJpbmcsIGFjdGlvbjogKCkgPT4gUHJvbWlzZTxUPik6IFByb21pc2U8VD4ge1xuICBjb25zdCBzdGFydGVkID0gcGVyZm9ybWFuY2Uubm93KCk7XG4gIHRyeSB7XG4gICAgcmV0dXJuIGF3YWl0IGFjdGlvbigpO1xuICB9IGZpbmFsbHkge1xuICAgIHJlY29yZENJUGhhc2UodGltaW5ncywgcGhhc2UsIHN0YXJ0ZWQpO1xuICB9XG59XG5pbXBvcnQgeyBta2RpclN5bmMsIHJlbmFtZVN5bmMsIHJtU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgY29sbGVjdFJlcG9ydHMsIHJlcG9ydFN0YXRlIH0gZnJvbSBcIi4vY2ktcmVwb3J0cy5tanNcIjtcbmltcG9ydCB0eXBlIHsgQmluYXJ5TGlrZSB9IGZyb20gXCJjcnlwdG9cIjtcblxuZXhwb3J0IGNvbnN0IGVycm9yTWVzc2FnZSA9IGRlc2NyaWJlRXJyb3I7XG5leHBvcnQgY29uc3QgcmVwb3J0RGlyZWN0b3J5ID0gKHJlcG9ydHM6IHN0cmluZywgaWQ6IEJpbmFyeUxpa2UpID0+XG4gIGpvaW4ocmVwb3J0cywgY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoaWQpLmRpZ2VzdChcImhleFwiKS5zbGljZSgwLCAyNCkpO1xuXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlUnVuUmVwb3J0KGlkczogc3RyaW5nW10sIHJlcG9ydHM6IHN0cmluZyk6IFJ1blJlcG9ydCB7XG4gIGlmICghaWRzLmxlbmd0aCB8fCBuZXcgU2V0KGlkcykuc2l6ZSAhPT0gaWRzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiQ0kgcmVxdWlyZXMgdW5pcXVlIHNlbGVjdGVkIHRhcmdldCBJRHNcIik7XG4gIHJldHVybiB7XG4gICAgdmVyc2lvbjogMSxcbiAgICB0YXJnZXRzOiBpZHMubWFwKChpZCkgPT4gKHtcbiAgICAgIGlkLFxuICAgICAgc3VjY2VzczogZmFsc2UsXG4gICAgICBlcnJvcjogXCJUYXJnZXQgd2FzIG5vdCBleGVjdXRlZFwiLFxuICAgICAgcmVwb3J0OiByZXBvcnREaXJlY3RvcnkocmVwb3J0cywgaWQpLFxuICAgIH0pKSxcbiAgICBlcnJvcnM6IFtdLFxuICB9O1xufVxuXG4vKiogVmFsaWRhdGUgdGhlIGVudGlyZSBndWVzdCBjb250cmFjdCBiZWZvcmUgYWNjZXB0aW5nIGFueSBvZiBpdHMgb3V0Y29tZXMuICovXG5leHBvcnQgZnVuY3Rpb24gcGFyc2VSdW5SZXBvcnQodmFsdWU6IHVua25vd24sIGlkczogc3RyaW5nW10sIHJlcG9ydHM6IHN0cmluZyk6IFJ1blJlcG9ydCB7XG4gIGNvbnN0IHRleHQgPSAoZW50cnk6IHVua25vd24pOiBlbnRyeSBpcyBzdHJpbmcgPT4gdHlwZW9mIGVudHJ5ID09PSBcInN0cmluZ1wiICYmIGVudHJ5Lmxlbmd0aCA+IDA7XG4gIGNvbnN0IGtleXMgPSAoZW50cnk6IFJlY29yZDxzdHJpbmcsIHVua25vd24+LCBhbGxvd2VkOiBzdHJpbmdbXSkgPT5cbiAgICBPYmplY3Qua2V5cyhlbnRyeSkuZXZlcnkoKGtleSkgPT4gYWxsb3dlZC5pbmNsdWRlcyhrZXkpKTtcbiAgZnVuY3Rpb24gaW52YWxpZCgpOiBuZXZlciB7XG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ29udGFpbmVyIHByb2R1Y2VkIGludmFsaWQgdGFyZ2V0IHJlc3VsdHNcIik7XG4gIH1cbiAgY29uc3Qgb3V0Y29tZUtleXMgPSBbXCJzdWNjZXNzXCIsIFwiZXJyb3JcIiwgXCJyZXBvcnRcIiwgXCJzdGFydGVkXCIsIFwiZmluaXNoZWRcIl07XG4gIGNvbnN0IG91dGNvbWUgPSAocmVzdWx0OiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IENoZWNrT3V0Y29tZSA9PiB7XG4gICAgY29uc3QgeyBzdWNjZXNzLCBlcnJvciwgcmVwb3J0LCBzdGFydGVkLCBmaW5pc2hlZCB9ID0gcmVzdWx0O1xuICAgIGNvbnN0IHRpbWVzdGFtcCA9ICh2YWx1ZTogdW5rbm93bik6IHZhbHVlIGlzIHN0cmluZyA9PiB0ZXh0KHZhbHVlKSAmJiBOdW1iZXIuaXNGaW5pdGUoRGF0ZS5wYXJzZSh2YWx1ZSkpO1xuICAgIGlmICh0eXBlb2Ygc3VjY2VzcyAhPT0gXCJib29sZWFuXCIgfHwgIXRleHQocmVwb3J0KSkgaW52YWxpZCgpO1xuICAgIGlmIChzdWNjZXNzID8gZXJyb3IgIT09IHVuZGVmaW5lZCB8fCAhdGltZXN0YW1wKHN0YXJ0ZWQpIHx8ICF0aW1lc3RhbXAoZmluaXNoZWQpIDogIXRleHQoZXJyb3IpKSBpbnZhbGlkKCk7XG4gICAgaWYgKHN0YXJ0ZWQgIT09IHVuZGVmaW5lZCAmJiAhdGltZXN0YW1wKHN0YXJ0ZWQpKSBpbnZhbGlkKCk7XG4gICAgaWYgKGZpbmlzaGVkICE9PSB1bmRlZmluZWQgJiYgKHN0YXJ0ZWQgPT09IHVuZGVmaW5lZCB8fCAhdGltZXN0YW1wKGZpbmlzaGVkKSkpIGludmFsaWQoKTtcbiAgICByZXR1cm4ge1xuICAgICAgc3VjY2VzcyxcbiAgICAgIHJlcG9ydCxcbiAgICAgIC4uLih0eXBlb2YgZXJyb3IgPT09IFwic3RyaW5nXCIgPyB7IGVycm9yIH0gOiB7fSksXG4gICAgICAuLi4oc3RhcnRlZCA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHN0YXJ0ZWQgfSksXG4gICAgICAuLi4oZmluaXNoZWQgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBmaW5pc2hlZCB9KSxcbiAgICB9O1xuICB9O1xuICBpZiAoXG4gICAgIW9iamVjdCh2YWx1ZSkgfHxcbiAgICAha2V5cyh2YWx1ZSwgW1widmVyc2lvblwiLCBcInRhcmdldHNcIiwgXCJlcnJvcnNcIiwgXCJ0aW1pbmdzXCJdKSB8fFxuICAgIHZhbHVlLnZlcnNpb24gIT09IDEgfHxcbiAgICAhQXJyYXkuaXNBcnJheSh2YWx1ZS50YXJnZXRzKSB8fFxuICAgICFBcnJheS5pc0FycmF5KHZhbHVlLmVycm9ycylcbiAgKVxuICAgIGludmFsaWQoKTtcbiAgY29uc3Qgc2VlbiA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBjb25zdCB0YXJnZXRzOiBUYXJnZXRSZXN1bHRbXSA9IFtdO1xuICBmb3IgKGNvbnN0IHJlc3VsdCBvZiB2YWx1ZS50YXJnZXRzKSB7XG4gICAgaWYgKFxuICAgICAgIW9iamVjdChyZXN1bHQpIHx8XG4gICAgICAha2V5cyhyZXN1bHQsIFtcImlkXCIsIFwicGFydGl0aW9uc1wiLCAuLi5vdXRjb21lS2V5c10pIHx8XG4gICAgICAhdGV4dChyZXN1bHQuaWQpIHx8XG4gICAgICAhaWRzLmluY2x1ZGVzKHJlc3VsdC5pZCkgfHxcbiAgICAgIHNlZW4uaGFzKHJlc3VsdC5pZClcbiAgICApXG4gICAgICBpbnZhbGlkKCk7XG4gICAgY29uc3QgaWQgPSByZXN1bHQuaWQ7XG4gICAgc2Vlbi5hZGQoaWQpO1xuICAgIGNvbnN0IHRhcmdldDogVGFyZ2V0UmVzdWx0ID0geyBpZCwgLi4ub3V0Y29tZShyZXN1bHQpLCByZXBvcnQ6IHJlcG9ydERpcmVjdG9yeShyZXBvcnRzLCBpZCkgfTtcbiAgICBpZiAocmVzdWx0LnBhcnRpdGlvbnMgIT09IHVuZGVmaW5lZCkge1xuICAgICAgY29uc3QgcGFydGl0aW9ucyA9IHJlc3VsdC5wYXJ0aXRpb25zO1xuICAgICAgaWYgKCFBcnJheS5pc0FycmF5KHBhcnRpdGlvbnMpIHx8ICFwYXJ0aXRpb25zLmxlbmd0aCB8fCBwYXJ0aXRpb25zLmxlbmd0aCA+IDIpIGludmFsaWQoKTtcbiAgICAgIHRhcmdldC5wYXJ0aXRpb25zID0gcGFydGl0aW9ucy5tYXAoKHBoYXNlOiB1bmtub3duLCBpbmRleCkgPT4ge1xuICAgICAgICBpZiAoXG4gICAgICAgICAgIW9iamVjdChwaGFzZSkgfHxcbiAgICAgICAgICAha2V5cyhwaGFzZSwgW1wibmV0d29ya1wiLCBcImNoZWNrc1wiLCAuLi5vdXRjb21lS2V5c10pIHx8XG4gICAgICAgICAgKHBoYXNlLm5ldHdvcmsgIT09IFwib2ZmbGluZVwiICYmIHBoYXNlLm5ldHdvcmsgIT09IFwib25saW5lXCIpIHx8XG4gICAgICAgICAgKHBhcnRpdGlvbnMubGVuZ3RoID09PSAyICYmIHBoYXNlLm5ldHdvcmsgIT09IChpbmRleCA9PT0gMCA/IFwib2ZmbGluZVwiIDogXCJvbmxpbmVcIikpIHx8XG4gICAgICAgICAgIUFycmF5LmlzQXJyYXkocGhhc2UuY2hlY2tzKSB8fFxuICAgICAgICAgICFwaGFzZS5jaGVja3MuZXZlcnkodGV4dClcbiAgICAgICAgKVxuICAgICAgICAgIGludmFsaWQoKTtcbiAgICAgICAgY29uc3QgbmV0d29yayA9IHBoYXNlLm5ldHdvcms7XG4gICAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGlkcy5sZW5ndGggPT09IDEgPyB0YXJnZXQucmVwb3J0IDogcmVwb3J0cztcbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAuLi5vdXRjb21lKHBoYXNlKSxcbiAgICAgICAgICBuZXR3b3JrLFxuICAgICAgICAgIGNoZWNrczogcGhhc2UuY2hlY2tzLFxuICAgICAgICAgIHJlcG9ydDogcmVwb3J0RGlyZWN0b3J5KGpvaW4oZGlyZWN0b3J5LCBuZXR3b3JrKSwgaWQpLFxuICAgICAgICB9O1xuICAgICAgfSk7XG4gICAgICBpZiAodGFyZ2V0LnN1Y2Nlc3MgJiYgdGFyZ2V0LnBhcnRpdGlvbnMuc29tZSgocGhhc2UpID0+ICFwaGFzZS5zdWNjZXNzKSkgaW52YWxpZCgpO1xuICAgIH1cbiAgICB0YXJnZXRzLnB1c2godGFyZ2V0KTtcbiAgfVxuICBpZiAoc2Vlbi5zaXplICE9PSBpZHMubGVuZ3RoKSBpbnZhbGlkKCk7XG4gIGNvbnN0IGVycm9yczogSW5mcmFzdHJ1Y3R1cmVFcnJvcltdID0gW107XG4gIGZvciAoY29uc3QgZXJyb3Igb2YgdmFsdWUuZXJyb3JzKSB7XG4gICAgaWYgKCFvYmplY3QoZXJyb3IpIHx8ICFrZXlzKGVycm9yLCBbXCJwaGFzZVwiLCBcIm1lc3NhZ2VcIl0pIHx8ICF0ZXh0KGVycm9yLnBoYXNlKSB8fCAhdGV4dChlcnJvci5tZXNzYWdlKSkgaW52YWxpZCgpO1xuICAgIGVycm9ycy5wdXNoKHsgcGhhc2U6IGVycm9yLnBoYXNlLCBtZXNzYWdlOiBlcnJvci5tZXNzYWdlIH0pO1xuICB9XG4gIGxldCB0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10gfCB1bmRlZmluZWQ7XG4gIGlmICh2YWx1ZS50aW1pbmdzICE9PSB1bmRlZmluZWQpIHtcbiAgICBpZiAoIUFycmF5LmlzQXJyYXkodmFsdWUudGltaW5ncykpIGludmFsaWQoKTtcbiAgICB0aW1pbmdzID0gdmFsdWUudGltaW5ncy5tYXAoKGVudHJ5OiB1bmtub3duKSA9PiB7XG4gICAgICBpZiAoXG4gICAgICAgICFvYmplY3QoZW50cnkpIHx8XG4gICAgICAgICFrZXlzKGVudHJ5LCBbXCJwaGFzZVwiLCBcIm1pbGxpc2Vjb25kc1wiXSkgfHxcbiAgICAgICAgIXRleHQoZW50cnkucGhhc2UpIHx8XG4gICAgICAgIHR5cGVvZiBlbnRyeS5taWxsaXNlY29uZHMgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKGVudHJ5Lm1pbGxpc2Vjb25kcykgfHxcbiAgICAgICAgZW50cnkubWlsbGlzZWNvbmRzIDwgMFxuICAgICAgKVxuICAgICAgICBpbnZhbGlkKCk7XG4gICAgICByZXR1cm4geyBwaGFzZTogZW50cnkucGhhc2UsIG1pbGxpc2Vjb25kczogZW50cnkubWlsbGlzZWNvbmRzIH07XG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIHtcbiAgICB2ZXJzaW9uOiAxLFxuICAgIHRhcmdldHMsXG4gICAgZXJyb3JzLFxuICAgIC4uLih0aW1pbmdzID09PSB1bmRlZmluZWQgPyB7fSA6IHsgdGltaW5ncyB9KSxcbiAgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHdyaXRlUnVuUmVwb3J0KHBhdGg6IHN0cmluZywgcmVwb3J0OiBSdW5SZXBvcnQpOiB2b2lkIHtcbiAgY29uc3QgdGVtcG9yYXJ5ID0gYCR7cGF0aH0uJHtTdHJpbmcocHJvY2Vzcy5waWQpfS50bXBgO1xuICB0cnkge1xuICAgIHdyaXRlRmlsZVN5bmModGVtcG9yYXJ5LCBKU09OLnN0cmluZ2lmeShyZXBvcnQsIG51bGwsIDIpKTtcbiAgICByZW5hbWVTeW5jKHRlbXBvcmFyeSwgcGF0aCk7XG4gIH0gZmluYWxseSB7XG4gICAgcm1TeW5jKHRlbXBvcmFyeSwgeyBmb3JjZTogdHJ1ZSB9KTtcbiAgfVxufVxuXG4vKiogS2VlcCBzeW5jaHJvbm91cyBsb2NhbCBhZGFwdGVycyBhbmQgYXN5bmNocm9ub3VzIGhvc3RlZCBhZGFwdGVycyBvbiBvbmUgZXZpZGVuY2UgbGlmZWN5Y2xlLiAqL1xuZnVuY3Rpb24gdGFyZ2V0UmVwb3J0ZXIocnVuOiBSdW5SZXBvcnQsIGlkOiBzdHJpbmcsIGNvdmVyYWdlOiBzdHJpbmcpIHtcbiAgY29uc3QgcmVzdWx0ID0gcnVuLnRhcmdldHMuZmluZCgoZW50cnkpID0+IGVudHJ5LmlkID09PSBpZCk7XG4gIGlmICghcmVzdWx0KSB0aHJvdyBuZXcgRXJyb3IoYFVuc2VsZWN0ZWQgQ0kgdGFyZ2V0OiAke2lkfWApO1xuICBsZXQgYmVmb3JlOiBSZXR1cm5UeXBlPHR5cGVvZiByZXBvcnRTdGF0ZT4gfCB1bmRlZmluZWQ7XG4gIHJldHVybiB7XG4gICAgYmVnaW46ICgpID0+IHtcbiAgICAgIHJlc3VsdC5zdGFydGVkID0gbmV3IERhdGUoKS50b0lTT1N0cmluZygpO1xuICAgICAgcmVzdWx0LnN1Y2Nlc3MgPSBmYWxzZTtcbiAgICAgIGRlbGV0ZSByZXN1bHQuZXJyb3I7XG4gICAgICBta2RpclN5bmMocmVzdWx0LnJlcG9ydCwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBiZWZvcmUgPSByZXBvcnRTdGF0ZShjb3ZlcmFnZSk7XG4gICAgICByZXR1cm4gcmVzdWx0LnJlcG9ydDtcbiAgICB9LFxuICAgIHBhc3M6ICgpID0+IHtcbiAgICAgIHJlc3VsdC5zdWNjZXNzID0gdHJ1ZTtcbiAgICB9LFxuICAgIGZhaWw6IChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgICAgcmVzdWx0LnN1Y2Nlc3MgPSBmYWxzZTtcbiAgICAgIHJlc3VsdC5lcnJvciA9IGVycm9yTWVzc2FnZShlcnJvcik7XG4gICAgICBpZiAoYmVmb3JlID09PSB1bmRlZmluZWQpIHJ1bi5lcnJvcnMucHVzaCh7IHBoYXNlOiBgcmVwb3J0czoke2lkfWAsIG1lc3NhZ2U6IHJlc3VsdC5lcnJvciB9KTtcbiAgICAgIHdyaXRlRGlhZ25vc3RpY1RleHQoYCR7aWR9OiAke3Jlc3VsdC5lcnJvcn1gKTtcbiAgICB9LFxuICAgIGZpbmlzaDogKCkgPT4ge1xuICAgICAgaWYgKGJlZm9yZSAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgY29sbGVjdFJlcG9ydHMoY292ZXJhZ2UsIGpvaW4ocmVzdWx0LnJlcG9ydCwgXCJjb3ZlcmFnZVwiKSwgYmVmb3JlLCB0cnVlKTtcbiAgICAgICAgICBhcHBlbmRCcm93c2VyVGltaW5ncyhqb2luKHJlc3VsdC5yZXBvcnQsIFwiY292ZXJhZ2VcIiksIGlkKTtcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICBjb25zdCBtZXNzYWdlID0gZXJyb3JNZXNzYWdlKGVycm9yKTtcbiAgICAgICAgICBydW4uZXJyb3JzLnB1c2goeyBwaGFzZTogYHJlcG9ydHM6JHtpZH1gLCBtZXNzYWdlIH0pO1xuICAgICAgICAgIHJlc3VsdC5zdWNjZXNzID0gZmFsc2U7XG4gICAgICAgICAgcmVzdWx0LmVycm9yID0gW3Jlc3VsdC5lcnJvciwgYFJlcG9ydCBjb2xsZWN0aW9uIGZhaWxlZDogJHttZXNzYWdlfWBdLmZpbHRlcihCb29sZWFuKS5qb2luKFwiOyBcIik7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJlc3VsdC5maW5pc2hlZCA9IG5ldyBEYXRlKCkudG9JU09TdHJpbmcoKTtcbiAgICB9LFxuICB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVuUmVwb3J0ZWRUYXJnZXQoXG4gIHJ1bjogUnVuUmVwb3J0LFxuICBpZDogc3RyaW5nLFxuICBjb3ZlcmFnZTogc3RyaW5nLFxuICBhY3Rpb246IChyZXBvcnQ6IHN0cmluZykgPT4gdm9pZCxcbik6IHZvaWQge1xuICBjb25zdCBhdHRlbXB0ID0gdGFyZ2V0UmVwb3J0ZXIocnVuLCBpZCwgY292ZXJhZ2UpO1xuICB0cnkge1xuICAgIGFjdGlvbihhdHRlbXB0LmJlZ2luKCkpO1xuICAgIGF0dGVtcHQucGFzcygpO1xuICB9IGNhdGNoIChlcnJvcikge1xuICAgIGF0dGVtcHQuZmFpbChlcnJvcik7XG4gIH0gZmluYWxseSB7XG4gICAgYXR0ZW1wdC5maW5pc2goKTtcbiAgfVxufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuUmVwb3J0ZWRUYXJnZXRBc3luYyhcbiAgcnVuOiBSdW5SZXBvcnQsXG4gIGlkOiBzdHJpbmcsXG4gIGNvdmVyYWdlOiBzdHJpbmcsXG4gIGFjdGlvbjogKHJlcG9ydDogc3RyaW5nKSA9PiBQcm9taXNlPHZvaWQ+LFxuKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IGF0dGVtcHQgPSB0YXJnZXRSZXBvcnRlcihydW4sIGlkLCBjb3ZlcmFnZSk7XG4gIHRyeSB7XG4gICAgYXdhaXQgYWN0aW9uKGF0dGVtcHQuYmVnaW4oKSk7XG4gICAgYXR0ZW1wdC5wYXNzKCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgYXR0ZW1wdC5mYWlsKGVycm9yKTtcbiAgfSBmaW5hbGx5IHtcbiAgICBhdHRlbXB0LmZpbmlzaCgpO1xuICB9XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydW5TdWNjZWVkZWQocnVuOiBSdW5SZXBvcnQpOiBib29sZWFuIHtcbiAgcmV0dXJuICFydW4uZXJyb3JzLmxlbmd0aCAmJiBydW4udGFyZ2V0cy5sZW5ndGggPiAwICYmIHJ1bi50YXJnZXRzLmV2ZXJ5KCh0YXJnZXQpID0+IHRhcmdldC5zdWNjZXNzKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1blN1bW1hcnkocnVuOiBSdW5SZXBvcnQsIHJlcG9ydHM6IHN0cmluZyk6IHN0cmluZyB7XG4gIGNvbnN0IHBhc3NlZCA9IHJ1bi50YXJnZXRzLmZpbHRlcigodGFyZ2V0KSA9PiB0YXJnZXQuc3VjY2VzcykubGVuZ3RoO1xuICByZXR1cm4gYExvY2FsIENJOiAke1N0cmluZyhwYXNzZWQpfS8ke1N0cmluZyhydW4udGFyZ2V0cy5sZW5ndGgpfSBMaW51eCB4NjQgdGFyZ2V0cyBwYXNzZWQ7ICR7U3RyaW5nKHJ1bi5lcnJvcnMubGVuZ3RoKX0gaW5mcmFzdHJ1Y3R1cmUgZXJyb3JzLiBSZXBvcnRzOiAke3JlcG9ydHN9YDtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQVMsNEJBQTRCO0FBQ3JDLFNBQVMscUJBQXFCO0FBQzlCLFNBQVMsWUFBWSxjQUFjO0FBNEI1QixTQUFTLGNBQWMsU0FBMEIsT0FBZSxTQUF1QjtBQUM1RixVQUFRLEtBQUssRUFBRSxPQUFPLGNBQWMsS0FBSyxNQUFNLFlBQVksSUFBSSxJQUFJLE9BQU8sRUFBRSxDQUFDO0FBQy9FO0FBRUEsZUFBc0IsZUFBa0IsU0FBMEIsT0FBZSxRQUFzQztBQUNySCxRQUFNLFVBQVUsWUFBWSxJQUFJO0FBQ2hDLE1BQUk7QUFDRixXQUFPLE1BQU0sT0FBTztBQUFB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
