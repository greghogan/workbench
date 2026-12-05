import type { WorkerCapacity } from "./check-protocol.js";
import { CheckEvent, LogCompression, type ProcessTermination } from "../../diagnostics/diagnostic-contract.mjs";
import { CheckState, diagnosticError, describeError, type DiagnosticError } from "../../diagnostics/diagnostics.mjs";
import { performance } from "node:perf_hooks";
import {
  copyFileSync,
  constants,
  mkdirSync,
  writeFileSync,
  linkSync,
  rmSync,
  lstatSync,
  realpathSync,
  createReadStream,
} from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { Writable } from "node:stream";
import { transferLog } from "../../storage/logs/log-codec.js";
import {
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLock,
} from "../../storage/cache-lock.js";
import { ownedPath } from "../../runtime/paths.js";
import { userDirectory } from "../../storage/storage.js";
import { createHash, randomUUID } from "node:crypto";
import { coverageEvidenceStep } from "./check-protocol.js";
import { type CheckDetail, checkDetailPrefix, readCheckDetail } from "./check-detail-data.mjs";
import type { CheckPlan } from "./check-plan.js";
import type { CheckInputScope } from "./check-input-scope.js";

export interface CheckCacheReport {
  outcome: "fresh" | "reused";
  inputScope: CheckInputScope;
  reason?: string;
  groups?: { path: string; environment: string; checks: string[]; inputScope: CheckInputScope; backend?: string }[];
}

export type CheckGateRunner = (
  plan: import("./check-plan.js").CheckPlan,
  cache: CheckCacheReport,
  buildProducts?: Map<string, string>,
) => Promise<CheckRunResult>;

export interface CheckPhase {
  name: string;
  started: string;
  durationMs: number;
  status: "passed" | "failed";
  root?: string;
  environment?: string;
}
export type CheckPhaseObserver = (phase: CheckPhase) => void;

export async function measureCheckPhase<T>(
  name: string,
  action: () => T,
  observe?: CheckPhaseObserver,
): Promise<Awaited<T>> {
  if (!observe) return await action();
  const wallTime = new Date().toISOString();
  const started = performance.now();
  let status: CheckPhase["status"] = "failed";
  try {
    const result = await action();
    status = "passed";
    return result;
  } finally {
    observe({ name, started: wallTime, durationMs: performance.now() - started, status });
  }
}

export interface CheckResult {
  name: string;
  role: string;
  root: string;
  environment: string;
  status: CheckState;
  started?: string;
  finished?: string;
  group?: number;
  log?: string;
  coverageReports?: string[];
  error?: DiagnosticError;
  blockedReason?: string;
  durationMs?: number;
  machineWaitMs?: number;
  commandMs?: number;
  /** Upper bound sent to the command or its elastic jobserver, not observed CPU usage. */
  workers?: WorkerCapacity;
  workerLimitSource?: "project" | "checkout" | "invocation";
  isolation?: "linux" | "macos" | "unscoped";
  details: CheckDetail[];
  omittedDetails: number;
}
export interface CheckRunResult {
  version: 1;
  kind: "workbench-check-run";
  id: string;
  started: string;
  finished?: string;
  status: Exclude<CheckState, typeof CheckState.Pending | typeof CheckState.Blocked>;
  reused?: { verified: string };
  cache?: CheckCacheReport;
  logs?: string;
  logFinalizationDurationMs?: number;
  error?: string;
  checks: CheckResult[];
  /** Group indices refer to this report's ordered groups. */
  lastFinishedGroup?: number;
  completionChain?: number[];
  groups: {
    root: string;
    environment: string;
    status: CheckResult["status"];
    started?: string;
    finished?: string;
    stdout?: string;
    stderr?: string;
    error?: DiagnosticError;
    termination?: ProcessTermination;
    admission?: {
      buildLockMs?: number;
      dependencyLockMs?: number;
      dependencyMs: number;
      machineWaitMs?: number;
      readyWaitMs: number;
      predecessor?: { group: number; phase: "setup" | "complete" };
      limit?: "jobs" | "workers" | "memory";
      slots: number;
    };
  }[];
  logIssues: DiagnosticError[];
}

/** The group transcript also covers checks whose output was streamed live. */
export function checkTranscript(run: Pick<CheckRunResult, "groups">, check: CheckResult): string | undefined {
  if (check.log) return check.log;
  if (check.group !== undefined) return run.groups[check.group]?.stderr ?? run.groups[check.group]?.stdout;
  const matches = run.groups.filter(
    ({ root, environment }) => root === check.root && environment === check.environment,
  );
  return matches.length === 1 ? (matches[0]?.stderr ?? matches[0]?.stdout) : undefined;
}

/** Export failed check evidence only after log storage has sanitized the original streams. */
export async function retainFailedCheckLogs(
  directory: string,
  logs: string,
  run: CheckRunResult,
  retained: readonly { name: string; bytes: number }[],
): Promise<{ directory: string; report: CheckRunResult } | undefined> {
  if (run.status === CheckState.Passed) return;
  const unsuccessful = (status: CheckState) => status === CheckState.Failed || status === CheckState.Cancelled;
  const selected = new Set([
    ...run.checks.filter(({ status }) => unsuccessful(status)).map(({ log }) => log),
    ...run.groups.filter(({ status }) => unsuccessful(status)).flatMap(({ stdout, stderr }) => [stdout, stderr]),
  ]);
  const destination = ownedPath(directory, run.id);
  let copied = 0;
  const exported = new Map<string, string>();
  const omitted: string[] = [];
  for (const { name, bytes } of retained) {
    const source = ownedPath(logs, name);
    if (!selected.has(source)) continue;
    if (copied + bytes > 32 * 1024 * 1024 - 8192) {
      omitted.push(name);
      // Log storage already sanitized these streams. Retain a bounded prefix without inflating the whole log.
      if (copied + 8192 > 32 * 1024 * 1024) continue;
      const excerpt = await checkLogPrefix(source);
      const nameWithExcerpt = `${name}.excerpt.txt`;
      const output = ownedPath(destination, nameWithExcerpt);
      mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
      const evidence = `${excerpt}\n[Full log exceeded the CI evidence budget.]\n`;
      writeFileSync(output, evidence, { flag: "wx", mode: 0o600 });
      copied += Buffer.byteLength(evidence);
      exported.set(source, nameWithExcerpt.split(sep).join("/"));
      continue;
    }
    const output = ownedPath(destination, name);
    mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
    copyFileSync(source, output, constants.COPYFILE_EXCL);
    copied += bytes;
    exported.set(source, relative(destination, output).split(sep).join("/"));
  }
  if (omitted.length) writeCheckReport(join(destination, "omitted-logs.json"), omitted);
  if (!exported.size) return;
  const ref = (path: string | undefined) => (path ? exported.get(path) : undefined);
  const report: CheckRunResult = {
    ...run,
    logs: ".",
    checks: run.checks.map(({ log, ...check }) => {
      delete check.coverageReports;
      const kept = ref(log);
      return { ...check, ...(kept ? { log: kept } : {}) };
    }),
    groups: run.groups.map(({ stdout, stderr, ...group }) => {
      const out = ref(stdout),
        err = ref(stderr);
      return { ...group, ...(out ? { stdout: out } : {}), ...(err ? { stderr: err } : {}) };
    }),
  };
  return { directory: destination, report };
}

async function checkLogPrefix(path: string): Promise<string> {
  const compression = path.endsWith(".gz")
    ? LogCompression.Gzip
    : path.endsWith(".zst")
      ? LogCompression.Zstd
      : LogCompression.None;
  const buffer = Buffer.alloc(8000);
  let length = 0;
  const enough = new Error("Captured the log prefix");
  const destination = new Writable({
    write(chunk: Buffer, _encoding, done) {
      length += chunk.copy(buffer, length, 0, buffer.length - length);
      done(length === buffer.length ? enough : undefined);
    },
  });
  try {
    await transferLog(createReadStream(path), destination, compression, "decompress");
  } catch (error) {
    if (error !== enough) return "The log excerpt could not be read.";
  }
  return buffer.subarray(0, length).toString("utf8");
}

export class CheckReport {
  readonly result: CheckRunResult;
  private readonly groups: CheckResult[][];
  private readonly started = new Map<CheckResult, number>();
  private readonly waiting = new Map<{ machineWaitMs?: number }, number>();
  private readonly active = new Map<number, CheckResult>();
  constructor(
    id: string,
    plan: CheckPlan,
    private readonly now = () => performance.now(),
    private readonly wallTime = () => new Date().toISOString(),
  ) {
    const isolation = new Map<string, Map<string, "linux" | "macos">>();
    for (const { directory, group } of plan.isolated ?? []) {
      const checks = isolation.get(directory) ?? new Map<string, "linux" | "macos">();
      for (const name of group.checks) checks.set(name, group.backend.kind);
      isolation.set(directory, checks);
    }
    this.groups = plan.sessions.map((session, group) =>
      session.checks.map((check): CheckResult => ({
        group,
        name: check.name,
        role: check.role,
        ...(check.workerLimitSource ? { workerLimitSource: check.workerLimitSource } : {}),
        root: session.directory,
        environment: session.environment,
        status: CheckState.Pending,
        ...(session.environment === "native"
          ? { isolation: isolation.get(session.directory)?.get(check.name) ?? "unscoped" }
          : {}),
        details: [],
        omittedDetails: 0,
      })),
    );
    this.result = {
      version: 1,
      kind: "workbench-check-run",
      id,
      started: this.wallTime(),
      status: CheckState.Running,
      checks: this.groups.flat(),
      groups: plan.sessions.map((session) => ({
        root: session.directory,
        environment: session.environment,
        status: CheckState.Pending,
      })),
      logIssues: [],
    };
  }
  orderChecks(group: number, names: readonly string[]): void {
    const checks = this.groups[group];
    if (checks?.length !== names.length) throw new Error("Unknown report group");
    if (checks.every((check, index) => check.name === names[index])) return;
    const byName = new Map(checks.map((check) => [check.name, check]));
    this.groups[group] = names.map((name) => {
      const check = byName.get(name);
      if (!check) throw new Error("Unknown report check");
      return check;
    });
  }
  capacity(group: number, step: number, workers: WorkerCapacity) {
    const check = this.groups[group]?.[step - 1];
    if (check) check.workers = workers;
  }
  machineAdmission(group: number, { step, elapsed, reason }: { step: number; elapsed: number; reason: string }) {
    const target = step === 0 ? this.result.groups[group]?.admission : this.groups[group]?.[step - 1];
    if (!target) return;
    // The worker knows the exact duration at grant. Keep a local clock only
    // for a worker that exits or is cancelled before it can send that event.
    if (reason) {
      if (!this.waiting.has(target)) this.waiting.set(target, this.now() - elapsed);
      return;
    }
    this.waiting.delete(target);
    target.machineWaitMs = (target.machineWaitMs ?? 0) + elapsed;
  }
  private stopWaiting(target: { machineWaitMs?: number }) {
    const since = this.waiting.get(target);
    if (since === undefined) return;
    this.waiting.delete(target);
    target.machineWaitMs = (target.machineWaitMs ?? 0) + Math.max(0, this.now() - since);
  }
  event(group: number, step: number, event: CheckEvent): CheckResult {
    const check = this.groups[group]?.[step - 1];
    if (!check) throw new Error("Unknown report check");
    if (event === CheckEvent.Start) {
      check.status = CheckState.Running;
      check.started = this.wallTime();
      this.started.set(check, this.now());
      this.active.set(group, check);
    } else {
      this.terminate(check, event === CheckEvent.Pass ? CheckState.Passed : CheckState.Failed);
    }
    return check;
  }
  startGroup(group: number, stdout: string, stderr: string): void {
    const result = this.result.groups[group];
    if (!result) throw new Error("Unknown report group");
    Object.assign(result, { status: CheckState.Running, started: this.wallTime(), stdout, stderr });
  }
  finishGroup(group: number, error?: unknown, termination?: ProcessTermination, cancelled = false): void {
    const result = this.result.groups[group];
    if (!result) throw new Error("Unknown report group");
    if (result.admission) this.stopWaiting(result.admission);
    result.status = cancelled ? CheckState.Cancelled : error === undefined ? CheckState.Passed : CheckState.Failed;
    result.finished = this.wallTime();
    this.result.lastFinishedGroup = group;
    if (termination) result.termination = termination;
    if (error !== undefined) {
      result.error = diagnosticError(error);
      const checks = this.groups[group] ?? [];
      const multipleFailures = checks.filter((check) => check.status === CheckState.Failed).length > 1;
      for (const check of checks) {
        if (check.status === CheckState.Failed || check.status === CheckState.Running) {
          // A worker's group error can name a different check that failed at the same time.
          check.error =
            multipleFailures && check.status === CheckState.Failed
              ? diagnosticError(new Error(`${check.name} (${check.role}) failed`))
              : result.error;
          this.terminate(
            check,
            cancelled && check.status === CheckState.Running ? CheckState.Cancelled : CheckState.Failed,
          );
        }
        if (check.status === CheckState.Pending) {
          check.status = cancelled ? CheckState.Cancelled : CheckState.Blocked;
          check.blockedReason = describeError(error);
        }
      }
    }
  }
  private terminate(check: CheckResult, status: CheckState): void {
    this.stopWaiting(check);
    check.status = status;
    check.finished ??= this.wallTime();
    if (check.started !== undefined) {
      check.durationMs ??= Math.max(0, this.now() - (this.started.get(check) ?? this.now()));
      check.commandMs = Math.max(0, check.durationMs - (check.machineWaitMs ?? 0));
    }
  }
  failureLogs(group: number): { name: string; path: string }[] {
    return (this.groups[group] ?? []).flatMap((check) => {
      const path = checkTranscript(this.result, check);
      return check.status === CheckState.Failed && path ? [{ name: check.name, path }] : [];
    });
  }
  retainedLogs(group: number, directory: string, files: string[]): void {
    for (const file of files) {
      const coverage = coverageEvidenceStep(file);
      if (coverage !== undefined) {
        const check = this.groups[group]?.[coverage - 1];
        if (check) (check.coverageReports ??= []).push(join(directory, file));
        continue;
      }
      const step = /^step-(\d+)\./.exec(file)?.[1];
      const check = step ? this.groups[group]?.[Number(step) - 1] : undefined;
      if (check) check.log = join(directory, file);
    }
  }
  logIssue(error: unknown): void {
    if (this.result.logIssues.length < 32) this.result.logIssues.push(diagnosticError(error));
    else {
      const last = this.result.logIssues[31];
      this.result.logIssues[31] = {
        name: "Omitted",
        message: "Additional log-retention failures omitted",
        omittedCauses: (last?.name === "Omitted" ? (last.omittedCauses ?? 0) : 1) + 1,
      };
    }
  }
  detail(group: number, line: string, step?: number): { check: CheckResult; detail: CheckDetail } | undefined {
    // Failed steps replay their captured diagnostics after the authenticated failure event.
    const check = step === undefined ? this.active.get(group) : this.groups[group]?.[step - 1];
    if (check?.started === undefined) return;
    if (check.details.length >= 32 || Buffer.byteLength(line) > 16384) {
      check.omittedDetails++;
      return;
    }
    const detail = readCheckDetail(JSON.parse(line.slice(checkDetailPrefix.length)));
    if (JSON.stringify(check.details.at(-1)) === JSON.stringify(detail)) return;
    check.details.push(detail);
    return { check, detail };
  }
  finish(success: boolean, cancelled: boolean): void {
    this.result.status = cancelled ? CheckState.Cancelled : success ? CheckState.Passed : CheckState.Failed;
    this.result.finished = this.wallTime();
    for (const target of this.waiting.keys()) this.stopWaiting(target);
    for (const check of this.result.checks)
      if (check.status === CheckState.Running) {
        this.terminate(check, cancelled ? CheckState.Cancelled : CheckState.Failed);
      }
    for (const check of this.result.checks)
      if (check.status === CheckState.Pending) {
        check.status = cancelled ? CheckState.Cancelled : CheckState.Blocked;
        check.blockedReason = cancelled
          ? "Run cancelled before admission"
          : "Earlier group failure or unsatisfied dependency prevented admission";
      }
    for (const group of this.result.groups)
      if (group.status === CheckState.Pending || group.status === CheckState.Running) {
        group.status = cancelled
          ? CheckState.Cancelled
          : group.status === CheckState.Running
            ? CheckState.Failed
            : CheckState.Blocked;
        group.finished = this.result.finished;
      }
  }
}

export async function withCheckReport<T>(path: string, run: (destination: string) => Promise<T>): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  const destination = join(realpathSync(dirname(path)), basename(path));
  const assertAvailable = () => {
    if (lstatSync(destination, { throwIfNoEntry: false }))
      throw new Error(path + ": report destination already exists");
  };
  assertAvailable();
  const identity = process.platform === "linux" ? destination : destination.normalize("NFD").toLowerCase();
  const key = createHash("sha256").update(identity).digest("hex");
  const reservation = ownedPath(userDirectory("state"), `check-report-reservations/${key}`);
  const owner = inspectCacheMetadataLock(reservation);
  if (owner.state === CacheLockState.Abandoned)
    recoverCacheMetadataLock(reservation, { expected: owner.digest, guard: assertAvailable });
  else if (owner.state !== CacheLockState.Unlocked)
    throw new Error(path + ": report destination is reserved by another run");
  return withCacheLock(
    reservation,
    async () => {
      assertAvailable();
      return run(destination);
    },
    0,
    undefined,
    { mutable: false },
  );
}

/** Publish a complete report atomically without replacing caller-owned data. */
export function writeCheckReport(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    linkSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
