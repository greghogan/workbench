import { checkFingerprintBatch, coverageDirectories } from "./check-inputs.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { CheckNetwork } from "./check-network.mjs";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";
import { measureCheckPhase, type CheckPhaseObserver, type CheckRunResult } from "./check-report.js";
import { runCheckGroups } from "./check-runner.js";
import { CheckCancellation } from "./check-cancellation.js";
import { withCheckCoordination } from "./check-coordination.js";
import { checkStagedSourceUnchanged } from "./check-source-view.js";
import { checkSecrets } from "../../runtime/secrets.js";
import { withCachedChecks } from "./check-cache.js";
import { selectedToolRequirements } from "../../toolchains/tool-references.js";
import { registrationRoot } from "../../projects/project-registration.js";
import { finalizeChecks } from "./check-finalization.js";
import { autoPrune } from "../../storage/auto-prune.js";
import { withToolCacheUseAsync } from "../../toolchains/tool-cache-lock.js";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { distributionRoot } from "../../projects/project-context.js";
import { withDevelopmentSelection } from "../environments/environments.js";
import { type CheckPlan, type CheckSelection } from "./check-plan.js";
import { linuxOfflineCommand, nativeCheckBackend, usesPreparedCheckModules } from "./check-isolation.js";
import { checkBaseEnvironment } from "./check-environment.js";
import {
  configuredCheckPlan,
  shouldPrepareSource,
  isBuiltinCredentialCheck,
  PrepareSourceForChecks,
} from "./configured-check-plan.js";

export async function runChecks(
  root: string,
  options: CheckSelection = {},
  validate?: () => Promise<void>,
  recordReport?: (report: CheckRunResult) => void,
  observe?: CheckPhaseObserver,
  stagedCommit = false,
  retainInputFingerprint?: (key: string) => void,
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
                    return runCheckGroups({
                      root,
                      options: workerOptions,
                      plan: selected,
                      completePlan: plan,
                      cancellation,
                      owner,
                      recordReport,
                      cache,
                      buildProducts: products,
                      observe,
                    });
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
            const runVerified = async () => {
              if (!retainInputFingerprint) return run();
              if (!plan.sessions.length || plan.sessions.some((session) => session.environment !== "native"))
                throw new Error("Task check evidence requires a configured native check selection");
              const directories = coverageDirectories(plan);
              const before = await checkFingerprintBatch(root, options, directories).fingerprint(plan);
              await run();
              const after = await checkFingerprintBatch(root, options, directories).revalidate(plan);
              if (before.key !== after.key || before.freshSource !== after.freshSource)
                throw new Error("Check inputs changed during execution; rerun before recording task evidence");
              retainInputFingerprint(after.key);
            };
            if (!plan.cleanup && plan.sessions.some((session) => session.environment === "native"))
              await withToolCacheUseAsync(
                runVerified,
                selectedToolRequirements(
                  root,
                  plan.sessions
                    .filter((session) => session.environment === "native")
                    .map((session) => relative(root, session.directory).replaceAll("\\", "/") || "."),
                  options,
                ),
              );
            else await runVerified();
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
