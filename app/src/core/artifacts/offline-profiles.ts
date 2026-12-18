import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { ImageBuildReporter } from "./image-build-progress.js";
import { delimiter, dirname, isAbsolute, join, relative } from "node:path";
import { settleCleanup, UserFacingError } from "../diagnostics/diagnostic-errors.mjs";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  writeDiagnosticText,
} from "../diagnostics/diagnostics.mjs";
import { materializeDistribution } from "../distribution/runtime-distribution.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import {
  CILifecycle,
  ciProcessOwner,
  executeCI,
  withCIProcessOwner,
  withCIScratch,
} from "../execution/ci/support/ci-lifecycle.mjs";
import { builderExecutionResources, executionEnvironment } from "../execution/environments/execution-resources.js";
import { currentExecutionEnvironment } from "../execution/environments/execution-context.js";
import {
  builderDirectory,
  managedProfileOwner,
  managedStoreDirectory,
  managedStorePin,
  type ManagedStorePin,
  PreparationStore,
} from "../execution/environments/managed/managed-contract.mjs";
import { readConfig } from "../projects/project-configuration.js";
import { distributionRoot } from "../projects/project-context.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { explainImageInputs, inputManifestDigest } from "./image-input-explanation.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { gitBytes } from "../git/git-snapshot.js";
import { ownedPath } from "../runtime/paths.js";
import { otherImageClaims, preparedImageRecord, storePinForImage } from "./local-images.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { completeManagedPreparation } from "../storage/managed-preparation.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { acquireRegistryImage } from "../toolchains/acquisition/image-acquisition.mts";
import { verifyPublishedImage } from "./oci-signatures.js";
import { hasPublisherSigningPolicy } from "./publisher-signatures.mts";
import { currentBuildkitCacheKeys, withProjectBuilder } from "./buildkit.js";
import { imageReference } from "./container-references.js";
import { containerStartup } from "./container-startup.js";
import {
  imageDigest as imageId,
  ImagePreparation,
  imageProfileLock,
  imageProfileMaintenanceLock,
  imageAcceptanceReceipt,
  imageTagLock,
  RegistryAvailability,
  type OfflineImageState,
} from "./image-contract.js";
import { profileRequiresBinfmt } from "./image-emulation.js";
import { finalizeImage } from "./image-finalization.js";
import { acceptImageTag, publishVerifiedImage } from "./image-publication.js";
import { autoPrunePreparedImages } from "./image-retention.js";
import { selectPreparationStore, withPreparationActivity } from "./preparation-store.js";
import { recoverAbandonedPreparation } from "./development-locks.js";
import { registryImageDigest } from "./registry-images.js";
import {
  inspectPreparedImages,
  preparedImageSource,
  recordPreparedImage,
  registryImageStatus,
} from "./prepared-images.js";
import type { DevelopmentProfile } from "./profile-schema.js";
import { type PreparedImageReceipt as Receipt } from "./prepared-image-receipt.js";
import { restoredProfileDirectory } from "../execution/environments/managed/profile-transfer.mjs";
import {
  offlineProfile,
  offlineInputManifest,
  offlineInputs,
  offlineReceiptPath,
  preparedOfflineProfile,
  readPreparedReceipt,
  executionEvidence,
  offlineImageReference,
  imageReferenceForInputs,
  offlineCandidateReference,
  imageRootsForProfile,
} from "./offline-inputs.js";
import {
  type StoreVerification,
  devcontainerCLI,
  definition,
  assertNativeDockerHost,
  runImage,
} from "./offline-container.js";
import { verifyQualificationCurrent, qualifyPreparedCandidate } from "./offline-qualification.js";
export {
  offlineProfile,
  offlineInputManifest,
  offlineInputs,
  offlineReceiptPath,
  preparedOfflineProfile,
  offlineImageReference,
  imageReferenceForInputs,
  offlineCandidateReference,
} from "./offline-inputs.js";
export {
  validateOfflineDefinition,
  preparedProfileSharesHostIdentity,
  preparedProfileExecution,
} from "./offline-container.js";
export { locallyQualifiedImage } from "./offline-qualification.js";
export { withPreparedProfile } from "./prepared-workspace.js";

export function withOfflineProfileLock<T>(
  root: string,
  name: string,
  architecture: string,
  action: () => Promise<T>,
  checkout = root,
): Promise<T> {
  offlineProfile(root, name);
  const path = imageProfileLock(checkout, name, architecture),
    activity = `${path}.activity`;
  const cancellation = new CILifecycle();
  return withPreparationActivity(
    path,
    activity,
    async (owner) => {
      // Maintenance takes architecture operation locks first; it never races active preparation or publication.
      await withCacheLock(
        imageProfileMaintenanceLock(checkout, name),
        () => Promise.resolve(),
        undefined,
        cancellation.signal,
      );
      return withCIProcessOwner(owner, action);
    },
    {
      dockerPreparation: true,
      signal: cancellation.signal,
      ...(checkout === root
        ? {
            onAbandoned: (digest) => {
              recoverAbandonedPreparation(root, name, architecture, digest);
            },
          }
        : {}),
    },
  ).finally(() => {
    cancellation.close();
  });
}

function workingBuilderCaches(root: string): string[] | undefined {
  try {
    return currentBuildkitCacheKeys(root);
  } catch (error) {
    try {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.Command,
        DiagnosticOutcome.Unavailable,
        { command: "record builder cache requirements" },
        error,
      );
    } catch {
      /* Optional retention evidence preserves caches on failure. */
    }
    return undefined;
  }
}

function maintainPreparedImages(root: string, checkout = root): Promise<void> {
  return autoPrunePreparedImages(
    checkout,
    (architecture = process.arch) =>
      new Map(
        (readConfig(root).development?.profiles ?? [])
          .filter((profile) => profile.offline)
          .map((profile) => [profile.name, offlineInputs(root, profile, architecture)]),
      ),
  );
}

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

async function executeManagedPreparation(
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

/** Acquire a dependency image, then establish or reuse evidence for the frozen source without network or host caches. */
export async function prepareOfflineProfile(
  root: string,
  name: string,
  options: {
    build?: boolean;
    pullOnly?: boolean;
    fresh?: boolean;
    refreshBootstrap?: boolean;
    architecture?: string;
    assembleOnly?: boolean;
    allowHostedBuild?: boolean;
    checkout?: string;
  } = {},
): Promise<void> {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch))
    throw new Error("Offline preparation requires a Linux x64 or ARM64 host; use WSL 2 on Windows");
  const architecture = options.architecture ?? process.arch;
  if (!["x64", "arm64"].includes(architecture)) throw new Error("Image architecture must be x64 or arm64");
  const profile = offlineProfile(root, name);
  const checkout = options.checkout ?? root;
  const build = [options.build, options.refreshBootstrap].includes(true);
  if (options.refreshBootstrap && (profile.builder !== "guix" || !profile.offline.prepare))
    throw new Error("Only managed Guix preparation supports --refresh-bootstrap");
  const emulated = architecture !== process.arch;
  if (emulated && profileRequiresBinfmt(architecture))
    throw new Error(
      "Foreign image preparation requires enabled binfmt_misc with a persistent F-flag emulator for the selected architecture",
    );
  await maintainPreparedImages(root, checkout);
  const hosted = [process.env.CI, process.env.GITHUB_ACTIONS, process.env.GITLAB_CI].some(
    (value) => value && value !== "false" && value !== "0",
  );
  const pullOnly =
    options.pullOnly === true ||
    (hosted &&
      !emulated &&
      !options.assembleOnly &&
      !options.allowHostedBuild &&
      ["nix", "guix"].includes(profile.builder));
  if (pullOnly && build) throw new Error("Registry-only preparation cannot build locally");
  if (pullOnly && !profile.offline.registry)
    throw new Error(`Registry-only preparation requires offline.registry for '${name}'`);
  const path = offlineReceiptPath(checkout, name, architecture);
  await withOfflineProfileLock(
    root,
    name,
    architecture,
    async () => {
      const inputs = offlineInputs(root, profile, architecture);
      const accepting = imageAcceptanceReceipt(path);
      if (!build && !options.fresh && !options.assembleOnly && existsSync(accepting)) {
        let pending: Receipt | undefined;
        try {
          const candidate = readPreparedReceipt(accepting, name, inputs, architecture);
          const image = await executeCI("docker", ["image", "inspect", "--format", "{{.Id}}", candidate.image], {
            capture: true,
          });
          if (image.trim() === candidate.image) pending = candidate;
        } catch {
          // Lost images or superseded inputs require normal qualification.
        }
        if (pending) {
          await acceptImageTag(
            checkout,
            name,
            imageReferenceForInputs(checkout, profile, inputs, architecture),
            pending,
            path,
          );
          console.log(`Recovered prepared image for ${name}: ${pending.image}.`);
          return;
        }
      }
      let previous: Receipt | undefined;
      try {
        previous = preparedOfflineProfile(root, profile, architecture, checkout);
      } catch {
        /* Missing or uncertain evidence requires fresh execution. */
      }
      devcontainerCLI(root);
      return withCIScratch(cacheScratchRoot(), "workbench-offline", async (temporary) => {
        const lifecycle = new CILifecycle();
        const tag = `workbench-offline:prepare-${randomUUID()}`;
        let staging: "absent" | "building" | "built" = "absent";
        let failure: unknown;
        let storePin: ManagedStorePin | undefined;
        let progress: ImageBuildReporter | undefined;
        try {
          progress = new ImageBuildReporter(root, name, profile.builder, architecture);
          const source = join(temporary, "source");
          await snapshotCIProject(root, source, lifecycle);
          await lifecycle.checkpoint();
          if (offlineInputs(source, profile, architecture) !== inputs)
            throw new Error("Offline inputs changed during preparation; preserving the previous profile");
          const config = await definition(root, profile, source);
          if (options.refreshBootstrap && config.image)
            throw new Error("Only managed Guix preparation supports --refresh-bootstrap");
          const { cli, env } = devcontainerCLI(root);
          const platform = `linux/${architecture === "x64" ? "amd64" : "arm64"}`;
          const reference = imageReferenceForInputs(checkout, profile, inputs, architecture);
          progress.set("acquire");
          staging = "building";
          const acquired =
            !build &&
            (await stagePreparedTag(root, profile, reference, tag, architecture, inputs, pullOnly, lifecycle));
          staging = acquired ? "built" : "absent";
          if (acquired) {
            const labels = JSON.parse(
              await executeCI("docker", ["image", "inspect", "--format", "{{json .Config.Labels}}", tag], {
                capture: true,
              }),
            ) as Record<string, string> | null;
            if (labels?.["org.workbench.inputs"] !== inputs)
              throw new Error("Prepared image input label does not match this configuration");
          } else if (config.image) await acquireRegistryImage(config.image, { platform, quiet: false });
          else if (profile.offline.prepare) {
            progress.set("build");
            const preparationResult = join(temporary, "store-pin.json");
            staging = "building";
            await executeManagedPreparation(
              root,
              source,
              profile,
              architecture,
              inputs,
              {
                destination: tag,
                preparationResult,
                refreshBootstrap: options.refreshBootstrap ?? false,
                signal: lifecycle.signal,
              },
              env,
            );
            staging = "built";
            if (existsSync(preparationResult)) {
              storePin = managedStorePin(
                JSON.parse(readBoundedFile(preparationResult, 64 * 1024, "managed store preparation").toString("utf8")),
              );
              if (profile.builder !== storePin.builder)
                throw new Error("Image preparation reported a different store manager");
            }
          } else {
            staging = "building";
            progress.set("build");
            await withProjectBuilder(
              root,
              (client) =>
                containerStartup(
                  "node",
                  [
                    cli,
                    "build",
                    "--docker-path",
                    client.docker,
                    "--platform",
                    platform,
                    "--workspace-folder",
                    source,
                    "--config",
                    ownedPath(source, profile.container_config ?? ""),
                    "--image-name",
                    tag,
                  ],
                  { ...env, ...client.env },
                  progress?.native,
                ),
              lifecycle.signal,
            );
            staging = "built";
          }
          const candidate = offlineCandidateReference(checkout, name, inputs, architecture);
          progress.set("assemble");
          const output = !acquired || options.assembleOnly ? candidate : reference;
          if (!acquired) {
            const sourceURL = preparedImageSource(root);
            await finalizeImage(config.image ?? tag, output, {
              "org.workbench.inputs": inputs,
              "org.workbench.builder": profile.builder,
              "org.workbench.architecture": architecture,
              "org.workbench.preparation-host": `linux-${process.arch}`,
              "org.workbench.preparation-method": emulated ? "binfmt" : "native",
              ...(sourceURL ? { "org.opencontainers.image.source": sourceURL } : {}),
            });
          } else if (output === candidate) {
            await executeCI("docker", ["tag", tag, output]);
          }
          const image = (
            await executeCI(
              "docker",
              ["image", "inspect", "--format", "{{.Id}}", output === reference ? tag : output],
              {
                capture: true,
              },
            )
          ).trim();
          if (!imageId.test(image)) throw new Error("Build did not produce an immutable image ID");
          storePin ??= storePinForImage(checkout, name, reference, image, inputs);
          if (output === candidate) {
            recordPreparedImage(checkout, name, output, {
              image,
              inputs,
              platform: `linux-${architecture}`,
              assembled: new Date().toISOString(),
              ...(storePin ? { storePin } : {}),
            });
            if (storePin)
              completeManagedPreparation({
                checkout,
                profile: name,
                architecture,
                inputs,
                builder: storePin.builder,
                key: storePin.key,
              });
          }
          if (options.assembleOnly) {
            console.log(
              `Assembled ${name} for linux-${architecture}: ${image}. Offline verification is required before publication.`,
            );
            return;
          }
          await lifecycle.checkpoint();
          const fresh = join(temporary, "verification");
          progress.set("verify");
          const { reuse, qualification, verification, inputManifest } = await qualifyPreparedCandidate(
            root,
            profile,
            fresh,
            architecture,
            { image, inputs },
            { lifecycle, previous: !hosted && !options.fresh && !options.build ? previous : undefined },
          );
          const receipt: Receipt = {
            version: 1,
            profile: name,
            inputs,
            inputManifest,
            image,
            platform: `linux-${architecture}`,
            verified: reuse && previous ? previous.verified : new Date().toISOString(),
            qualification,
            ...executionEvidence(architecture),
            ...(storePin ? { storePin } : {}),
            builderCaches: reuse && previous?.builderCaches ? previous.builderCaches : workingBuilderCaches(root),
            ...(verification ? { verification } : {}),
            ...(previous?.image === image &&
            typeof previous.published === "string" &&
            /^[^\s@]+@sha256:[a-f0-9]{64}$/.test(previous.published)
              ? { published: previous.published }
              : {}),
          };
          mkdirSync(dirname(path), { recursive: true });
          await acceptImageTag(checkout, name, reference, receipt, path);
          if (output === candidate) await executeCI("docker", ["image", "rm", candidate]);
          console.log(
            `Prepared ${name}: ${image}; ${reuse ? "matching offline verification reused" : "fresh offline build passed"}.`,
          );
        } catch (error) {
          failure = error;
          throw error;
        } finally {
          progress?.close();
          await settleCleanup(
            [
              async () => {
                if (
                  staging === "built" ||
                  (staging === "building" &&
                    (
                      await executeCI("docker", ["image", "ls", "--quiet", "--filter", `reference=${tag}`], {
                        capture: true,
                      })
                    ).trim())
                )
                  await executeCI("docker", ["image", "rm", tag]);
              },
              () => {
                lifecycle.close();
              },
            ],
            failure,
          );
        }
      });
    },
    checkout,
  );
  await maintainPreparedImages(root, checkout);
}

export async function verifyOfflineProfile(
  root: string,
  name: string,
  image?: string,
  architecture: string = process.arch,
  transfer?: { inputs: string; load: () => Promise<string | void> },
): Promise<void> {
  await withOfflineProfileLock(root, name, architecture, async () => {
    let imageToVerify = image;
    if (transfer) {
      if (!image || offlineInputs(root, offlineProfile(root, name), architecture) !== transfer.inputs)
        throw new Error("Prepared image inputs differ from the current profile; transfer a matching image");
      if (architecture !== process.arch && profileRequiresBinfmt(architecture))
        throw new Error("Foreign image verification requires enabled binfmt_misc with a persistent F-flag emulator");
      await assertNativeDockerHost();
      const loaded = await transfer.load();
      if (loaded) imageToVerify = loaded;
    }
    const profile = offlineProfile(root, name);
    const inputs = offlineInputs(root, profile, architecture);
    const candidate = offlineCandidateReference(root, name, inputs, architecture);
    const assembled = preparedImageRecord(root, candidate);
    if (!imageToVerify && assembled?.image) {
      const images = await executeCI(
        "docker",
        ["image", "ls", "--no-trunc", "--quiet", "--filter", `reference=${candidate}`],
        { capture: true },
      );
      if (images.trim() === assembled.image) imageToVerify = assembled.image;
    }
    if (!imageToVerify) {
      const reference = imageReferenceForInputs(root, profile, inputs, architecture);
      try {
        const [id, label] = (
          await executeCI(
            "docker",
            ["image", "inspect", "--format", '{{.Id}} {{index .Config.Labels "org.workbench.inputs"}}', reference],
            { capture: true },
          )
        )
          .trim()
          .split(" ");
        if (!id || !imageId.test(id) || label !== inputs)
          throw new Error("Local image identity does not match this profile's inputs");
        imageToVerify = id;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("No such image")) throw error;
      }
    }
    const receipt = await verifyAcceptedProfile(root, name, imageToVerify, false, architecture, transfer?.inputs);
    if (imageToVerify && assembled?.image === receipt.image) {
      const images = await executeCI(
        "docker",
        ["image", "ls", "--no-trunc", "--quiet", "--filter", `reference=${candidate}`],
        { capture: true },
      );
      if (images.trim() === receipt.image) await executeCI("docker", ["image", "rm", candidate]);
    }
  });
  await maintainPreparedImages(root);
}

async function verifyAcceptedProfile(
  root: string,
  name: string,
  image?: string,
  retry = false,
  architecture: string = process.arch,
  expectedInputs?: string,
  retain = true,
): Promise<Receipt> {
  const profile = offlineProfile(root, name);
  if (architecture !== process.arch && profileRequiresBinfmt(architecture))
    throw new Error("Foreign image verification requires enabled binfmt_misc with a persistent F-flag emulator");
  if (image && !imageId.test(image)) throw new Error("Verification requires an immutable sha256 image ID");
  let receipt: Receipt =
    image && !retry
      ? {
          version: 1,
          profile: name,
          inputs: offlineInputs(root, profile, architecture),
          image,
          platform: `linux-${architecture}`,
          verified: "",
        }
      : preparedOfflineProfile(root, profile, architecture);
  if (expectedInputs !== undefined && receipt.inputs !== expectedInputs)
    throw new Error("Prepared image inputs changed during transfer; preserving the previous receipt");
  if (image && !retry) {
    try {
      const previous = preparedOfflineProfile(root, profile, architecture);
      if (previous.image === image) receipt = previous;
    } catch {
      // Explicit qualification can accept a new image; failure still preserves the old receipt.
    }
  }
  return withCIScratch(cacheScratchRoot(), "workbench-offline-verify", async (temporary) => {
    const source = join(temporary, "source");
    const age = Date.now() - Date.parse(receipt.verified);
    const { reuse, qualification, verification, inputManifest } = await qualifyPreparedCandidate(
      root,
      profile,
      source,
      architecture,
      { image: image ?? receipt.image, inputs: receipt.inputs },
      {
        retain,
        previous: retry && image === receipt.image && age >= 0 && age <= 30 * 60 * 1000 ? receipt : undefined,
        ...(expectedInputs === undefined ? {} : { stderr: true as const }),
      },
    );
    if (
      (!image || retry) &&
      preparedOfflineProfile(root, offlineProfile(root, name), architecture).image !== receipt.image
    )
      throw new Error("Accepted image changed during verification");
    if (reuse) {
      console.log(`Reused recent matching offline verification for ${name}.`);
      return receipt;
    }
    if (!retain) return receipt;
    const reference = offlineImageReference(root, name, architecture);
    const pin =
      storePinForImage(root, name, reference, receipt.image, receipt.inputs) ??
      storePinForImage(
        root,
        name,
        offlineCandidateReference(root, name, receipt.inputs, architecture),
        receipt.image,
        receipt.inputs,
      );
    verifyQualificationCurrent(root, name, architecture, receipt.inputs, qualification, "verification");
    const updated: Receipt = {
      ...receipt,
      inputManifest,
      verified: new Date().toISOString(),
      qualification,
      ...executionEvidence(architecture),
      builderCaches: receipt.builderCaches ?? workingBuilderCaches(root),
      ...(pin ? { storePin: pin } : {}),
      ...(verification ? { verification } : {}),
    };
    if (!verification) delete updated.verification;
    await acceptImageTag(root, name, reference, updated, offlineReceiptPath(root, name, architecture));
    return updated;
  });
}

/** Hold the checked-out tag only while acquiring an independent reference for verification. */
async function stagePreparedTag(
  root: string,
  profile: DevelopmentProfile,
  reference: string,
  destination: string,
  architecture: string,
  inputs: string,
  pullOnly: boolean,
  lifecycle: CILifecycle,
): Promise<boolean> {
  return withCacheLock(imageTagLock(reference), async () => {
    let sourceTag = reference;
    let available = false;
    if (!pullOnly) {
      try {
        await executeCI("docker", ["image", "inspect", reference], { capture: true });
        available = true;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("No such image")) throw error;
      }
    }
    if (!available && profile.offline?.registry) {
      try {
        // Pull by digest when another checkout owns the tag. A forced pull must not replace its local image.
        const signed = hasPublisherSigningPolicy(root);
        if (signed || otherImageClaims(root, reference).length) {
          const digest = await registryImageDigest(reference, lifecycle.signal);
          if (!digest) throw new Error(`No published image for ${reference}`);
          if (signed)
            await verifyPublishedImage(
              root,
              digest,
              {
                profile: profile.name,
                kind: profile.offline.kind ?? "development",
                target: `linux-${architecture}`,
                inputs,
              },
              lifecycle.signal,
            );
          sourceTag = digest;
        }
        await acquireRegistryImage(sourceTag, {
          platform: `linux/${architecture === "x64" ? "amd64" : "arm64"}`,
          profile: profile.name,
        });
        available = true;
      } catch (error) {
        await lifecycle.checkpoint();
        if (pullOnly)
          throw new UserFacingError(
            `Required prepared image ${reference} could not be pulled. ${error instanceof Error ? error.message : "Registry acquisition failed"}`,
            { cause: error },
          );
        writeDiagnosticText(
          `Could not retrieve prepared image ${reference}; building ${profile.name} locally.\n${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (!available) return false;
    await executeCI("docker", ["tag", sourceTag, destination]);
    return true;
  });
}

export async function publishOfflineProfile(
  root: string,
  name: string,
  target: string,
  architecture: string = process.arch,
): Promise<void> {
  if (!imageReference(target)) throw new Error("Publication requires an explicit registry/repository:tag");
  const path = offlineReceiptPath(root, name, architecture);
  await withOfflineProfileLock(root, name, architecture, async () => {
    await assertNativeDockerHost();
    const prepared = preparedOfflineProfile(root, offlineProfile(root, name), architecture);
    const receipt = await verifyAcceptedProfile(root, name, prepared.image, true, architecture);
    const published = await publishVerifiedImage(target, receipt.image, architecture);
    try {
      if (preparedOfflineProfile(root, offlineProfile(root, name), architecture).inputs !== receipt.inputs)
        throw new Error("Profile changed during publication");
      await acceptImageTag(
        root,
        name,
        offlineImageReference(root, name, architecture),
        { ...receipt, published },
        path,
      );
    } catch (error) {
      throw new Error(`Published and verified ${published}. Could not update the local publication receipt.`, {
        cause: error,
      });
    }
    console.log(`Published and verified ${published}`);
  });
}

/** Qualify delivery bytes without switching the image used by this or another checkout. */
export async function qualifyOfflineProfileImage(
  root: string,
  name: string,
  architecture: string,
  image: string,
  inputs: string,
) {
  await withOfflineProfileLock(root, name, architecture, () =>
    verifyAcceptedProfile(root, name, image, false, architecture, inputs, false),
  );
}

function selectedImageProfiles(root: string, names: string[]) {
  const selected = names.length
    ? names
    : (readConfig(root).development?.profiles ?? [])
        .filter((profile) => profile.offline)
        .map((profile) => profile.name);
  return [...new Set(selected)].map((name) => offlineProfile(root, name));
}

export function explainOfflineImages(root: string, names: string[], architecture: string = process.arch) {
  return selectedImageProfiles(root, names).map((profile) => {
    const path = offlineReceiptPath(root, profile.name, architecture);
    const manifest = offlineInputManifest(root, profile, architecture);
    const inputs = inputManifestDigest(manifest);
    return explainImageInputs(
      path,
      profile.name,
      manifest,
      inputs,
      imageReferenceForInputs(root, profile, inputs, architecture),
    );
  });
}

/** Check registry manifests without downloading layers or changing the accepted local profile. */
export async function inspectOfflineImages(
  root: string,
  names: string[] = [],
  architecture: string = process.arch,
): Promise<OfflineImageState[]> {
  const selections = selectedImageProfiles(root, names).map((profile) => {
    const inputs = offlineInputs(root, profile, architecture);
    return { profile, inputs, reference: imageReferenceForInputs(root, profile, inputs, architecture) };
  });
  const local = inspectPreparedImages(
    root,
    new Set(
      selections.flatMap(({ profile, inputs, reference }) => [
        reference,
        offlineCandidateReference(root, profile.name, inputs, architecture),
      ]),
    ),
  );
  const cancellation = processCancellation();
  try {
    return await mapWork(selections, { capacity: 4, signal: cancellation.signal }, async ({ profile, reference }) => {
      const registry = profile.offline.registry
        ? await registryImageStatus(reference, cancellation.signal)
        : { state: RegistryAvailability.NotConfigured };
      const selected = local.entries.find(
        (entry) => entry.reference === reference && entry.blockedReason !== "changed",
      );
      const accepting = existsSync(imageAcceptanceReceipt(offlineReceiptPath(root, profile.name, architecture)));
      const candidate = local.entries.find(
        (entry) =>
          entry.profile === profile.name &&
          entry.reference.startsWith("workbench-candidate-") &&
          entry.blockedReason !== "changed",
      );
      return {
        profile: profile.name,
        reference,
        local: accepting
          ? ImagePreparation.Assembled
          : selected
            ? selected.verified
              ? ImagePreparation.Prepared
              : ImagePreparation.Assembled
            : candidate
              ? ImagePreparation.Assembled
              : ImagePreparation.Missing,
        registry: registry.state,
        ...("detail" in registry && registry.detail ? { detail: registry.detail } : {}),
        ...(accepting || local.issues.length
          ? {
              local_issues: [
                ...local.issues,
                ...(accepting ? [`Image update for ${profile.name} needs recovery`] : []),
              ],
            }
          : {}),
        ...(selected?.verificationHost ? { verificationHost: selected.verificationHost } : {}),
        ...(selected?.verificationMethod ? { verificationMethod: selected.verificationMethod } : {}),
      };
    });
  } finally {
    cancellation.close();
  }
}
