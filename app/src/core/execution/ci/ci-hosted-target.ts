import { appendBrowserTimings } from "./support/ci-browser-timings.mjs";
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { ciTargets, preparedTargetInputs, type CITarget } from "./ci-targets.js";
import { ciDestination } from "./ci-destinations.js";
import { type ImageBuilder } from "./ci-hosting.js";
import { readConfig } from "../../projects/project-configuration.js";
import { acquireCIImage } from "./ci-images.js";
import { withPreparedProfile } from "../../artifacts/offline-profiles.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { distributionRoot } from "../../projects/project-context.js";
import { executeCITargets } from "./support/ci-execution.mjs";
import {
  createRunReport,
  errorMessage,
  measureCIPhase,
  reportConsumerPhase,
  collectConsumerEvidence,
  requireConsumerEvidence,
  recordCIPhase,
  reportDirectory,
  runSucceeded,
  runFailures,
  writeRunReport,
  type RunReport,
} from "./support/ci-results.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readWorkerReport } from "./support/ci-worker-results.mjs";
import { CILifecycle, CIInterrupted, executeCI } from "./support/ci-lifecycle.mjs";
import { CIOperation, consumerScript, ciJobTargets, type ConsumerSelection } from "./support/ci-operations.mjs";
import type { AcquiredCIImage } from "./support/ci-image-contract.mjs";
import { installContainerTools } from "../../toolchains/native/native-tools.js";
import { markCIDependencies } from "./ci-workspace.js";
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
  options: FocusedCIExecution & {
    architecture?: string;
    preparedRuntime?: boolean;
    profile: string;
    image: string;
    operation?: CIOperation;
    candidate?: string;
  },
): Promise<RunReport> {
  const lifecycle = new CILifecycle();
  try {
    const selection = options.consumerLanguage
      ? { kind: "language" as const, language: options.consumerLanguage }
      : undefined;
    if (selection && (!options.candidate?.trim() || options.operation !== CIOperation.Checks || options.setupOnly))
      throw new Error("Consumer execution requires a check operation and a package candidate");
    if (selection) ciJobTargets({ targets, consumer: selection });
    const ids = targets.map((target) => target.id);
    const run = createRunReport(ids, directory);
    run.timings = [];
    const timings = run.timings;
    const split =
      !options.setupOnly &&
      options.operation === CIOperation.Checks &&
      targets.every((target) => target.kind !== "compatibility");
    const partitions = ["offline", "online"] as const;
    // Record the selection before preparation so early failures describe exactly the same work.
    const checksByTarget = new Map(
      targets.map((target) => [
        target.id,
        target.checks.filter(({ name }) => !options.nativeCheck || name === options.nativeCheck),
      ]),
    );
    const checks = [...checksByTarget.values()].flat();
    if (options.nativeCheck && !checks.length)
      throw new Error("No target owns the selected check " + options.nativeCheck);
    const populated = partitions.filter((network) => checks.some((check) => check.ciNetwork === network));
    const namesFor = (id: string, network: (typeof partitions)[number]) =>
      (checksByTarget.get(id) ?? []).filter((check) => check.ciNetwork === network).map((check) => check.name);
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
      ...(options.architecture && options.architecture !== process.arch
        ? { WORKBENCH_CI_EMULATED: options.architecture }
        : {}),
      WORKBENCH_CI_TARGETS: "/reports/targets.json",
      ...(options.preparedRuntime ? { WORKBENCH_CHECK_SCOPED: "1" } : {}),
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
      ...(process.env.GITHUB_SHA ? { WORKBENCH_CI_COVERAGE_REVISION: process.env.GITHUB_SHA } : {}),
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
        {
          image: options.image,
          selections,
          timings,
          ...(options.architecture ? { architecture: options.architecture } : {}),
        },
        async (execute) => {
          recordCIPhase(timings, "dependency preparation", preparation);
          for (const network of networks) {
            await lifecycle.checkpoint();
            const partition = split ? join(partitionRoot, network) : directory;
            mkdirSync(partition, { recursive: true });
            // An offline-only target must not acquire an empty online partition
            // just because another target in the same job needs the network.
            const selected =
              split && network !== "all" && populated.length > 0
                ? targets.filter(({ id }) => namesFor(id, network).length)
                : targets;
            const selectedIds = selected.map(({ id }) => id);
            writeAtomic(join(partition, "targets.json"), JSON.stringify(selected));
            if (candidate) cpSync(candidate, join(partition, "candidate"), { recursive: true });
            let failure: unknown;
            try {
              await measureCIPhase(timings, network, () =>
                execute(["node", "{workbench}/scripts/ci-linux/run.mjs"], {
                  reports: partition,
                  network: network === "offline" ? "none" : "host",
                  githubAPI:
                    network === "online" ||
                    (network === "all" &&
                      (options.setupOnly === true ||
                        targets.some((target) => target.kind === "compatibility") ||
                        checks.some((check) => check.ciNetwork === "online"))),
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
              appendBrowserTimings(partition, selectedIds.join(", "));
            }
            await lifecycle.checkpoint();
            const result = readWorkerReport(
              join(partition, "guest-results.json"),
              selectedIds,
              directory,
              network,
              failure,
            );
            const completed = new Map(result.targets.map((target) => [target.id, target]));
            run.targets = run.targets.map((initial) => {
              const entry = completed.get(initial.id);
              if (!entry) return initial;
              const { id, ...outcome } = entry;
              const previousFailure = initial.partitions?.find(({ success }) => !success);
              return {
                id,
                ...outcome,
                ...(previousFailure
                  ? { success: false, error: previousFailure.error ?? "Earlier CI partition failed" }
                  : {}),
                ...(initial.started ? { started: initial.started } : {}),
                ...(split && network !== "all"
                  ? {
                      partitions: [
                        ...(initial.partitions ?? []),
                        {
                          ...outcome,
                          report: reportDirectory(partition, id),
                          network,
                          checks: namesFor(id, network),
                        },
                      ],
                    }
                  : {}),
              };
            });
            run.errors.push(...result.errors);
            prerequisitesVerified = split && runSucceeded(result);
          }
          if (selection) {
            const consumer = join(directory, "consumer");
            mkdirSync(consumer, { recursive: true });
            const candidate = resolve(required(options.candidate, "Consumer package candidate"));
            const volume = `workbench-ci-dependencies-${randomUUID()}`;
            let failure: unknown;
            let active = false;
            try {
              await measureCIPhase(timings, "consumer volume", async () => {
                const label = markCIDependencies(root);
                await executeCI("docker", ["volume", "create", ...(label ? ["--label", label] : []), volume], {
                  capture: true,
                });
              });
              active = true;
              for (const phase of ["prepare", "check"] as const) {
                await reportConsumerPhase(
                  run,
                  phase === "prepare" ? "consumer prepare" : "consumer check",
                  async () => {
                    await executeFixture(phase, selection);
                    collectConsumerEvidence(run, join(consumer, phase), selection, phase);
                  },
                );
              }
            } catch (error) {
              failure = error;
            }
            if (active)
              try {
                await reportConsumerPhase(run, "consumer cleanup", async () => {
                  await executeCI("docker", ["volume", "rm", volume]);
                });
              } catch (error) {
                if (error instanceof CIInterrupted) throw error;
                run.errors.push({ phase: "consumer cleanup", message: errorMessage(error) });
              }
            if (failure instanceof CIInterrupted) throw failure;
            if (failure !== undefined)
              run.errors.push({ phase: "consumer integration", message: errorMessage(failure) });

            function executeFixture(phase: "prepare" | "check", assignment: ConsumerSelection) {
              return execute(
                [
                  "node",
                  ...consumerScript(
                    "{workbench}",
                    assignment,
                    "/run/workbench-consumer/candidate",
                    `/reports/${phase}`,
                    { directory: "/run/workbench-consumer/fixtures", phase },
                  ),
                ],
                {
                  reports: consumer,
                  consumerScratch: { volume, ...(phase === "prepare" ? { candidate } : {}) },
                  network: phase === "prepare" ? "host" : "none",
                  githubAPI: phase === "prepare",
                  env: process.env.GITHUB_SHA ? { GITHUB_SHA: process.env.GITHUB_SHA } : {},
                },
              );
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
              network === "all" || (populated.length > 0 && !namesFor(target.id, network).length)
                ? []
                : [
                    {
                      network,
                      success: false,
                      error: `Skipped because dependency preparation failed: ${message}`,
                      report: reportDirectory(join(partitionRoot, network), target.id),
                      checks: namesFor(target.id, network),
                    },
                  ],
            );
        }
      } else run.errors.push({ phase: "prepared execution", message });
    }
    await lifecycle.checkpoint();
    requireConsumerEvidence(run, selection);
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
    resultFile?: string;
  } = {},
): Promise<void> {
  const output = resolve(root, reports);
  mkdirSync(output, { recursive: true });
  const directory = options.resultFile ? output : mkdtempSync(join(output, "run-"));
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
    writeRunReport(options.resultFile ?? join(directory, "results.json"), run);
    if (!runSucceeded(run)) {
      const details = runFailures(run);
      throw new Error("Prepared CI target failed: " + (details.join("\n") || "inspect retained reports"));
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
    env: {
      ...currentExecutionEnvironment(),
      ...(options.browserFocus ? { WORKBENCH_CI_BROWSER_FOCUS: options.browserFocus } : {}),
    },
    ...(options.operation ? { operation: options.operation, installPrerequisites: true } : {}),
  });
  if (!runSucceeded(result)) throw new Error("CI target failed; inspect retained reports");
}
