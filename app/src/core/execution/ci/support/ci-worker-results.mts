import { combineFailures } from "../../../diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../../../runtime/file-reads.ts";
import { createRunReport, errorMessage, parseRunReport, runSucceeded, type RunReport } from "./ci-results.mjs";

/** Keep completed outcomes and record process failures that the worker could not report. */
export function readWorkerReport(
  file: string,
  ids: string[],
  reports: string,
  phase: string,
  failure?: unknown,
): RunReport {
  let report: RunReport;
  try {
    report = parseRunReport(
      JSON.parse(readBoundedFile(file, 8 * 1024 * 1024, "CI worker report").toString()),
      ids,
      reports,
    );
  } catch (cause) {
    const result = createRunReport(ids, reports);
    const error = failure === undefined ? cause : combineFailures(failure, cause, "Read CI worker results");
    result.errors.push({ phase, message: errorMessage(error) });
    return result;
  }
  const unfinished = report.targets.some(({ finished }) => finished === undefined);
  if (failure !== undefined && (runSucceeded(report) || (unfinished && !report.errors.length)))
    report.errors.push({ phase, message: errorMessage(failure) });
  else if (unfinished && !report.errors.length)
    report.errors.push({ phase, message: "CI worker did not complete all selected targets" });
  return report;
}
