import { projectPaths } from "../core/projects/project-paths.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { minimumCliNode } from "../core/distribution/node-runtimes.mjs";
import { diagnosticOptions } from "../core/diagnostics/diagnostic-contract.mjs";
import { clipped, formatDiagnosticMessage } from "../core/diagnostics/diagnostic-text.mjs";
import { writeDiagnosticText } from "../core/diagnostics/diagnostics.mjs";
import { findCachedWorkbench, npmWorkbench } from "../core/distribution/launcher-acquisition.js";
import { archiveInstallationEnvironment, launchdSocketsActivated } from "../core/distribution/distribution-identity.js";
import { executingToolPin, readToolPin, toolProjectRoot } from "../core/distribution/launcher-identity.js";
import { ownsStartupRuntime } from "../core/distribution/launcher-runtime.js";
import { projectRegistration, Registration } from "../core/projects/project-registry.js";
import { projectRegistrationTarget } from "../core/projects/project-registration.js";
import { enableRuntimeCompileCache } from "../core/storage/node-compile-cache.js";
import { sameToolPin, specificationPin, toolSpecification, type ToolPin } from "../core/toolchains/tool-pin.js";
import { commandAdmission, integrationRecovery } from "./commands.js";
import { approveProjectRegistration, registrationInstruction } from "./project-admission.js";

export function formatFailure(error: unknown): string {
  return formatDiagnosticMessage("workbench:", clipped(error instanceof Error ? error.message : String(error)).text);
}

export { minimumCliNode } from "../core/distribution/node-runtimes.mjs";

/** Shared diagnostic options must not change which executable an install command selects. */
export function launcherCommand(args: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === "--plain" || argument === "--no-plain" || argument === "--no-pager") continue;
    const specification = diagnosticOptions.find(
      (option) => argument === option.flag || argument?.startsWith(`${option.flag}=`),
    );
    if (specification) {
      if (argument === specification.flag) index++;
      continue;
    }
    return argument;
  }
  return undefined;
}

/** Dispatch before the CLI parses options; a user-installed launcher always has a default pin. */
export async function launch(args: string[], defaultPin?: ToolPin, distribution?: string): Promise<void> {
  const version = process.versions.node.split(".").map(Number);
  const atLeast = (major: number, minor: number, patch: number) =>
    (version[0] ?? 0) > major ||
    (version[0] === major && ((version[1] ?? 0) > minor || (version[1] === minor && (version[2] ?? 0) >= patch)));
  if (!atLeast(18, 20, 8)) throw new Error("Node.js 18.20.8 or newer is required to bootstrap Workbench");
  const own = distribution ? executingToolPin(distribution) : undefined;
  if (own) process.env.WORKBENCH_EXECUTING_SPEC = toolSpecification(own);
  const root = toolProjectRoot();
  const command = launcherCommand(args);
  const child = command ? launcherCommand(args.slice(args.indexOf(command) + 1)) : undefined;
  const recovery = integrationRecovery(command ?? "", {
    abort: args.includes("--abort"),
    status: args.includes("--status"),
  });
  const admission = commandAdmission([command, child].filter(Boolean).join(" "));
  const projectCommand = !["install", "uninstall", "project", "update", "logs"].includes(command ?? "");
  // An installed push guard uses the same executable that installed it even when checking another revision.
  const pinnedDispatch = command !== "push-publication-check" || !distribution;
  const projectPin = root && projectCommand && !recovery && pinnedDispatch ? readToolPin(root) : undefined;
  const archive = process.env[archiveInstallationEnvironment];
  const pin = (archive ? undefined : projectPin) ?? defaultPin;
  if (
    command === "executable" &&
    args.includes("--selection") &&
    !args.some((argument) => ["--help", "-h", "--help-all"].includes(argument))
  ) {
    if (args.slice(args.indexOf(command) + 1).some((argument) => !["--selection", "--json"].includes(argument)))
      throw new Error("Use workbench executable --selection [--json]");
    const installed = distribution && (!pin || (own && sameToolPin(own, pin)));
    const cached = !installed && pin ? await findCachedWorkbench(toolSpecification(pin)) : undefined;
    const selection = {
      launcher: process.env.WORKBENCH_ARCHIVE_LAUNCHER ?? process.argv[1] ?? null,
      project: root ?? null,
      projectPin: projectPin ?? null,
      selectedPin: (installed ? own : pin) ?? null,
      status: installed
        ? archive
          ? "archive"
          : "current installation"
        : cached
          ? "npm cache"
          : "acquisition required",
      entry: installed ? join(distribution, "bin/workbench.mjs") : (cached ?? null),
    };
    if (args.includes("--json")) console.log(JSON.stringify(selection, null, 2));
    else {
      console.log(`Launcher: ${selection.launcher ?? "unknown"}`);
      console.log(`Project pin: ${projectPin ? toolSpecification(projectPin) : "none"}`);
      console.log(
        `Selected pin: ${selection.selectedPin ? toolSpecification(selection.selectedPin) : "development checkout"}`,
      );
      console.log(`Status: ${selection.status}`);
      if (selection.entry) console.log(`Executable: ${selection.entry}`);
    }
    return;
  }
  const [major = 0, minor = 0, patch = 0] = minimumCliNode.split(".").map(Number);
  if (distribution && !atLeast(major, minor, patch)) {
    if (process.env[launchdSocketsActivated] === "1")
      throw new Error(
        `The installed Workbench LaunchDaemon requires administrator-owned Node.js ${minimumCliNode} or newer`,
      );
    if (ownsStartupRuntime()) {
      const { default: bootstrap } = (await import(pathToFileURL(join(distribution, "bundle/bootstrap.cjs")).href)) as {
        default: { restartWithStartupRuntime: (distribution: string) => Promise<boolean> };
      };
      if (await bootstrap.restartWithStartupRuntime(distribution)) return;
    }
    throw new Error(`the selected environment requires Node.js ${minimumCliNode} or newer to run the Workbench CLI`);
  }
  if (pin) {
    const spec = toolSpecification(pin);
    const executing = specificationPin(process.env.WORKBENCH_EXECUTING_SPEC);
    if (!distribution || !executing || !sameToolPin(executing, pin)) {
      await npmWorkbench(spec, args);
      return;
    }
  }
  if (!distribution) throw new Error("No project or default Workbench revision is configured");
  // The selected application owns registration state; an outer launcher must not write another release's schema.
  if (!recovery && root && existsSync(join(root, projectPaths.projects))) {
    const registration = projectRegistrationTarget(root);
    const inspection = args.some((argument) => ["--help", "-h", "--help-all"].includes(argument));
    const independentService = command === "serve" && (args.includes("--demo") || args.includes("--service"));
    if (registration && command && admission.registration && !inspection && !independentService)
      await approveProjectRegistration(registration);
    else if (
      registration &&
      projectRegistration(registration) === Registration.Declined &&
      command !== "complete" &&
      !admission.internal
    ) {
      writeDiagnosticText(registrationInstruction(registration));
      process.env.WORKBENCH_REGISTRATION_NOTICE = registration;
    }
  }
  delete process.env.WORKBENCH_LAUNCH_CHAIN;
  process.env.WORKBENCH_DISTRIBUTION_ROOT = distribution;
  enableRuntimeCompileCache();
  await import(pathToFileURL(join(distribution, "bundle/main.cjs")).href);
}
