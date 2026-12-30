import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  writeDiagnosticText,
} from "../diagnostics/diagnostics.mjs";
import { selfHostedCheckout } from "../distribution/launcher-identity.js";
import {
  forkCapturedCIWorktree,
  forkCapturedCIRepository,
  captureCIWorkingTree,
  clearCIDependencies,
  linkedCIJobGitDirectory,
  localCIJobDirectory,
  markCIDependencies,
  privateCIJobObjects,
  removeCapturedCIWorktree,
  snapshotCIProject,
} from "../execution/ci/ci-workspace.js";
import { materializeScopedAcquisitionSource } from "../execution/checks/acquisition-source.js";
import { executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { measureCIPhase, recordCIPhase, type CIPhaseTiming } from "../execution/ci/support/ci-results.mjs";
import { builderExecutionResources } from "../execution/environments/execution-resources.js";
import { readConfig } from "../projects/project-configuration.js";
import { distributionRoot } from "../projects/project-context.js";
import { removeOwnedTree } from "../runtime/owned-scratch.mjs";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { ownedPath } from "../runtime/paths.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { cacheScratchRoot } from "../storage/storage.js";
import { imageDigest as imageId } from "./image-contract.js";
import { acquireManagedArtifactInputs } from "./managed-artifact-inputs.js";
import { nativeCISeed, withNativeCIInputs, type NativeDependencyMount } from "./prepared-ci-inputs.js";
import {
  hash,
  offlineProfile,
  offlineInputs,
  preparedOfflineProfile,
  qualificationPolicy,
  imageRootsForProfile,
} from "./offline-inputs.js";
import {
  definition,
  verifyExecutionImage,
  imageExecutionIdentity,
  hostExecutionIdentity,
  localImageExecution,
  preparedBuildStorage,
  runImage,
} from "./offline-container.js";

interface PreparedExecution {
  reports?: string;
  consumerScratch?: { volume: string; candidate?: string };
  githubAPI?: boolean;
  env?: Record<string, string>;
  network?: "host" | "none";
}

interface PreparedSelection {
  path: string;
  toolchain?: string;
}

type PreparedRun = (command: string[], execution?: PreparedExecution) => Promise<void>;

/** Restore selected dependency inputs once for the lifetime of the supplied CI operation. */
export async function withPreparedProfile(
  root: string,
  name: string,
  options: { architecture?: string; image?: string; selections?: PreparedSelection[]; timings?: CIPhaseTiming[] },
  action: (run: PreparedRun) => Promise<void>,
): Promise<void> {
  const timings = options.timings ?? [];
  const imageStarted = performance.now();
  const profile = offlineProfile(root, name);
  const architecture = options.architecture ?? process.arch;
  const inputs = offlineInputs(root, profile, architecture);
  const config = await definition(root, profile, root);
  const trustedIdentity = localImageExecution(root, options.image, inputs, config);
  const image =
    trustedIdentity && options.image
      ? options.image
      : await verifyExecutionImage(
          root,
          profile,
          options.image ?? preparedOfflineProfile(root, profile, architecture).image,
          architecture,
          false,
          inputs,
        );
  if (!imageId.test(image)) throw new Error("Prepared CI requires an immutable image ID");
  recordCIPhase(timings, "verify prepared image", imageStarted);
  const linkedGitDirectory = linkedCIJobGitDirectory(root);
  const gitObjects = privateCIJobObjects(root);
  const runDirectory = localCIJobDirectory(root);
  const reusable = process.env.WORKBENCH_CI_REUSE_INPUTS === "1";
  const distribution = distributionRoot(root);
  const inside = relative(root, distribution);
  const available = imageRootsForProfile(root, profile);
  const groups = new Map<string | undefined, Set<string>>();
  for (const { path, toolchain } of options.selections ?? available.map((path): PreparedSelection => ({ path }))) {
    if (!available.includes(path)) throw new Error(`Prepared profile '${name}' does not cover '${path}'`);
    const paths = groups.get(toolchain) ?? new Set<string>();
    paths.add(path);
    groups.set(toolchain, paths);
  }
  const managedInputs: { root: string; directory: string }[] = [];
  const selectedPaths = new Set([...groups.values()].flatMap((group) => [...group]));
  if (profile.offline.kind === "toolchain" && profile.builder !== "native") {
    await withProcessCancellation(async (signal) => {
      const { maxJobs } = builderExecutionResources(root);
      for (const path of selectedPaths) {
        const directory = await acquireManagedArtifactInputs(
          ownedPath(root, path),
          `linux-${architecture}`,
          maxJobs,
          signal,
        );
        if (directory) managedInputs.push({ root: path, directory });
      }
    });
  }
  const common = {
    architecture,
    ...(isAbsolute(inside) || inside === ".." || inside.startsWith("../") || inside.startsWith("..\\")
      ? { distributionMount: distribution }
      : {}),
  };
  const preparationRoot = runDirectory ?? cacheScratchRoot();
  const captureAcquisition = async (destination: string, captured?: string) => {
    if (linkedGitDirectory || gitObjects) {
      const tree = captured ?? (await executeCI("git", ["write-tree"], { cwd: root, capture: true })).trim();
      if (linkedGitDirectory) await forkCapturedCIWorktree(root, destination, tree);
      else if (gitObjects) await forkCapturedCIRepository(dirname(dirname(gitObjects)), destination, tree, root);
    } else await snapshotCIProject(root, destination);
  };
  const removeAcquisition = async (temporary: string, destination: string) => {
    if (linkedGitDirectory && existsSync(join(destination, ".git"))) await removeCapturedCIWorktree(root, destination);
    removeOwnedTree(temporary);
  };
  interface PreparedInputs {
    nativeDependencyMounts?: NativeDependencyMount[];
    acquired?: { image: string; environments: string };
    executionIdentity?: string;
  }
  const execute = async ({ nativeDependencyMounts, acquired, executionIdentity }: PreparedInputs = {}) => {
    const selected = acquired?.image ?? image;
    const identity =
      executionIdentity ??
      (selected === image ? trustedIdentity : undefined) ??
      (await imageExecutionIdentity(selected, config.remoteUser ?? config.containerUser, architecture));
    const storage = process.env.WORKBENCH_STORAGE_ROOT;
    const checkout = process.env.WORKBENCH_CONTAINER_CHECKOUT;
    const target = process.env.WORKBENCH_CI_TARGET;
    const buildStorage =
      runDirectory &&
      identity === hostExecutionIdentity() &&
      storage &&
      storage !== process.env.WORKBENCH_CACHE_HOME &&
      checkout &&
      target
        ? {
            path: storage,
            env: {
              WORKBENCH_STORAGE_ROOT: preparedBuildStorage,
              WORKBENCH_STORAGE_EXTERNAL: "true",
              WORKBENCH_CONTAINER_CHECKOUT: checkout,
              WORKBENCH_LOCAL_CI_IMAGE: selected,
              WORKBENCH_CI_TARGET: target,
            },
          }
        : undefined;
    if (runDirectory && storage && target)
      writeDiagnosticText(
        buildStorage
          ? `Prepared CI build storage: ${buildStorage.path}`
          : "Prepared CI uses private container build storage.",
      );
    const run: PreparedRun = async (command, execution = {}) => {
      await runImage(root, profile, config, selected, root, {
        ...common,
        ...execution,
        ...(linkedGitDirectory ? { linkedGitDirectory } : {}),
        ...(gitObjects ? { gitObjects } : {}),
        verifiedImage: selected,
        env: {
          ...execution.env,
          ...(acquired ? { WORKBENCH_ENVIRONMENTS: acquired.environments } : {}),
          ...buildStorage?.env,
        },
        ...(buildStorage ? { hostBuildStorage: buildStorage.path } : {}),
        command,
        network: execution.network ?? "host",
        copyTimings: timings,
        ...(managedInputs.length ? { managedInputs } : {}),
        ...(nativeDependencyMounts ? { nativeDependencyMounts } : {}),
        executionIdentity: identity,
      });
    };
    return action(run);
  };
  const withManagedInputs = async (builder: "nix" | "guix") => {
    const roots = profile.offline.managed_profiles?.filter((path) => selectedPaths.has(path)) ?? [];
    if (!roots.length) {
      await execute();
      return;
    }
    const temporary = mkdtempSync(join(preparationRoot, "workbench-ci-managed-"));
    const source = join(temporary, "source");
    const tree = runDirectory
      ? (await executeCI("git", ["write-tree"], { cwd: root, capture: true })).trim()
      : undefined;
    const key =
      tree && runDirectory
        ? hash(JSON.stringify([runDirectory, image, profile.name, tree, [...roots].sort()])).slice(0, 36)
        : undefined;
    const acquired = {
      image: `workbench-offline:ci-dependencies-${key ?? randomUUID()}`,
      environments: "/home/workbench/ci-environments",
    };
    const label = markCIDependencies(root, key !== undefined);
    const present = () =>
      executeCI(
        "docker",
        [
          "image",
          "ls",
          "--quiet",
          "--filter",
          `reference=${acquired.image}`,
          ...(label ? ["--filter", `label=${label}`] : []),
        ],
        { capture: true },
      );
    let failure: unknown;
    try {
      const prepare = async () => {
        if (key && (await present()).trim()) return;
        await captureAcquisition(source, tree);
        const { cores, maxJobs } = builderExecutionResources(root);
        await runImage(root, profile, config, image, source, {
          ...common,
          verifiedImage: image,
          ...(linkedGitDirectory ? { linkedGitDirectory } : {}),
          ...(gitObjects ? { gitObjects } : {}),
          managedPreparation: {
            image: acquired.image,
            builder,
            dependencyLabel: label,
          },
          command: [
            "node",
            "{workbench}/scripts/prepare-ci-managed-profiles.mts",
            builder,
            acquired.environments,
            String(cores),
            String(maxJobs),
            ...roots,
          ],
        });
      };
      if (runDirectory && key) await withCacheLock(join(runDirectory, `managed-${key}`), prepare);
      else await prepare();
      const prepared = await verifyExecutionImage(root, profile, acquired.image, architecture, false, inputs);
      if (!imageId.test(prepared)) throw new Error("Managed preparation requires an immutable image ID");
      await execute({ acquired: { ...acquired, image: prepared } });
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await settleCleanup(
        [
          async () => {
            if (!key && (await present()).trim()) await executeCI("docker", ["image", "rm", acquired.image]);
          },
          () => removeAcquisition(temporary, source),
        ],
        failure,
      );
      clearCIDependencies(root);
    }
  };
  const withNativeInputs = async () => {
    const dependencyRoot = mkdtempSync(join(preparationRoot, "workbench-ci-dependencies-"));
    const acquisition = join(dependencyRoot, "checkout");
    let failure: unknown;
    try {
      const executionIdentity =
        trustedIdentity ??
        (await imageExecutionIdentity(image, config.remoteUser ?? config.containerUser, architecture));
      const sharesHostIdentity = executionIdentity === hostExecutionIdentity();
      const tree = runDirectory
        ? (await executeCI("git", ["write-tree"], { cwd: root, capture: true })).trim()
        : existsSync(join(root, ".git")) && Object.keys(readConfig(root).input_groups ?? {}).length
          ? await captureCIWorkingTree(root)
          : undefined;
      const prepareSource = async () => {
        const started = performance.now();
        // Package managers may change metadata in the acquisition checkout.
        let fingerprint: string | undefined;
        const selection = groups.size === 1 ? groups.entries().next().value : undefined;
        if (tree && selection && profile.container_config) {
          const [toolchain, paths] = selection;
          mkdirSync(acquisition);
          const decision = materializeScopedAcquisitionSource(
            root,
            tree,
            acquisition,
            { environment: "native", path: [...paths], ...(toolchain ? { toolchain } : {}) },
            [dirname(profile.container_config)],
          );
          if (typeof decision === "string") {
            diagnostic(LogLevel.Debug, DiagnosticOperation.Command, DiagnosticOutcome.Fallback, {
              operation: "prepare dependency inputs",
              profile: profile.name,
              reason: decision,
            });
            removeOwnedTree(acquisition);
          } else fingerprint = decision.fingerprint;
        }
        if (!fingerprint) await captureAcquisition(acquisition, tree);
        recordCIPhase(timings, "materialize acquisition source", started);
        return fingerprint;
      };
      let source: ReturnType<typeof prepareSource> | undefined;
      const acquire = async (nativeDependencyMounts: NativeDependencyMount[]) => {
        const scoped = await (source ??= prepareSource());
        for (const [toolchain, paths] of groups)
          await measureCIPhase(timings, "prepare native dependencies", () =>
            runImage(root, profile, config, image, acquisition, {
              ...common,
              ...(scoped ? { distributionMount: distribution } : {}),
              verifiedImage: image,
              ...(!scoped && linkedGitDirectory ? { linkedGitDirectory } : {}),
              ...(!scoped && gitObjects ? { gitObjects } : {}),
              nativeDependencyMounts,
              acquisitionTimings: timings,
              copyTimings: timings,
              githubAPI: true,
              executionIdentity,
              network: "host",
              env: {
                WORKBENCH_EPHEMERAL_CHECKOUT: "1",
                ...(scoped ? { WORKBENCH_SCOPED_ACQUISITION: "1" } : {}),
                ...(scoped && selfHostedCheckout(root, distribution)
                  ? { WORKBENCH_SELF_HOSTED_SOURCE: config.workspaceFolder ?? "/workbench" }
                  : {}),
              },
              command: [
                "node",
                "{workbench}/scripts/prepare-development.mjs",
                "native",
                "--acquire-only",
                ...[...paths].flatMap((path) => ["--path", path]),
                ...(toolchain ? ["--toolchain", toolchain] : []),
              ],
            }),
          );
      };
      const selections = [...groups].map(([toolchain, paths]) => [toolchain, [...paths].sort()]).sort();
      const checkout = process.env.WORKBENCH_CONTAINER_CHECKOUT;
      const selected = groups.size === 1 && selectedPaths.size === 1 ? [...selectedPaths][0] : undefined;
      const fingerprint =
        checkout &&
        runDirectory &&
        tree &&
        sharesHostIdentity &&
        selected &&
        existsSync(join(root, selected, "vcpkg.json")) &&
        existsSync(join(root, selected, ".vcpkg-version")) &&
        Object.keys(readConfig(root).input_groups ?? {}).length &&
        (await (source ??= prepareSource()));
      const retained =
        checkout && selected && fingerprint
          ? nativeCISeed(
              checkout,
              selected,
              image,
              hash(
                JSON.stringify([
                  "native-ci-inputs-v2",
                  image,
                  profile.name,
                  fingerprint,
                  selections,
                  executionIdentity,
                  qualificationPolicy(root, profile),
                ]),
              ).slice(0, 24),
            )
          : undefined;
      const seed =
        reusable && runDirectory && tree && sharesHostIdentity
          ? join(
              runDirectory,
              "prepared-inputs",
              hash(JSON.stringify([image, profile.name, tree, selections, executionIdentity])),
            )
          : undefined;
      await withNativeCIInputs(
        root,
        dependencyRoot,
        { sharesHostIdentity, seed, retained, timings },
        acquire,
        (nativeDependencyMounts) => execute({ nativeDependencyMounts, executionIdentity }),
      );
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await settleCleanup([() => removeAcquisition(dependencyRoot, acquisition)], failure);
    }
  };
  if (profile.offline.kind !== "toolchain") await execute();
  else if (profile.builder === "native") await withNativeInputs();
  else await withManagedInputs(profile.builder);
}
