import { withCheckFixtures } from "./fixture-storage.js";
import { ciCoverageOutput } from "../ci/support/ci-reports.mjs";
import { coverageCheckout } from "./coverage-summary.mjs";
import { ownDisposableBuild } from "../../storage/disposable-builds.js";
import { cpuBudget, cpuEnvironment } from "./cpu-budget.mjs";
import {
  admissionTag,
  executionDigest,
  CheckMessage,
  CheckWorkerPhase,
  type CheckWorkerMessage,
} from "./check-protocol.js";
import {
  writeDiagnosticText,
  LogLevel,
  DiagnosticOperation,
  DiagnosticOutcome,
  diagnostic,
  diagnosticError,
  settleCleanup,
} from "../../diagnostics/diagnostics.mjs";
import { startLogRun, finishLogRun, logRetention, requireActiveLogRun } from "../../storage/logs/log-storage.js";
import { measureCheckPhase, type CheckPhaseObserver } from "./check-report.js";
import { createHash, randomUUID } from "node:crypto";
import { checkLogSubdirectory, checkOutput, checkOutputPrelude, parallelCheckOutput } from "./check-output.js";
import {
  prepareCheckLogs,
  checkLogDirectory,
  buildPaths,
  cleanBuilds,
  withBuildLock,
  type CheckBuildGeneration,
} from "../../artifacts/builds.js";
import { withCacheLock } from "../../storage/cache-lock.js";
import { CheckCancellation } from "./check-cancellation.js";
import { boundedWorkerCommand, nativeWorkerLimit, workerTool, type WorkerTool } from "./native-worker-tools.js";
import { jobserverWorkerPipe } from "./unix-jobserver-protocol.js";
import { systemRuntimeDirectory } from "../../distribution/unix-system-authority.js";
import type { ProcessLock } from "../../storage/process-lock.js";
import { selectedToolRequirements, verifyBuildResults } from "../../toolchains/tool-references.js";
import { registrationRoot } from "../../projects/project-registration.js";
import { withToolCacheUseAsync } from "../../toolchains/tool-cache-lock.js";
import { required } from "../../runtime/invariants.js";
import { ownedPath } from "../../runtime/paths.js";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  lstatSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, dirname, basename } from "node:path";
import { distributionRoot } from "../../projects/project-context.js";
import { quote, resolveCheckCommand } from "../../toolchains/toolchains.js";
import { effectiveCheckWorkers } from "./check-resources.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { checkBatches } from "./check-control.js";
import { inSelectedShell, type CheckEnvironment } from "../environments/environments.js";
import { checkCompilerUse, coverageVariant, type CheckSelection } from "./check-plan.js";
import { checkLanguageSession } from "./check-language-session.js";
import { prepareCheckCommand } from "./check-preparation.js";
import { linuxOfflineCommand, prepareIsolatedChecks, usesPreparedCheckModules } from "./check-isolation.js";
import { checkBaseEnvironment } from "./check-environment.js";
import { checkWorkerLimits, shouldPrepareSource, isBuiltinCredentialCheck } from "./configured-check-plan.js";

/** Recheck the parent's selection against this worker's checkout before running any setup. */
function resolveAdmittedSession(
  root: string,
  options: CheckSelection,
  directory: string,
  environment: CheckEnvironment,
) {
  if (!options.admittedChecks?.length) throw new Error("Missing admitted check session");
  const configured = checkWorkerLimits(root, options).filter((check) => check.directory === directory);
  const definitions = new Map(configured.map((check) => [check.name, check]));
  const group = options.admittedChecks.map(({ name, role }) => {
    const check = required(definitions.get(name), "check worker selection differs from configured checks");
    definitions.delete(name);
    if (role === "coverage" && check.coverage) return coverageVariant(check, check.coverage);
    if (role !== check.role) throw new Error("admitted check role changed");
    return check;
  });
  if (executionDigest(group) !== options.executionDigest)
    throw new Error("Check definitions changed after admission. Run the checks again.");
  return {
    group,
    languageSession: checkLanguageSession(root, directory, environment, options.coverageTools === true, group),
  };
}
/** Compile the admitted commands with the prepared environment. Script creation
 * owns the numbering, so preparing it again cannot advance a session twice. */
function sessionScript(
  root: string,
  directory: string,
  environment: CheckEnvironment,
  options: CheckSelection,
  { group, languageSession }: ReturnType<typeof resolveAdmittedSession>,
  control: string,
  logID: string,
  verbose: boolean,
  report: (message: CheckWorkerMessage) => void,
) {
  const distribution = distributionRoot(root);
  const total = group.length;
  const node = environment === "native" ? process.execPath.replaceAll("\\", "/") : "node";
  const scopedChecks = new Map(
    options.isolationGroups?.flatMap(({ backend, checks }) => checks.map((name) => [name, backend.kind] as const)),
  );
  // Nix Docker moves the checkout to /work and mounts the distribution at its original path.
  const resolveCommand = (command: string[], name?: string) =>
    resolveCheckCommand(
      directory,
      command,
      distribution,
      environment === "nix-docker" || (name !== undefined && scopedChecks.get(name) === "macos"),
    );
  const launcher = resolveCommand([node, "{workbench}/bin/workbench.mjs"]);
  const projectKey = options.machineJobserver
    ? createHash("sha256").update(registrationRoot(root)).digest("hex")
    : undefined;
  const jobserverRuntime = process.platform === "linux" ? process.env.WORKBENCH_SYSTEM_RUNTIME_DIRECTORY : undefined;
  const offline = options.offline ? linuxOfflineCommand([], currentExecutionEnvironment()) : [];
  // Scoped Linux commands enter their network and mount namespaces together.
  const linuxScopes = new Set(
    options.isolationGroups?.flatMap(({ backend, checks }) => (backend.kind === "linux" ? checks : [])),
  );
  const offlinePerCommand = offline.length > 0 && linuxScopes.size > 0;
  const offlineSession = offlinePerCommand ? [] : offline;

  // A sourced setup must change the same shell that runs the dependent checks.
  const admitSession =
    environment === "native" &&
    projectKey !== undefined &&
    group.some(({ role, command }) => role === "setup" && command[0] === ".");
  const workerTools = new Map(
    (environment === "native" && projectKey && !admitSession ? group : []).flatMap((entry) => {
      const tool = workerTool(entry);
      return tool ? [[entry.name, tool] as const] : [];
    }),
  );
  const workerLimits = new Map<WorkerTool, number>();
  const budget = cpuBudget(currentExecutionEnvironment());
  const admitted = (
    launcher: string[],
    command: string[],
    worker?: { tool: WorkerTool; limit: number; claim?: string },
    step = 0,
    redirected = false,
  ) =>
    options.machineJobserver && projectKey
      ? [
          ...(jobserverRuntime ? ["env", `WORKBENCH_SYSTEM_RUNTIME_DIRECTORY=${jobserverRuntime}`] : []),
          ...launcher,
          "admitted-check",
          options.machineJobserver,
          projectKey,
          "--admission-tag",
          admissionTag(control) + ":" + String(step),
          ...(redirected ? ["--redirected"] : []),
          ...(worker ? ["--workers", worker.tool, "--worker-limit", String(worker.limit)] : []),
          ...(worker?.claim ? ["--worker-claim", worker.claim] : []),
          "--",
          ...command,
        ]
      : command;
  // Authenticate on the host, then run each admitted command with its requested network isolation.
  const checkCommand = (
    command: string[],
    scoped: boolean,
    step: number,
    redirected: boolean,
    worker?: Parameters<typeof admitted>[2],
  ) => {
    const admit = environment === "native" && projectKey && !admitSession;
    const invocation = !scoped && (offlinePerCommand || admit) ? [...offline, ...command] : command;
    const args = admit ? admitted(launcher, invocation, worker, step, redirected) : invocation;
    // Step logs capture both child streams. Give the wrapper its own output
    // channel for live admission transitions while its child is queued.
    return args.map(quote).join(" ") + (admit && redirected ? " 1>&3" : "");
  };
  const script = (
    checkEnv: NodeJS.ProcessEnv,
    wrap: (name: string, command: string[], workerPipe?: true | string) => string[] = (_name, command) => command,
  ) => {
    let completed = 0;
    return [
      ...checkOutputPrelude(total, verbose, logID, control),
      ...(languageSession?.prelude(launcher) ?? []),
      checkBatches(
        group,
        options.parallelJobs,
        new Set(options.isolationGroups?.flatMap(({ checks }) => (checks.length === 1 ? checks : []))),
      )
        .flatMap((batch) => {
          const width = Math.min(batch.length, options.parallelJobs ?? 1);
          const steps = batch.map((entry) => {
            const command = resolveCommand(entry.command, entry.name);
            const scope = scopedChecks.get(entry.name);
            const tool = workerTools.get(entry.name);
            const limit = tool && workerLimits.get(tool);
            const maxWorkers = effectiveCheckWorkers(entry, budget);
            // The signed macOS launcher declares the exact pipe that the admission client creates for this job.
            const claim = limit && scope === "macos" ? randomUUID() : undefined;
            const worker =
              tool && limit
                ? { tool, limit: Math.min(limit, maxWorkers ?? limit), ...(claim ? { claim } : {}) }
                : undefined;
            const workerPipe = claim ? jobserverWorkerPipe(systemRuntimeDirectory(), claim) : worker && true;
            const bounded =
              maxWorkers === undefined || worker ? command : boundedWorkerCommand(entry, command, maxWorkers, checkEnv);
            const sourceSetup = entry.role === "setup" && usesPreparedCheckModules(root, [entry]);
            const setup =
              sourceSetup && directory === root && environment === "native" && shouldPrepareSource(options)
                ? [
                    ...bounded,
                    "--verify-prepared",
                    ...(options.preparedSource ? ["--prepared-proof", options.preparedSource] : []),
                  ]
                : entry.role === "setup" &&
                    !sourceSetup &&
                    (existsSync(join(directory, "package.json")) || existsSync(join(directory, "pyproject.toml")))
                  ? [...launcher, "dependency-setup", "--", ...bounded]
                  : bounded;
            const vars =
              maxWorkers === undefined || worker
                ? []
                : Object.entries({
                    ...cpuEnvironment(maxWorkers, checkEnv),
                    WORKBENCH_CHECK_MAX_WORKERS: String(maxWorkers),
                  }).map(([key, value]) => `${key}=${value}`);
            if (entry.role === "secret") {
              for (const key of ["WORKBENCH_REVIEW_TREE", "WORKBENCH_PUSH_TIP"]) {
                const revision = currentExecutionEnvironment()[key];
                if (revision) vars.push(`${key}=${revision}`);
              }
            }
            const invocation = wrap(entry.name, vars.length ? ["env", ...vars, ...setup] : setup, workerPipe);
            const ceiling = worker?.limit ?? maxWorkers;
            const observed =
              options.measure || entry.warnSeconds !== undefined
                ? [
                    ...launcher,
                    "observe",
                    ...(entry.warnSeconds === undefined ? [] : ["--warn-seconds", String(entry.warnSeconds)]),
                    ...(options.measure
                      ? ["--budget", String(budget), ...(ceiling === undefined ? [] : ["--ceiling", String(ceiling)])]
                      : []),
                    "--",
                    ...invocation,
                  ]
                : invocation;
            const step = ++completed;
            const ceilingSent = worker?.limit ?? maxWorkers;
            if (ceilingSent !== undefined)
              report({
                type: CheckMessage.Capacity,
                step,
                capacity: { budget, limit: ceilingSent, mode: worker ? "jobserver" : "fixed" },
              });
            const stream =
              entry.role === "integration" ||
              (entry.role === "test" && process.platform === "win32" && process.env.CI === "true");
            const execution = checkCommand(observed, linuxScopes.has(entry.name), step, !verbose && !stream, worker);
            const presentCoverage = entry.role === "coverage";
            const coverageCollector = (args: string[]) =>
              checkCommand(
                wrap(
                  entry.name,
                  resolveCommand([node, "{workbench}/scripts/check-coverage-summary.mjs", ...args], entry.name),
                ),
                linuxScopes.has(entry.name),
                step,
                false,
              );
            const releaseInput =
              entry.role === "release-verify"
                ? 'WORKBENCH_DIST_DIR="${WORKBENCH_RELEASE_ARTIFACT:-${WORKBENCH_RELEASE_OUTPUT:-$WORKBENCH_DIST_DIR}}" '
                : "";
            const body = presentCoverage
              ? [
                  "coverage_status=0",
                  coverageCollector(["--begin", logID, String(step)]),
                  `WORKBENCH_COVERAGE_DIR=${quote(`coverage/.workbench-${logID}-${String(step)}/reports`)}`,
                  "export WORKBENCH_COVERAGE_DIR",
                  `${execution} || coverage_status=$?`,
                ]
              : [releaseInput + execution];
            const after = presentCoverage
              ? [
                  "workbench_check_replay=$coverage_status",
                  "presentation_status=0",
                  `${coverageCollector([])} "$coverage_status" '' --step ${quote(logID)} ${String(step)} ${quote(entry.coverage?.report ?? "-")}${directory === distributionRoot(root) ? " --application-coverage" : ""} || presentation_status=$?`,
                  "unset WORKBENCH_COVERAGE_DIR",
                  '[ "$coverage_status" -eq 0 ] || exit "$coverage_status"',
                  '[ "$presentation_status" -eq 0 ] || exit "$presentation_status"',
                ]
              : [];
            return checkOutput(body, `${entry.name} (${entry.role})`, step, verbose, after, stream);
          });
          return steps.length > 1 ? parallelCheckOutput(steps, width) : required(steps[0], "Empty check batch");
        })
        .join("\n"),
    ].join("\n");
  };
  return { script, workerTools, workerLimits, projectKey, admitSession, admitted, offlineSession, offlinePerCommand };
}

/** A live session owns the timer only while its commands are running. */
function watchCheckLogs(liveLogs: string) {
  return setInterval(() => {
    if (!process.connected) return;
    const writes: [number, number][] = [];
    try {
      for (const name of readdirSync(liveLogs)) {
        const step = /^step-(\d+)\.[A-Za-z0-9]{4,12}$/.exec(name)?.[1];
        if (!step) continue;
        const metadata = lstatSync(join(liveLogs, name), { throwIfNoEntry: false });
        if (metadata?.isFile() && metadata.size) writes.push([Number(step), metadata.mtimeMs]);
      }
    } catch {
      // Logs may be absent before the first output or while the session is closing.
    }
    process.send?.({ type: CheckMessage.Activity, writes }, () => {
      // The parent may have exited since the connection check.
    });
  }, 60_000).unref();
}

async function retainSessionLogs(
  root: string,
  directory: string,
  environment: CheckEnvironment,
  options: CheckSelection,
  logID: string,
  retainedDirectory: string | undefined,
  logDirectory: string | undefined,
  publish: boolean,
) {
  try {
    if (!logDirectory || !publish) return;
    {
      const paths = buildPaths(root, directory, environment, options);
      const logs = logDirectory;
      if (existsSync(logs)) {
        const owner = process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? paths.identity.checkout;
        const archive = retainedDirectory ?? checkLogDirectory(paths.storageRoot, owner, paths.identity.root, logID);
        if (retainedDirectory) {
          const parent = dirname(retainedDirectory);
          if (
            !/^session-\d+$/.test(basename(retainedDirectory)) ||
            resolve(parent) !== resolve(checkLogDirectory(paths.storageRoot, owner, ".", basename(parent)))
          )
            throw new Error("invalid parent log directory");
          requireActiveLogRun(parent);
        }
        await withCacheLock(archive, async () => {
          if (retainedDirectory) mkdirSync(archive, { recursive: true, mode: 0o700 });
          else {
            prepareCheckLogs(paths.storageRoot, owner, paths.identity.root, logID);
            startLogRun(archive);
          }
          cpSync(logs, archive, { recursive: true });
          rmSync(logs, { recursive: true, force: true });
          const retained = retainedDirectory
            ? { files: readdirSync(archive).map((name) => ({ name })), errors: [] }
            : await finishLogRun(archive, logRetention(root));
          const message: CheckWorkerMessage = {
            type: CheckMessage.Logs,
            directory: archive,
            files: retained.files.map((file) => file.name),
            errors: retained.errors,
          };
          if (process.send && process.connected)
            process.send(message, (error) => {
              if (error)
                diagnostic(
                  LogLevel.Warn,
                  DiagnosticOperation.CheckLogs,
                  DiagnosticOutcome.Unavailable,
                  {},
                  error,
                  "coordinator evidence channel unavailable",
                );
            });
        });
        writeDiagnosticText(`Full check logs: ${archive}`);
      }
    }
  } catch (error) {
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.CheckLogRetention,
      DiagnosticOutcome.Unavailable,
      {},
      error,
      "evidence may be unavailable",
    );
    if (process.send && process.connected)
      process.send({ type: CheckMessage.LogError, error: diagnosticError(error) }, () => {
        /* The coordinator may already be gone. */
      });
  }
}

export async function runConfiguredChecks(
  root: string,
  options: CheckSelection,
  directory: string,
  environment: CheckEnvironment,
  cancellation: CheckCancellation,
  control: string,
  retainedDirectory?: string,
): Promise<void> {
  root = realpathSync(root);
  const report = (message: CheckWorkerMessage) => {
    if (process.send && process.connected)
      process.send(message, () => {
        // A cancelled parent can close IPC before the advisory timing is delivered.
      });
  };
  const observe: CheckPhaseObserver = (phase) => {
    report({ type: CheckMessage.Phase, phase });
  };
  const { group, languageSession } = await measureCheckPhase(
    CheckWorkerPhase.Plan,
    () => resolveAdmittedSession(root, options, directory, environment),
    observe,
  );
  const cleanup = group.some(({ role }) => role === "clean" || role === "distclean");
  if (!cleanup) inSelectedShell(directory, environment);
  const total = group.length;
  const verbose = options.verbose ?? process.env.WORKBENCH_VERBOSE === "1";
  const logID = randomUUID();
  let logDirectory: string | undefined;
  const reusePreparedModules =
    environment === "native" &&
    usesPreparedCheckModules(
      root,
      group.filter(({ role }) => role === "setup").map(({ command }) => ({ directory, command })),
    );
  const distribution = distributionRoot(root);
  const credentialOnly =
    environment === "native" &&
    directory === root &&
    distribution === root &&
    group.length === 1 &&
    group.every(isBuiltinCredentialCheck);
  const { script, workerTools, workerLimits, projectKey, admitSession, admitted, offlineSession, offlinePerCommand } =
    sessionScript(root, directory, environment, options, { group, languageSession }, control, logID, verbose, report);
  const privateChecks = new Set(options.isolationGroups?.flatMap(({ checks }) => checks));
  const hasCoverage = group.some((entry) => entry.role === "coverage" && !privateChecks.has(entry.name));
  const summaryPath = hasCoverage
    ? ownedPath(directory, "coverage/coverage-summary.json")
    : join(directory, "coverage/coverage-summary.json");
  const previousSummary = hasCoverage && existsSync(summaryPath) ? readFileSync(summaryPath) : undefined;
  let complete = false;
  let scriptDirectory: string | undefined;
  let credentialLogs: string | undefined;
  let isolated: Awaited<ReturnType<typeof prepareIsolatedChecks>> | undefined;
  let sessionFailure: unknown;
  const disposableBuilds: (() => void)[] = [];
  const trackBuild =
    currentExecutionEnvironment().WORKBENCH_EPHEMERAL_CHECKOUT === "1"
      ? (generation: CheckBuildGeneration) => {
          // Stable host identities are retained for reuse across checkouts and CI partitions.
          if (generation.identity.checkout === root) disposableBuilds.push(ownDisposableBuild(generation));
        }
      : undefined;
  try {
    // MSYS and native Windows processes use different command-line quoting.
    // A script file preserves literal backslashes and quotes in configured commands.
    const scoped = options.isolationGroups;
    let scriptPath: string | undefined;
    let invocation: string[];
    if (
      process.platform === "win32" ||
      scoped?.length ||
      workerTools.size ||
      (environment === "native" && group.some((entry) => entry.maxWorkers !== undefined))
    ) {
      scriptDirectory = mkdtempSync(join(tmpdir(), "workbench-check-session-"));
      scriptPath = join(scriptDirectory, "checks.sh");
      invocation = ["sh", "-eu", scriptPath.replaceAll("\\", "/")];
    } else invocation = ["sh", "-eu", "-c", script(checkBaseEnvironment(root, directory))];
    const compilerSelection = { ...options, compilerUse: checkCompilerUse(group, options) };
    const execute = async () => {
      cancellation.checkpoint();
      const prepared = await measureCheckPhase(
        CheckWorkerPhase.Tools,
        () =>
          prepareCheckCommand({
            directory: directory,
            name: `checks in '${required(group[0], "expected group[0]").location}' (${environment})`,
            command: invocation,
            selected: environment,
            repositoryRoot: root,
            dockerImage: required(group[0], "expected group[0]").dockerImage,
            inspectTools: !cleanup,
            lockBuild: !cleanup && !credentialOnly,
            compilerSelection,
          }),
        observe,
      );
      // An implicit pnpm install would invalidate the dependency paths captured for scoped checks.
      if (reusePreparedModules) prepared.env.PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN = "false";
      if (!cleanup) languageSession?.prepare(prepared.env, Boolean(scoped?.length));
      if (
        scoped?.length &&
        root === distribution &&
        root === directory &&
        group.some(({ role }) => role === "coverage")
      ) {
        const source = coverageCheckout(root, !!ciCoverageOutput(root));
        if (source.checkout) {
          prepared.env.WORKBENCH_COVERAGE_CHECKOUT = source.checkout;
          prepared.env.WORKBENCH_COVERAGE_PENDING = String(source.pending);
        }
      }
      // Stop measuring at lock entry. The protected work has its own timings.
      const lockWait = (name: string) => {
        const started = new Date().toISOString();
        const start = performance.now();
        return () => {
          observe({ name, started, durationMs: performance.now() - start, status: "passed" });
        };
      };
      const run = async (owner?: ProcessLock) => {
        cancellation.checkpoint();
        const use = async () => {
          if (credentialOnly) {
            // A read-only scan keeps its logs without touching a verified build's retention state.
            if (!verbose) {
              credentialLogs = mkdtempSync(join(tmpdir(), "workbench-credential-logs-"));
              prepared.env.WORKBENCH_BUILD_DIR = credentialLogs;
            }
          } else
            await measureCheckPhase(
              CheckWorkerPhase.Prepare,
              () => {
                prepared.prepare(trackBuild);
              },
              observe,
            );
          if (scriptPath) {
            await Promise.all(
              [...new Set(workerTools.values())].map(async (tool) => {
                const limit = await nativeWorkerLimit(tool, prepared.env, directory, cancellation.signal);
                if (limit !== undefined) workerLimits.set(tool, limit);
              }),
            );
            if (scoped?.length)
              isolated = await measureCheckPhase(
                CheckWorkerPhase.Isolate,
                () =>
                  prepareIsolatedChecks(
                    root,
                    directory,
                    scoped,
                    prepared.env,
                    prepared.builds?.directory,
                    logID,
                    offlinePerCommand,
                    cancellation.signal,
                  ),
                observe,
              );
            writeFileSync(scriptPath, script(prepared.env, isolated?.wrap));
          }
          const execution =
            environment === "native"
              ? projectKey
                ? admitSession
                  ? admitted(
                      [process.execPath, join(distributionRoot(root), "bin/workbench.mjs")],
                      [...offlineSession, ...prepared.invocation],
                    )
                  : prepared.invocation
                : [...offlineSession, ...prepared.invocation]
              : admitted(
                  [process.execPath, join(distributionRoot(root), "bin/workbench.mjs")],
                  [...offlineSession, ...prepared.invocation],
                );
          const liveLogs = join(
            credentialLogs ?? prepared.builds?.directory ?? prepared.env.WORKBENCH_BUILD_DIR ?? tmpdir(),
            checkLogSubdirectory(logID),
          );
          logDirectory = liveLogs;
          const heartbeat = !verbose && process.send ? watchCheckLogs(liveLogs) : undefined;
          try {
            // Cleanup always runs natively. The session worker already owns this
            // checkout and can take the same build lock without a second CLI.
            if (cleanup) {
              cancellation.checkpoint();
              cleanBuilds(
                buildPaths(root, directory, "native", {}, false),
                group.some(({ role }) => role === "distclean"),
              );
            }
            const invoke = () => cancellation.execute(execution, directory, prepared.env, false, owner);
            if (cleanup || credentialOnly || group.every((check) => check.role === "setup") || environment !== "native")
              await invoke();
            else
              await withCheckFixtures(
                directory,
                prepared.env,
                group.some((check) => check.role === "acquire"),
                invoke,
                cancellation.signal,
              );
          } finally {
            clearInterval(heartbeat);
          }
          cancellation.checkpoint();
          for (const retain of isolated?.retainBuildOutputs ?? [])
            try {
              await retain();
            } catch (error) {
              diagnostic(
                LogLevel.Warn,
                DiagnosticOperation.CheckCache,
                DiagnosticOutcome.Unavailable,
                {},
                error,
                "checks passed; declared build output could not be retained",
              );
            }
          const products = isolated?.productIdentities;
          if (products?.size && process.send && process.connected)
            await new Promise<void>((resolve) => {
              process.send?.({ type: CheckMessage.BuildProducts, products: [...products] }, () => {
                resolve();
              });
            });
          if (prepared.builds?.external && !credentialOnly && environment === "native" && options.verifySession)
            try {
              const { directory, dependencies, packageDependencies } = prepared.builds;
              verifyBuildResults([
                ...new Set([directory, dependencies, packageDependencies?.directory ?? dependencies]),
              ]);
            } catch (error) {
              diagnostic(
                LogLevel.Warn,
                DiagnosticOperation.CheckCache,
                DiagnosticOutcome.Unavailable,
                {},
                error,
                "checks passed; build retention evidence could not be saved",
              );
            }
        };
        if (prepared.profileDependencies && !inSelectedShell(directory, environment)) {
          const acquired = lockWait(CheckWorkerPhase.DependencyLock);
          await withCacheLock(
            prepared.profileDependencies,
            async () => {
              acquired();
              await use();
            },
            0,
          );
        } else await use();
      };
      if (prepared.builds && !cleanup && !credentialOnly) {
        const acquired = lockWait(CheckWorkerPhase.BuildLock);
        await withBuildLock(prepared.builds, async (owner) => {
          acquired();
          await run(owner);
        });
      } else await run();
    };
    if (environment === "native" && !cleanup)
      await withToolCacheUseAsync(
        execute,
        selectedToolRequirements(root, relative(root, directory).replaceAll("\\", "/") || ".", compilerSelection),
      );
    else await execute();
    complete = true;
  } catch (error) {
    sessionFailure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        // Evidence must be collected before the view disappears. Each cleanup has
        // independent failure handling so a broken release cannot strand later resources.
        ...(isolated?.retainCheckEvidence ?? []).map((retain) => () => {
          try {
            retain();
          } catch (error) {
            diagnostic(LogLevel.Warn, DiagnosticOperation.CheckLogs, DiagnosticOutcome.Unavailable, {}, error);
          }
        }),
        () => isolated?.release(),
        () => {
          if (scriptDirectory) rmSync(scriptDirectory, { recursive: true, force: true });
        },
        () =>
          retainSessionLogs(
            root,
            directory,
            environment,
            options,
            logID,
            retainedDirectory,
            logDirectory,
            !cleanup && (!verbose || group.some(({ role }) => role === "coverage")),
          ),
        () => {
          if (credentialLogs) rmSync(credentialLogs, { recursive: true, force: true });
        },
        ...disposableBuilds,
        () => {
          if (hasCoverage && !complete) {
            ownedPath(directory, "coverage/coverage-summary.json");
            if (previousSummary) {
              mkdirSync(join(directory, "coverage"), { recursive: true });
              writeFileSync(summaryPath, previousSummary);
            } else rmSync(summaryPath, { force: true });
          }
        },
      ],
      sessionFailure,
    );
  }
  console.log(`Passed ${String(total)}/${String(total)} checks.`);
}
