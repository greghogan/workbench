import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";
import { realpathSync } from "node:fs";
import { readConfig } from "../../projects/project-configuration.js";
import { executionPreference, localConfiguration, inSelectedShell } from "../environments/environments.js";
import { planChecks, type CheckSelection } from "./check-plan.js";
import { CheckNetwork } from "./check-network.mjs";
import { readChecks, type ConfiguredCheck } from "./check-configuration.js";

export function shouldPrepareSource(options: CheckSelection): boolean {
  return (
    options.network !== CheckNetwork.Online && !options.role?.some((role) => role === "setup" || role === "acquire")
  );
}

export function isBuiltinCredentialCheck({ role, command }: ConfiguredCheck): boolean {
  return (
    role === "secret" &&
    command.length === 4 &&
    command[0] === "node" &&
    command[1] === "bin/workbench.mjs" &&
    command[2] === "secrets" &&
    command[3] === "."
  );
}

export class PrepareSourceForChecks extends Error {}

export function checkWorkerLimits(root: string, options: CheckSelection) {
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

export function configuredCheckPlan(root: string, options: CheckSelection) {
  return withConfigurationSnapshot(() => configurationPlan(root, options));
}

function configurationPlan(root: string, options: CheckSelection) {
  root = realpathSync(root);
  if ((options.compiler !== undefined || options.compilerVersion !== undefined) && options.path === undefined)
    throw new Error("compiler overrides require --path");
  const { plan } = resolveCheckSelection(root, options);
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

/** Resolve the effective worker limits before selection for both inspection and execution. */
export function resolveCheckSelection(root: string, options: CheckSelection) {
  const configured = checkWorkerLimits(root, options);
  const environment = executionPreference(root, options.environment, options.profile);
  const plan = planChecks(root, configured, { ...options, ...(environment ? { environment } : {}) });
  return { plan, environment };
}
