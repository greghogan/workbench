import { resolveCheckSelection } from "./configured-check-plan.js";
import { CheckNetwork } from "./check-network.mjs";
import { required } from "../../runtime/invariants.js";
import { relative } from "node:path";
import { readConfig } from "../../projects/project-configuration.js";
import { checkExecution, effectiveCheckWorkers } from "./check-resources.js";
import { withDevelopmentSelection } from "../environments/environments.js";
import { checkNumbers, type CheckSelection } from "./check-plan.js";
import { terminalTable } from "../../diagnostics/terminal-table.js";
import { type ConfiguredCheck } from "./check-configuration.js";
import { checkGateInputScope } from "./check-input-scope.js";
import { checkGroupExecution, scopedCheckGroups } from "./check-cache-plan.js";
import { checkBackendName, nativeCheckBackend } from "./check-isolation.js";
import { safeOutput } from "../../diagnostics/terminal-output.js";

export interface CheckInspectionOptions extends CheckSelection {
  json?: boolean;
  all?: boolean;
}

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

function inspectConfiguredChecks(root: string, options: CheckSelection) {
  const { plan, environment } = resolveCheckSelection(root, options);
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
      ...(check.preparedInputs ? { preparedInputs: check.preparedInputs } : {}),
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
