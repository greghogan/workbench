import { publicationStatus, type PublicationSelection } from "../core/git/publication-status.js";
import { InvalidInput } from "../core/runtime/input-errors.js";
import { pushUpdatesByteLimit, readPushPlan, writePushPlan } from "../core/git/push-plan.js";
import { Command, Option } from "commander";
import { resolve } from "node:path";
import { RegistryProvider } from "../core/artifacts/registry-management-contract.js";
import { positiveInteger } from "../core/execution/checks/cpu-budget.mjs";
import { runGate, type GateOptions } from "../core/execution/checks/check-gates.js";
import type { LocalCIOptions } from "../core/execution/ci/local-ci.js";
import type { CheckSelection } from "../core/execution/checks/check-plan.js";
import { runCheckSession } from "../core/execution/checks/checks.js";
import { acquireCheckInputs, type AcquisitionSelection } from "../core/execution/checks/check-acquisition.js";
import { maximumJobserverWorkers } from "../core/execution/checks/unix-jobserver-protocol.js";
import { admissionReporter } from "../core/execution/checks/check-protocol.js";
import { withUnixJobLease } from "../core/execution/checks/unix-jobserver-client.js";
import { workerEnvironment, type WorkerTool } from "../core/execution/checks/native-worker-tools.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { processCancellation, runOwnedChild } from "../core/runtime/owned-child.mjs";
import { processFailure } from "../core/runtime/process-outcome.mjs";
import { ciPackageMatrix, verifyCIPackages } from "../core/execution/ci/ci-packages.js";
import { ciDestination } from "../core/execution/ci/ci-destinations.js";
import { records, strings } from "../core/runtime/values.mjs";
import { CIProvider } from "../core/execution/ci/ci-hosting.js";
import {
  compatibilityRuntimePlan,
  executeCompatibilityRuntime,
  runCompatibilityChecks,
} from "../core/execution/ci/ci-runtime.js";
import { ciOperationPlan, ciTargets, groupedCIMatrix } from "../core/execution/ci/ci-targets.js";
import { setupCI, writeCIPipeline, type CISetupOptions } from "../core/execution/ci/ci-workflows.js";
import { ciMatrix } from "../core/execution/ci/ci.js";
import { compilerFamilies } from "../core/toolchains/compiler-catalog.mjs";
import { collect, registerCommand } from "./commands.js";
import {
  readHostedCIImage,
  readCIImageFailure,
  readCIImageSelection,
} from "../core/execution/ci/support/ci-image-contract.mjs";
import { withCIJobOwner } from "../core/execution/ci/ci-workspace.js";
import { readBoundedFile } from "../core/runtime/file-reads.js";
import { checkPushPublication } from "../core/git/push-publication.js";
import { pushUpdates } from "../core/git/push-updates.js";
export function registerCheckCommands(program: Command, root: string): void {
  const selectWorkspace = (command: Command) =>
    command
      .option("--verbose", "Stream full command output (also WORKBENCH_VERBOSE=1)")
      .option("--project <id>", "Select a project and descendant check roots")
      .option("--path <path>", "Select a registered language root (repeatable)", (value: string, previous?: string[]) =>
        collect(value, previous ?? []),
      )
      .option("--environment <environment>", "Override the selected execution environment")
      .option("--profile <profile>", "Use a named development profile")
      .addOption(
        new Option("--workspace <workspace>", "Override the profile's workspace").choices(["host", "devcontainer"]),
      )
      .argument("[root]", "Project tree (default: current project root)");
  const selectTools = (command: Command) =>
    command
      .addOption(new Option("--compiler <family>", "Select a supported C/C++ compiler").choices(compilerFamilies))
      .option("--compiler-version <version>", "Select an exact C/C++ compiler version")
      .option("--toolchain <name>", "Use a named compiler/runtime profile");
  selectTools(selectWorkspace(registerCommand(program, "prepare")))
    .description("Acquire the locked dependencies required by the selected checks")
    .option("--staged", "Acquire inputs for the Git index instead of the working tree")
    .action(async (requested: string | undefined, options: AcquisitionSelection) => {
      await acquireCheckInputs(requested ? resolve(requested) : root, options);
    });
  function gateCommand(name: "check" | "pre-commit" | "pre-push"): Command {
    const command = selectWorkspace(registerCommand(program, name))
      .description(
        name === "check"
          ? "Run the commit gate, then online checks when connectivity is available"
          : name === "pre-commit"
            ? "Run the complete commit-stage gate"
            : "Run required online checks fresh before pushing",
      )
      .option("--list", "List selected checks without executing them")
      .addOption(new Option("--json", "Print the check plan as JSON (implies --list)").implies({ list: true }));
    if (name === "pre-push")
      command
        .option("--remote <name>", "Use the configured push destination")
        .option("--status", "Inspect publication requirements without running checks")
        .option("--ref <ref>", "Inspect a local branch or refs/tags/NAME with --status")
        .option("--to <ref>", "Select a destination branch or tag for --status")
        .option("--online", "Query receiver refs for --status");
    if (name !== "pre-push")
      selectTools(command)
        .option("--no-cache", "Run checks fresh instead of reusing a matching successful gate")
        .addOption(new Option("--all", "Include excluded checks in the plan (implies --list)").implies({ list: true }));
    if (name === "check")
      command
        .option("--check <name>", "Run a named check and its prerequisites")
        .option("--max-workers <count>", "Temporarily limit workers for the named check", (value: string) =>
          positiveInteger(value, "--max-workers"),
        )
        .option("--measure", "Run fresh and sample command time and peak memory")
        .option("--stage <stage>", "Run only the commit, pre-push, or ci stage")
        .option("--extended", "Also run the configured extended checks")
        .option(
          "--role <role>",
          "Include a role (repeatable); includes setup and skips structural validation",
          collect,
          [],
        )
        .option("--exclude-role <role>", "Exclude a role (repeatable); required setup cannot be excluded", collect, [])
        .option("--report <path>", "Write a versioned JSON execution report")
        .option(
          "--connectivity-url <url>",
          "HTTP(S) connectivity probe for the combined gate (default: https://api.osv.dev/)",
        );
    return command.action(
      async (
        requested: string | undefined,
        options: GateOptions & PublicationSelection & { check?: string; status?: boolean },
      ) => {
        if (options.status) {
          const report = await publicationStatus(requested ? resolve(requested) : root, options);
          if (options.json) console.log(JSON.stringify(report, null, 2));
          else {
            console.log(`${report.localRef} (${report.tip}) → ${report.remote} ${report.remoteRef} (${report.mode})`);
            if (report.mode === "unchanged")
              console.log(
                `No outgoing changes relative to the ${report.source === "receiver" ? "receiver" : "local tracking"} ref at ${report.previous ?? report.tip}.`,
              );
            else if (!report.issues.length)
              console.log(report.mode === "unknown" ? "Inspection incomplete." : "No known publication blockers.");
            for (const issue of report.issues) console.log(`\n${issue.kind} — ${issue.message}`);
            for (const warning of report.warnings) console.log(`\nWarning: ${warning}`);
            for (const warning of report.unknown) console.log(`\n${warning}`);
          }
          return;
        }
        if (options.ref || options.to || options.online)
          throw new InvalidInput("--ref, --to and --online require --status.");
        const { check, ...selection } = options;
        await runGate(requested ? resolve(requested) : root, name, {
          ...selection,
          ...(check === undefined ? {} : { checkName: check }),
        });
      },
    );
  }
  const checks = gateCommand("check");
  gateCommand("pre-commit");
  gateCommand("pre-push");
  registerCommand(program, "push-publication-check", { hidden: true })
    .argument("<repository>")
    .argument("<endpoint>")
    .argument("<updates>")
    .option("--plan", "Check and complete a push preflight plan")
    .action(async (repository: string, endpoint: string, updates: string, options: { plan?: boolean }) => {
      const root = resolve(repository);
      if (options.plan) {
        const plan = readPushPlan(updates, root, endpoint);
        await checkPushPublication(root, plan.projectUpdates, endpoint, true);
        writePushPlan(updates, { ...plan, publicationChecked: true });
      } else {
        await checkPushPublication(
          root,
          pushUpdates(readBoundedFile(updates, pushUpdatesByteLimit, "push updates").toString()),
          endpoint,
          process.env.WORKBENCH_PUSH_MARKERS_CHECKED === "1",
        );
      }
    });
  registerCommand(program, "admitted-check", { hidden: true })
    .argument("<endpoint>")
    .argument("<project>")
    .argument("<command...>")
    .addOption(new Option("--workers <tool>").choices(["make", "gmake", "ninja", "cargo", "cmake-ninja"]))
    .addOption(new Option("--worker-limit <count>").hideHelp())
    .addOption(new Option("--worker-claim <id>").hideHelp())
    .addOption(new Option("--admission-tag <tag>").hideHelp())
    .addOption(new Option("--redirected").hideHelp())
    .action(
      async (
        endpoint: string,
        project: string,
        [command, ...args]: string[],
        options: {
          workers?: WorkerTool;
          workerLimit?: string;
          workerClaim?: string;
          admissionTag?: string;
          redirected?: boolean;
        },
      ) => {
        if (!command) throw new Error("An admitted check requires a command");
        // A direct launcher has no parent progress channel. Leave the jobserver client's
        // own wait diagnostics enabled so a queued request stays observable.
        const observe = options.admissionTag === undefined ? undefined : admissionReporter(options.admissionTag);
        const workers = options.workerLimit === undefined ? undefined : Number(options.workerLimit);
        if (
          Boolean(options.workers) !== (workers !== undefined) ||
          (workers !== undefined &&
            (!/^[1-9]\d*$/.test(options.workerLimit ?? "") || workers > maximumJobserverWorkers))
        )
          throw new Error("An admitted check requires a supported worker tool and limit together");
        const cancellation = processCancellation();
        try {
          const outcome =
            process.platform === "win32"
              ? await (
                  await import("../core/execution/checks/windows-jobserver-client.js")
                ).runWindowsAdmittedCheck(
                  distributionRoot(root),
                  endpoint,
                  project,
                  command,
                  args,
                  cancellation.signal,
                  options.workers,
                  workers,
                  observe,
                  options.redirected,
                )
              : await withUnixJobLease(
                  endpoint,
                  project,
                  cancellation.signal,
                  (owner, signal, pipe) =>
                    runOwnedChild(command, args, {
                      cwd: process.cwd(),
                      env: workerEnvironment(options.workers, pipe, process.env),
                      signal,
                      owner,
                      mergeToStderr: options.redirected === true,
                      stopDescendantsOnExit: true,
                    }),
                  workers,
                  options.workerClaim,
                  observe,
                );
          if (outcome.error) throw outcome.error;
          if (outcome.status !== null && outcome.signal === null) process.exitCode = outcome.status;
          else throw processFailure(command, outcome) ?? new Error("The admitted check returned no exit status");
        } finally {
          observe?.();
          cancellation.close();
        }
      },
    );
  registerCommand(program, "checks-session", { hidden: true })
    .argument("<directory>")
    .argument("<environment>")
    .argument("<selection>")
    .argument("<control>")
    .argument("[log-directory]")
    .action(
      async (
        directory: string,
        environment: string,
        selection: string,
        control: string,
        logDirectory: string | undefined,
      ) => {
        try {
          await runCheckSession(
            root,
            JSON.parse(selection) as CheckSelection,
            directory,
            environment,
            control,
            logDirectory,
          );
        } finally {
          if (process.connected) process.disconnect();
        }
      },
    );
  const ci = registerCommand(program, "ci")
    .description("Rehearse CI checks on this host and configured workers")
    .option("--path <path>", "Select one configured CI root")
    .option("--target <ids...>", "Select target IDs from the rehearsal plan")
    .option("--json", "Print the structured rehearsal plan without execution")
    .option("--no-release", "Run CI checks without preparing and verifying release artifacts")
    .option("--build-images", "Build fresh configured toolchain images for the rehearsal")
    .option("--registry-images", "Acquire configured toolchain images from the registry even when qualified locally")
    .option("--remote <name>", "Use the registry settings for a configured CI destination")
    .option("--plan", "Print the rehearsal plan without building or running containers")
    .action(async (options: LocalCIOptions & { plan?: boolean; json?: boolean }) => {
      const { listLocalCI, runLocalCI } = await import("../core/execution/ci/local-ci.js");
      if (options.plan || options.json) listLocalCI(root, options, options.json);
      else await runLocalCI(root, options);
    });
  ci.command("workers")
    .description("Inspect worker storage, prune idle blocks or recover a known request")
    .argument("<host>", "Authorized SSH alias or local")
    .option("--prune", "Remove idle worker transfer objects")
    .option("--cancel <id>", "Request cancellation of a worker job owned by this checkout")
    .option("--resume <id>", "Collect a previously submitted job without starting it again")
    .action(async (host: string, options: { resume?: string; cancel?: string; prune?: boolean }) => {
      if ([options.resume, options.prune, options.cancel].filter(Boolean).length > 1)
        throw new Error("Choose --prune, --cancel or --resume");
      const { workerMaintenance } = await import("../core/execution/ci/worker-coordinator.js");
      await workerMaintenance(root, host, options);
    });
  ci.command("worker", { hidden: true })
    .option("--execute <request>")
    .action(async (options: { execute?: string }) => {
      if (options.execute !== undefined) {
        const { runWorkerJob } = await import("../core/execution/ci/worker-job.js");
        await runWorkerJob(root, options.execute);
      } else {
        const { serveWorker } = await import("../core/execution/ci/worker-server.js");
        await serveWorker(root);
      }
    });
  ci.command("setup")
    .description("Configure a GitHub or GitLab CI destination and create its project-owned workflow")
    .option("--remote <name>", "Git remote used for publication", "origin")
    .addOption(
      new Option("--provider <provider>", "Required for self-hosted servers").choices(Object.values(CIProvider)),
    )
    .option("--registry <namespace>", "Override the paired registry HOST/NAMESPACE")
    .option(
      "--repository <url>",
      "Canonical HTTPS project identity when the Git transport uses an alias or different port",
    )
    .addOption(
      new Option("--registry-management <provider>", "Bind registry inventory separately from CI hosting").choices([
        ...Object.values(RegistryProvider),
        "none",
      ]),
    )
    .option("--registry-api-host <host>", "Registry management API hostname and optional port")
    .option("--registry-project <path>", "Registry management project independent of the Git destination")
    .option("--plan", "Preview the destination and planned file changes")
    .action((options: CISetupOptions) => {
      setupCI(root, options);
    });
  ci.command("pipeline")
    .description("Generate the complete configured target pipeline for a CI destination")
    .requiredOption("--destination <remote>")
    .requiredOption("--output <path>", "Write the rendered pipeline to a file or use - for stdout")
    .option("--group <id>", "Generate the operation matrix for one preparation group")
    .option("--resolve-images", "Resolve immutable image inputs for the hosted pipeline")
    .action((options: { destination: string; output: string; group?: string; resolveImages?: boolean }) =>
      writeCIPipeline(root, options.destination, options.output, options.group, options.resolveImages),
    );
  ci.command("prepare")
    .description("Prepare verified inputs once for a native-platform CI group")
    .argument("<group>")
    .requiredOption("--destination <remote>")
    .requiredOption("--output <path>")
    .option("--images <json>", "Use the immutable images selected by the pipeline")
    .action(async (group: string, options: { destination: string; output: string; images?: string }) => {
      const value = options.images ?? process.env.WORKBENCH_CI_PREPARED_IMAGES;
      const images =
        value && value !== "null"
          ? records(JSON.parse(value), "Invalid CI pipeline images").map(readHostedCIImage)
          : undefined;
      const { prepareHostedCI } = await import("../core/execution/ci/ci-hosted-jobs.js");
      return prepareHostedCI(root, group, options.destination, options.output, images);
    });
  ci.command("run")
    .description("Run one complete configured CI operation using verified preparation")
    .argument("<group>")
    .argument("<job>")
    .requiredOption("--destination <remote>")
    .requiredOption("--prepared <path>")
    .option("--reports <path>", "Retain operation results and diagnostics", ".workbench-ci/reports")
    .action(async (group: string, job: string, options: { destination: string; prepared: string; reports: string }) => {
      const { runHostedCIJob } = await import("../core/execution/ci/ci-hosted-jobs.js");
      return runHostedCIJob(root, group, job, options.destination, options.prepared, options.reports);
    });
  ci.command("validate")
    .description("Validate generated CI documents locally or explicitly through GitLab's schema API")
    .requiredOption("--destination <remote>")
    .option("--live", "Use the authenticated GitLab server without creating a pipeline")
    .action(async (options: { destination: string; live?: boolean }) => {
      const { validateHostedCI } = await import("../core/execution/ci/ci-validation.js");
      console.log(JSON.stringify(await validateHostedCI(root, options.destination, options.live), null, 2));
    });
  ci.command("package-release", { hidden: true })
    .argument("<target>")
    .requiredOption("--tag <tag>")
    .requiredOption("--output <path>")
    .option("--verified-packages <directory>", "Reuse verified packages from the completed checks")
    .option("--destination <remote>", "Select the configured registry for prepared images")
    .action(
      async (
        target: string,
        options: { tag: string; output: string; verifiedPackages?: string; destination?: string },
      ) => {
        const destination = options.destination ? ciDestination(root, options.destination) : undefined;
        const { packageCIRelease } = await import("../core/execution/ci/ci-release.js");
        console.log(
          await packageCIRelease(root, options.tag, target, options.output, options.verifiedPackages, destination),
        );
      },
    );
  ci.command("verify-packages", { hidden: true })
    .argument("[ids...]")
    .option("--tag <tag>", "Select the version under verification")
    .option("--selection <json>", "Read package IDs from the checked CI matrix")
    .option("--prepared-images <path>", "Use the managed images selected by this CI run")
    .option("--images <json>", "Use the managed image handoff as JSON")
    .option("--destination <remote>", "Select the configured registry for prepared images")
    .option("--rehearsal", "Mark this evidence for local rehearsal")
    .requiredOption("--output <path>")
    .action(
      (
        ids: string[],
        options: {
          output: string;
          selection?: string;
          tag?: string;
          preparedImages?: string;
          images?: string;
          destination?: string;
          rehearsal?: boolean;
        },
      ) => {
        if (options.selection !== undefined) {
          if (ids.length) throw new Error("Select package IDs or --selection");
          ids = strings(JSON.parse(options.selection), "CI package selection must contain package IDs");
          if (!ids.length) throw new Error("CI package selection is empty");
        }
        if (options.images !== undefined && options.preparedImages !== undefined)
          throw new Error("Select --images or --prepared-images");
        const rawImages =
          options.images ??
          (options.preparedImages === undefined
            ? undefined
            : readBoundedFile(resolve(options.preparedImages), 64 * 1024, "Prepared package images").toString());
        const images =
          rawImages === undefined || rawImages === "null"
            ? undefined
            : records(JSON.parse(rawImages), "Invalid prepared package images").map(
                (image) => readCIImageFailure(image) ?? readCIImageSelection(image),
              );
        const destination = options.destination ? ciDestination(root, options.destination) : undefined;
        return withCIJobOwner(root, () =>
          verifyCIPackages(root, ids, options.output, options.tag, {
            images,
            destination,
            rehearsal: options.rehearsal,
          }),
        );
      },
    );
  ci.command("publish-release", { hidden: true })
    .requiredOption("--tag <tag>")
    .requiredOption("--input <path>")
    .option("--signatures <directory>", "Read detached signatures for the verified release archives")
    .action(async (options: { tag: string; input: string; signatures?: string }) => {
      const { publishCIRelease } = await import("../core/execution/ci/ci-release.js");
      console.log(
        JSON.stringify(await publishCIRelease(root, options.tag, options.input, options.signatures), null, 2),
      );
    });
  ci.command("target")
    .description("Execute one configured CI target on its native platform")
    .argument("<id>")
    .requiredOption("--destination <remote>")
    .option("--reports <path>", "Retain target results and diagnostics", ".workbench-ci/reports")
    .action(async (id: string, options: { destination: string; reports: string }) => {
      const { runHostedCITarget } = await import("../core/execution/ci/ci-hosted-target.js");
      return runHostedCITarget(root, id, options.destination, options.reports);
    });
  registerCommand(program, "compatibility-exec", { hidden: true })
    .argument("<path>")
    .argument("<runtime>")
    .argument("<version>")
    .argument("[command...]")
    .option("--plan")
    .option("--checks", "Run declared compatibility commands")
    .action(
      async (
        path: string,
        runtime: string,
        version: string,
        command: string[],
        options: { plan?: boolean; checks?: boolean },
      ) => {
        if (options.checks && (options.plan || command.length))
          throw new Error("--checks selects configured commands; do not supply --plan or command arguments");
        if (options.plan) {
          if (command.length) throw new Error("compatibility --plan does not execute a command");
          console.log(JSON.stringify(compatibilityRuntimePlan(root, path, runtime, version)));
        } else if (options.checks) await runCompatibilityChecks(root, path, runtime, version);
        else await executeCompatibilityRuntime(root, path, runtime, version, command);
      },
    );
  checks
    .command("matrix")
    .description("Print configured CI matrices as JSON")
    .addOption(new Option("--grouped", "Group roots sharing CI setup").conflicts(["targets", "native-operations"]))
    .option("--targets", "Print exact per-root tool and environment selections")
    .addOption(
      new Option("--native-operations <platform>", "Plan native CI operations for an OS and architecture")
        .conflicts("targets")
        .hideHelp(),
    )
    .action((options: { grouped?: boolean; targets?: boolean; nativeOperations?: string }) => {
      if (options.nativeOperations) {
        const targets = ciTargets(root).filter(
          (target) =>
            target.kind !== "environment" && `${target.os}-${target.architecture}` === options.nativeOperations,
        );
        console.log(JSON.stringify(ciOperationPlan(root, targets)));
      } else if (options.targets) console.log(JSON.stringify(ciTargets(root)));
      else {
        const matrix = ciMatrix(root);
        if (!options.grouped) console.log(JSON.stringify(matrix));
        else {
          const grouped = groupedCIMatrix(matrix);
          console.log(JSON.stringify({ ...grouped, packages: ciPackageMatrix(root, grouped.native.include) }));
        }
      }
    });
}
