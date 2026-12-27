import { consumerJourneys, type ConsumerSelection } from "./ci-operations.mjs";
import { writeDiagnosticText } from "../../../diagnostics/diagnostics.mjs";
import { appendBrowserTimings } from "./ci-browser-timings.mjs";
import { describeError } from "../../../diagnostics/diagnostic-errors.mjs";
import { isRecord as object } from "../../../runtime/values.mjs";
interface CheckOutcome {
  success: boolean;
  error?: string;
  report: string;
  started?: string;
  finished?: string;
}
export interface TargetResult extends CheckOutcome {
  id: string;
  partitions?: (CheckOutcome & { network: "offline" | "online"; checks: string[] })[];
}
export interface InfrastructureError {
  phase: string;
  message: string;
}
const consumerPhases = ["consumer prepare", "consumer check", "consumer cleanup"] as const;
export type ConsumerPhase = (typeof consumerPhases)[number];
type PhaseOutcome = "passed" | "failed";
export interface RunReport {
  version: 1;
  targets: TargetResult[];
  errors: InfrastructureError[];
  timings?: CIPhaseTiming[];
  consumer?: Partial<Record<ConsumerPhase, PhaseOutcome>>;
}

export interface CIPhaseTiming {
  phase: string;
  milliseconds: number;
}

export function recordCIPhase(timings: CIPhaseTiming[], phase: string, started: number): void {
  timings.push({ phase, milliseconds: Math.round(performance.now() - started) });
}

export async function measureCIPhase<T>(timings: CIPhaseTiming[], phase: string, action: () => Promise<T>): Promise<T> {
  const started = performance.now();
  try {
    return await action();
  } finally {
    recordCIPhase(timings, phase, started);
  }
}
export async function reportConsumerPhase<T>(
  run: RunReport,
  phase: ConsumerPhase,
  execute: () => Promise<T>,
): Promise<T> {
  const outcomes = (run.consumer ??= {});
  try {
    const result = await measureCIPhase((run.timings ??= []), phase, execute);
    outcomes[phase] = "passed";
    return result;
  } catch (failure) {
    outcomes[phase] = "failed";
    throw failure;
  }
}

// Successful process exit alone does not demonstrate which consumer journeys ran.
// Keep the full report beside its logs and project only validated case durations
// into the existing native/container result contract.
export function consumerEvidence(value: unknown, selection: ConsumerSelection, phase?: "prepare" | "check") {
  if (
    !object(value) ||
    value.version !== 3 ||
    value.success !== true ||
    value.kind !== "workbench-consumer-integration" ||
    value.status !== "passed" ||
    !Array.isArray(value.profiles) ||
    !value.profiles.length
  )
    throw new Error("Missing or unsuccessful consumer profiles");
  const expected = new Set(consumerJourneys(selection, phase));
  const missing = new Set(expected);
  const cases: CIPhaseTiming[] = [];
  for (const profile of value.profiles as unknown[]) {
    if (!object(profile) || profile.status !== "passed" || !Array.isArray(profile.cases))
      throw new Error("Unsuccessful consumer profile");
    const seen = new Set<string>();
    for (const entry of profile.cases as unknown[]) {
      if (
        !object(entry) ||
        typeof entry.name !== "string" ||
        !expected.has(entry.name) ||
        seen.has(entry.name) ||
        entry.status !== "passed" ||
        typeof entry.durationMs !== "number" ||
        !Number.isFinite(entry.durationMs) ||
        entry.durationMs < 0
      )
        throw new Error("Unexpected, failed or duplicate consumer journey");
      seen.add(entry.name);
      missing.delete(entry.name);
      cases.push({
        phase: "journey/" + (phase ?? "complete") + "/" + entry.name,
        milliseconds: Math.round(entry.durationMs),
      });
    }
  }
  if (missing.size) throw new Error("Missing consumer journey: " + [...missing].join(", "));
  return cases;
}

export function collectConsumerEvidence(
  run: RunReport,
  output: string,
  selection: ConsumerSelection,
  phase?: "prepare" | "check",
) {
  const rows = consumerEvidence(
    JSON.parse(readBoundedFile(join(output, "results.json"), 16 * 1024 * 1024, "consumer evidence").toString("utf8")),
    selection,
    phase,
  );
  (run.timings ??= []).push(...rows);
}

export function requireConsumerEvidence(run: RunReport, selection?: ConsumerSelection) {
  if (!selection || !runSucceeded(run)) return;
  const phases =
    run.consumer?.["consumer prepare"] !== undefined ? (["prepare", "check"] as const) : (["complete"] as const);
  for (const phase of phases) {
    const expected = consumerJourneys(selection, phase === "complete" ? undefined : phase);
    for (const name of expected) {
      if (!run.timings?.some((item) => item.phase === "journey/" + phase + "/" + name)) {
        run.errors.push({ phase: "consumer", message: "Missing consumer result for " + name + " (" + phase + ")" });
        return;
      }
    }
  }
  if (!run.consumer) run.errors.push({ phase: "consumer", message: "Missing consumer phase result" });
}

// Timings are nested: the worker span includes setup and execution, while
// concurrent consumers can overlap. Show the longest waits independently.
export function ciBottlenecks(timings: readonly CIPhaseTiming[]) {
  const longest = new Map<string, CIPhaseTiming>();
  for (const item of timings) {
    // An image reference and a route can themselves contain slash characters.
    const phase =
      item.phase.startsWith("image:") || item.phase.startsWith("wait for ")
        ? item.phase
        : item.phase.slice(item.phase.lastIndexOf("/") + 1);
    const category =
      phase.startsWith("wait for ") || phase === "worker admission"
        ? "wait"
        : phase === "job checkout" || phase === "worker setup" || phase === "activate candidate bundles"
          ? "setup"
          : phase === "worker elapsed"
            ? "execution"
            : phase === "cleanup"
              ? "cleanup"
              : phase.startsWith("image:")
                ? "image"
                : undefined;
    if (category && item.milliseconds > (longest.get(category)?.milliseconds ?? 0)) longest.set(category, item);
  }
  return [...longest].map(
    ([category, item]) =>
      category +
      " " +
      item.phase.replace(/[^a-zA-Z0-9_ .+:/-]/g, "_") +
      " " +
      (item.milliseconds / 1000).toFixed(1) +
      " s",
  );
}
export function timingSummary(timings: readonly CIPhaseTiming[]) {
  const totals = new Map<string, number>();
  for (const { phase, milliseconds } of timings) totals.set(phase, (totals.get(phase) ?? 0) + milliseconds);
  const lines: string[] = [];
  for (const [phase, duration] of totals) {
    const name = phase.replace(/[^a-zA-Z0-9_ .+:/-]/g, "_");
    lines.push("- " + name + " " + (duration / 1000).toFixed(1) + " s");
  }
  return lines;
}

export function consumerPhaseSummary(run: RunReport): string[] {
  return consumerPhases
    .filter(
      (phase) =>
        phase === "consumer check" ||
        Object.hasOwn(run.consumer ?? {}, "consumer prepare") ||
        Object.hasOwn(run.consumer ?? {}, "consumer cleanup"),
    )
    .map((phase) => `- ${phase}: ${run.consumer?.[phase] ?? "did not start"}`);
}

import { readBoundedFile } from "../../../runtime/file-reads.ts";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { collectReports, reportState } from "./ci-reports.mjs";
import type { BinaryLike } from "crypto";

export const errorMessage = describeError;
export const reportDirectory = (reports: string, id: BinaryLike) =>
  join(reports, createHash("sha256").update(id).digest("hex").slice(0, 24));

export function createRunReport(ids: string[], reports: string): RunReport {
  if (!ids.length || new Set(ids).size !== ids.length) throw new Error("CI requires unique selected target IDs");
  return {
    version: 1,
    targets: ids.map((id) => ({
      id,
      success: false,
      error: "Target was not executed",
      report: reportDirectory(reports, id),
    })),
    errors: [],
  };
}

/** Validate the entire guest contract before accepting any of its outcomes. */
export function parseRunReport(value: unknown, ids: string[], reports: string): RunReport {
  const text = (entry: unknown): entry is string => typeof entry === "string" && entry.length > 0;
  const keys = (entry: Record<string, unknown>, allowed: string[]) =>
    Object.keys(entry).every((key) => allowed.includes(key));
  function invalid(): never {
    throw new Error("Container produced invalid target results");
  }
  const outcomeKeys = ["success", "error", "report", "started", "finished"];
  const outcome = (result: Record<string, unknown>): CheckOutcome => {
    const { success, error, report, started, finished } = result;
    const timestamp = (value: unknown): value is string =>
      text(value) &&
      Number.isFinite(Date.parse(value)) &&
      new Date(value).toISOString() === value.replace(/(T[0-9]{2}:[0-9]{2}:[0-9]{2})Z$/, "$1.000Z");
    if (typeof success !== "boolean" || !text(report)) invalid();
    if (success ? error !== undefined || !timestamp(started) || !timestamp(finished) : !text(error)) invalid();
    if (started !== undefined && !timestamp(started)) invalid();
    if (
      finished !== undefined &&
      (!timestamp(started) || !timestamp(finished) || Date.parse(finished) < Date.parse(started))
    )
      invalid();
    return {
      success,
      report,
      ...(typeof error === "string" ? { error } : {}),
      ...(started === undefined ? {} : { started }),
      ...(finished === undefined ? {} : { finished }),
    };
  };
  if (
    !object(value) ||
    !keys(value, ["version", "targets", "errors", "timings", "consumer"]) ||
    value.version !== 1 ||
    !Array.isArray(value.targets) ||
    !Array.isArray(value.errors)
  )
    invalid();
  const seen = new Set<string>();
  const targets: TargetResult[] = [];
  for (const result of value.targets) {
    if (
      !object(result) ||
      !keys(result, ["id", "partitions", ...outcomeKeys]) ||
      !text(result.id) ||
      !ids.includes(result.id) ||
      seen.has(result.id)
    )
      invalid();
    const id = result.id;
    seen.add(id);
    const target: TargetResult = { id, ...outcome(result), report: reportDirectory(reports, id) };
    if (result.partitions !== undefined) {
      const partitions = result.partitions;
      if (!Array.isArray(partitions) || !partitions.length || partitions.length > 2) invalid();
      target.partitions = partitions.map((phase: unknown, index) => {
        if (
          !object(phase) ||
          !keys(phase, ["network", "checks", ...outcomeKeys]) ||
          (phase.network !== "offline" && phase.network !== "online") ||
          (partitions.length === 2 && phase.network !== (index === 0 ? "offline" : "online")) ||
          !Array.isArray(phase.checks) ||
          !phase.checks.length ||
          new Set(phase.checks).size !== phase.checks.length ||
          !phase.checks.every(text)
        )
          invalid();
        const network = phase.network;
        const directory = ids.length === 1 ? target.report : reports;
        return {
          ...outcome(phase),
          network,
          checks: phase.checks,
          report: reportDirectory(join(directory, network), id),
        };
      });
      if (target.success && target.partitions.some((phase) => !phase.success)) invalid();
    }
    targets.push(target);
  }
  if (seen.size !== ids.length) invalid();
  const errors: InfrastructureError[] = [];
  for (const error of value.errors) {
    if (!object(error) || !keys(error, ["phase", "message"]) || !text(error.phase) || !text(error.message)) invalid();
    errors.push({ phase: error.phase, message: error.message });
  }
  let timings: CIPhaseTiming[] | undefined;
  if (value.timings !== undefined) {
    if (!Array.isArray(value.timings)) invalid();
    timings = value.timings.map((entry: unknown) => {
      if (
        !object(entry) ||
        !keys(entry, ["phase", "milliseconds"]) ||
        !text(entry.phase) ||
        typeof entry.milliseconds !== "number" ||
        !Number.isSafeInteger(entry.milliseconds) ||
        entry.milliseconds < 0
      )
        invalid();
      return { phase: entry.phase, milliseconds: entry.milliseconds };
    });
  }
  let consumer: RunReport["consumer"];
  if (value.consumer !== undefined) {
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
    ...(consumer ? { consumer } : {}),
    ...(timings === undefined ? {} : { timings }),
  };
}

export function writeRunReport(path: string, report: RunReport): void {
  const temporary = `${path}.${String(process.pid)}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(report, null, 2));
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** Keep synchronous local adapters and asynchronous hosted adapters on one evidence lifecycle. */
function targetReporter(run: RunReport, id: string, coverage: string) {
  const result = run.targets.find((entry) => entry.id === id);
  if (!result) throw new Error(`Unselected CI target: ${id}`);
  let before: ReturnType<typeof reportState> | undefined;
  return {
    begin: () => {
      result.started = new Date().toISOString();
      result.success = false;
      delete result.error;
      mkdirSync(result.report, { recursive: true });
      before = reportState(coverage);
      return result.report;
    },
    pass: () => {
      result.success = true;
    },
    fail: (error: unknown) => {
      result.success = false;
      result.error = errorMessage(error);
      if (before === undefined) run.errors.push({ phase: `reports:${id}`, message: result.error });
      writeDiagnosticText(`${id}: ${result.error}`);
    },
    finish: () => {
      if (before !== undefined) {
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
      result.finished = new Date().toISOString();
    },
  };
}

export function runReportedTarget(
  run: RunReport,
  id: string,
  coverage: string,
  action: (report: string) => void,
): void {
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

export async function runReportedTargetAsync(
  run: RunReport,
  id: string,
  coverage: string,
  action: (report: string) => Promise<void>,
): Promise<void> {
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

export function runSucceeded(run: RunReport): boolean {
  return (
    (!run.consumer ||
      (run.consumer["consumer check"] === "passed" &&
        !Object.values(run.consumer).includes("failed") &&
        (run.consumer["consumer prepare"] === undefined || run.consumer["consumer cleanup"] === "passed"))) &&
    !run.errors.length &&
    run.targets.length > 0 &&
    run.targets.every((target) => target.success)
  );
}

/** A target's elapsed span includes waits. Parallel spans cannot be added to estimate wall time. */
export function targetDurations(run: RunReport) {
  return run.targets
    .flatMap(({ id, started, finished }) => {
      if (!started || !finished) return [];
      const milliseconds = Date.parse(finished) - Date.parse(started);
      return Number.isFinite(milliseconds) && milliseconds >= 0 ? [{ id, milliseconds }] : [];
    })
    .sort((a, b) => b.milliseconds - a.milliseconds || a.id.localeCompare(b.id));
}

/** A failed target may also have independent collection and cleanup failures.
 * Keep both and point to the target's retained evidence on either provider. */
export function runFailures(result: RunReport): string[] {
  return [
    ...result.targets
      .filter((target) => !target.success)
      .map((target) => `${target.id}: ${target.error ?? "operation failed"}; reports: ${target.report}`),
    ...result.errors.map(({ phase, message }) => `${phase}: ${message}`),
  ];
}

export function runSummary(run: RunReport, reports: string): string {
  const passed = run.targets.filter((target) => target.success).length;
  const longest = targetDurations(run)[0];
  const detail =
    longest && run.targets.length > 1
      ? " Longest target: " +
        longest.id.replace(/[^a-zA-Z0-9_.+/-]/g, "_") +
        " (" +
        (longest.milliseconds / 1000).toFixed(1) +
        " s)."
      : "";
  const durations = timingSummary(run.timings ?? []);
  return (
    `Local CI: ${String(passed)}/${String(run.targets.length)} Linux x64 targets passed; ${String(run.errors.length)} infrastructure errors. Reports: ${reports}${detail}` +
    (durations.length ? "\n" + durations.join("\n") : "")
  );
}
