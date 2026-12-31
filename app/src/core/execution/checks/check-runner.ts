import { workbenchCommand } from "../../distribution/launcher-identity.js";
import { memoryLanes, availableForProcess, sampleMemoryActivity } from "./host-activity.js";
import {
  SessionQueue,
  checkTimings,
  prioritizeMeasured,
  readySessionPriority,
  sessionDuration,
} from "./check-scheduling.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { RetainedProcessLogs } from "../../storage/retained-process-logs.js";
import type { ProcessTermination } from "../../diagnostics/diagnostic-contract.mjs";
import {
  CheckWorkerPhase,
  admissionReader,
  executionDigest,
  checkAdmissionDigest,
  CheckMessage,
} from "./check-protocol.js";
import { recordCheckActivity } from "./check-coordination.js";
import { performance } from "node:perf_hooks";
import {
  writeDiagnosticText,
  LogLevel,
  DiagnosticOperation,
  DiagnosticOutcome,
  diagnostic,
  describeError,
  CheckState,
  restoreDiagnosticError,
  settleCleanup,
  secretValues,
  routeDiagnostics,
  redact,
} from "../../diagnostics/diagnostics.mjs";
import { startLogRun, finishLogRun, logRetention } from "../../storage/logs/log-storage.js";
import { processFailure } from "../../runtime/process-outcome.mjs";
import {
  CheckReport,
  writeCheckReport,
  retainFailedCheckLogs,
  type CheckCacheReport,
  type CheckPhaseObserver,
  type CheckRunResult,
} from "./check-report.js";
import { checkDetailPrefix } from "./check-detail-data.mjs";
import { runCheckWorker } from "./check-worker-transport.js";
import { once } from "node:events";
import { randomUUID, randomBytes } from "node:crypto";
import { isAbsolute, relative, join } from "node:path";
import { checkFailureExcerpt, checkDetailLines } from "./check-output.js";
import { checkProgressLimit, checkProgressPrefix, ciProgressPrefix } from "./check-progress-event.mjs";
import { distributionRoot } from "../../projects/project-context.js";
import { buildCheckout, buildStorageSettings, prepareCheckLogs, checkLogDirectory } from "../../artifacts/builds.js";
import { withCacheLock } from "../../storage/cache-lock.js";
import { checkExecution } from "./check-resources.js";
import { checkExecutionResources } from "../environments/execution-resources.js";
import { CheckControl, checkControlPrefix, checkBatches } from "./check-control.js";
import { required } from "../../runtime/invariants.js";
import { cpuEnvironment } from "./cpu-budget.mjs";
import { stagedCheckSource } from "./check-source-view.js";
import { findUnixJobserver } from "./unix-jobserver-client.js";
import type { CheckCancellation } from "./check-cancellation.js";
import type { ProcessLock } from "../../storage/process-lock.js";
import { CheckLines, CheckProgress, checkEventPrefix } from "./check-progress.js";
import { safeOutput } from "../../diagnostics/terminal-output.js";
import { checkNumbers, type CheckSelection, type CheckPlan } from "./check-plan.js";

/** Drain every admitted group before returning, so staged checkouts and shared outputs outlive active work. */
export async function runCheckGroups({
  root,
  options,
  plan,
  completePlan,
  cancellation,
  owner,
  recordReport,
  cache,
  buildProducts,
  observe,
}: {
  root: string;
  options: CheckSelection;
  plan: CheckPlan;
  completePlan: CheckPlan;
  cancellation: CheckCancellation;
  owner: ProcessLock;
  recordReport: ((report: CheckRunResult) => void) | undefined;
  cache: CheckCacheReport | undefined;
  buildProducts: Map<string, string> | undefined;
  observe: CheckPhaseObserver | undefined;
}): Promise<CheckRunResult> {
  const numbering = checkNumbers(plan);
  const progress = new CheckProgress(numbering.total);
  const allocation = checkExecution(root, plan);
  const scheduleChecks = !plan.cleanup && numbering.total > 0;
  // A hook entered this user namespace only after finding no service. If one starts
  // during the gate its administrator UID cannot be authenticated from inside it.
  const env = currentExecutionEnvironment();
  const standaloneOverlay = env.WORKBENCH_REVIEW_TREE && stagedCheckSource(root, env.WORKBENCH_STAGED_SOURCE);
  const machineJobserver =
    !scheduleChecks || standaloneOverlay
      ? undefined
      : process.platform === "win32"
        ? await (
            await import("./windows-jobserver-client.js")
          ).findWindowsJobserver(distributionRoot(root), cancellation.signal)
        : await findUnixJobserver(cancellation.signal);
  if (scheduleChecks && !machineJobserver) writeDiagnosticText("Using standalone check scheduling.");
  const { maxJobs: concurrency } = allocation;
  const active = new Map<number, Promise<void>>();
  const failures: Error[] = [];

  let notifyChange: (() => void) | undefined;
  let diagnostics = Promise.resolve();
  const verbose = options.verbose ?? currentExecutionEnvironment().WORKBENCH_VERBOSE === "1";
  const perSessionWidth = Math.min(3, allocation.cpuLimit ?? allocation.availableCpus);
  const privateChecks = new Map<string, Set<string>>();
  for (const { directory, group } of plan.isolated ?? []) {
    const names = privateChecks.get(directory) ?? new Set<string>();
    for (const check of group.checks) if (group.checks.length === 1) names.add(check);
    privateChecks.set(directory, names);
  }
  const widths = plan.sessions.map(({ checks, environment, directory }) =>
    verbose || environment !== "native"
      ? 1
      : Math.min(
          perSessionWidth,
          Math.max(
            1,
            ...checkBatches(checks, perSessionWidth, privateChecks.get(directory)).map((batch) => batch.length),
          ),
        ),
  );
  const memorySlots = memoryLanes(availableForProcess((await sampleMemoryActivity()).availableMemory), concurrency);
  const workerSlots = widths.some((width) => width > 1)
    ? checkExecutionResources(
        root,
        widths.reduce((total, width) => total + width, 0),
      ).maxJobs
    : concurrency;
  const storageRoot = buildStorageSettings(root).root;
  const checkout = currentExecutionEnvironment().WORKBENCH_LOCAL_CONFIG_ROOT ?? buildCheckout(root);
  const timings = plan.cleanup
    ? undefined
    : checkTimings(storageRoot, checkout, plan, allocation.cpuLimit ?? allocation.availableCpus);
  const recordTimings =
    plan.automatic && !options.measure && !options.path && !options.project && options.stage !== "ci";
  // Root selectors have already been resolved into sessions. Inheriting them
  // would filter the child a second time in its isolated working directory.
  const workerOptions = { ...options };
  delete workerOptions.path;
  delete workerOptions.project;
  delete workerOptions.profile;
  const priority =
    timings &&
    readySessionPriority(plan.sessions, allocation, (session, index) =>
      sessionDuration(session, widths[index] ?? 1, privateChecks.get(session.directory), timings.estimate),
    );
  const run = randomUUID();
  const report = new CheckReport(run, plan);
  const queue = new SessionQueue(
    allocation,
    widths,
    concurrency,
    Math.min(workerSlots, memorySlots),
    memorySlots < workerSlots,
    priority,
  );
  if (cache) report.result.cache = cache;
  const reportState = { finished: false };
  const logs = checkLogDirectory(storageRoot, checkout, ".", run);
  const finishReport = async (owned: boolean, failure?: unknown) => {
    reportState.finished = true;
    report.finish(
      failure === undefined && !failures.length && !cancellation.cancelled && !queue.pending,
      cancellation.cancelled,
    );
    if (failure !== undefined) report.result.error = describeError(failure);
    for (const check of report.result.checks)
      if (check.omittedDetails)
        writeDiagnosticText(
          `${safeOutput(check.name)}: ${String(check.omittedDetails)} check details omitted from the report (size limit).`,
        );
    const finalizationStarted = performance.now();
    let ciEvidence: Awaited<ReturnType<typeof retainFailedCheckLogs>>;
    if (owned) {
      writeDiagnosticText("Finalizing check logs…");
      try {
        const retained = await finishLogRun(logs, logRetention(root));
        for (const error of retained.errors) report.logIssue(restoreDiagnosticError(error));
        const retainedPaths = new Set(retained.files.map((file) => join(logs, file.name)));
        const retainedPath = (path: string) =>
          [path + ".zst", path + ".gz"].find((candidate) => retainedPaths.has(candidate)) ?? path;
        for (const check of report.result.checks) {
          if (check.log) check.log = retainedPath(check.log);
          if (check.coverageReports) {
            check.coverageReports = check.coverageReports.map(retainedPath);
            if (check.status === CheckState.Failed)
              for (const path of check.coverageReports) writeDiagnosticText(`Coverage report: ${path}`);
          }
        }
        for (const group of report.result.groups) {
          if (group.stdout) group.stdout = retainedPath(group.stdout);
          if (group.stderr) group.stderr = retainedPath(group.stderr);
        }
        const reportLogs = process.env.WORKBENCH_CI_CHECK_LOGS;
        if (reportLogs && isAbsolute(reportLogs))
          ciEvidence = await retainFailedCheckLogs(reportLogs, logs, report.result, retained.files);
      } catch (error) {
        report.logIssue(error);
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.CheckLogs,
          DiagnosticOutcome.Unavailable,
          {},
          error,
          "finalization incomplete; source logs preserved",
        );
      }
    }
    report.result.logFinalizationDurationMs = performance.now() - finalizationStarted;
    if (owned)
      writeDiagnosticText(
        `Finalizing check logs: ${report.result.logIssues.length ? "issues reported" : "finished"} (${(report.result.logFinalizationDurationMs / 1000).toFixed(1)}s).`,
      );
    report.result.finished = new Date().toISOString();
    if (ciEvidence) {
      try {
        writeCheckReport(join(ciEvidence.directory, "results.json"), {
          ...ciEvidence.report,
          finished: report.result.finished,
          logFinalizationDurationMs: report.result.logFinalizationDurationMs,
        });
        writeDiagnosticText(`CI evidence: check-logs/${run}/`);
      } catch (error) {
        report.logIssue(error);
        diagnostic(LogLevel.Warn, DiagnosticOperation.CheckLogs, DiagnosticOutcome.Unavailable, {}, error);
      }
    }
    try {
      if (owned) {
        writeCheckReport(join(logs, "results.json"), report.result);
        if (recordTimings) timings?.record(report.result);
      }
    } finally {
      recordReport?.(report.result);
      if (owned)
        writeDiagnosticText(
          `${report.result.logIssues.length ? "Check logs (retention issues reported)" : "Full check logs"}: ${logs}`,
        );
    }
  };
  const interrupt = () => {
    progress.stop();
    queue.stop();
  };
  cancellation.signal.addEventListener("abort", interrupt, { once: true });

  async function execute(index: number, parallelJobs: number): Promise<void> {
    const session = plan.sessions[index];
    if (!session) throw new Error("missing check session");
    const { label, logPath, errorPath, error, failedCheck } = await runAdmittedSession({
      index,
      session,
      parallelJobs,
      plan,
      completePlan,
      root,
      checkout,
      logs,
      verbose,
      options: workerOptions,
      numbering,
      progress,
      report,
      owner,
      cancellation,
      machineJobserver,
      privateChecks,
      timings,
      buildProducts,
      observe,
      cpus: allocation.cpuLimit,
      onSetup() {
        queue.release(index, "setup");
        notifyChange?.();
      },
      stop() {
        queue.stop();
        notifyChange?.();
      },
    });
    if (error) {
      failures.push(error);
      if (!verbose && !cancellation.cancelled) {
        const display = async () => {
          progress.suspend();
          try {
            const logs = report.failureLogs(index);
            const primary = logs.find((log) => log.name === failedCheck?.name) ?? logs[0];
            const excerpt = primary
              ? logs
                  .map(
                    ({ name, path }) =>
                      `${name}: ${workbenchCommand(root)} logs read '${path.replaceAll("'", "'\\''")}'`,
                  )
                  .join("\n") +
                "\n" +
                (await checkFailureExcerpt(primary.path, cancellation.signal))
              : `stdout:\n${await checkFailureExcerpt(logPath, cancellation.signal)}\nstderr:\n${await checkFailureExcerpt(errorPath, cancellation.signal)}`;
            if (!process.stdout.write(safeOutput(excerpt))) await once(process.stdout, "drain");
          } catch (failure) {
            if (!cancellation.cancelled) progress.message(`Cannot display group log: ${String(failure)}`);
          } finally {
            progress.resume();
          }
        };
        diagnostics = diagnostics.then(display, display);
        await diagnostics;
      }
      progress.message(
        `${cancellation.cancelled ? `${label} cancelled` : `${label} failed`}; read full output: ${workbenchCommand(root)} logs read '${logPath.replaceAll("'", "'\\''")}'`,
      );
    } else {
      queue.release(index, "complete");
    }
  }

  const restoreDiagnostics = routeDiagnostics((text, forward) => {
    progress.diagnostic(text, forward);
  });
  let runFailure: unknown;
  try {
    await withCacheLock(
      logs,
      async () => {
        prepareCheckLogs(storageRoot, checkout, ".", run);
        startLogRun(logs);
        recordCheckActivity(checkout, "Preparing check sessions", logs);
        report.result.logs = logs;
        const work = async () => {
          try {
            while (queue.pending || active.size) {
              const changed = new Promise<void>((resolve) => {
                notifyChange = resolve;
              });
              if ((await cancellation.ready()) && !failures.length) {
                for (const { index, admission } of queue.grants()) {
                  required(report.result.groups[index], "Missing report group").admission = admission;
                  const slots = admission.slots;
                  active.set(
                    index,
                    execute(index, slots)
                      .catch((failure: unknown) => {
                        failures.push(failure instanceof Error ? failure : new Error(String(failure)));
                      })
                      .finally(() => {
                        active.delete(index);
                      }),
                  );
                }
              }
              if (!active.size) break;
              await Promise.race([...active.values(), changed]);
            }
            cancellation.checkpoint();
            if (failures.length)
              throw new AggregateError(
                failures,
                `Check gate failed (${String(failures.length)} group${failures.length === 1 ? "" : "s"}); see the failed check and retained output above`,
              );
            if (queue.pending) throw new Error("check group dependencies could not be satisfied");
          } finally {
            await Promise.allSettled(active.values());
          }
        };
        let failure: unknown;
        try {
          await work();
        } catch (error) {
          failure = error;
        }
        await settleCleanup([() => finishReport(true, failure)], failure);
      },
      undefined,
      cancellation.signal,
    );
  } catch (error) {
    runFailure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        () => Promise.allSettled(active.values()),
        () => {
          cancellation.signal.removeEventListener("abort", interrupt);
          progress.close(!failures.length && !cancellation.cancelled && !queue.pending);
        },
        () => (reportState.finished ? undefined : finishReport(false, runFailure)),
        restoreDiagnostics,
      ],
      runFailure,
    );
  }
  return report.result;
}

/** The scheduler owns grants and dependency release. The admitted worker owns
 * its protocol and drains both logs before returning a single outcome. */
interface AdmittedSession {
  index: number;
  session: CheckPlan["sessions"][number];
  parallelJobs: number;
  plan: CheckPlan;
  completePlan: CheckPlan;
  root: string;
  checkout: string;
  logs: string;
  verbose: boolean;
  options: CheckSelection;
  numbering: ReturnType<typeof checkNumbers>;
  progress: CheckProgress;
  report: CheckReport;
  owner: ProcessLock;
  cancellation: CheckCancellation;
  machineJobserver: string | undefined;
  privateChecks: ReadonlyMap<string, Set<string>>;
  timings: ReturnType<typeof checkTimings> | undefined;
  buildProducts: Map<string, string> | undefined;
  observe: CheckPhaseObserver | undefined;
  cpus: number | null;
  onSetup: () => void;
  stop: () => void;
}
async function runAdmittedSession({
  index,
  session,
  parallelJobs,
  plan,
  completePlan,
  root,
  checkout,
  logs,
  verbose,
  options,
  numbering,
  progress,
  report,
  owner,
  cancellation,
  machineJobserver,
  privateChecks,
  timings,
  buildProducts,
  observe,
  cpus,
  onSetup,
  stop,
}: AdmittedSession) {
  const numbers = required(numbering.bySession[index], "missing check numbers for session");
  const batches = checkBatches(session.checks, parallelJobs, privateChecks.get(session.directory));
  const checks = timings ? batches.flatMap((batch) => prioritizeMeasured(batch, timings.estimate)) : session.checks;
  report.orderChecks(
    index,
    checks.map(({ name }) => name),
  );
  const id = String(index);
  const path = relative(root, session.directory).replaceAll("\\", "/") || ".";
  const cpu = process.env.WORKBENCH_CI_EMULATED;
  const mode = cpu === "arm64" || cpu === "x64" ? ", emulated " + cpu : "";
  const label = `${path} (${session.environment}${mode})`;
  const logPath = join(logs, `group-${id}.log`);
  progress.startGroup(id, label);
  const errorPath = join(logs, `group-${id}.stderr.log`);
  report.startGroup(index, logPath, errorPath);
  let termination: ProcessTermination | undefined;
  let error: Error | undefined;

  let workerFailure: Error | undefined;
  let failedCheck: CheckPlan["sessions"][number]["checks"][number] | undefined;
  const token = randomBytes(16).toString("hex");
  const control = new CheckControl(
    token,
    session.checks.length,
    batches.map((batch) => batch.length),
    parallelJobs,
  );
  const detailForStep = (text: string) => {
    const tag = /^([1-9][0-9]*)\t/.exec(text.slice(checkDetailPrefix.length));
    return report.detail(
      index,
      tag ? checkDetailPrefix + text.slice(checkDetailPrefix.length + tag[0].length) : text,
      tag ? Number(tag[1]) : undefined,
    );
  };
  const setupStep = checks.reduce((last, check, index) => (check.role === "setup" ? index + 1 : last), 0);
  const retained = new RetainedProcessLogs(logPath, errorPath, logFailure);
  const readWait = admissionReader(token, checks.length);
  const line = (text: string) => {
    const wait = readWait(text);
    if (wait) {
      report.machineAdmission(index, wait);
      if (wait.reason && !cancellation.cancelled && wait.reason !== "job startup")
        progress.message(
          `${label} · ${checks[wait.step - 1]?.name ?? "session"}: waiting for the machine jobserver (${safeOutput(redact(wait.reason))}).`,
        );
      return;
    }
    if (text.startsWith(checkControlPrefix)) {
      try {
        const event = control.accept(text);
        if (!event) return;
        // A signal can overtake buffered worker output. Preserve completed steps
        // without admitting successors or counting an interrupted command as failed.
        if (cancellation.cancelled) {
          if (event.event !== "fail") report.event(index, event.step, event.event);
          return;
        }
        const check = required(checks[event.step - 1], "missing controlled check");
        const result = report.event(index, event.step, event.event);
        if (event.event === "start") recordCheckActivity(checkout, `${label}: ${check.name} (${check.role})`, logPath);
        progress.event(id, label, {
          ...event,
          number: required(numbers.get(check), "missing planned check number"),
          label: `${check.name} (${check.role})`,
        });
        if (!verbose && event.event !== "start")
          for (const detail of result.details)
            for (const line of checkDetailLines(detail)) progress.message(`  ${line}`);
        if (event.event === "fail") {
          failedCheck ??= check;
          stop();
        } else if (event.event === "pass" && event.step === setupStep) {
          onSetup();
        }
      } catch (failure) {
        error ??= failure instanceof Error ? failure : new Error(String(failure));
        stop();
      }
      return;
    }
    if (text.startsWith(checkDetailPrefix)) {
      try {
        const stored = detailForStep(text);
        if (!verbose && stored?.check.status === CheckState.Failed)
          for (const line of checkDetailLines(stored.detail)) progress.message(`  ${label}: ${line}`);
      } catch (failure) {
        error ??= failure instanceof Error ? failure : new Error(String(failure));
        stop();
      }
      return;
    }
    // Public progress from nested tools is cosmetic and cannot satisfy this session's milestones.
    if (text.startsWith(checkEventPrefix)) return;
    if (text.startsWith(checkProgressPrefix)) {
      const message = text.slice(checkProgressPrefix.length);
      if (message.length > 0 && message.length <= checkProgressLimit && !cancellation.cancelled) {
        const display = safeOutput(redact(message));
        if (process.env.WORKBENCH_CI_PROGRESS === "1") console.log(ciProgressPrefix + display);
        else progress.message(`${label}: ${display}`);
      }
      return;
    }
    if (verbose && text.length > 0) progress.message(`[${path}] ${text}`);
  };
  const longLine = (text: string) => {
    if (text.startsWith(checkDetailPrefix) && Buffer.byteLength(text) > 16384) detailForStep(text);
    if (verbose) progress.message(`[${path}] ${text}`);
  };
  const stdout = new CheckLines(line, longLine),
    stderr = new CheckLines(line, longLine);
  try {
    await retained.open();
    cancellation.checkpoint();
    const isolationGroups = (plan.isolated ?? [])
      .filter(({ directory }) => directory === session.directory)
      .map(({ group }) => group);
    const selection: CheckSelection = {
      ...options,
      coverageTools: session.coverageTools === true,
      admittedChecks: checks.map(({ name, role }) => ({ name, role })),
      executionDigest: executionDigest(checks),
      verifySession:
        completePlan.automatic &&
        completePlan.sessions.some(
          (original) =>
            original.directory === session.directory &&
            original.environment === session.environment &&
            original.checks.length === session.checks.length,
        ),
      parallelJobs: parallelJobs,
      isolationDigest: checkAdmissionDigest(isolationGroups),
      ...(machineJobserver ? { machineJobserver } : {}),
    };
    const productKeys = new Set(isolationGroups.flatMap(({ build }) => (build ? [build.key] : [])));

    const phases = new Set<string>();
    const directory = join(logs, "session-" + id);
    termination = await runCheckWorker({
      args: [
        join(distributionRoot(root), "bin/workbench.mjs"),
        "checks-session",
        path,
        session.environment,
        JSON.stringify(selection),
        token,
        directory,
      ],
      cwd: root,
      owner,
      cancellation,
      isolationGroups,
      env: {
        ...currentExecutionEnvironment(),
        ...(options.offline && { WORKBENCH_OFFLINE: "1" }),
        ...(cpus === null ? {} : cpuEnvironment(cpus, currentExecutionEnvironment())),
        WORKBENCH_PROJECT_ROOT: root,
        WORKBENCH_CHECK_EVENTS: "1",
      },
      attach(out, err) {
        out.on("data", (chunk: Buffer) => {
          stdout.push(chunk);
        });
        err.on("data", (chunk: Buffer) => {
          stderr.push(chunk);
        });
        retained.attach(out, "stdout", [...secretValues(), token]);
        retained.attach(err, "stderr");
      },
      failure(failure) {
        error = error
          ? new AggregateError([error, failure], "Check execution and cleanup failed", { cause: error })
          : failure;
        stop();
      },
      message(message) {
        switch (message.type) {
          case CheckMessage.Ready:
          case CheckMessage.Cancel:
            break;
          case CheckMessage.Capacity:
            report.capacity(index, message.step, message.capacity);
            break;
          case CheckMessage.Phase:
            if (!phases.has(message.phase.name)) {
              const admission = report.result.groups[index]?.admission;
              if (admission && message.phase.name === CheckWorkerPhase.BuildLock)
                admission.buildLockMs = message.phase.durationMs;
              if (admission && message.phase.name === CheckWorkerPhase.DependencyLock)
                admission.dependencyLockMs = message.phase.durationMs;
              phases.add(message.phase.name);
              observe?.({ ...message.phase, root: path, environment: session.environment });
            }
            break;
          case CheckMessage.Activity:
            progress.activity(id, message.writes);
            break;
          case CheckMessage.BuildProducts:
            for (const [key, digest] of message.products) if (productKeys.has(key)) buildProducts?.set(key, digest);
            break;
          case CheckMessage.Failure:
            workerFailure ??= restoreDiagnosticError(message.error);
            break;
          case CheckMessage.LogError:
            report.logIssue(restoreDiagnosticError(message.error));
            break;
          case CheckMessage.Logs:
            if (message.directory !== directory) {
              report.logIssue(new Error("Worker log directory differs from its admitted directory"));
              break;
            }
            report.retainedLogs(index, directory, message.files.slice(0, session.checks.length * 5));
            for (const failure of message.errors) report.logIssue(restoreDiagnosticError(failure));
            break;
        }
      },
    });
    if (termination.status !== 0)
      error ??= processFailure(label + (failedCheck ? ": " + failedCheck.name + " (" + failedCheck.role + ")" : ""), {
        ...termination,
        pid: termination.pid ?? 0,
        ...(workerFailure ? { error: workerFailure } : {}),
      });
    else if (!control.complete && !cancellation.cancelled)
      error ??= new Error(label + " exited without completing its check control sequence");
  } catch (failure) {
    error ??= failure instanceof Error ? failure : new Error(String(failure));
  } finally {
    try {
      await retained.close();
    } catch (failure) {
      logFailure(failure);
    }
    for (const stream of [stdout, stderr])
      try {
        stream.end();
      } catch (failure) {
        logFailure(failure);
      }
  }
  report.finishGroup(index, error, termination, cancellation.cancelled);
  progress.finishGroup(id, label, cancellation.cancelled ? "cancelled" : !!error);
  return { label, logPath, errorPath, error, failedCheck };
  function logFailure(failure: unknown): void {
    report.logIssue(failure);
    error = error
      ? new AggregateError([error, failure], "Check execution and log retention failed", { cause: error })
      : failure instanceof Error
        ? failure
        : new Error(String(failure));
    stop();
  }
}
