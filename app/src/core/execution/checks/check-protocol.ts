import { checkExecutionDescription, type ConfiguredCheck } from "./check-configuration.js";
import { diagnosticError, restoreDiagnosticError, type DiagnosticError } from "../../diagnostics/diagnostics.mjs";
import { isRecord } from "../../runtime/values.mjs";
import type { CheckPhase } from "./check-report.js";
import type { CheckIsolationGroup } from "./check-isolation.js";
import { createHash } from "node:crypto";
import { coverageEvidenceStep } from "./coverage-contract.mjs";
export const CheckWorkerPhase = {
  Plan: "Worker configuration",
  BuildLock: "Build cache admission",
  DependencyLock: "Dependency cache admission",
  Tools: "Worker tool and environment selection",
  Prepare: "Worker dependency and build preparation",
  Isolate: "Worker isolated source preparation",
} as const;
export const CheckMessage = {
  Capacity: "workbench-check-capacity",
  Ready: "workbench-check-ready",
  Start: "workbench-check-start",
  Cancel: "workbench-check-cancel",
  Failure: "workbench-check-failure",
  LogError: "workbench-check-log-error",
  Logs: "workbench-check-logs",
  Activity: "workbench-check-activity",
  BuildProducts: "workbench-check-build-products",
  Phase: "workbench-check-phase",
} as const;
export { coverageEvidenceStep } from "./coverage-contract.mjs";
export const retainedCheckFile = (value: unknown): value is string =>
  typeof value === "string" &&
  (/^step-\d+\.[A-Za-z0-9]{4,12}(?:\.zst|\.gz)?$/.test(value) || coverageEvidenceStep(value) !== undefined);
export interface WorkerCapacity {
  budget: number;
  limit: number;
  mode: "jobserver" | "fixed";
}
export type CheckWorkerMessage =
  | { type: typeof CheckMessage.Capacity; step: number; capacity: WorkerCapacity }
  | { type: typeof CheckMessage.Ready | typeof CheckMessage.Cancel }
  | { type: typeof CheckMessage.Failure | typeof CheckMessage.LogError; error: DiagnosticError }
  | { type: typeof CheckMessage.Activity; writes: [number, number][] }
  | { type: typeof CheckMessage.BuildProducts; products: [string, string][] }
  | { type: typeof CheckMessage.Phase; phase: CheckPhase }
  | { type: typeof CheckMessage.Logs; directory: string; files: string[]; errors: DiagnosticError[] };
export function readCheckMessage(value: unknown): CheckWorkerMessage | undefined {
  if (!value || typeof value !== "object" || !("type" in value)) return;
  switch (value.type) {
    case CheckMessage.Capacity: {
      if (!("step" in value) || !("capacity" in value) || !isRecord(value.capacity)) return;
      const {
        step,
        capacity: { budget, limit, mode },
      } = value;
      if (
        typeof step !== "number" ||
        !Number.isSafeInteger(step) ||
        step < 1 ||
        typeof budget !== "number" ||
        !Number.isSafeInteger(budget) ||
        budget < 1 ||
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > budget ||
        (mode !== "jobserver" && mode !== "fixed")
      )
        return;
      return { type: value.type, step, capacity: { budget, limit, mode } };
    }
    case CheckMessage.Ready:
    case CheckMessage.Cancel:
      return { type: value.type };
    case CheckMessage.Activity: {
      if (!("writes" in value) || !Array.isArray(value.writes)) return;
      const writes: [number, number][] = [];
      for (const pair of value.writes) {
        if (!Array.isArray(pair) || pair.length !== 2) return;
        const [step, time] = pair as unknown[];
        if (
          typeof step !== "number" ||
          !Number.isSafeInteger(step) ||
          step < 1 ||
          typeof time !== "number" ||
          !Number.isFinite(time) ||
          time < 0 ||
          time > 8.64e15
        )
          return;
        writes.push([step, time]);
      }
      return { type: value.type, writes };
    }
    case CheckMessage.Phase: {
      if (!("phase" in value) || !isRecord(value.phase)) return;
      const { name, started, durationMs, status } = value.phase;
      if (
        typeof name !== "string" ||
        !Object.values<string>(CheckWorkerPhase).includes(name) ||
        typeof started !== "string" ||
        started.length !== 24 ||
        !Number.isFinite(Date.parse(started)) ||
        typeof durationMs !== "number" ||
        !Number.isFinite(durationMs) ||
        durationMs < 0 ||
        (status !== "passed" && status !== "failed")
      )
        return;
      return { type: value.type, phase: { name, started, durationMs, status } };
    }
    case CheckMessage.Failure:
    case CheckMessage.LogError:
      if (!("error" in value)) return;
      return { type: value.type, error: diagnosticError(restoreDiagnosticError(value.error)) };
    case CheckMessage.BuildProducts: {
      if (!("products" in value) || !Array.isArray(value.products) || value.products.length > 10000) return;
      const products: [string, string][] = [];
      for (const entry of value.products as unknown[]) {
        if (!Array.isArray(entry) || entry.length !== 2) return;
        const [key, digest] = entry as unknown[];
        if (
          typeof key !== "string" ||
          typeof digest !== "string" ||
          !/^[0-9a-f]{64}$/.test(key) ||
          !/^[0-9a-f]{64}$/.test(digest)
        )
          return;
        products.push([key, digest]);
      }
      return { type: value.type, products };
    }
    case CheckMessage.Logs: {
      if (
        !("directory" in value) ||
        typeof value.directory !== "string" ||
        value.directory.length > 32768 ||
        !("files" in value) ||
        !Array.isArray(value.files) ||
        value.files.length > 10000 ||
        !value.files.every(retainedCheckFile) ||
        !("errors" in value) ||
        !Array.isArray(value.errors) ||
        value.errors.length > 32
      )
        return;
      return {
        type: value.type,
        directory: value.directory,
        files: value.files,
        errors: value.errors.map((error: unknown) => diagnosticError(restoreDiagnosticError(error))),
      };
    }
    default:
      return;
  }
}

export function executionDigest(checks: readonly ConfiguredCheck[]) {
  return checkAdmissionDigest(checks.map((check) => checkExecutionDescription(check)));
}

export function checkAdmissionDigest(groups: unknown[]): string {
  return createHash("sha256").update(JSON.stringify(groups)).digest("hex");
}

/** The admitted manifest must match the coordinator's independent command-line identity. */
export function readCheckAdmission(value: unknown, expected: string | undefined): CheckIsolationGroup[] | undefined {
  if (!isRecord(value) || value.type !== CheckMessage.Start) return;
  if (!Array.isArray(value.isolationGroups) || checkAdmissionDigest(value.isolationGroups) !== expected)
    throw new Error("Check worker admission does not match its isolation manifest");
  return value.isolationGroups as CheckIsolationGroup[];
}

// Admission status can explain a delay but can never release a dependency.
// Use a separate tag so the admitted wrapper never receives the control token.
export function admissionTag(control: string) {
  return createHash("sha256")
    .update("wait:" + control)
    .digest("hex")
    .slice(0, 32);
}

export function admissionReporter(tag: string | undefined) {
  if (tag && !/^[a-f0-9]{32}:\d+$/.test(tag)) throw new Error("Invalid jobserver progress tag");
  const start = performance.now();
  let done = false;
  return (reason?: string) => {
    if (!tag || done) return;
    done = reason === undefined;
    const elapsed = Math.round(performance.now() - start);
    process.stdout.write(`\nWORKBENCH_JOB\t${tag}\t${String(elapsed)}\t${reason?.replace(/\s+/g, " ") ?? ""}\n`);
  };
}
export function admissionReader(control: string, count: number) {
  const prefix = `WORKBENCH_JOB\t${admissionTag(control)}:`;
  return (text: string) => {
    if (!text.startsWith(prefix)) return;
    const [index, time, reason, extra] = text.slice(prefix.length).split("\t", 4);
    if (!index || !time || extra !== undefined || !/^\d+$/.test(index) || !/^\d+$/.test(time)) return;
    const step = Number(index),
      elapsed = Number(time);
    if (
      !Number.isSafeInteger(step) ||
      step < 0 ||
      step > count ||
      !Number.isSafeInteger(elapsed) ||
      elapsed < 0 ||
      reason === undefined ||
      reason.length > 200
    )
      return;
    return { step, elapsed, reason };
  };
}
