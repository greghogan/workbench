import { readBoundedFile } from "../../runtime/file-reads.js";
import { cpuBudget, cpuEnvironment } from "./cpu-budget.mjs";
import { CheckNetwork } from "./check-network.mjs";
import { CheckMessage, CheckWorkerPhase, type CheckWorkerMessage } from "./check-protocol.js";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";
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
import { measureCheckPhase, type CheckPhaseObserver, type CheckRunResult } from "./check-report.js";
import { createHash, randomUUID } from "node:crypto";
import { checkLogSubdirectory, checkOutput, checkOutputPrelude, parallelCheckOutput } from "./check-output.js";
import {
  prepareCheckLogs,
  checkLogDirectory,
  buildPaths,
  cleanCheckBuild,
  withBuildLock,
  type CheckBuildGeneration,
} from "../../artifacts/builds.js";
import { withCacheLock } from "../../storage/cache-lock.js";
import { runCheckGroups } from "./check-runner.js";
import { CheckCancellation } from "./check-cancellation.js";
import { boundedWorkerCommand, nativeWorkerLimit, workerTool, type WorkerTool } from "./native-worker-tools.js";
import { jobserverWorkerPipe } from "./unix-jobserver-protocol.js";
import { systemRuntimeDirectory } from "../../distribution/unix-system-authority.js";
import { withCheckCoordination } from "./check-coordination.js";
import type { ProcessLock } from "../../storage/process-lock.js";
import { checkStagedSourceUnchanged } from "./check-source-view.js";
import { checkSecrets } from "../../runtime/secrets.js";
import { withCachedChecks } from "./check-cache.js";
import { selectedToolRequirements, verifyBuildResults } from "../../toolchains/tool-references.js";
import { registrationRoot } from "../../projects/project-registration.js";
import { finalizeChecks } from "./check-finalization.js";
import { autoPrune } from "../../storage/auto-prune.js";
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
import { readConfig } from "../../projects/project-configuration.js";
import { quote, resolveCheckCommand } from "../../toolchains/toolchains.js";
import { checkExecution, effectiveCheckWorkers } from "./check-resources.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { checkBatches, validateCheckControl } from "./check-control.js";
import {
  checkEnvironment,
  executionPreference,
  inSelectedShell,
  localConfiguration,
  withDevelopmentSelection,
  type CheckEnvironment,
} from "../environments/environments.js";
import {
  checkNumbers,
  coverageApplies,
  hostOperatingSystem,
  planChecks,
  type CheckPlan,
  type CheckSelection,
} from "./check-plan.js";
import { rakuCheckInstallation } from "../../toolchains/raku-manager.js";
import { perlAbi } from "../../toolchains/perl-manager.js";
import { terminalTable } from "../../diagnostics/terminal-table.js";
import { readChecks, type ConfiguredCheck } from "./check-configuration.js";
import { prepareCheckCommand } from "./check-preparation.js";
import { checkGateInputScope } from "./check-input-scope.js";
import { checkGroupExecution, scopedCheckGroups } from "./check-cache-plan.js";
import {
  checkBackendName,
  linuxOfflineCommand,
  nativeCheckBackend,
  prepareIsolatedChecks,
  usesPreparedCheckModules,
} from "./check-isolation.js";
import { safeOutput } from "../../diagnostics/terminal-output.js";
import { checkBaseEnvironment } from "./check-environment.js";

export interface CheckInspectionOptions extends CheckSelection {
  json?: boolean;
  all?: boolean;
}

function shouldPrepareSource(options: CheckSelection): boolean {
  return (
    options.network !== CheckNetwork.Online && !options.role?.some((role) => role === "setup" || role === "acquire")
  );
}

function isBuiltinCredentialCheck({ role, command }: ConfiguredCheck): boolean {
  return (
    role === "secret" &&
    command.length === 4 &&
    command[0] === "node" &&
    command[1] === "bin/workbench.mjs" &&
    command[2] === "secrets" &&
    command[3] === "."
  );
}

class PrepareSourceForChecks extends Error {}

/** Inspection and execution resolve the same stage, setup, environment, and coverage choices. */
export function inspectChecks(root: string, options: CheckSelection = {}) {
  return withDevelopmentSelection(
    root,
    options.environment,
    options.profile,
    () => inspectConfiguredChecks(root, options),
    options.workspace,
  );
}

function checkWorkerLimits(root: string, options: CheckSelection) {
  const configured = readChecks(root);
  const overrides = localConfiguration(root).execution?.check_workers;
  if (!overrides && options.maxWorkers === undefined) return configured;
  return configured.map((check): ConfiguredCheck => {
    if (options.checkName === check.name && options.maxWorkers !== undefined)
      return { ...check, maxWorkers: options.maxWorkers, workerLimitSource: "invocation" };
    const local = overrides && Object.hasOwn(overrides, check.name) ? overrides[check.name] : undefined;
    return local === undefined ? check : { ...check, maxWorkers: local, workerLimitSource: "checkout" };
  });
}

function inspectConfiguredChecks(root: string, options: CheckSelection) {
  const configured = checkWorkerLimits(root, options);
  const environment = executionPreference(root, options.environment, options.profile);
  const plan = planChecks(root, configured, { ...options, ...(environment ? { environment } : {}) });
  const numbering = checkNumbers(plan);
  const execution = checkExecution(root, plan);
  const groups = scopedCheckGroups(root, plan, true);
  const isolation = {
    backend: groups?.some(({ scope }) => scope.mode === "scoped") ? nativeCheckBackend(root) : undefined,
  };
  const scopes = groups?.map((group) => {
    const { scope, backend } = checkGroupExecution(root, group, isolation);
    return {
      path: group.path,
      environment: group.session.environment,
      checks: group.session.checks.map((check) => check.name),
      inputScope: scope,
      ...(backend ? { backend: checkBackendName(backend) } : {}),
    };
  });
  const describe = (check: ConfiguredCheck, environment: string) => {
    const maxWorkers = effectiveCheckWorkers(check, execution.cpuLimit ?? execution.availableCpus);
    return {
      name: check.name,
      role: check.role,
      path: relative(root, check.directory).replaceAll("\\", "/") || ".",
      environment,
      command: check.command,
      source: check.source,
      stages: check.stages,
      ...(maxWorkers === undefined ? {} : { maxWorkers, workerLimitSource: check.workerLimitSource }),
      ...(check.extended ? { extended: true } : {}),
      online: check.online,
      requiresSetup: check.requiresSetup,
      ...(check.requiresBuild ? { requiresBuild: check.requiresBuild } : {}),
      ...(check.inputs ? { inputs: check.inputs } : {}),
    };
  };
  return {
    stage: plan.stage ?? null,
    structuralValidation:
      options.checkName === undefined && (options.role?.length ?? 0) === 0 && (options.excludeRole?.length ?? 0) === 0,
    allowEmpty: !!readConfig(root).checks?.allow_empty,
    inputScope: checkGateInputScope(plan.sessions, readConfig(root).checks?.inputs),
    ...(scopes ? { cacheGroups: scopes } : {}),
    execution: {
      availableCpus: execution.availableCpus,
      maxJobs: execution.maxJobs,
      sessions: plan.sessions.map((session, index) => ({
        path: relative(root, session.directory).replaceAll("\\", "/") || ".",
        environment: session.environment,
        cpus: execution.cpuLimit,
        after: (execution.dependencies[index] ?? []).map((dependency) => {
          const predecessor = required(plan.sessions[dependency.session], "missing check dependency");
          return {
            path: relative(root, predecessor.directory).replaceAll("\\", "/") || ".",
            environment: predecessor.environment,
            phase: dependency.phase,
          };
        }),
      })),
    },
    selected: plan.sessions.flatMap((session, index) =>
      Array.from(required(numbering.bySession[index], "missing check numbers for session"), ([check, number]) => ({
        ...describe(check, session.environment),
        number,
      })),
    ),
    excluded: plan.excluded.map(({ check, reason }) => ({
      ...describe(check, environment ?? check.environment),
      reason,
    })),
  };
}

function checkPlanSubheading(label: string): string {
  return `\n${label}\n${"-".repeat(label.length)}`;
}

export function listChecks(root: string, options: CheckInspectionOptions = {}, heading?: string): void {
  const plan = inspectChecks(root, options);
  if (options.json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }
  const title = heading ?? `Check plan (${plan.stage ?? "manual selection"})`;
  const rule = "=".repeat(Math.min(process.stdout.columns || 72, 72));
  console.log(`${rule}\n${title}\n${rule}\n`);
  if (!plan.structuralValidation) console.log("Focused check selection skips structural validation.\n");
  if (!plan.selected.length) {
    console.log(
      plan.allowEmpty ? "configured: structural checks only (checks.allow_empty = true)" : "configured: none selected",
    );
  } else {
    const sources = [...new Set(plan.selected.map((check) => check.source ?? "unknown"))];
    console.log(
      terminalTable(
        ["#", "ROOT", "ROLE", "ENVIRONMENT", "CHECK", "SOURCE"],
        plan.selected.map((check) => [
          String(check.number),
          check.path,
          check.role,
          check.environment,
          check.name,
          String(sources.indexOf(check.source ?? "unknown") + 1),
        ]),
      ),
    );
    console.log(checkPlanSubheading("Sources"));
    for (const [index, source] of sources.entries()) console.log(`  ${String(index + 1)}: ${source}`);
    console.log(checkPlanSubheading("Execution"));
    console.log(
      `  Up to ${String(plan.execution.maxJobs)} groups; ${String(plan.execution.availableCpus)} CPUs available.`,
    );
    for (const session of plan.execution.sessions) {
      const after = session.after.map(
        (dependency) => `${dependency.path} (${dependency.environment}) ${dependency.phase}`,
      );
      console.log(
        `  ${session.path} (${session.environment}): ${session.cpus === null ? "tool-default parallelism" : `${String(session.cpus)} workers maximum`}${after.length ? `; after ${after.join(", ")}` : ""}.`,
      );
    }
    for (const check of plan.selected)
      if ("maxWorkers" in check)
        console.log(
          `  ${safeOutput(check.name)}: ${String(check.maxWorkers)} workers maximum (${check.workerLimitSource ?? "project"}).`,
        );
    const scope = plan.inputScope;
    console.log(checkPlanSubheading("Cache inputs"));
    const showScope = (inputScope: typeof scope, indent: string) => {
      if (inputScope.mode === "scoped") {
        console.log(`${indent}Groups: ${inputScope.groups.join(", ")}`);
        for (const path of inputScope.paths) console.log(`${indent}${safeOutput(path)}`);
      } else console.log(`${indent}Whole project · ${safeOutput(inputScope.reason)}`);
    };
    if (plan.cacheGroups) {
      for (const group of plan.cacheGroups) {
        console.log(`  ${group.path} (${group.environment})`);
        for (const check of group.checks) console.log(`    ${safeOutput(check)}`);
        if (group.backend) console.log(`    ${group.backend}`);
        showScope(group.inputScope, "    ");
      }
    } else showScope(scope, "  ");
  }
  if (options.all && plan.excluded.length) {
    console.log(checkPlanSubheading("Excluded checks"));
    console.log(
      terminalTable(
        ["ROOT", "ROLE", "CHECK", "REASON"],
        plan.excluded.map((check) => [check.path, check.role, check.name, check.reason]),
      ),
    );
  } else if (plan.excluded.length)
    console.log(
      `\n${String(plan.excluded.length)} checks excluded; use ${options.network === CheckNetwork.Online ? "--json" : "--all or --json"} for details.`,
    );
}

export async function runChecks(
  root: string,
  options: CheckSelection = {},
  validate?: () => Promise<void>,
  recordReport?: (report: CheckRunResult) => void,
  observe?: CheckPhaseObserver,
  stagedCommit = false,
): Promise<void> {
  root = realpathSync(root);
  const cancellation = new CheckCancellation();
  let passed = false;
  const execution = { started: false };
  try {
    await withCheckCoordination(root, cancellation, (owner) =>
      withConfigurationSnapshot(async () => {
        if (validate) await measureCheckPhase("Structural validation", validate, observe);
        cancellation.checkpoint();
        await withDevelopmentSelection(
          root,
          options.environment,
          options.profile,
          async () => {
            const plan = configuredCheckPlan(root, options);
            const plannedCredentialScan =
              distributionRoot(root) === root &&
              plan.sessions.some(
                ({ directory, checks }) => directory === root && checks.some(isBuiltinCredentialCheck),
              );
            if (stagedCommit && !plannedCredentialScan) await checkSecrets(root);
            let ranDevelopmentChecks = false;
            const run = async () => {
              const needsPreparation = (selected: CheckPlan) =>
                selected.sessions.some(
                  ({ directory, environment, checks }) =>
                    directory === root &&
                    environment === "native" &&
                    usesPreparedCheckModules(
                      root,
                      checks.filter(({ role }) => role === "setup"),
                    ),
                );
              let workerOptions = options;
              const prepare = async () => {
                const env = {
                  ...checkBaseEnvironment(root, root),
                  WORKBENCH_DISTRIBUTION_ROOT: distributionRoot(root),
                  WORKBENCH_OFFLINE: "1",
                };
                const scratch = mkdtempSync(join(tmpdir(), "workbench-check-preparation-"));
                const proof = join(scratch, "dependencies");
                try {
                  const command = [
                    process.execPath,
                    join(root, "scripts/setup-development.mjs"),
                    "--reuse-prepared",
                    "--prepared-proof-output",
                    proof,
                  ];
                  // Publish generated helpers before admitting any worker that reads them.
                  await measureCheckPhase(
                    "Prepared dependencies and tooling",
                    () =>
                      cancellation.execute(
                        options.offline ? linuxOfflineCommand(command, env) : command,
                        root,
                        env,
                        false,
                        owner,
                      ),
                    observe,
                  );
                  const prepared = readBoundedFile(proof, 64, "prepared dependency proof").toString("utf8");
                  if (!/^[a-f0-9]{64}$/.test(prepared)) throw new Error("Invalid prepared dependency proof");
                  workerOptions = { ...options, preparedSource: prepared };
                } finally {
                  rmSync(scratch, { recursive: true, force: true });
                }
                checkStagedSourceUnchanged(root);
              };
              checkStagedSourceUnchanged(root);
              execution.started = true;
              const canPrepare = needsPreparation(plan) && shouldPrepareSource(options);
              const runSelected = (admit?: (selected: CheckPlan) => void) =>
                withCachedChecks(
                  root,
                  options,
                  plan,
                  (selected, cache, products) => {
                    ranDevelopmentChecks ||= selected.sessions.some(({ checks }) =>
                      checks.some(({ role }) => role !== "secret" && role !== "setup"),
                    );
                    return runCheckGroups(
                      root,
                      workerOptions,
                      selected,
                      plan,
                      cancellation,
                      owner,
                      recordReport,
                      cache,
                      products,
                      observe,
                    );
                  },
                  cancellation.signal,
                  recordReport,
                  {
                    backend: plan.sessions.some((session) => session.checks.some((check) => check.inputs))
                      ? nativeCheckBackend(root)
                      : undefined,
                  },
                  observe,
                  admit,
                );
              if (!canPrepare) return runSelected();
              if (
                options.cache === false ||
                options.stage === "ci" ||
                options.role?.length ||
                options.excludeRole?.length
              ) {
                await prepare();
                return runSelected();
              }
              try {
                await runSelected((selected) => {
                  if (needsPreparation(selected)) throw new PrepareSourceForChecks();
                });
              } catch (error) {
                if (!(error instanceof PrepareSourceForChecks)) throw error;
                await prepare();
                // Preparation can replace generated helpers; bindings are acquired from the prepared tree.
                return runSelected();
              }
            };
            if (!plan.cleanup && plan.sessions.some((session) => session.environment === "native"))
              await withToolCacheUseAsync(
                run,
                selectedToolRequirements(
                  root,
                  plan.sessions
                    .filter((session) => session.environment === "native")
                    .map((session) => relative(root, session.directory).replaceAll("\\", "/") || "."),
                  options,
                ),
              );
            else await run();
            if (
              plan.stage &&
              (plan.stage === "commit" || plan.stage === "ci") &&
              plan.automatic &&
              options.network !== CheckNetwork.Online &&
              !options.compiler &&
              !options.compilerVersion &&
              plan.sessions.every((session) => session.environment === "native")
            ) {
              const original = registrationRoot(root);
              await measureCheckPhase(
                "Cache maintenance",
                () =>
                  finalizeChecks(
                    original,
                    root,
                    {
                      paths: plan.sessions.map(
                        (session) => relative(root, session.directory).replaceAll("\\", "/") || ".",
                      ),
                      profile: typeof options.toolchain === "string" ? options.toolchain : "",
                      browser: plan.sessions.some((session) =>
                        session.checks.some((check) => check.role === "browser"),
                      ),
                      refreshArtifacts: ranDevelopmentChecks,
                    },
                    cancellation.signal,
                  ),
                observe,
              );
            }
          },
          options.workspace,
        );
      }),
    );
    cancellation.checkpoint();
    passed = true;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") cancellation.checkpoint();
    throw error;
  } finally {
    try {
      if (execution.started && !passed && !cancellation.cancelled) await autoPrune(registrationRoot(root));
    } finally {
      cancellation.close();
    }
  }
}

/** Internal worker entry point: a single ordered root/environment session owns its shell and cleanup. */
export async function runCheckSession(
  root: string,
  options: CheckSelection,
  directory: string,
  environment: string,
  control: string,
  retainedDirectory?: string,
): Promise<void> {
  validateCheckControl(control);
  const cancellation = new CheckCancellation();
  try {
    const isolationGroups = await cancellation.waitForStart(options.isolationDigest);
    await withConfigurationSnapshot(() =>
      runConfiguredChecks(
        root,
        { ...options, isolationGroups },
        realpathSync(resolve(root, directory)),
        checkEnvironment(environment, "worker environment"),
        cancellation,
        control,
        retainedDirectory,
      ),
    );
    cancellation.checkpoint();
  } catch (error) {
    if (process.send && process.connected)
      await new Promise<void>((resolve) => {
        process.send?.({ type: CheckMessage.Failure, error: diagnosticError(error) }, () => {
          resolve();
        });
      });
    throw error;
  } finally {
    cancellation.close();
  }
}

function configuredCheckPlan(root: string, options: CheckSelection) {
  return withConfigurationSnapshot(() => configurationPlan(root, options));
}

function configurationPlan(root: string, options: CheckSelection) {
  root = realpathSync(root);
  if ((options.compiler !== undefined || options.compilerVersion !== undefined) && options.path === undefined)
    throw new Error("compiler overrides require --path");
  const selectedEnvironment = executionPreference(root, options.environment, options.profile);
  const checks = checkWorkerLimits(root, options);
  const plan = planChecks(root, checks, {
    ...options,
    ...(selectedEnvironment ? { environment: selectedEnvironment } : {}),
  });
  if (!plan.sessions.length) {
    if (options.role?.length || options.excludeRole?.length || options.path !== undefined || options.project)
      throw new Error(
        `no configured checks ${options.role?.length ? `have roles '${options.role.join(", ")}'` : "selected"} in the selected stage and scope`,
      );
    if (!readConfig(root).checks?.allow_empty)
      throw new Error(
        "no configured check commands for this stage; configure checks or explicitly set checks.allow_empty = true",
      );
    console.log("No configured commands: structural checks only (checks.allow_empty = true).");
  }
  if (!plan.cleanup) for (const session of plan.sessions) inSelectedShell(session.directory, session.environment);
  return plan;
}

async function runConfiguredChecks(
  root: string,
  options: CheckSelection,
  directory: string,
  environment: CheckEnvironment,
  cancellation: CheckCancellation,
  control: string,
  retainedDirectory?: string,
): Promise<void> {
  root = realpathSync(root);
  const observe: CheckPhaseObserver = (phase) => {
    if (process.send && process.connected)
      process.send({ type: CheckMessage.Phase, phase } satisfies CheckWorkerMessage, () => {
        // A cancelled parent can close IPC before the advisory timing is delivered.
      });
  };
  const { group, perlCoverage } = await measureCheckPhase(
    CheckWorkerPhase.Plan,
    () => {
      if (!options.admittedChecks?.length) throw new Error("Missing admitted check session");
      const configured = readChecks(root).filter((check) => check.directory === directory);
      const definitions = new Map(configured.map((check) => [check.name, check]));
      const group = options.admittedChecks.map(({ name, role, maxWorkers }) => {
        const check = required(definitions.get(name), "check worker selection differs from configured checks");
        definitions.delete(name);
        const entry = { ...check };
        if (role === "coverage" && check.coverage) {
          entry.role = role;
          entry.command = check.coverage.command;
          entry.warnSeconds = undefined;
        } else if (role !== check.role) throw new Error("admitted check role changed");
        if (maxWorkers === undefined) delete entry.maxWorkers;
        else entry.maxWorkers = maxWorkers;
        return entry;
      });
      const perlCoverage = configured.some(
        (check) =>
          check.coverage?.command.includes("perl-check-exec") &&
          check.coverage.stages.some((stage) =>
            coverageApplies(check, stage, hostOperatingSystem(), environment, process.arch, options.toolchain ?? false),
          ),
      );
      return { group, perlCoverage };
    },
    observe,
  );
  const cleanup = group.some(({ role }) => role === "clean" || role === "distclean");
  if (!cleanup) inSelectedShell(directory, environment);
  const total = group.length;
  let completed = 0;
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
  const perl = group.some(({ command }) => command.includes("perl-check-exec"));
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
  const budget = cpuBudget();
  const admitted = (
    launcher: string[],
    command: string[],
    worker?: { tool: WorkerTool; limit: number; claim?: string },
  ) =>
    options.machineJobserver && projectKey
      ? [
          ...(jobserverRuntime ? ["env", `WORKBENCH_SYSTEM_RUNTIME_DIRECTORY=${jobserverRuntime}`] : []),
          ...launcher,
          "admitted-check",
          options.machineJobserver,
          projectKey,
          ...(worker ? ["--workers", worker.tool, "--worker-limit", String(worker.limit)] : []),
          ...(worker?.claim ? ["--worker-claim", worker.claim] : []),
          "--",
          ...command,
        ]
      : command;
  // Authenticate on the host, then run each admitted command with its requested network isolation.
  const checkCommand = (command: string[], scoped: boolean, worker?: Parameters<typeof admitted>[2]) => {
    const admit = environment === "native" && projectKey && !admitSession;
    const invocation = !scoped && (offlinePerCommand || admit) ? [...offline, ...command] : command;
    return admit ? admitted(launcher, invocation, worker) : invocation;
  };
  const script = (
    checkEnv: NodeJS.ProcessEnv,
    wrap: (name: string, command: string[], workerPipe?: true | string) => string[] = (_name, command) => command,
  ) =>
    [
      ...checkOutputPrelude(total, verbose, logID, control),
      ...(perl
        ? [
            `export WORKBENCH_PERL_COVERAGE=${perlCoverage ? "1" : "0"}`,
            ...(environment !== "native"
              ? [
                  `WORKBENCH_PERL_ABI="$(${[...launcher, "perl-check-exec", "--", "abi"].map(quote).join(" ")})"`,
                  "export WORKBENCH_PERL_ABI",
                ]
              : []),
          ]
        : []),
      ...(cleanup
        ? [
            [
              ...launcher,
              "build-clean",
              root,
              ...(group.some((entry) => entry.role === "distclean") ? ["--dependencies"] : []),
            ]
              .map(quote)
              .join(" "),
          ]
        : []),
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
            const execution = checkCommand(observed, linuxScopes.has(entry.name), worker).map(quote).join(" ");
            const presentCoverage = entry.role === "coverage";
            const collector = presentCoverage
              ? checkCommand(
                  wrap(
                    entry.name,
                    resolveCommand([node, "{workbench}/scripts/check-coverage-summary.mjs"], entry.name),
                  ),
                  linuxScopes.has(entry.name),
                )
                  .map(quote)
                  .join(" ")
              : "";
            const step = ++completed;
            const releaseInput =
              entry.role === "release-verify"
                ? 'WORKBENCH_DIST_DIR="${WORKBENCH_RELEASE_ARTIFACT:-${WORKBENCH_RELEASE_OUTPUT:-$WORKBENCH_DIST_DIR}}" '
                : "";
            const body = presentCoverage
              ? ["coverage_status=0", `${execution} || coverage_status=$?`]
              : [releaseInput + execution];
            const after = presentCoverage
              ? [
                  "workbench_check_replay=$coverage_status",
                  "presentation_status=0",
                  `${collector} "$coverage_status" ${String(Date.now())} --retain ${quote(logID)} ${String(step)}${directory === distributionRoot(root) ? " --no-job-summary" : ""} || presentation_status=$?`,
                  '[ "$coverage_status" -eq 0 ] || exit "$coverage_status"',
                  '[ "$presentation_status" -eq 0 ] || exit "$presentation_status"',
                ]
              : [];
            return checkOutput(
              body,
              `${entry.name} (${entry.role})`,
              step,
              verbose,
              after,
              entry.role === "integration" ||
                (entry.role === "test" && process.platform === "win32" && process.env.CI === "true"),
            );
          });
          return steps.length > 1 ? parallelCheckOutput(steps, width) : required(steps[0], "Empty check batch");
        })
        .join("\n"),
    ].join("\n");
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
  const disposableBuilds: CheckBuildGeneration[] = [];
  const trackBuild =
    currentExecutionEnvironment().WORKBENCH_EPHEMERAL_CHECKOUT === "1"
      ? (generation: CheckBuildGeneration) => {
          // Stable host identities are retained for reuse across checkouts and CI partitions.
          if (generation.identity.checkout === root) disposableBuilds.push(generation);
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
            compilerSelection: options,
          }),
        observe,
      );
      // An implicit pnpm install would invalidate the dependency paths captured for scoped checks.
      if (reusePreparedModules) prepared.env.PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN = "false";
      if (
        environment === "native" &&
        scoped?.length &&
        group.some(({ command }) => command.includes("raku-check-exec"))
      )
        prepared.env.WORKBENCH_RAKU_RUNTIME = rakuCheckInstallation(directory, prepared.env).runtime;
      if (perl && environment === "native") {
        prepared.env.WORKBENCH_PERL_COVERAGE = perlCoverage ? "1" : "0";
        prepared.env.WORKBENCH_PERL_ABI = perlAbi(directory, prepared.env);
      }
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
          const heartbeat =
            process.send && !verbose
              ? setInterval(() => {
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
                }, 60_000).unref()
              : undefined;
          try {
            await cancellation.execute(execution, directory, prepared.env, false, owner);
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
              verifyBuildResults([prepared.builds.directory, prepared.builds.dependencies]);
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
        if (prepared.profileDependencies && !inSelectedShell(directory, environment))
          await withCacheLock(prepared.profileDependencies, use, 0);
        else await use();
      };
      if (prepared.builds && !cleanup && !credentialOnly) await withBuildLock(prepared.builds, run);
      else await run();
    };
    if (environment === "native" && !cleanup)
      await withToolCacheUseAsync(
        execute,
        selectedToolRequirements(root, relative(root, directory).replaceAll("\\", "/") || ".", options),
      );
    else await execute();
    complete = true;
  } catch (error) {
    sessionFailure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        () => {
          try {
            for (const retain of isolated?.retainCheckEvidence ?? []) {
              try {
                retain();
              } catch (error) {
                diagnostic(LogLevel.Warn, DiagnosticOperation.CheckLogs, DiagnosticOutcome.Unavailable, {}, error);
              }
            }
          } finally {
            try {
              isolated?.release();
            } finally {
              if (scriptDirectory) rmSync(scriptDirectory, { recursive: true, force: true });
            }
          }
        },
        async () => {
          try {
            if (logDirectory && !cleanup && (!verbose || group.some(({ role }) => role === "coverage"))) {
              const paths = buildPaths(root, directory, environment, options);
              const logs = logDirectory;
              if (existsSync(logs)) {
                const owner = process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? paths.identity.checkout;
                const archive =
                  retainedDirectory ?? checkLogDirectory(paths.storageRoot, owner, paths.identity.root, logID);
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
        },
        () => {
          if (credentialLogs) rmSync(credentialLogs, { recursive: true, force: true });
        },
        ...disposableBuilds.map((generation) => () => {
          cleanCheckBuild(generation);
        }),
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
