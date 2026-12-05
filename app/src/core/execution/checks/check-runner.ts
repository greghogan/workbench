import { checkTimings, prioritizeMeasured, readySessionPriority, sessionDuration } from "./check-scheduling.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { RetainedProcessLogs } from "../../storage/retained-process-logs.js";
import type { ProcessTermination } from "../../diagnostics/diagnostic-contract.mjs";
import { checkAdmissionDigest, CheckMessage, readCheckMessage, retainedCheckFile } from "./check-protocol.js";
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
  type CheckCacheReport,
  type CheckPhaseObserver,
  type CheckRunResult,
} from "./check-report.js";
import { checkDetailPrefix } from "./check-detail-data.mjs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID, randomBytes } from "node:crypto";
import { relative, join } from "node:path";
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
export async function runCheckGroups(
  root: string,
  options: CheckSelection,
  plan: CheckPlan,
  completePlan: CheckPlan,
  cancellation: CheckCancellation,
  owner: ProcessLock,
  recordReport?: (report: CheckRunResult) => void,
  cache?: CheckCacheReport,
  buildProducts?: Map<string, string>,
  observe?: CheckPhaseObserver,
): Promise<CheckRunResult> {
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
  const { dependencies, maxJobs: concurrency } = allocation;
  const pending = new Set(plan.sessions.map((_, index) => index));
  const complete = new Set<number>();
  const setupComplete = new Set<number>();
  const active = new Map<number, Promise<void>>();
  const workers = new Set<ReturnType<typeof spawn>>();
  const failures: Error[] = [];
  let admissionFailed = false;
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
  const parallelSlots = widths.some((width) => width > 1)
    ? Math.min(
        checkExecutionResources(
          root,
          widths.reduce((total, width) => total + width, 0),
        ).maxJobs,
        Math.max(concurrency, Math.floor(process.availableMemory() / (3 * 1024 ** 3))),
      )
    : concurrency;
  let activeSlots = 0;
  const storageRoot = buildStorageSettings(root).root;
  const checkout = currentExecutionEnvironment().WORKBENCH_LOCAL_CONFIG_ROOT ?? buildCheckout(root);
  const timings = plan.cleanup
    ? undefined
    : checkTimings(storageRoot, checkout, plan, allocation.cpuLimit ?? allocation.availableCpus);
  const recordTimings =
    plan.automatic && !options.measure && !options.path && !options.project && options.stage !== "ci";
  const priority =
    timings &&
    readySessionPriority(plan.sessions, dependencies, (session, index) =>
      sessionDuration(session, widths[index] ?? 1, privateChecks.get(session.directory), timings.estimate),
    );
  const run = randomUUID();
  const report = new CheckReport(run, plan);
  if (cache) report.result.cache = cache;
  const reportState = { finished: false };
  const logs = checkLogDirectory(storageRoot, checkout, ".", run);
  const finishReport = async (owned: boolean, failure?: unknown) => {
    reportState.finished = true;
    report.finish(
      failure === undefined && !failures.length && !cancellation.cancelled && !pending.size,
      cancellation.cancelled,
    );
    if (failure !== undefined) report.result.error = describeError(failure);
    for (const check of report.result.checks)
      if (check.omittedDetails)
        writeDiagnosticText(
          `${safeOutput(check.name)}: ${String(check.omittedDetails)} check details omitted from the report (size limit).`,
        );
    const finalizationStarted = performance.now();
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
          const stdout = group.stdout,
            stderr = group.stderr;
          if (stdout && retainedPaths.has(stdout + ".zst")) group.stdout = stdout + ".zst";
          if (stderr && retainedPaths.has(stderr + ".zst")) group.stderr = stderr + ".zst";
        }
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
    for (const child of workers)
      if (child.connected)
        child.send({ type: CheckMessage.Cancel }, () => {
          /* Close still drains an exiting worker. */
        });
  };
  cancellation.signal.addEventListener("abort", interrupt, { once: true });

  async function execute(index: number, parallelJobs: number): Promise<void> {
    const session = plan.sessions[index];
    if (!session) throw new Error("missing check session");
    const numbers = required(numbering.bySession[index], "missing check numbers for session");
    const batches = checkBatches(session.checks, parallelJobs, privateChecks.get(session.directory));
    const checks = timings ? batches.flatMap((batch) => prioritizeMeasured(batch, timings.estimate)) : session.checks;
    report.orderChecks(
      index,
      checks.map(({ name }) => name),
    );
    const id = String(index);
    const path = relative(root, session.directory).replaceAll("\\", "/") || ".";
    const label = `${path} (${session.environment})`;
    const logPath = join(logs, `group-${id}.log`);
    progress.startGroup(id, label);
    const errorPath = join(logs, `group-${id}.stderr.log`);
    report.startGroup(index, logPath, errorPath);
    let termination: ProcessTermination | undefined;
    let error: Error | undefined;
    let child: ReturnType<typeof spawn> | undefined;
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
    const line = (text: string) => {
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
          if (event.event === "start")
            recordCheckActivity(checkout, `${label}: ${check.name} (${check.role})`, logPath);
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
            admissionFailed = true;
            notifyChange?.();
          } else if (event.event === "pass" && event.step === setupStep) {
            setupComplete.add(index);
            notifyChange?.();
          }
        } catch (failure) {
          error ??= failure instanceof Error ? failure : new Error(String(failure));
          admissionFailed = true;
          notifyChange?.();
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
          admissionFailed = true;
          notifyChange?.();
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
      const selection: CheckSelection = { ...options };
      selection.admittedChecks = checks.map(({ name, role, maxWorkers }) => ({
        name,
        role,
        ...(maxWorkers === undefined ? {} : { maxWorkers }),
      }));
      selection.verifySession =
        completePlan.automatic &&
        completePlan.sessions.some(
          (original) =>
            original.directory === session.directory &&
            original.environment === session.environment &&
            original.checks.length === session.checks.length,
        );
      selection.parallelJobs = parallelJobs;
      const isolationGroups = (plan.isolated ?? [])
        .filter(({ directory }) => directory === session.directory)
        .map(({ group }) => group);
      selection.isolationDigest = checkAdmissionDigest(isolationGroups);
      const productKeys = new Set(isolationGroups.flatMap(({ build }) => (build ? [build.key] : [])));
      if (machineJobserver) selection.machineJobserver = machineJobserver;
      delete selection.path;
      delete selection.project;
      delete selection.profile;
      const cpus = allocation.cpuLimit;
      await new Promise<void>((resolve) => {
        let completed: (() => void) | undefined;
        owner.beforeSpawn();
        child = spawn(
          process.execPath,
          [
            join(distributionRoot(root), "bin/workbench.mjs"),
            "checks-session",
            path,
            session.environment,
            JSON.stringify(selection),
            token,
            join(logs, `session-${id}`),
          ],
          {
            cwd: root,
            detached: true,
            windowsHide: true,
            env: {
              ...currentExecutionEnvironment(),
              ...(options.offline && { WORKBENCH_OFFLINE: "1" }),
              ...(cpus === null ? {} : cpuEnvironment(cpus)),
              WORKBENCH_PROJECT_ROOT: root,
              WORKBENCH_CHECK_EVENTS: "1",
            },
            stdio: ["ignore", "pipe", "pipe", "ipc"],
          },
        );
        workers.add(child);
        const phases = new Set<string>();
        child.on("message", (value: unknown) => {
          const message = readCheckMessage(value);
          if (message?.type === CheckMessage.Phase) {
            if (!phases.has(message.phase.name)) {
              phases.add(message.phase.name);
              observe?.({ ...message.phase, root: path, environment: session.environment });
            }
            return;
          }
          if (message?.type === CheckMessage.Activity) {
            progress.activity(id, message.writes);
            return;
          }
          if (message?.type === CheckMessage.BuildProducts) {
            for (const [key, digest] of message.products) if (productKeys.has(key)) buildProducts?.set(key, digest);
            return;
          }
          if (message && typeof message === "object" && "type" in message && message.type === CheckMessage.Failure) {
            workerFailure = restoreDiagnosticError("error" in message ? message.error : undefined);
            return;
          }
          if (message && typeof message === "object" && "type" in message && message.type === CheckMessage.LogError) {
            report.logIssue(restoreDiagnosticError("error" in message ? message.error : undefined));
            return;
          }
          if (
            message &&
            typeof message === "object" &&
            "type" in message &&
            message.type === CheckMessage.Logs &&
            "directory" in message &&
            typeof message.directory === "string" &&
            "files" in message &&
            Array.isArray(message.files)
          ) {
            if (message.directory !== join(logs, `session-${id}`)) {
              report.logIssue(new Error("Worker log directory differs from its admitted directory"));
              return;
            }
            report.retainedLogs(
              index,
              message.directory,
              message.files.filter(retainedCheckFile).slice(0, session.checks.length * 5),
            );
            if ("errors" in message && Array.isArray(message.errors))
              for (const error of message.errors.slice(0, 32)) report.logIssue(restoreDiagnosticError(error));
            return;
          }
          if (
            message &&
            typeof message === "object" &&
            "type" in message &&
            message.type === CheckMessage.Ready &&
            child?.connected
          )
            child.send(
              cancellation.cancelled ? { type: CheckMessage.Cancel } : { type: CheckMessage.Start, isolationGroups },
              (failure) => {
                if (failure && child?.connected) child.disconnect();
              },
            );
        });
        if (child.stdout) {
          child.stdout.on("data", (chunk: Buffer) => {
            stdout.push(chunk);
          });
          retained.attach(child.stdout, "stdout", [...secretValues(), token]);
        }
        if (child.stderr) {
          child.stderr.on("data", (chunk: Buffer) => {
            stderr.push(chunk);
          });
          retained.attach(child.stderr, "stderr");
        }
        child.on("error", (failure) => {
          error ??= failure;
          admissionFailed = true;
          notifyChange?.();
        });
        child.once("close", (code, signal) => {
          if (child) workers.delete(child);
          termination = { pid: child?.pid ?? null, status: code, signal };
          if (code !== 0)
            error ??= processFailure(`${label}${failedCheck ? `: ${failedCheck.name} (${failedCheck.role})` : ""}`, {
              ...termination,
              pid: termination.pid ?? 0,
              ...(workerFailure ? { error: workerFailure } : {}),
            });
          else if (!control.complete && !cancellation.cancelled)
            error ??= new Error(`${label} exited without completing its check control sequence`);
          try {
            completed?.();
          } catch (failure) {
            const ownership = failure instanceof Error ? failure : new Error(String(failure));
            error = error
              ? new AggregateError([error, ownership], "Check execution and ownership update failed", { cause: error })
              : ownership;
          }
          resolve();
        });
        try {
          completed = owner.spawned(child.pid, false);
        } catch (failure) {
          error ??= failure instanceof Error ? failure : new Error(String(failure));
          cancellation.cancel();
          // An unregistered worker never receives admission; disconnect also covers its startup window.
          if (child.connected) child.disconnect();
        }
      });
    } catch (failure) {
      error = failure instanceof Error ? failure : new Error(String(failure));
    } finally {
      await retained.close();
      stdout.end();
      stderr.end();
    }
    report.finishGroup(index, error, termination, cancellation.cancelled);
    progress.finishGroup(id, label, cancellation.cancelled ? "cancelled" : !!error);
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
                  .map(({ name, path }) => `${name}: workbench logs read '${path.replaceAll("'", "'\\''")}'`)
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
        `${cancellation.cancelled ? `${label} cancelled` : `${label} failed`}; read full output: workbench logs read '${logPath.replaceAll("'", "'\\''")}'`,
      );
    } else complete.add(index);
    function logFailure(failure: unknown): void {
      report.logIssue(failure);
      error ??= failure instanceof Error ? failure : new Error(String(failure));
      admissionFailed = true;
      notifyChange?.();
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
        const dependenciesReady = (index: number, releasingSetup?: number) =>
          dependencies[index]?.every(
            ({ session, phase }) =>
              complete.has(session) ||
              (phase === "setup" && (session === releasingSetup || setupComplete.has(session))),
          ) ?? true;
        const work = async () => {
          try {
            while (pending.size || active.size) {
              const changed = new Promise<void>((resolve) => {
                notifyChange = resolve;
              });
              if (await cancellation.ready()) {
                const ready = [...pending].filter((index) => dependenciesReady(index));
                const readyOrder = priority ? prioritizeMeasured(ready, (index) => priority[index]) : ready;
                for (const index of readyOrder) {
                  if (active.size >= concurrency || activeSlots >= parallelSlots || failures.length || admissionFailed)
                    break;

                  pending.delete(index);
                  const width = required(widths[index], "Missing check session width");
                  const available = parallelSlots - activeSlots;
                  // A session keeps its grant until it exits. Leave room for work its setup can release.
                  const reserve =
                    available > 1 &&
                    width >= available &&
                    active.size + 1 < concurrency &&
                    [...pending].some((next) => dependenciesReady(next, index));
                  const slots = Math.min(width, available - Number(reserve));
                  activeSlots += slots;
                  active.set(
                    index,
                    execute(index, slots)
                      .catch((failure: unknown) => {
                        failures.push(failure instanceof Error ? failure : new Error(String(failure)));
                      })
                      .finally(() => {
                        activeSlots -= slots;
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
            if (pending.size) throw new Error("check group dependencies could not be satisfied");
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
          progress.close(!failures.length && !cancellation.cancelled && !pending.size);
        },
        () => (reportState.finished ? undefined : finishReport(false, runFailure)),
        restoreDiagnostics,
      ],
      runFailure,
    );
  }
  return report.result;
}
