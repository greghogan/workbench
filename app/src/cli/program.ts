import { reviewWorkflows, type CommentSelection } from "../core/review/review-workflow.js";
import { InvalidInput } from "../core/runtime/input-errors.js";
import { DocumentReviewStore } from "../core/review/document-reviews.js";
import { projectPaths } from "../core/projects/project-paths.js";
import { Command, CommanderError, Help, Option } from "commander";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { hasCollectionProject } from "../core/collections/collections.js";
import { checkPolicyCompatibility } from "../core/collections/policy-compatibility.js";
import { readUserConfig, userConfigValues } from "../core/configuration/user-config.js";
import { diagnosticOptions } from "../core/diagnostics/diagnostic-contract.mjs";
import { resolveDiagnosticOptions } from "../core/diagnostics/diagnostic-options.js";
import { startDiagnosticSession } from "../core/diagnostics/diagnostic-session.js";
import {
  configureDiagnostics,
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  formatDiagnosticSections,
  LogLevel,
  setDiagnosticTextWidth,
  LogScope,
  settleCleanup,
  UserFacingError,
} from "../core/diagnostics/diagnostics.mjs";
import { configurePresentation } from "../core/diagnostics/presentation.js";
import { terminalColumns } from "../core/diagnostics/terminal-text.js";
import { executableIdentity } from "../core/distribution/executable-identity.js";
import { prepareUpdate } from "../core/distribution/update-prepare.js";
import { checkAdvisories } from "../core/execution/checks/advisories.js";
import { ChecksCancelled } from "../core/execution/checks/check-cancellation.js";
import { observeCommand } from "../core/execution/checks/test-timing.js";
import { finalizationCommand, resumeFinalization, wakeFinalization } from "../core/git/finalization-requests.js";
import type { CacheInspectionRequest } from "../core/execution/ci/ci-cache-inspection.js";
import { planCICache } from "../core/execution/ci/ci-cache-plan.js";
import { readConfig, readLanguageRoots } from "../core/projects/project-configuration.js";
import { distributionRoot, projectRoot } from "../core/projects/project-context.js";
import { registrationRoot } from "../core/projects/project-registration.js";
import { inspectProjectRegistration, projectRegistration, Registration } from "../core/projects/project-registry.js";
import { checkDocExamples } from "../core/records/doc-examples.js";
import { formatFiles } from "../core/records/formatting.js";
import { syncMaps } from "../core/records/maps.js";
import { syncRecordSequences } from "../core/records/record-sequences.js";
import { syncReleaseIndexes } from "../core/records/releases.js";
import { synchronize } from "../core/records/sync.js";
import { validate } from "../core/records/validation.js";
import { checkStagedPolicies } from "../core/review/commit-policies.js";
import { checkSecrets } from "../core/runtime/secrets.js";
import { withMicrosoftSDKOperation } from "../core/toolchains/msvc.js";
import { registerAgentReviewCommands } from "./agent-review.js";
import { registerCacheCommands } from "./cache.js";
import { registerCheckCommands } from "./checks.js";
import { registerCollectionCommands } from "./collections.js";
import {
  commandAdmission,
  commandPath,
  integrationRecovery,
  registerCommand,
  validateCommandAdmissions,
} from "./commands.js";
import { registerCommitCommands } from "./commits.js";
import { completionCandidates, completionScript, installCompletion } from "./completion.js";
import { registerConfigurationCommands } from "./configuration.js";
import { registerDevelopmentCommands } from "./development.js";
import { registerArtifactCommands } from "./artifacts.js";
import { registerEnvironmentInternals } from "./environment-internals.js";
import { registerExperimentCommands } from "./experiments.js";
import { registerFeedbackCommands } from "./feedback-commands.js";
import { configureCommandHelp } from "./help.js";
import { registerInstallationCommands } from "./installation.js";
import { registerLogCommands } from "./logs.js";
import { pageHelp } from "./pager.js";
import { requireProjectRegistration } from "./project-admission.js";
import { setupProject } from "./project-setup.js";
import { registerProjectCommands } from "./projects.js";
import { registerIntegrationCommands } from "./branch-integration.js";
import { registerRecordCommands } from "./records.js";
import { registerReleaseCommands } from "./releases.js";
import { explainReview, reviewInteractively } from "./review.js";
import { registerServerCommands } from "./server.js";
import { registerSetupCommands } from "./setup.js";
import { refreshSkillLinks } from "../core/skills/skills.js";
import { registerSkillCommands } from "./skills.js";
import { registerTaskCommands } from "./tasks.js";
import { registerToolInternals } from "./tool-internals.js";
import { registerToolCommands } from "./tools.js";

export function createCLI(root: string = projectRoot()) {
  let diagnosticSession: Awaited<ReturnType<typeof startDiagnosticSession>> | undefined;
  let activeCommand = "workbench";
  let preferences: ReturnType<typeof readUserConfig> | undefined;
  const userPreferences = () => {
    preferences ??= readUserConfig();
    return preferences;
  };
  const recordCommand = (outcome: DiagnosticOutcome, error?: unknown) => {
    if (diagnosticSession) diagnosticSession.recordCommand(activeCommand, outcome, error);
    else if (outcome !== DiagnosticOutcome.Failed)
      diagnostic(LogLevel.Debug, DiagnosticOperation.Command, outcome, { command: activeCommand });
  };
  const reportFailure = (error: unknown) => {
    diagnostic(
      LogLevel.Error,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Failed,
      { command: activeCommand, ...(diagnosticSession ? { diagnostics: diagnosticSession.directory } : {}) },
      error,
    );
    process.exitCode = error instanceof ChecksCancelled ? 130 : 1;
  };
  let failedParseCommand: Command | undefined;
  setDiagnosticTextWidth(terminalColumns);
  const program = new Command();
  const helpOutput: string[] = [];
  program.configureOutput({
    writeOut: (text) => {
      helpOutput.push(text);
    },
    // The final diagnostic presenter reports parse errors once, including structured causes.
    outputError: () => undefined,
  });
  registerCommand(program, "ci-cache-plan", { hidden: true })
    .argument("<request>")
    .action((request: string) => {
      const { target, cache, compressionLevel } = JSON.parse(request) as {
        target: CacheInspectionRequest["target"];
        cache: string;
        compressionLevel?: string;
      };
      console.log(JSON.stringify(planCICache(root, target, cache, compressionLevel)));
    });
  program.name("workbench").description("Shared agentic software-development context and workflows");
  registerCommand(program, finalizationCommand, { hidden: true }).action(async () => {
    if (process.connected && process.send)
      await new Promise<void>((ready, reject) => {
        process.send?.(finalizationCommand, (error) => {
          if (error) reject(error);
          else ready();
        });
      });
    resumeFinalization(root);
  });
  program.helpCommand(false).enablePositionalOptions();
  function isGateCommand(command: Command): boolean {
    return command.parent === program && ["check", "pre-commit", "pre-push"].includes(command.name());
  }
  program.option("--help-all", "Print help for every public command").action((options: { helpAll?: boolean }) => {
    if (options.helpAll) printAllHelp();
    else program.outputHelp();
  });
  program.option("--no-pager", "Print help directly without interactive paging");
  // Accept shared options before or after an action, but never silently discard a browse-only option.
  program.hook("preAction", async (_program, action) => {
    activeCommand = commandPath(action) || program.name();
    // Snapshot checks validate their explicit tree, not the launcher's working checkout.
    const suppliedRoot =
      commandAdmission(commandPath(action)).explicitRoot || integrationRecovery(commandPath(action), action.opts());
    for (let ancestor = action.parent; ancestor; ancestor = ancestor.parent) {
      for (const option of ancestor.options) {
        const key = option.attributeName();
        if (key === "pager") continue;
        if (ancestor.getOptionValueSource(key) !== "cli") continue;
        if (!action.options.some((candidate) => candidate.attributeName() === key))
          throw new Error(`${String(option.long)} does not apply to '${action.name()}'`);
        const inherited: unknown = ancestor.getOptionValue(key);
        if (action.getOptionValueSource(key) === "cli" && action.getOptionValue(key) !== inherited)
          throw new Error(`conflicting values for ${String(option.long)}; supply it once`);
        action.setOptionValueWithSource(key, inherited, "cli");
      }
    }
    // Resolve after shared-option inheritance, before any command emits user-facing output.
    const cli = {
      ...(typeof action.getOptionValue("logLevel") === "string"
        ? { logLevel: action.getOptionValue("logLevel") as string }
        : {}),
      ...(typeof action.getOptionValue("logFileLevel") === "string"
        ? { logFileLevel: action.getOptionValue("logFileLevel") as string }
        : {}),
      ...(typeof action.getOptionValue("logFormat") === "string"
        ? { logFormat: action.getOptionValue("logFormat") as string }
        : {}),
    };
    let preferences: ReturnType<typeof readUserConfig>;
    try {
      preferences = userPreferences();
    } catch (error) {
      configureDiagnostics(resolveDiagnosticOptions(cli, process.env));
      throw error;
    }
    configurePresentation(
      action.getOptionValue("plain") as boolean | undefined,
      preferences["terminal.plain"] === true,
    );
    const serverLogs = ["serve", "web-account", "web-windows-account", "web-windows-system"].includes(action.name());
    const { level, fileLevel, format, persist } = resolveDiagnosticOptions(
      cli,
      process.env,
      preferences,
      serverLogs ? "server" : "cli",
    );
    configureDiagnostics({ level, format });
    process.env.WORKBENCH_LOG_LEVEL = level;
    process.env.WORKBENCH_LOG_FILE_LEVEL = fileLevel;
    process.env.WORKBENCH_LOG_FORMAT = format;
    if (
      persist &&
      !diagnosticSession &&
      (serverLogs || activeCommand === finalizationCommand || !commandAdmission(commandPath(action)).internal) &&
      !["completion", "help"].includes(commandPath(action).split(" ")[0] ?? "")
    )
      diagnosticSession = await startDiagnosticSession(
        fileLevel,
        serverLogs ? LogScope.Server : LogScope.Cli,
        userConfigValues(preferences),
        // The SCM coordinator sends one-use credentials over its private stdout pipe.
        action.name() === "web-windows-system" ? { transcript: ["stderr"] } : undefined,
      ).catch((error: unknown) => {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.PersistentDiagnostics,
          DiagnosticOutcome.Unavailable,
          {},
          error,
          "persistent diagnostics unavailable; command continues with stderr diagnostics",
        );
        return undefined;
      });
    recordCommand(DiagnosticOutcome.Started);
    if (
      !suppliedRoot &&
      existsSync(join(root, projectPaths.config)) &&
      !["workbench", "help", "update", "update-prepare"].includes(action.name())
    )
      readConfig(root);
  });
  program.hook("postAction", (_program, action) => {
    const path = commandPath(action);
    if (["rebase", "merge", "task show", "queue", "queue implemented", "queue release", "queue block"].includes(path))
      void wakeFinalization(root);
  });
  registerProjectCommands(program);
  registerCommand(program, "registration-check", { hidden: true }).action(() => {
    if (projectRegistration(registrationRoot(root)) !== Registration.Registered)
      throw new Error("The selected Workbench release cannot find this checkout's registration");
  });
  registerSkillCommands(program, root);
  registerCommand(program, "executable")
    .description("Inspect the running Workbench repository, revision, installation directory, and Node runtime")
    .option("--selection", "Inspect launcher and project selection without acquiring an executable")
    .option("--json", "Print executable information as JSON")
    .action((options: { json?: boolean }) => {
      const identity = executableIdentity(distributionRoot(root));
      if (options.json) console.log(JSON.stringify(identity, null, 2));
      else {
        console.log(`Repository: ${identity.repository ?? "unrecorded development source"}`);
        console.log(`Revision: ${identity.revision ?? "unrecorded development revision"}`);
        console.log(`Directory: ${identity.directory}`);
        console.log(`Node: ${identity.node.version} (${identity.node.executable})`);
      }
    });
  const completion = registerCommand(program, "completion")
    .description("Print shell completion for bash, zsh, fish, or powershell")
    .argument("[shell]")
    .action((shell: string | undefined) => {
      if (!shell) throw new Error("supply a completion shell or use completion install SHELL");
      process.stdout.write(completionScript(shell));
    });
  completion
    .command("install")
    .description("Install an owned completion file without editing shell startup files")
    .argument("<shell>")
    .option("--directory <directory>", "Override the completion directory")
    .action((shell: string, options: { directory?: string }) => {
      installCompletion(shell, options.directory);
    });
  registerCommand(program, "complete", { hidden: true })
    .option("--empty")
    .argument("[words...]")
    .action((words: string[], options: { empty?: boolean }) => {
      configureTree(program);
      const candidates = completionCandidates(program, options.empty ? [...words, ""] : words);
      if (candidates.length) console.log(candidates.join("\n"));
    });
  registerConfigurationCommands(program, root);
  registerCommand(program, "secrets [path]")
    .description("Check project source files for recognized credentials")
    .action((path?: string) => checkSecrets(resolve(path ?? root)));
  registerCommand(program, "advisories <language>")
    .description("Check this language root's locked dependencies against OSV (network required)")
    .action(async (language: string) => {
      const directory = process.cwd();
      const system =
        language === "kotlin"
          ? readLanguageRoots(root).find(
              (entry) => entry.language === language && resolve(root, entry.path) === directory,
            )?.build_system
          : undefined;
      await checkAdvisories(directory, language, system);
    });
  registerCacheCommands(program, root);
  registerLogCommands(program);
  registerCollectionCommands(program, root);
  registerInstallationCommands(program, root);
  registerSetupCommands(program, root, sync);
  registerRecordCommands(program, root, sync);
  registerIntegrationCommands(program, root);
  registerTaskCommands(program, root);
  registerExperimentCommands(program, root);
  registerReleaseCommands(program, root);
  registerFeedbackCommands(program, root);
  registerServerCommands(program, root, () => diagnosticSession?.directory);
  const review = registerCommand(program, "review")
    .description("Review protected records or record agent change and task review")
    .option("--commit <revision>", "Review protected files in one retained commit")
    .option("--explain <path>", "Explain confirmation of one project-relative file without changing it")
    .action((options: { commit?: string; explain?: string }) => {
      if (options.explain !== undefined) {
        explainReview(root, options.explain, options.commit);
        return;
      }
      return reviewInteractively(root, undefined, options.commit);
    });
  registerAgentReviewCommands(review, root);
  review
    .command("comments")
    .description("Read submitted document comments by review ID or list open reviews")
    .argument("[id...]")
    .option("--all", "Read all reviews awaiting an agent in this checkout")
    .option("--checkout <id>", "Require --all to run in the specified checkout")
    .option("--project <id>", "Limit --all to a project and its descendants")
    .option("--collection <id>", "Limit --all to a collection")
    .addOption(
      new Option("--workflow <page>", "Limit --all to the selected workflow page").choices([...reviewWorkflows]),
    )
    .action(async (ids: string[], options: CommentSelection & { all?: boolean }) => {
      const store = new DocumentReviewStore(root);
      if (Boolean(ids.length) === Boolean(options.all)) throw new InvalidInput("Supply either review IDs or --all");
      if (options.checkout !== undefined && !options.all) throw new InvalidInput("--checkout requires --all");
      if (!options.all && (options.project || options.collection || options.workflow))
        throw new InvalidInput("--project, --collection, and --workflow require --all");
      if (options.project && options.collection) throw new InvalidInput("Select either --project or --collection");
      const { writeReviews } = await import("./review-comments.js");
      await writeReviews(store, options.all ? { all: options } : { ids });
    });
  review
    .command("addressed")
    .description("Mark a document review as addressed")
    .argument("<id>")
    .action((id: string) => {
      new DocumentReviewStore(root).close(id);
      console.log("Marked review addressed.");
    });
  review
    .command("check", { hidden: true })
    .argument("<repository>", "Owning checkout for the staged review receipt")
    .action((repository: string) => {
      checkStagedPolicies(resolve(repository), process.env.WORKBENCH_REVIEW_TREE);
    });
  registerCommand(program, "update-prepare", { hidden: true }).action(async () => {
    if (!process.env.WORKBENCH_UPDATE_PREPARATION || realpathSync(process.env.WORKBENCH_UPDATE_PREPARATION) !== root)
      throw new Error("update-prepare is an internal operation; use 'workbench update REVISION'");
    await prepareUpdate(root);
  });
  registerCommand(program, "sync")
    .description("Refresh maps, agent context, record sequences, indexes, and skill discovery")
    .action(() => {
      if (!sync()) console.log("Already up to date.");
    });
  registerCommand(program, "format")
    .description("Format Markdown, JSON, or YAML; print a file, or use --write / --check")
    .argument("[path]", "Markdown, JSON, or YAML file path")
    .option("--all", "Format records across all registered project scopes")
    .option("--checkout <id>", "Require --all to run in the specified checkout")
    .option("--project <id>", "Limit --all to one registered scope")
    .addOption(new Option("--write", "Update the file in place").conflicts("check"))
    .addOption(new Option("--check", "Fail if formatting would change the file").conflicts("write"))
    .action(
      (
        path: string | undefined,
        options: { all?: boolean; checkout?: string; project?: string; write?: boolean; check?: boolean },
      ) => formatFiles(root, path, options),
    );
  registerCommand(program, "validate")
    .description("Validate structure and generated files without running project check commands")
    .argument("[root]", "Project tree", undefined)
    .action((requested?: string) => validate(requested ? resolve(requested) : root));
  registerEnvironmentInternals(program, root);
  registerDevelopmentCommands(program, root);
  registerArtifactCommands(program, root);
  registerToolCommands(program, root);
  registerToolInternals(program, root);
  registerCheckCommands(program, root);
  registerCommand(program, "setup-project", { hidden: true })
    .argument("<root>")
    .action(async (requested: string) => {
      await setupProject(resolve(requested));
      for (const path of syncRecordSequences(resolve(requested))) console.log(`Updated ${path}.`);
      for (const path of syncMaps(resolve(requested))) console.log(`Updated ${path}.`);
      for (const path of syncReleaseIndexes(resolve(requested))) console.log(`Updated ${path}.`);
    });
  registerCommitCommands(program, root);
  registerCommand(program, "observe", { hidden: true })
    .option("--warn-seconds <seconds>", "Advisory time limit", Number)
    .option("--budget <workers>", "Measure the command within this CPU budget", Number)
    .option("--ceiling <workers>", "Effective tool worker limit", Number)
    .argument("<command...>")
    .action((command: string[], options: { warnSeconds?: number; budget?: number; ceiling?: number }) =>
      observeCommand(command, options),
    );
  registerCommand(program, "docs")
    .description("Verify executable console examples")
    .argument("<file>")
    .action((file: string) => {
      return checkDocExamples(file);
    });
  registerCommand(program, "help")
    .description("Print help for the root or a command path")
    .argument("[path...]", "Command path, such as record add")
    .option("--all", "Print help for every public command")
    .action((path: string[], options: { all?: boolean }) => {
      if (options.all) {
        if (path.length) throw new Error("help --all cannot be combined with a command path");
        printAllHelp();
      } else {
        let command = program;
        for (const name of path) {
          const next = command.commands.find((candidate) => candidate.name() === name);
          if (!next || !new Help().visibleCommands(command).includes(next))
            throw new Error(`unknown command in help path: ${name}`);
          command = next;
        }
        presentationOptions(command);
        command.outputHelp();
      }
    if (admission.project && !admission.inspection && !admission.internal && !["update", "sync"].includes(path))
      refreshSkillLinks(explicitTree ? resolve(explicitTree) : root, distributionRoot(root));
    });
  let showFullHelp = false;
  configureCommandHelp(program, (command, visible) => {
    // Command usage includes [options] whenever a child has flags.
    for (const child of command.commands) presentationOptions(child);
    if (showFullHelp || activeCommand === "complete") return visible;
    if (hasCollectionProject(root)) {
      const registration = inspectProjectRegistration(registrationRoot(root));
      if (registration.state === Registration.Registered && !("error" in registration)) return visible;
    }
    return visible.filter((child) => !commandAdmission(commandPath(child)).project);
  });
  function printAllHelp(): void {
    configureTree(program);
    showFullHelp = true;
    try {
      program.outputHelp();
      function visit(command: Command, path: string[]): void {
        for (const child of command.createHelp().visibleCommands(command)) {
          const childPath = [...path, child.name()];
          helpOutput.push(`\nCOMMAND: ${childPath.join(" ")}\n\n`);
          child.outputHelp();
          visit(child, childPath);
        }
      }
      visit(program, ["workbench"]);
    } finally {
      showFullHelp = false;
    }
  }
  function sync(report?: (message: string) => void): number {
    return synchronize(root, true, report);
  }
  // Inspection and reconciliation remain available while compatibility review is stale.
  program.hook("preAction", async (_program, action) => {
    activeCommand = commandPath(action) || program.name();
    const path = commandPath(action);
    if (integrationRecovery(path, action.opts())) return;
    const explicitTree = action.name() === "validate" || isGateCommand(action) ? action.args[0] : undefined;
    if (!hasCollectionProject(explicitTree ? resolve(explicitTree) : root) && commandAdmission(path).project)
      throw new Error(
        "this command requires a configured Workbench project; enter a project directory or run workbench init",
      );
    const admission = commandAdmission(path, (flag) => action.getOptionValue(flag) === true);
    if (admission.project && !admission.inspection)
      await requireProjectRegistration(explicitTree ? resolve(explicitTree) : root);
    if (admission.policy) {
      const requested = isGateCommand(action) || action.name() === "devcontainer-exec" ? action.args[0] : undefined;
      checkPolicyCompatibility(requested ? resolve(requested) : root);
    }
  });
  // Commander dispatches a subcommand before parsing its options. Most invocations
  // need only one branch. Help and completion also inspect unselected commands.
  const configured = new Set<Command>();
  function presentationOptions(command: Command): void {
    if (configured.has(command)) return;
    configured.add(command);
    command.exitOverride((error) => {
      failedParseCommand = command;
      throw error;
    });
    for (const specification of diagnosticOptions) {
      const option = new Option(`${specification.flag} <${specification.argument}>`, specification.description);
      option.choices([...specification.choices]);
      command.addOption(option);
    }
    command.option("--plain", "Use stable plain text and line-oriented prompts");
    command.option("--no-plain", "Override a saved or inherited plain presentation preference");
    command.hook("preSubcommand", (_, child) => {
      presentationOptions(child);
    });
  }
  function configureTree(command: Command) {
    presentationOptions(command);
    for (const child of command.commands) configureTree(child);
  }

  async function start(argv: string[]): Promise<void> {
    process.env.WORKBENCH_DISTRIBUTION_ROOT ??= resolve(__dirname, "..");
    validateCommandAdmissions(program);
    presentationOptions(program);
    configureDiagnostics(resolveDiagnosticOptions({}, {}));
    let failure: unknown;
    try {
      await withMicrosoftSDKOperation(() => program.parseAsync(argv));
      recordCommand(DiagnosticOutcome.Completed);
    } catch (error) {
      if (error instanceof CommanderError) {
        if (!["commander.helpDisplayed", "commander.help"].includes(error.code)) {
          const command = failedParseCommand ?? program;
          const path = commandPath(command);
          activeCommand = path || program.name();
          // Parsing fails before preAction configures diagnostics. Honor valid parsed flags
          // without allowing broken preferences to replace the original usage error.
          try {
            configureDiagnostics(resolveDiagnosticOptions(command.optsWithGlobals(), process.env, userPreferences()));
          } catch {
            configureDiagnostics(resolveDiagnosticOptions(command.optsWithGlobals(), {}));
          }
          failure = new UserFacingError(
            formatDiagnosticSections({
              summary: error.message.replace(/^error:\s*/, ""),
              next: `Run 'workbench help${path ? ` ${path}` : ""}' for usage.`,
            }),
            { cause: error },
          );
        }
      } else failure = error;
    }
    if (helpOutput.length) {
      let requestedPlain: boolean | undefined;
      const inspectPresentation = (command: Command) => {
        if (command.getOptionValueSource("plain") === "cli")
          requestedPlain = command.getOptionValue("plain") as boolean;
        for (const child of command.commands) inspectPresentation(child);
      };
      inspectPresentation(program);
      configurePresentation(requestedPlain, userPreferences()["terminal.plain"] === true);
      await pageHelp(helpOutput.join(""), program.opts<{ pager?: boolean }>().pager === false);
    }
    if (failure !== undefined && activeCommand === "serve" && diagnosticSession) {
      reportFailure(failure);
      failure = undefined;
    }
    if (failure !== undefined) recordCommand(DiagnosticOutcome.Failed, failure);
    await settleCleanup([() => diagnosticSession?.close()], failure);
  }
  return {
    program,
    run: (argv: string[] = process.argv): Promise<void> => start(argv).catch(reportFailure),
  };
}
export function runCLI(): void {
  void createCLI().run();
}
