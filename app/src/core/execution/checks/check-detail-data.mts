import type { CoverageDetailMetrics } from "./coverage-summary.mjs";
import { isRecord } from "../../runtime/values.mjs";

export const checkDetailPrefix = "WORKBENCH_CHECK_DETAIL\t";
export type CheckDetail =
  | {
      version: 1;
      kind: "tests";
      runId: string;
      profiles: readonly string[];
      tests: number;
      failures: number;
      errors: number;
      skipped: number;
      reasons: readonly string[];
    }
  | { version: 1; kind: "worker-count"; workers: number }
  | {
      version: 1;
      kind: "measurement";
      cpuBudget: number;
      workerCeiling?: number;
      elapsedMs: number;
      peakMemoryBytes?: number;
    }
  | { version: 1; kind: "coverage-unavailable"; root: string; reason: string }
  | {
      version: 1;
      kind: "coverage";
      root: string;
      revision: string;
      current: CoverageDetailMetrics;
      baseline?: CoverageDetailMetrics;
      notice?: string;
    }
  | {
      version: 1;
      kind: "slow";
      scope: "suite" | "test";
      name: string;
      elapsedSeconds: number;
      thresholdSeconds: number;
    };

function metrics(value: unknown): value is CoverageDetailMetrics {
  return (
    isRecord(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(
      ([key, entry]) =>
        ["lines", "statements", "functions", "branches"].includes(key) &&
        isRecord(entry) &&
        ["total", "covered", "skipped"].every(
          (name) => typeof entry[name] === "number" && Number.isFinite(entry[name]) && entry[name] >= 0,
        ) &&
        (entry.pct === "Unknown" ||
          (typeof entry.pct === "number" && Number.isFinite(entry.pct) && entry.pct >= 0 && entry.pct <= 100)),
    )
  );
}

export function readCheckDetail(value: unknown): CheckDetail {
  if (!isRecord(value) || value.version !== 1) throw new Error("Invalid check detail version");
  if (
    value.kind === "worker-count" &&
    typeof value.workers === "number" &&
    Number.isSafeInteger(value.workers) &&
    value.workers > 0
  )
    return { version: 1, kind: "worker-count", workers: value.workers };
  if (
    value.kind === "measurement" &&
    typeof value.cpuBudget === "number" &&
    Number.isSafeInteger(value.cpuBudget) &&
    value.cpuBudget > 0 &&
    (value.workerCeiling === undefined ||
      (typeof value.workerCeiling === "number" &&
        Number.isSafeInteger(value.workerCeiling) &&
        value.workerCeiling >= 1 &&
        value.workerCeiling <= value.cpuBudget)) &&
    typeof value.elapsedMs === "number" &&
    Number.isFinite(value.elapsedMs) &&
    value.elapsedMs >= 0 &&
    (value.peakMemoryBytes === undefined ||
      (typeof value.peakMemoryBytes === "number" &&
        Number.isSafeInteger(value.peakMemoryBytes) &&
        value.peakMemoryBytes > 0))
  )
    return {
      version: 1,
      kind: "measurement",
      cpuBudget: value.cpuBudget,
      ...(value.workerCeiling === undefined ? {} : { workerCeiling: value.workerCeiling }),
      elapsedMs: value.elapsedMs,
      ...(value.peakMemoryBytes === undefined ? {} : { peakMemoryBytes: value.peakMemoryBytes }),
    };
  if (value.kind === "tests") {
    const { runId, profiles, tests, failures, errors, skipped, reasons } = value;
    const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
    const strings = (items: unknown): items is string[] =>
      Array.isArray(items) && items.every((item) => typeof item === "string");
    if (
      typeof runId === "string" &&
      strings(profiles) &&
      strings(reasons) &&
      count(tests) &&
      count(failures) &&
      count(errors) &&
      count(skipped) &&
      failures + errors + skipped <= tests
    )
      return { version: 1, kind: "tests", runId, profiles, tests, failures, errors, skipped, reasons };
  }
  if (value.kind === "coverage-unavailable" && typeof value.root === "string" && typeof value.reason === "string")
    return { version: 1, kind: "coverage-unavailable", root: value.root, reason: value.reason };
  if (
    value.kind === "coverage" &&
    typeof value.root === "string" &&
    typeof value.revision === "string" &&
    metrics(value.current) &&
    (value.baseline === undefined || metrics(value.baseline)) &&
    (value.notice === undefined || typeof value.notice === "string")
  ) {
    return {
      version: 1,
      kind: "coverage",
      root: value.root,
      revision: value.revision,
      current: value.current,
      ...(value.baseline === undefined ? {} : { baseline: value.baseline }),
      ...(value.notice === undefined ? {} : { notice: value.notice }),
    };
  }
  if (
    value.kind === "slow" &&
    (value.scope === "suite" || value.scope === "test") &&
    typeof value.name === "string" &&
    typeof value.elapsedSeconds === "number" &&
    Number.isFinite(value.elapsedSeconds) &&
    value.elapsedSeconds >= 0 &&
    typeof value.thresholdSeconds === "number" &&
    Number.isFinite(value.thresholdSeconds) &&
    value.thresholdSeconds > 0
  )
    return {
      version: 1,
      kind: "slow",
      scope: value.scope,
      name: value.name,
      elapsedSeconds: value.elapsedSeconds,
      thresholdSeconds: value.thresholdSeconds,
    };
  throw new Error("Invalid structured check detail");
}

export function emitCheckDetail(detail: CheckDetail): void {
  if (process.env.WORKBENCH_CHECK_DETAILS === "1") console.log(`${checkDetailPrefix}${JSON.stringify(detail)}`);
}
