import { requireCurrentDevelopmentBundle } from "../core/distribution/bundle-inputs.mts";
import { projectPaths } from "../core/projects/project-paths.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  minimumCliNode,
  supportsCliNode,
  supportsBootstrapNode,
  minimumBootstrapNode,
} from "../core/distribution/node-runtimes.mjs";
import { diagnosticOptions } from "../core/diagnostics/diagnostic-contract.mjs";
import { clipped, formatDiagnosticMessage } from "../core/diagnostics/diagnostic-text.mjs";
import { writeDiagnosticText } from "../core/diagnostics/diagnostics.mjs";
import { dispatchWorkbench } from "../core/distribution/launcher-acquisition.js";
import { installManagedWorkbench, managedWorkbench } from "../core/distribution/managed-workbench.js";
import { buildWorkbenchPin } from "../core/distribution/workbench-pin-acquisition.js";
import { processCancellation } from "../core/runtime/owned-child.mjs";
import { archiveInstallationEnvironment, launchdSocketsActivated } from "../core/distribution/distribution-identity.js";
import {
  executionSelection,
  executionDetails,
  launcherConfiguration,
  policyRevisions,
  executingToolPin,
  readToolPin,
  toolProjectRoot,
} from "../core/distribution/launcher-identity.js";
import { ownsStartupRuntime, withDirenvCacheDeadline } from "../core/distribution/launcher-runtime.js";
import { savedRegistration, Registration } from "../core/projects/project-registry.js";
import { projectRegistrationTarget } from "../core/projects/project-registration.js";
import { enableRuntimeCompileCache } from "../core/storage/node-compile-cache.js";
import {
  sameToolPin,
  specificationPin,
  toolPin,
  toolSpecification,
  type ToolPin,
} from "../core/toolchains/tool-pin.js";
import { commandAdmission, integrationRecovery } from "./commands.js";
import { approveProjectRegistration, registrationInstruction } from "./project-admission.js";

export function formatFailure(error: unknown): string {
  return formatDiagnosticMessage("workbench:", clipped(error instanceof Error ? error.message : String(error)).text);
}

export { minimumCliNode } from "../core/distribution/node-runtimes.mjs";

/** Drop only recognized global options, including their values. Arguments
 * after a separator belong to the invoked tool, even if they look like help. */
export function launcherArguments(args: readonly string[]) {
  const flags: string[] = [];
  let commandIndex = -1;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === undefined || argument === "--") break;
    if (["--plain", "--no-plain", "--no-pager"].includes(argument)) continue;
    const spec = diagnosticOptions.find((option) => argument === option.flag || argument.startsWith(option.flag + "="));
    if (spec) {
      if (argument === spec.flag) index++;
      continue;
    }
    if (commandIndex === -1) commandIndex = index;
    flags.push(argument);
  }
  const [command, child] = flags;
  const help =
    !args.includes("--") &&
    ["--help", "-h", "--help-all"].includes(flags.at(-1) ?? "") &&
    flags.slice(0, -1).every((arg) => !arg.startsWith("-"));
  return { command, child, flags, commandIndex, help };
}

/** Dispatch before the CLI parses options; a user-installed launcher always has a default pin. */
export async function launch(args: string[], defaultPin?: ToolPin, distribution?: string): Promise<void> {
  if (!supportsBootstrapNode(process.versions.node))
    throw new Error(`Node.js ${minimumBootstrapNode} or newer is required to bootstrap Workbench`);
  const own = distribution ? executingToolPin(distribution) : undefined;
  if (own) process.env.WORKBENCH_EXECUTING_SPEC = toolSpecification(own);
  const root = toolProjectRoot();
  const { command, child, flags, commandIndex, help } = launcherArguments(args);
  if (command === "install" && flags.includes("--pin")) {
    const options = args.slice(commandIndex + 1).filter((value) => value !== "--pin");
    const usage =
      "Use 'workbench install --pin [--revision COMMIT] --archive FILE' or 'workbench install --pin [--revision COMMIT] --build'.";
    if (options.includes("--help") || options.includes("-h")) {
      console.log(usage);
      return;
    }
    const revisionOption = options.indexOf("--revision");
    const revision = revisionOption >= 0 ? options.splice(revisionOption, 2)[1] : undefined;
    if (revisionOption >= 0 && !revision) throw new Error(usage);
    const build = options.length === 1 && options[0] === "--build";
    const archive = options.length === 2 && options[0] === "--archive" ? options[1] : undefined;
    if (!archive && !build) throw new Error(usage);
    const selection = (root ? readToolPin(root) : undefined) ?? defaultPin ?? own;
    if (!selection) throw new Error("Select a project with a Workbench pin before installing it");
    const selected = revision === undefined ? selection : toolPin({ ...selection, revision });
    const cancellation = processCancellation();
    try {
      const installed = await installManagedWorkbench(
        selected,
        (scratch) =>
          archive
            ? Promise.resolve({ archive, signature: archive + ".sig" })
            : buildWorkbenchPin(selected, scratch, cancellation.signal),
        cancellation.signal,
        build,
      );
      console.log(`Installed ${toolSpecification(selected)} at ${installed.directory}`);
    } finally {
      cancellation.close();
    }
    return;
  }
  const recovery = integrationRecovery(command ?? "", {
    abort: flags.includes("--abort"),
    status: flags.includes("--status"),
  });
  const admission = commandAdmission([command, child].filter(Boolean).join(" "), (flag) => flags.includes("--" + flag));
  const direnv = command === "paths" && flags.includes("--direnv");
  // Discovery must remain available to repair a missing pin. Keep operation arguments opaque.
  const inspection =
    !command ||
    help ||
    (command === "config" && (!child || child === "get" || (child === "--json" && args.at(-1) === "--json")));
  const projectCommand = !admission.launcher && !inspection;
  // An installed push guard uses the same executable that installed it even when checking another revision.
  const pinnedDispatch = command !== "push-publication-check" || !distribution;
  const selectPin = root && projectCommand && !recovery && pinnedDispatch;
  const configuration =
    root && (selectPin || (command === "executable" && args.includes("--selection") && !help))
      ? launcherConfiguration(root)
      : undefined;
  const projectPin = root && selectPin && configuration ? readToolPin(root, configuration) : undefined;
  const archive = process.env[archiveInstallationEnvironment];
  // Nested help should describe the same CLI that receives the operation.
  // Keep help useful for repairing a missing or malformed installation.
  let helpPin: ToolPin | undefined;
  if (root && help && child && !admission.launcher) {
    try {
      const selected = launcherConfiguration(root)?.pin;
      if (selected && ((own && sameToolPin(selected, own)) || managedWorkbench(selected))) helpPin = selected;
      else if (selected)
        writeDiagnosticText("Showing launcher help. The project pin is not installed: " + toolSpecification(selected));
    } catch {
      writeDiagnosticText("Showing launcher help. Could not inspect the project pin.");
    }
  }
  const pin = projectPin ?? helpPin ?? defaultPin;
  if (
    command === "executable" &&
    args.includes("--selection") &&
    !args.some((argument) => ["--help", "-h", "--help-all"].includes(argument))
  ) {
    if (args.slice(commandIndex + 1).some((argument) => !["--selection", "--json"].includes(argument)))
      throw new Error("Use workbench executable --selection [--json]");
    const details = executionDetails(pin, own);
    const installed = distribution && details.selection !== "pinned";
    const cached = !installed && pin ? managedWorkbench(pin) : undefined;
    const selection = {
      launcher: process.env.WORKBENCH_ARCHIVE_LAUNCHER ?? process.argv[1] ?? null,
      project: root ?? null,
      runningPin: own ?? null,
      projectPin: projectPin ?? null,
      selection: details.selection,
      collections: policyRevisions(configuration),
      selectedPin: (installed ? own : pin) ?? null,
      status: installed
        ? archive
          ? "archive"
          : "current installation"
        : cached
          ? "managed installation"
          : "acquisition required",
      entry: installed ? join(distribution, "bin/workbench.mjs") : (cached?.entry ?? null),
    };
    if (args.includes("--json")) console.log(JSON.stringify(selection, null, 2));
    else {
      console.log(`Launcher: ${selection.launcher ?? "unknown"}`);
      console.log("Running revision: " + (own?.revision ?? "local source"));
      console.log(`Project pin: ${projectPin ? toolSpecification(projectPin) : "none"}`);
      console.log(
        `Selected pin: ${selection.selectedPin ? toolSpecification(selection.selectedPin) : "development checkout"}`,
      );
      console.log(`Status: ${selection.status}`);
      for (const { id, revision } of selection.collections) console.log(`Collection ${id}: ${revision}`);
      if (selection.entry) console.log(`Executable: ${selection.entry}`);
    }
    return;
  }
  if (distribution && !supportsCliNode(process.versions.node)) {
    if (process.env[launchdSocketsActivated] === "1")
      throw new Error(
        `The installed Workbench LaunchDaemon requires administrator-owned Node.js ${minimumCliNode} or newer`,
      );
    if (ownsStartupRuntime()) {
      const { default: bootstrap } = (await import(pathToFileURL(join(distribution, "bundle/bootstrap.cjs")).href)) as {
        default: { restartWithStartupRuntime: (distribution: string, direnv?: boolean) => Promise<boolean> };
      };
      if (await bootstrap.restartWithStartupRuntime(distribution, direnv)) return;
    }
    throw new Error(`the selected environment requires Node.js ${minimumCliNode} or newer to run the Workbench CLI`);
  }
  if (pin) {
    const spec = toolSpecification(pin);
    const executing = specificationPin(process.env.WORKBENCH_EXECUTING_SPEC);
    if (!distribution || executionSelection(pin, executing) !== "current") {
      await withDirenvCacheDeadline(direnv, (cacheWaitMs) =>
        dispatchWorkbench(spec, args, undefined, process.env, undefined, {
          keepDefault: !!defaultPin && sameToolPin(defaultPin, pin),
          installedOnly: admission.inspection || direnv || !!helpPin,
          ...(cacheWaitMs === undefined ? {} : { cacheWaitMs }),
        }),
      );
      return;
    }
  }
  if (!distribution) throw new Error("No project or default Workbench revision is configured");
  // A long-lived service or a new receipt should not silently use yesterday's workflow.
  if (!inspection && !own && (command === "serve" || (command === "review" && flags.includes("--record"))))
    requireCurrentDevelopmentBundle(distribution);
  // The selected application owns registration state; an outer launcher must not write another release's schema.
  if (!recovery && root && existsSync(join(root, projectPaths.projects))) {
    const registration = projectRegistrationTarget(root);
    const independentService = command === "serve" && (args.includes("--demo") || args.includes("--service"));
    if (registration && command && admission.registration && !inspection && !independentService)
      await approveProjectRegistration(registration);
    else if (
      registration &&
      savedRegistration(registration) === Registration.Declined &&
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
