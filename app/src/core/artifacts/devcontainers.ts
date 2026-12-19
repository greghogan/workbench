import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { forwardedCIEnvironment } from "../execution/ci/support/ci-layout.mjs";
import {
  buildPaths,
  buildStorageRoots,
  prepareBuildDependencies,
  readBuildGeneration,
  withBuildUse,
} from "./builds.js";
import { containerStartup, validateContainerOwnership, type ContainerConfiguration } from "./container-startup.js";
import { containerCLI } from "./container-tools.js";
import { selectedDevelopmentProfile } from "../execution/environments/environments.js";
import { currentExecutionEnvironment } from "../execution/environments/execution-context.js";
import { executionEnvironment } from "../execution/environments/execution-resources.js";
import { nativeEnvironment } from "../toolchains/native/native-tools.js";
import { preparedOfflineProfile, prepareOfflineProfile, validateOfflineDefinition } from "./offline-profiles.js";
import { ownedPath } from "../runtime/paths.js";
import { policyExecutionEnvironment } from "../collections/policy-compatibility.js";
import { distributionRoot } from "../projects/project-context.js";
import { userDirectory } from "../storage/storage.js";
import { execute } from "../toolchains/tool-execution.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { ciProcessOwner, withCIProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { devcontainerDependencyMounts, type NativeDependencyMount } from "./prepared-ci-inputs.js";
import {
  noteDependencyPreparation,
  requirePreparedDependencyCache,
  invalidateDependencyPreparation,
} from "./devcontainer-cache.js";

export function devcontainerConfig(root: string): string {
  const profile = selectedDevelopmentProfile(root);
  const path = ownedPath(
    root,
    profile?.workspace === "devcontainer" ? (profile.container_config ?? "") : ".devcontainer/devcontainer.json",
  );
  if (!existsSync(path)) throw new Error(`${root}: devcontainer requires .devcontainer/devcontainer.json`);
  return path;
}

/** The standard CLI owns images, workspace mounts, and project lifecycle commands. */
export async function executeDevcontainer(root: string, directory: string, command: string[]): Promise<void> {
  const distribution = distributionRoot(root);
  const subdirectory = relative(root, resolve(directory));
  const distributionDirectory = relative(root, distribution);
  const sharedPin =
    isAbsolute(distributionDirectory) || distributionDirectory === ".." || distributionDirectory.startsWith(`..${sep}`);
  if (isAbsolute(subdirectory) || subdirectory === ".." || subdirectory.startsWith(`..${sep}`))
    throw new Error(`${directory}: Dev Container check directory must be inside the workspace`);
  const cli = containerCLI(distribution);
  const env = { ...nativeEnvironment(distribution, distribution, { onlyTool: "node" }), ...executionEnvironment(root) };
  const profile = selectedDevelopmentProfile(root);
  const execution = currentExecutionEnvironment();
  const preparation = execution.WORKBENCH_PREPARE_HOST_CACHE;
  const checkout = profile?.dependency_cache ? (execution.WORKBENCH_LOCAL_CONFIG_ROOT ?? root) : root;
  const builder = profile?.workspace === "devcontainer" ? profile.builder : "native";
  const configuration = devcontainerConfig(root);
  const configured = JSON.parse(
    execute(
      "node",
      [
        cli,
        "read-configuration",
        "--workspace-folder",
        root,
        "--config",
        configuration,
        "--include-merged-configuration",
      ],
      { env, capture: true },
    ),
  ) as ContainerConfiguration;
  validateContainerOwnership(configured, builder);
  let offline: ReturnType<typeof preparedOfflineProfile> | undefined;
  if (profile?.offline) {
    try {
      offline = preparedOfflineProfile(root, profile, process.arch, checkout);
      execute("docker", ["image", "inspect", offline.image], { env, capture: true });
    } catch {
      await prepareOfflineProfile(root, profile.name, { checkout });
      offline = preparedOfflineProfile(root, profile, process.arch, checkout);
    }
  }
  if (profile?.offline?.paths && !profile.offline.paths.includes(subdirectory.split(sep).join("/") || "."))
    throw new Error(`Offline profile '${profile.name}' does not include this root; select one of offline.paths`);
  if (offline) devContainerMountPath(root);
  if (offline) {
    validateOfflineDefinition(configured.configuration ?? {});
    // Fail before the upstream CLI can try pulling a missing local image ID.
    try {
      execute("docker", ["image", "inspect", offline.image], { env, capture: true });
    } catch (cause) {
      throw new Error(
        "Prepared offline image is unavailable locally; prepare the profile again or pull its recorded registry digest",
        { cause },
      );
    }
  }
  const builds = buildPaths(root, directory, "devcontainer");
  const run = async (dependencies: readonly NativeDependencyMount[] = []) => {
    const mapUser = process.platform === "linux" && dependencies.length > 0;
    const temporary = sharedPin || offline ? mkdtempSync(join(tmpdir(), "workbench-container-config-")) : undefined;
    let baseTag: string | undefined;
    const cacheSession =
      preparation || dependencies.some(({ readOnly }) => !readOnly)
        ? `workbench.dependency-session=${randomUUID()}`
        : undefined;
    const dockerPath = execution.WORKBENCH_CI_DOCKER;
    const docker = dockerPath ? ["--docker-path", dockerPath] : [];
    let started = false;
    let failure: unknown;
    try {
      const override: string[] = [];
      if (temporary) {
        if (process.platform === "win32")
          throw new Error(
            "Shared installations in Linux Dev Containers require WSL 2; install and run Workbench inside that Linux environment",
          );
        if (!configured.configuration) throw new Error("Dev Container CLI did not return its parsed configuration");
        if (mapUser && offline) {
          // BuildKit needs a local name for the base of the upstream UID-adjustment layer.
          const tag = `workbench-devcontainer-base:${randomUUID()}`;
          execute("docker", ["image", "tag", offline.image, tag], { env, capture: true });
          baseTag = tag;
        }
        const path = join(temporary, "devcontainer.json");
        writeFileSync(
          path,
          JSON.stringify({
            ...configured.configuration,
            ...(offline
              ? {
                  build: undefined,
                  image: baseTag ?? offline.image,
                  updateRemoteUserUID: mapUser,
                  workspaceMount: `source=${root},target=${(configured.configuration as { workspaceFolder?: string }).workspaceFolder ?? "/workbench"},type=bind`,
                }
              : {}),
            mounts: [
              ...(configured.configuration.mounts ?? []),
              ...(sharedPin ? [`type=bind,source=${distribution},target=${distribution},readonly`] : []),
              ...dependencies.map(({ source, guest, readOnly }) => {
                devContainerMountPath(source);
                return `type=bind,source=${source},target=${guest}${readOnly ? ",readonly" : ""}`;
              }),
            ],
          }),
        );
        override.push("--override-config", path);
      }
      const rehearsal = currentExecutionEnvironment().WORKBENCH_CI_DOCKER !== undefined;
      const ci = rehearsal || currentExecutionEnvironment().GITHUB_ACTIONS === "true";
      const caches = offline
        ? []
        : ci
          ? [...new Set([userDirectory("cache"), userDirectory("data")])]
          : builds.external
            ? [resolve(builds.roots, ".."), resolve(builds.dependencyRoots, ".."), builds.pnpmStore]
            : [];
      const runtime = [
        ...Object.entries(policyExecutionEnvironment(root)).flatMap(([name, value]) => [
          "--remote-env",
          `${name}=${String(value)}`,
        ]),
        ...forwardedCIEnvironment(ci && !offline ? env : executionEnvironment(root)),
        ...(sharedPin ? ["--remote-env", "WORKBENCH_DISTRIBUTION_MATERIALIZED=1"] : []),
        ...(dependencies.some(({ readOnly }) => readOnly)
          ? [
              "--remote-env",
              "GOPROXY=off",
              "--remote-env",
              "CARGO_NET_OFFLINE=true",
              "--remote-env",
              "UV_OFFLINE=1",
              "--remote-env",
              "npm_config_offline=true",
              "--remote-env",
              "PNPM_CONFIG_OFFLINE=true",
            ]
          : []),
      ];
      if (sharedPin) devContainerMountPath(distribution);
      for (const cache of caches) {
        devContainerMountPath(cache);
        mkdirSync(cache, { recursive: true, mode: 0o700 });
      }
      const labels =
        dependencies.length || cacheSession
          ? [
              "--id-label",
              `devcontainer.local_folder=${root}`,
              "--id-label",
              `devcontainer.config_file=${configuration}`,
              ...(cacheSession
                ? ["--id-label", cacheSession]
                : [
                    "--id-label",
                    `workbench.dependencies=${createHash("sha256")
                      .update(JSON.stringify([offline?.image, dependencies]))
                      .digest("hex")}`,
                  ]),
            ]
          : [];
      const args = [
        cli,
        "up",
        ...docker,
        ...labels,
        ...runtime,
        "--log-format",
        "json",
        "--workspace-folder",
        root,
        "--config",
        configuration,
        ...override,
        ...caches.flatMap((cache) => ["--mount", `type=bind,source=${cache},target=${cache}`]),
      ];
      // CLI logs go to stderr; stdout is its machine-readable result.
      started = true;
      const result = JSON.parse(await containerStartup("node", args, env)) as {
        outcome?: string;
        containerId?: string;
        remoteWorkspaceFolder?: string;
      };
      if (result.outcome !== "success" || !result.remoteWorkspaceFolder?.startsWith("/"))
        throw new Error("Dev Container CLI did not report a successful workspace");
      if (!result.containerId) throw new Error("Dev Container CLI did not report its container ID");
      const mounts = JSON.parse(
        execute("docker", ["inspect", "--format", "{{json .Mounts}}", result.containerId], { env, capture: true }),
      ) as { Source?: string; Destination?: string; RW?: boolean }[];
      if (offline) {
        const actual = JSON.parse(
          execute("docker", ["inspect", "--format", "{{json .}}", result.containerId], { env, capture: true }),
        ) as { Image: string };
        if (actual.Image !== offline.image) {
          const imageLayers = (image: string) =>
            JSON.parse(
              execute("docker", ["image", "inspect", "--format", "{{json .RootFS.Layers}}", image], {
                env,
                capture: true,
              }),
            ) as string[];
          const base = mapUser ? imageLayers(offline.image) : [];
          const derived = mapUser ? imageLayers(actual.Image) : [];
          if (
            !base.length ||
            derived.length !== base.length + 1 ||
            base.some((layer, index) => layer !== derived[index])
          )
            throw new Error(
              "Existing Dev Container does not use the prepared image; preserve active work and reopen it explicitly",
            );
        }
        if (
          mounts.some(
            (mount) =>
              !(mount.Source === root && mount.Destination === result.remoteWorkspaceFolder) &&
              !(sharedPin && mount.Source === distribution && mount.Destination === distribution && !mount.RW) &&
              !dependencies.some(
                ({ source, guest, readOnly }) =>
                  source === mount.Source && guest === mount.Destination && mount.RW === !readOnly,
              ),
          )
        )
          throw new Error(
            "Offline Dev Container has unexpected host mounts; preserve active work and reopen it explicitly",
          );
      }
      if (
        dependencies.some(
          ({ source, guest, readOnly }) =>
            !mounts.some((mount) => source === mount.Source && guest === mount.Destination && mount.RW === !readOnly),
        )
      )
        throw new Error(
          "Existing Dev Container has a different dependency cache; reopen it with the selected cache mode",
        );
      if (
        caches.some(
          (cache) => !mounts.some((mount) => mount.Source === cache && mount.Destination === cache && mount.RW),
        )
      )
        throw new Error(
          "existing Dev Container lacks the selected build-cache mount; finish active work and rebuild the container before retrying",
        );
      if (
        sharedPin &&
        !mounts.some((mount) => mount.Source === distribution && mount.Destination === distribution && !mount.RW)
      )
        throw new Error(
          "existing Dev Container lacks the exact Workbench distribution mount; rebuild it before retrying",
        );
      const remoteRoot = result.remoteWorkspaceFolder;
      const remoteDirectory = posix.join(remoteRoot, subdirectory.split(sep).join("/"));
      const remoteDistribution = sharedPin
        ? distribution.split(sep).join("/")
        : posix.join(remoteRoot, distributionDirectory.split(sep).join("/"));
      const invocation = [
        cli,
        "exec",
        ...docker,
        "--container-id",
        result.containerId,
        ...runtime,
        "--workspace-folder",
        root,
        "--config",
        configuration,
        ...override,
        "--remote-env",
        `WORKBENCH_PROJECT_ROOT=${remoteRoot}`,
        "--remote-env",
        "WORKBENCH_DEVCONTAINER=1",
        "--remote-env",
        `WORKBENCH_STORAGE_EXTERNAL=${String(offline ? false : builds.external)}`,
        ...(offline ? [] : ["--remote-env", `WORKBENCH_STORAGE_ROOT=${builds.storageRoot}`]),
        "--remote-env",
        `WORKBENCH_CONTAINER_CHECKOUT=${builds.identity.checkout}`,
        "--remote-env",
        `WORKBENCH_PROFILE_CONTEXT=${profile?.name ?? ""}`,
        "--remote-env",
        "WORKBENCH_WORKSPACE_CONTEXT=devcontainer",
        "--",
        "node",
        posix.join(remoteDistribution, "bin/workbench.mjs"),
        ...(builder === "native" ? ["native-exec"] : ["managed-exec", builder]),
        remoteDirectory,
        "--",
        ...command,
      ];
      if (!cacheSession || process.stdin.isTTY) {
        execute("node", invocation, { env });
      } else {
        const cancellation = processCancellation();
        const owner = ciProcessOwner();
        try {
          const outcome = await runOwnedChild("node", invocation, {
            cwd: process.cwd(),
            env,
            signal: cancellation.signal,
            ...(owner ? { owner } : {}),
            stopDescendantsOnExit: true,
            inheritInput: true,
            inheritOutput: true,
          });
          cancellation.signal.throwIfAborted();
          const failure = processFailure("Execute Dev Container command", outcome);
          if (failure) throw failure;
        } finally {
          cancellation.close();
        }
      }
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await settleCleanup(
        [
          () => {
            if (!started || !cacheSession) return;
            const command = dockerPath ?? "docker";
            const owned = execute(
              command,
              ["ps", "--all", "--quiet", "--no-trunc", "--filter", `label=${cacheSession}`],
              {
                env,
                capture: true,
                timeout: 30_000,
              },
            )
              .trim()
              .split(/\s+/)
              .filter(Boolean);
            if (owned.some((id) => !/^[a-f0-9]{64}$/.test(id)))
              throw new Error("Invalid dependency session container identity");
            if (owned.length)
              execute(command, ["container", "rm", "--force", "--volumes", ...owned], {
                env,
                capture: true,
                timeout: 30_000,
              });
          },
          () => {
            if (baseTag) execute("docker", ["image", "rm", baseTag], { env, capture: true });
          },
          () => {
            if (temporary) rmSync(temporary, { recursive: true, force: true });
          },
        ],
        failure,
      );
    }
  };
  if (!profile?.dependency_cache || !offline) return run();
  const readOnly = profile.dependency_cache === "read-only" && !preparation;
  const identity = {
    ...builds.identity,
    checkout,
    fingerprint: createHash("sha256")
      .update(JSON.stringify(["devcontainer-dependencies-v2", offline.image, builds.identity.fingerprint]))
      .digest("hex")
      .slice(0, 24),
  };
  const { storageRoot } = builds;
  const dependencies = join(
    buildStorageRoots(storageRoot, identity).dependencyRoots,
    `devcontainer-${identity.fingerprint}`,
  );
  if (readOnly && !existsSync(dependencies))
    throw new Error("Host dependency cache is missing; run workbench prepare for this profile");
  await withBuildUse({ identity }, (owner) =>
    withCIProcessOwner(owner, () =>
      withCacheLock(dependencies, async () => {
        if (readOnly) {
          readBuildGeneration(storageRoot, dependencies, "dependencies", identity);
          requirePreparedDependencyCache(dependencies);
        } else {
          prepareBuildDependencies({ dependencies, identity, storageRoot });
          invalidateDependencyPreparation(dependencies, preparation);
        }
        await run(devcontainerDependencyMounts(dependencies, readOnly, builder !== "native"));
        if (preparation) noteDependencyPreparation(dependencies, preparation);
      }),
    ),
  );
}

export function devcontainerCommand(root: string, directory: string, command: string[]): string[] {
  devcontainerConfig(root);
  if (currentExecutionEnvironment().WORKBENCH_DEVCONTAINER === "1") return command;
  const distribution = distributionRoot(root);
  containerCLI(distribution);
  return [
    process.execPath,
    join(distribution, "bin/workbench.mjs"),
    "devcontainer-exec",
    root,
    directory,
    "--",
    ...command,
  ];
}

/** The upstream Dev Container CLI splits mount arguments on commas without decoding Docker CSV. */
function devContainerMountPath(path: string) {
  if (/[",]/.test(path))
    throw new Error(`Dev Container CLI mount paths cannot contain commas or double quotes: ${path}`);
}
