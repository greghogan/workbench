import { isMainScript } from "../script-entry.mjs";
import { type MaintenanceRunner, MaintenanceKind, MaintenanceState } from "./contract.mjs";
import {
  MaintenanceJournal,
  withMaintenanceOperation,
  publishDeclarations,
  requireMavenProposalAcceptance,
  requireAcceptedMavenInputs,
  verifyJavaWorkspaceConsumerDistribution,
} from "./operation.mjs";
import { managedInputRoots } from "../managed-inputs.mjs";
import { maintenanceLockCommands, maintenanceLockSelection, maintenanceLockSteps, pnpmLockCommand } from "./locks.mjs";
export { maintenanceLockCommands } from "./locks.mjs";
import { maintenanceTargets, developmentDiscovery, discoverMaintenance } from "./plan.mjs";
import { replaceManagedFiles } from "../managed-files.mjs";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { publisherInventory } from "./authorities.mjs";
import { Command } from "commander";
import { MaintenanceSources, metadataRequests, configureMetadataProxy } from "./sources.mjs";
import { maintainLanguageLock } from "./language-lock.mjs";
import { applyMaintenance, readMaintenancePlan } from "./apply.mjs";
import { captureOwnedChild, processCancellation, runOwnedChild } from "../../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../../app/src/core/runtime/process-outcome.mjs";
import {
  diagnostic,
  LogLevel,
  DiagnosticOperation,
  DiagnosticOutcome,
} from "../../app/src/core/diagnostics/diagnostics.mjs";

export async function maintenanceMain(
  args: string[],
  root: string,
  run: MaintenanceRunner,
  signal?: AbortSignal,
): Promise<void> {
  const sources = new MaintenanceSources(metadataRequests(fetch, signal), root);
  const cancellation = signal ? { signal } : {};
  const program = new Command()
    .name("maintenance")
    .description(
      "Maintain this repository's development inputs; installed Workbench releases and collection pins are independent.",
    );
  program
    .command("pnpm-lock")
    .description("Update locked npm packages and their managed inputs in one language root")
    .requiredOption("--path <root>", "Registered language root")
    .argument("<packages...>", "pnpm package selectors")
    .action(async (packages: string[], { path }: { path: string }) => {
      if (!managedInputRoots(root).includes(path) || !existsSync(join(root, path, "pnpm-lock.yaml")))
        throw new Error(`Unknown pnpm language root: ${path}`);
      if (packages.some((name) => name.startsWith("-"))) throw new Error("Expected pnpm package names");
      await withMaintenanceOperation(
        root,
        async ({ owner }) => {
          await run(pnpmLockCommand(root, path, packages), owner);
          await run(
            {
              command: process.execPath,
              arguments: [join(root, "scripts/refresh-managed-inputs.mjs"), "--pnpm-lock", path],
              cwd: root,
            },
            owner,
          );
        },
        signal,
      );
    });
  const languageLock = program
    .command("language-lock")
    .description("Verify and review proposed Perl or Raku lock inputs");
  languageLock
    .command("prepare")
    .requiredOption("--path <root>", "Registered Perl or Raku root")
    .requiredOption("--from <directory>", "Directory containing the proposed native lock files")
    .requiredOption("--output <file>", "New review proposal")
    .action((options: { path: string; from: string; output: string }) =>
      maintainLanguageLock(root, options, run, signal),
    );
  languageLock
    .command("apply")
    .argument("<proposal>")
    .requiredOption("--expected <sha256>", "SHA-256 of the reviewed proposal")
    .action((proposal: string, { expected }: { expected: string }) =>
      maintainLanguageLock(root, { proposal, expected }, run, signal),
    );
  program
    .command("publishers")
    .description("Compare upstream signing rosters with the vendored certificates without changing trust")
    .action(async () => {
      for (const report of await publisherInventory(sources)) console.log(report);
    });
  program
    .command("plan")
    .option("--kind <kind...>", `Limit discovery to: ${Object.values(MaintenanceKind).join(", ")}`)
    .requiredOption("--output <path>", "Write the reviewable plan as JSON")
    .action(async (options: { kind?: string[]; output: string }) => {
      const kinds = options.kind?.map((value) => {
        const kind = Object.values(MaintenanceKind).find((kind) => value.localeCompare(kind) === 0);
        if (!kind) throw new Error(`Unknown maintenance kind: ${value}`);
        return kind;
      });
      const plan = await discoverMaintenance(root, developmentDiscovery(sources, root), {
        ...(kinds ? { kinds } : {}),
        ...cancellation,
        sources,
      });
      signal?.throwIfAborted();
      replaceManagedFiles([[resolve(options.output), `${JSON.stringify(plan, null, 2)}\n`]]);
      for (const entry of plan.entries)
        if (entry.state !== MaintenanceState.Current || entry.latest !== undefined)
          console.log(
            `${entry.state}: ${entry.path}: ${entry.name} ${entry.current}${entry.selected ? ` → ${entry.selected.version}` : ""}${entry.reason ? `; ${entry.reason}` : ""}`,
          );
      for (const entry of plan.entries)
        if (entry.state === MaintenanceState.Available)
          for (const artifact of entry.selected.artifacts ?? [])
            console.log(`  ${entry.name} ${artifact.platform}: ${artifact.filename} (sha256:${artifact.sha256})`);
      console.log(`Plan: ${resolve(options.output)}`);
    });
  program
    .command("apply")
    .argument("<plan>")
    .option("--environments", "Include explicitly requested Nix and Guix pin changes")
    .option("--refresh-locks", "Regenerate affected language locks and verification metadata after declaration edits")
    .option("--lock-scope <scope>", "Refresh changed roots or the complete selected inventory", "changed")
    .option("--resume", "Resume lock refresh from this plan's last checkpoint")
    .option("--nix-docker", "Qualify Maven's Nix environment with the configured pinned Docker runner")
    .action(
      async (
        path: string,
        options: {
          environments?: boolean;
          refreshLocks?: boolean;
          lockScope: string;
          resume?: boolean;
          nixDocker?: boolean;
        },
      ) => {
        if (options.lockScope !== "changed" && options.lockScope !== "selected")
          throw new Error("Lock scope must be changed or selected");
        const scope = options.lockScope;
        if (options.resume && !options.refreshLocks) throw new Error("--resume requires --refresh-locks");
        if (options.nixDocker && !options.refreshLocks) throw new Error("--nix-docker requires --refresh-locks");
        await withMaintenanceOperation(
          root,
          async (operation) => {
            const plan: unknown = JSON.parse(readFileSync(resolve(path), "utf8"));
            const journal = options.refreshLocks
              ? new MaintenanceJournal(root, `${resolve(path)}.progress.json`, plan, scope, options.resume ?? false)
              : undefined;
            const nixDocker = options.nixDocker ?? journal?.value.nixDocker ?? false;
            if (journal) journal.value.nixDocker = nixDocker;
            if (journal?.completeOutputs()) {
              console.log("Maintenance already completed for this plan.");
              return;
            }
            if (!options.resume) {
              const prepared = readMaintenancePlan(root, plan);
              const selected = prepared.selected.map(({ target, release }) => ({
                ...target,
                state: MaintenanceState.Available as const,
                selected: release,
              }));
              const authorities = (scope === "selected" ? prepared.targets : selected).map((entry) => entry.path);
              const upgradePaths = (scope === "selected" ? prepared.targets : selected)
                .filter((entry) => entry.kind === MaintenanceKind.Dependencies)
                .map((entry) => entry.path);
              if (journal) {
                journal.value.authorities = authorities;
                journal.value.upgradePaths = upgradePaths;
              }
              const preview = maintenanceLockSelection(
                root,
                maintenanceTargets(root).map(
                  (target) =>
                    selected.find((entry) => entry.id === target.id) ?? {
                      ...target,
                      state: MaintenanceState.Current as const,
                    },
                ),
                authorities,
              );
              if (options.refreshLocks)
                console.log(
                  `Lock refresh (${scope}):\n${maintenanceLockCommands(root, preview, upgradePaths, { nixDocker })
                    .map((command) => JSON.stringify([command.cwd, command.command, ...command.arguments]))
                    .join("\n")}`,
                );
              await applyMaintenance(root, plan, {
                run,
                sources,
                operation,
                ...cancellation,
                ...(options.environments ? { environments: true } : {}),
                publish: (files, check) => {
                  if (journal) {
                    journal.value.changedPaths = files.map(([path]) => path);
                    journal.save();
                  }
                  publishDeclarations(root, files, check);
                  journal?.checkpoint("locks");
                },
              });
            }
            if (!journal) {
              console.log("Declarations updated; changes remain ready for verification and review.");
              return;
            }
            const inventory = maintenanceTargets(root);
            const steps = maintenanceLockSteps(
              root,
              maintenanceLockSelection(
                root,
                inventory.map((target) => ({ ...target, state: MaintenanceState.Current as const })),
                journal.value.authorities,
              ),
              journal.value.upgradePaths,
              { nixDocker },
            );
            for (const { command, id, outputs } of steps) {
              signal?.throwIfAborted();
              if (journal.completed(id, outputs)) continue;
              try {
                journal.verifyDeclarations();
                if (command.checksums) requireAcceptedMavenInputs(command.checksums.project);
                const frozen = command.checksums ? readFileSync(command.checksums.path) : undefined;
                await run(command, operation.owner);
                if (command.checksums && frozen && !readFileSync(command.checksums.path).equals(frozen))
                  throw new Error(
                    `Frozen Maven qualification changed reviewed checksums (${command.checksums.environment})`,
                  );
                journal.complete(id, outputs);
              } catch (error) {
                const failures = [error];
                try {
                  journal.checkpoint("locks");
                } catch (checkpoint) {
                  failures.push(checkpoint);
                }
                if (failures.length > 1)
                  throw new AggregateError(
                    failures,
                    "Maintenance lock refresh failed and its checkpoint could not be saved",
                    { cause: error },
                  );
                throw new Error(
                  `Maintenance lock refresh failed. Progress: ${journal.path}; rerun with --resume after reviewing the working changes.`,
                  { cause: error },
                );
              }
            }
            journal.checkpoint("complete");
            console.log(`Maintenance complete. Progress: ${journal.path}`);
          },
          signal,
        );
        try {
          await run({
            command: process.execPath,
            arguments: [resolve(import.meta.dirname, "../../bin/workbench.mjs"), "cache-auto-prune", root],
            cwd: root,
          });
        } catch (error) {
          try {
            diagnostic(
              LogLevel.Warn,
              DiagnosticOperation.Command,
              DiagnosticOutcome.Failed,
              { command: "automatic cache maintenance" },
              error,
              "updates completed; cache cleanup did not run",
            );
          } catch {
            /* Maintenance reporting cannot invalidate completed updates. */
          }
        }
      },
    );
  program
    .command("maven-lock", { hidden: true })
    .argument("<project>")
    .argument("<proposal>")
    .action(async (project: string, proposal: string) => {
      if (!existsSync(proposal))
        await run({
          command: process.execPath,
          arguments: [
            join(root, "bin/workbench.mjs"),
            "tools",
            "maven",
            "prepare",
            "--path",
            relative(root, project) || ".",
            "--output",
            proposal,
          ],
          cwd: root,
        });
      await requireMavenProposalAcceptance(project, proposal);
      if (resolve(project) === join(root, "examples/languages/java"))
        await run({
          command: process.execPath,
          arguments: [join(root, "scripts/maintenance/main.mjs"), "maven-qualify"],
          cwd: root,
        });
    });
  program.command("maven-qualify", { hidden: true }).action(async () => {
    await verifyJavaWorkspaceConsumerDistribution(root, { acquire: true });
  });
  program.command("ruby-lock", { hidden: true }).action(async () => {
    await run({
      command: process.execPath,
      arguments: [join(root, "bin/workbench.mjs"), "ruby-package-manager-exec", "--", "update"],
      cwd: process.cwd(),
      environment: { BUNDLE_FROZEN: "false" },
    });
  });
  await program.parseAsync(args, { from: "user" });
}

if (isMainScript(import.meta.url)) {
  // This maintainer entry uses the pinned development Node, independently of Workbench's portable runtime floor.
  const restoreProxy = configureMetadataProxy();
  const cancellation = processCancellation();
  try {
    await maintenanceMain(
      process.argv.slice(2),
      resolve(dirname(fileURLToPath(import.meta.url)), "../.."),
      async (request, owner) => {
        console.error(`Running: ${request.command} ${request.arguments.join(" ")}`);
        if (!request.capture) {
          const outcome = await runOwnedChild(request.command, request.arguments, {
            cwd: request.cwd,
            env: { ...process.env, ...request.environment },
            signal: cancellation.signal,
            ...(owner ? { owner } : {}),
          });
          const failure = processFailure("maintenance command", outcome);
          if (failure) throw failure;
          return "";
        }
        const outcome = await captureOwnedChild(
          request.command,
          request.arguments,
          {
            cwd: request.cwd,
            env: { ...process.env, ...request.environment },
            signal: cancellation.signal,
            ...(owner ? { owner } : {}),
          },
          16 * 1024 * 1024,
        );
        const failure = processFailure("maintenance command", outcome, outcome);
        if (failure) throw failure;
        if (outcome.stderr) process.stderr.write(outcome.stderr);
        return outcome.stdout;
      },
      cancellation.signal,
    );
  } finally {
    cancellation.close();
    restoreProxy();
  }
}
