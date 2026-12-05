import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { buildStorageSettings } from "../../artifacts/builds.js";
import { finishDependencyPreparation } from "../../artifacts/devcontainer-cache.js";
import { cacheScratchRoot } from "../../storage/storage.js";
import { stagedReviewTree, workingReviewTree } from "../../git/git-snapshot.js";
import { distributionRoot } from "../../projects/project-context.js";
import { selfHostedCheckout, workbenchLauncherPath } from "../../distribution/launcher-identity.js";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { processCancellation, runOwnedChild } from "../../runtime/owned-child.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { checkExecutionPolicyCompatibility, checkPolicyCompatibility } from "../../collections/policy-compatibility.js";
import { currentExecutionEnvironment, withExecutionEnvironment } from "../environments/execution-context.js";
import { inspectChecks } from "./check-inspection.js";
import { runChecks } from "./check-gate.js";
import { acquisitionRoles } from "./check-roles.js";
import { materializeAcquisitionSource, type AcquisitionSelection } from "./acquisition-source.js";
import { readChecks } from "./check-configuration.js";

export {
  materializeScopedAcquisitionSource,
  materializeAcquisitionSource,
  type AcquisitionSelection,
} from "./acquisition-source.js";

/** Acquisition uses the ordinary command planner and keeps setup out of the developer's source tree. */
export async function acquireCheckInputs(root: string, { staged, ...selection }: AcquisitionSelection): Promise<void> {
  const environment = currentExecutionEnvironment();
  if (environment.WORKBENCH_OFFLINE === "1") throw new Error("Prepare check inputs from a connected environment");
  if (environment.WORKBENCH_EPHEMERAL_CHECKOUT !== "1" && existsSync(join(root, ".git"))) {
    const distribution = distributionRoot(root);
    const cancellation = processCancellation();
    const storage = buildStorageSettings(root);
    const location = relative(root, storage.root);
    const outside = isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`);
    const snapshot = createOwnedScratch(
      storage.external && outside ? join(storage.root, "scratch") : cacheScratchRoot(),
      "workbench-prepare",
    );
    try {
      const tree = staged ? stagedReviewTree(root) : workingReviewTree(root);
      const source = join(snapshot.directory, "source");
      mkdirSync(source);
      const policy = materializeAcquisitionSource(root, tree, source, selection);
      checkPolicyCompatibility(policy, root);
      const arguments_ = [
        join(distribution, workbenchLauncherPath),
        "prepare",
        ...(
          [
            "path",
            "project",
            "environment",
            "profile",
            "workspace",
            "toolchain",
            "compiler",
            "compilerVersion",
          ] as const
        ).flatMap((key) => {
          const value = selection[key];
          return typeof value === "string"
            ? [key === "compilerVersion" ? "--compiler-version" : "--" + key, value]
            : Array.isArray(value)
              ? value.flatMap((path) => ["--path", path])
              : [];
        }),
        ...(selection.verbose ? ["--verbose"] : []),
      ];
      const outcome = await runOwnedChild(process.execPath, arguments_, {
        cwd: source,
        env: {
          ...environment,
          WORKBENCH_DISTRIBUTION_ROOT: distribution,
          WORKBENCH_PROJECT_ROOT: source,
          WORKBENCH_LOCAL_CONFIG_ROOT: root,
          WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          WORKBENCH_ACQUISITION_POLICY_SOURCE: policy !== source ? realpathSync(source) : undefined,
          WORKBENCH_SELF_HOSTED_SOURCE: selfHostedCheckout(root, distribution) ? source : undefined,
          ...(staged ? { WORKBENCH_REVIEW_TREE: tree } : {}),
        },
        signal: cancellation.signal,
        owner: snapshot.owner,
        inheritOutput: true,
        inheritInput: true,
      });
      const failure = processFailure("Prepare check inputs", outcome);
      if (failure) throw failure;
    } finally {
      try {
        snapshot.release();
      } finally {
        cancellation.close();
      }
    }
    return;
  }
  if (staged) throw new Error("Staged preparation needs a Git checkout");
  checkExecutionPolicyCompatibility(root);
  const configuredRoles = new Set(readChecks(root).map(({ role }) => role));
  const role = acquisitionRoles.filter((name) => configuredRoles.has(name));
  const options = { ...selection, role, cache: false };
  if (!role.length || !inspectChecks(root, options).selected.length) {
    console.log("No dependency preparation is configured for the selected roots.");
    return;
  }
  const preparation = createOwnedScratch(cacheScratchRoot(), "devcontainer-preparation");
  try {
    await withExecutionEnvironment({ ...environment, WORKBENCH_PREPARE_HOST_CACHE: preparation.directory }, () =>
      runChecks(root, options),
    );
    await finishDependencyPreparation(buildStorageSettings(root).root, preparation.directory);
  } finally {
    preparation.release();
  }
}
