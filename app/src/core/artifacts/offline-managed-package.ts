import { mkdtempSync, rmSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { materializeDistribution } from "../distribution/runtime-distribution.js";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import { CILifecycle, ciProcessOwner, executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { builderExecutionResources, executionEnvironment } from "../execution/environments/execution-resources.js";
import { currentExecutionEnvironment } from "../execution/environments/execution-context.js";
import {
  builderDirectory,
  managedProfileOwner,
  managedStoreDirectory,
  PreparationStore,
} from "../execution/environments/managed/managed-contract.mjs";
import { distributionRoot } from "../projects/project-context.js";
import { gitBytes } from "../git/git-snapshot.js";
import { ownedPath } from "../runtime/paths.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { selectPreparationStore } from "./preparation-store.js";
import { restoredProfileDirectory } from "../execution/environments/managed/profile-transfer.mjs";
import { offlineProfile, offlineInputs, imageRootsForProfile } from "./offline-inputs.js";
import { type StoreVerification, definition, runImage } from "./offline-container.js";
import { withOfflineProfileLock } from "./offline-profile-lock.js";

/** Build in the prepared store. Package verification still runs independently on the host. */
export async function runPreparedManagedPackage(
  root: string,
  builder: "nix" | "guix",
  name: string,
  image: string,
  directory: string,
  output: string,
  command: (workspace: string) => string[],
): Promise<void> {
  const profile = offlineProfile(root, name);
  if (profile.builder !== builder) throw new Error(`${builder} release packaging requires a matching toolchain image`);
  const path = relative(root, directory) || ".";
  if (!imageRootsForProfile(root, profile).includes(path))
    throw new Error(`Prepared profile '${name}' does not cover '${path}'`);
  const config = await definition(root, profile, root);
  console.log(`Build ${builder} release with prepared image ${image} (${name}).`);
  await runImage(root, profile, config, image, root, {
    command: command(config.workspaceFolder ?? "/workbench"),
    distributionMount: distributionRoot(root),
    packageRoot: { path, builder },
    network: "bridge",
    reports: output,
    stderr: true,
  });
}

function runStoreArchive(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  bootstrapImage: string,
  source: string,
  storeArchive: StoreVerification,
  shell?: { path: string; command: string[]; signal: AbortSignal },
) {
  const guestHome = "/tmp/workbench-home";
  const cache = `${guestHome}/cache`;
  const env = {
    HOME: guestHome,
    WORKBENCH_ENVIRONMENTS: restoredProfileDirectory,
    WORKBENCH_CACHE_HOME: cache,
    WORKBENCH_DATA_HOME: `${guestHome}/data`,
    WORKBENCH_STATE_HOME: `${guestHome}/state`,
    WORKBENCH_STORAGE_ROOT: cache,
    WORKBENCH_STORAGE_EXTERNAL: "true",
    XDG_CACHE_HOME: `${cache}/xdg`,
    XDG_CONFIG_HOME: `${guestHome}/config`,
    XDG_STATE_HOME: `${guestHome}/state`,
    CARGO_HOME: `${cache}/cargo`,
    RUSTUP_HOME: `${cache}/rustup`,
    GOCACHE: `${cache}/go-build`,
    GOMODCACHE: `${cache}/go-mod`,
    npm_config_cache: `${cache}/npm`,
    PIP_CACHE_DIR: `${cache}/pip`,
    UV_CACHE_DIR: `${cache}/uv`,
    UV_PYTHON_INSTALL_DIR: `${cache}/uv-python`,
    WORKBENCH_MAVEN_REPOSITORY: `${cache}/maven`,
    WORKBENCH_COMPOSER_CACHE: `${cache}/composer`,
    ...(storeArchive.expected.builder === "nix" ? { NIX_REMOTE: "daemon" } : {}),
  };
  const shared = {
    architecture: storeArchive.expected.architecture,
    env,
    storeArchive,
    stderr: true,
  };
  if (!shell)
    return runImage(
      root,
      profile,
      { workspaceFolder: "/workspace", remoteUser: "1000:1000" },
      bootstrapImage,
      source,
      shared,
    );
  const uid = process.getuid?.(),
    gid = process.getgid?.();
  if (!uid || gid === undefined) throw new Error("Open a managed archive shell as a non-root Linux user");
  const contains = (directory: string, path: string) => {
    const name = relative(directory, path);
    return name === "" || (!isAbsolute(name) && name !== ".." && !name.startsWith("../"));
  };
  const metadata = [
    ...new Set(
      ["--git-common-dir", "--git-dir"].map((name) =>
        gitBytes(root, ["rev-parse", "--path-format=absolute", name])
          .toString()
          .replace(/\r?\n$/, ""),
      ),
    ),
  ].filter((directory) => !contains(root, directory));
  const gitDirectories = metadata.filter(
    (directory) => !metadata.some((parent) => directory !== parent && contains(parent, directory)),
  );
  return runImage(root, profile, { workspaceFolder: root }, bootstrapImage, source, {
    ...shared,
    env: {
      ...env,
      ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
      ...(process.env.COLORTERM ? { COLORTERM: process.env.COLORTERM } : {}),
    },
    distributionMount: distributionRoot(root),
    command: [
      "node",
      "{workbench}/bin/workbench.mjs",
      "shell",
      "--environment",
      profile.builder,
      "--path",
      shell.path,
      "--",
      ...shell.command,
    ],
    session: { user: `${String(uid)}:${String(gid)}`, gitDirectories, signal: shell.signal },
  });
}

/** Check the archive against a disposable store, fresh source and private build caches. */
export async function verifyStoreArchive(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  bootstrapImage: string,
  source: string,
  storeArchive: StoreVerification,
) {
  await runStoreArchive(root, profile, bootstrapImage, source, storeArchive);
}

/** Use the imported store on the live checkout without changing its ownership. */
export function openStoreArchiveShell(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  bootstrapImage: string,
  storeArchive: StoreVerification,
  path: string,
  command: string[],
  signal: AbortSignal,
) {
  return runStoreArchive(root, profile, bootstrapImage, root, storeArchive, { path, command, signal });
}

export async function executeManagedPreparation(
  root: string,
  source: string,
  profile: ReturnType<typeof offlineProfile>,
  architecture: string,
  inputs: string,
  options: {
    destination: string;
    archive?: boolean;
    preparationResult?: string;
    refreshBootstrap?: boolean;
    signal: AbortSignal;
  },
  env: NodeJS.ProcessEnv,
) {
  const store = await selectPreparationStore(profile.builder, root);
  if (options.refreshBootstrap && store !== PreparationStore.Managed)
    throw new Error("Only managed Guix preparation supports --refresh-bootstrap");
  const distribution = materializeDistribution(root, source, "");
  const [command, ...args] = (profile.offline.prepare ?? []).map((part) =>
    part.replaceAll("{image}", options.destination).replaceAll("{workbench}", distribution),
  );
  if (!command) throw new Error("Managed preparation requires a command");
  const allocation = builderExecutionResources(root);
  const cache = userDirectory("cache");
  const managed = store === PreparationStore.Managed;
  const checkout = currentExecutionEnvironment().WORKBENCH_CONTAINER_CHECKOUT ?? root;
  const lock = managed
    ? managedStoreDirectory(cache, profile.builder)
    : builderDirectory(cache, checkout, profile.builder);
  if (managed) ownedPath(cache, `managed-stores/${profile.builder}`);
  await withCacheLock(
    lock,
    () =>
      executeCI(command, args, {
        cwd: source,
        stderr: options.archive ?? false,
        env: {
          ...env,
          WORKBENCH_PROJECT_ROOT: source,
          WORKBENCH_DISTRIBUTION_ROOT: distribution,
          WORKBENCH_PREPARATION_OWNER: managedProfileOwner(checkout, profile.name),
          WORKBENCH_PREPARATION_OPERATION: ciProcessOwner()?.resourceToken,
          WORKBENCH_PREPARATION_PROFILE: managed && !options.archive ? profile.name : undefined,
          WORKBENCH_PREPARATION_STORE: store,
          WORKBENCH_REFRESH_GUIX_BOOTSTRAP: options.refreshBootstrap ? "1" : undefined,
          WORKBENCH_PREPARATION_RESULT: managed ? options.preparationResult : undefined,
          WORKBENCH_CONTAINER_CHECKOUT: checkout,
          WORKBENCH_LOCAL_CONFIG_ROOT: checkout,
          WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          WORKBENCH_IMAGE_INPUTS: inputs,
          WORKBENCH_IMAGE_ARCHITECTURE: architecture,
          WORKBENCH_ARTIFACT_KIND: profile.offline.kind,
          WORKBENCH_MANAGED_PROFILE_EXPORT: options.archive ? "1" : undefined,
          WORKBENCH_MANAGED_CORES: String(allocation.cores),
          WORKBENCH_MANAGED_JOBS: String(allocation.maxJobs),
          WORKBENCH_IMAGE_ROOTS: profile.offline.paths ? JSON.stringify(profile.offline.paths) : undefined,
        },
      }),
    undefined,
    options.signal,
    {
      waitForLiveOwner: true,
      onAbandoned() {
        throw new Error(
          `Abandoned ${profile.builder} preparation lock: ${lock}.lock. Inspect it with 'workbench development locks ${profile.name}'.`,
        );
      },
    },
  );
}

/** Export native store data using the same source snapshot, authority, and locks as image preparation. */
export async function prepareStoreArchive(root: string, name: string, architecture: string, destination: string) {
  if (process.platform !== "linux" || architecture !== process.arch)
    throw new Error("Managed archive preparation requires the target Linux host");
  const profile = offlineProfile(root, name);
  if (profile.builder === "native" || !profile.offline.prepare)
    throw new Error(`'${name}' does not declare managed store preparation`);
  return withOfflineProfileLock(root, name, architecture, async () => {
    const inputs = offlineInputs(root, profile, architecture);
    const temporary = mkdtempSync(join(cacheScratchRoot(), "workbench-store-export-"));
    const lifecycle = new CILifecycle();
    try {
      const source = join(temporary, "source");
      await snapshotCIProject(root, source, lifecycle);
      await lifecycle.checkpoint();
      if (offlineInputs(source, profile, architecture) !== inputs)
        throw new Error("Profile inputs changed during archive preparation");
      const env = currentExecutionEnvironment();
      await executeManagedPreparation(
        root,
        source,
        profile,
        architecture,
        inputs,
        { destination, archive: true, signal: lifecycle.signal },
        {
          ...env,
          PATH: [dirname(process.execPath), env.PATH ?? ""].join(delimiter),
          ...executionEnvironment(root),
        },
      );
      await lifecycle.checkpoint();
      if (offlineInputs(root, offlineProfile(root, name), architecture) !== inputs)
        throw new Error("Profile inputs changed during archive preparation");
    } finally {
      lifecycle.close();
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}
