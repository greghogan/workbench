import { appendBrowserTimings } from "./support/ci-browser-timings.mjs";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { ciTargets, preparedTargetInputs, type CITarget } from "./ci-targets.js";
import { ciDestination } from "./ci-destinations.js";
import { type ImageBuilder } from "./ci-hosting.js";
import { readConfig } from "../../projects/project-configuration.js";
import { acquireCIImage } from "./ci-images.js";
import { withPreparedProfile } from "../../artifacts/offline-profiles.js";
import { distributionRoot } from "../../projects/project-context.js";
import { executeCITargets } from "./support/ci-execution.mjs";
import {
  createRunReport,
  errorMessage,
  measureCIPhase,
  recordCIPhase,
  reportDirectory,
  runSucceeded,
  writeRunReport,
  type RunReport,
} from "./support/ci-results.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readWorkerReport } from "./support/ci-worker-results.mjs";
import { CILifecycle, CIInterrupted } from "./support/ci-lifecycle.mjs";
import { CIOperation } from "./support/ci-operations.mjs";
import type { AcquiredCIImage } from "./support/ci-image-contract.mjs";
import { installContainerTools } from "../../toolchains/native/native-tools.js";
import { required } from "../../runtime/invariants.js";

/** Every hosting adapter executes the same configured target phases and retains the same result contract. */
export async function runHostedCITarget(root: string, id: string, remote: string, reports: string): Promise<void> {
  const target = ciTargets(root).find((target) => target.id === id);
  if (!target) throw new Error(`Unknown CI target: ${id}`);
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  if (target.os !== os || target.architecture !== process.arch)
    throw new Error("CI targets require their declared native OS and architecture");
  const destination = ciDestination(root, remote);
  const builder = target.environment === "nix-docker" ? "nix" : target.environment;
  const profile = target.os === "linux" ? readConfig(root).ci?.images?.[builder as ImageBuilder] : undefined;
  if (["nix", "guix"].includes(builder) && !profile) throw new Error(`${builder} CI requires ci.images configuration`);
  await executeHostedCISelection(root, [target], reports, {
    ...(profile ? { profile, image: await acquireCIImage(root, profile, destination) } : {}),
  });
}

interface FocusedCIExecution {
  nativeCheck?: string;
  setupOnly?: boolean;
  browserFocus?: string;
  consumerLanguage?: string;
}

/** Share dependency acquisition and partition execution across hosted jobs and local rehearsal. */
export async function executePreparedCISelection(
  root: string,
  targets: CITarget[],
  directory: string,
  options: FocusedCIExecution & { profile: string; image: string; operation?: CIOperation; candidate?: string },
): Promise<RunReport> {
  const lifecycle = new CILifecycle();
  try {
    const ids = targets.map((target) => target.id);
    const run = createRunReport(ids, directory);
    run.timings = [];
    const timings = run.timings;
    const split =
      !options.setupOnly &&
      options.operation === CIOperation.Checks &&
      targets.every((target) => target.kind !== "compatibility");
    const partitions = ["offline", "online"] as const;
    const selectedChecks = (target: CITarget) =>
      target.checks.filter(({ name }) => !options.nativeCheck || name === options.nativeCheck);
    const checks = targets.flatMap(selectedChecks);
    const populated = partitions.filter((network) => checks.some((check) => check.ciNetwork === network));
    const networks = split
      ? populated.length
        ? populated
        : partitions
      : options.operation === CIOperation.Release
        ? (["offline"] as const)
        : (["all"] as const);
    const selections = targets.map(preparedTargetInputs);
    const candidate =
      options.operation === CIOperation.Release ||
      (options.operation === undefined && targets.some((target) => target.release))
        ? options.candidate
        : undefined;
    const partitionRoot = ids.length === 1 && ids[0] !== undefined ? reportDirectory(directory, ids[0]) : directory;
    const candidateRepository = candidate ? process.env.WORKBENCH_CI_REPOSITORY : undefined;
    const env = {
      RUNNER_TEMP: "/reports",
      WORKBENCH_CI_TARGETS: "/reports/targets.json",
      ...(options.nativeCheck ? { WORKBENCH_CI_NAMED_CHECK: options.nativeCheck } : {}),
      ...(options.setupOnly ? { WORKBENCH_CI_SETUP_ONLY: "1" } : {}),
      ...(options.browserFocus ? { WORKBENCH_CI_BROWSER_FOCUS: options.browserFocus } : {}),
      ...(candidate ? { WORKBENCH_CI_CANDIDATE: "/reports/candidate" } : {}),
      ...(candidateRepository ? { WORKBENCH_CI_REPOSITORY: candidateRepository } : {}),
      ...Object.fromEntries(
        ["WORKBENCH_COVERAGE_BASE", "WORKBENCH_CPU_BUDGET", "WORKBENCH_CPUS", "WORKBENCH_CI_PROGRESS"].flatMap(
          (key) => {
            const value = process.env[key];
            return value === undefined ? [] : [[key, value]];
          },
        ),
      ),
      ...(options.operation === undefined
        ? {}
        : { WORKBENCH_CI_OPERATION: options.operation, WORKBENCH_CI_INSTALL_PREREQUISITES: "1" }),
    };
    const preparation = performance.now();
    let prerequisitesVerified = false;
    try {
      await withPreparedProfile(
        root,
        options.profile,
        { image: options.image, selections, timings },
        async (execute) => {
          recordCIPhase(timings, "dependency preparation", preparation);
          for (const network of networks) {
            await lifecycle.checkpoint();
            const partition = split ? join(partitionRoot, network) : directory;
            mkdirSync(partition, { recursive: true });
            writeAtomic(join(partition, "targets.json"), JSON.stringify(targets));
            if (candidate) cpSync(candidate, join(partition, "candidate"), { recursive: true });
            let failure: unknown;
            try {
              await measureCIPhase(timings, network, () =>
                execute(["node", "{workbench}/scripts/ci-linux/run.mjs"], {
                  reports: partition,
                  network: network === "offline" ? "none" : "host",
                  env: {
                    ...env,
                    WORKBENCH_CI_CHECK_NETWORK: network,
                    ...(prerequisitesVerified ? { WORKBENCH_CI_INSTALL_PREREQUISITES: "verified" } : {}),
                  },
                }),
              );
            } catch (error) {
              failure = error;
            } finally {
              appendBrowserTimings(partition, ids.join(", "));
            }
            await lifecycle.checkpoint();
            const result = readWorkerReport(join(partition, "guest-results.json"), ids, directory, network, failure);
            const previous = new Map(run.targets.map((target) => [target.id, target]));
            run.targets = result.targets.map(({ id, ...outcome }) => {
              const initial = previous.get(id);
              const target = targets.find((entry) => entry.id === id);
              const previousFailure = initial?.partitions?.find(({ success }) => !success);
              return {
                id,
                ...outcome,
                ...(previousFailure
                  ? { success: false, error: previousFailure.error ?? "Earlier CI partition failed" }
                  : {}),
                ...(initial?.started ? { started: initial.started } : {}),
                ...(split && network !== "all"
                  ? {
                      partitions: [
                        ...(initial?.partitions ?? []),
                        {
                          ...outcome,
                          report: reportDirectory(partition, id),
                          network,
                          checks: target
                            ? selectedChecks(target)
                                .filter((check) => check.ciNetwork === network)
                                .map((check) => check.name)
                            : [],
                        },
                      ],
                    }
                  : {}),
              };
            });
            run.errors.push(...result.errors);
            prerequisitesVerified = split && runSucceeded(result);
          }
          const consumerLanguage = options.consumerLanguage;
          if (consumerLanguage) {
            const consumer = join(directory, "consumer");
            mkdirSync(consumer, { recursive: true });
            cpSync(resolve(required(options.candidate, "Consumer package candidate")), join(consumer, "candidate"), {
              recursive: true,
            });
            try {
              for (const phase of ["prepare", "check"] as const)
                await measureCIPhase(timings, `consumer ${phase}`, () =>
                  execute(
                    [
                      "node",
                      "{workbench}/scripts/check-consumers.mts",
                      "--profiles-only",
                      "--scenario-set",
                      "language",
                      "--language",
                      consumerLanguage,
                      "--artifacts",
                      "/reports/candidate",
                      "--fixture-directory",
                      "/reports/fixtures",
                      "--fixture-phase",
                      phase,
                      "--output",
                      `/reports/${phase}`,
                    ],
                    {
                      reports: consumer,
                      network: phase === "prepare" ? "host" : "none",
                      env: process.env.GITHUB_SHA ? { GITHUB_SHA: process.env.GITHUB_SHA } : {},
                    },
                  ),
                );
            } catch (error) {
              if (error instanceof CIInterrupted) throw error;
              run.errors.push({ phase: "consumer integration", message: errorMessage(error) });
            } finally {
              rmSync(join(consumer, "fixtures"), { recursive: true, force: true });
              rmSync(join(consumer, "candidate"), { recursive: true, force: true });
            }
          }
        },
      );
    } catch (error) {
      if (error instanceof CIInterrupted) throw error;
      const message = errorMessage(error);
      if (!timings.some(({ phase }) => phase === "dependency preparation")) {
        recordCIPhase(timings, "dependency preparation", preparation);
        run.errors.push({ phase: "dependency preparation", message });
        for (const target of run.targets) {
          target.error = message;
          if (split)
            target.partitions = networks.flatMap((network) =>
              network === "all"
                ? []
                : [
                    {
                      network,
                      success: false,
                      error: `Skipped because dependency preparation failed: ${message}`,
                      report: reportDirectory(join(partitionRoot, network), target.id),
                      checks:
                        targets
                          .find(({ id }) => id === target.id)
                          ?.checks.filter((check) => check.ciNetwork === network)
                          .map(({ name }) => name) ?? [],
                    },
                  ],
            );
        }
      } else run.errors.push({ phase: "prepared execution", message });
    }
    await lifecycle.checkpoint();
    return run;
  } finally {
    lifecycle.close();
  }
}

/** Retain each hosted operation's verified image and reports. */
export async function executeHostedCISelection(
  root: string,
  targets: CITarget[],
  reports: string,
  options: FocusedCIExecution & {
    operation?: CIOperation;
    profile?: string;
    image?: AcquiredCIImage;
    candidate?: string;
  } = {},
): Promise<void> {
  const output = resolve(root, reports);
  mkdirSync(output, { recursive: true });
  const directory = mkdtempSync(join(output, "run-"));
  console.log(`CI target reports: ${directory}`);
  if (options.profile) {
    if (!options.image) throw new Error("Prepared execution requires a verified image");
    writeAtomic(join(directory, "image.json"), JSON.stringify(options.image) + "\n");
    await installContainerTools(root);
    const run = await executePreparedCISelection(root, targets, directory, {
      ...options,
      profile: options.profile,
      image: options.image.image,
    });
    writeRunReport(join(directory, "results.json"), run);
    if (!runSucceeded(run)) {
      const detail = run.errors[0]?.message;
      throw new Error(
        detail ? `Prepared CI target failed: ${detail}` : "Prepared CI target failed; inspect retained reports",
      );
    }
    return;
  }
  if (targets.some((target) => target.environment === "devcontainer")) await installContainerTools(root);
  const result = await executeCITargets({
    targets,
    workspace: root,
    distribution: distributionRoot(root),
    reports: directory,
    resultFile: join(directory, "results.json"),
    ...(options.nativeCheck ? { nativeCheck: options.nativeCheck } : {}),
    ...(options.setupOnly ? { setupOnly: true } : {}),
    ...(options.browserFocus ? { env: { ...process.env, WORKBENCH_CI_BROWSER_FOCUS: options.browserFocus } } : {}),
    ...(options.operation ? { operation: options.operation, installPrerequisites: true } : {}),
  });
  if (!runSucceeded(result)) throw new Error("CI target failed; inspect retained reports");
}
