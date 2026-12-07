import {
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import {
  artifactDigest as digest,
  artifactManifestValue as manifestValue,
  decodeArtifactManifest,
  type FileArtifactManifest,
} from "./artifact-manifest.mjs";
export type { FileArtifactManifest } from "./artifact-manifest.mjs";
import { imageHash } from "./image-contract.js";
import {
  encodeManifest,
  manifestBytes,
  manifestName,
  manifestOutput,
  stageArtifactPayload,
  transferArtifactPayload,
  validatePayload,
} from "./artifact-file-payload.js";
import {
  artifactHost,
  type ArtifactPlanEntry,
  type FileArtifactRecipe,
  type NativeArchiveRecipe,
  type StoreArtifactRecipe,
} from "./artifact-catalog.js";
import {
  offlineInputs,
  offlineProfile,
  openStoreArchiveShell,
  prepareStoreArchive,
  runPreparedManagedPackage,
  verifyStoreArchive,
} from "./offline-profiles.js";
import {
  nativeArchiveDigest,
  nativeArchiveVersion,
  restoreNativeArchive,
  runNativeArchivePreparation,
  writeNativeArchive,
  type NativeArchiveIdentity,
} from "./native-archive.js";
import { readManagedProfileArchive } from "../execution/environments/managed/profile-transfer.mjs";
import { selectPreparationStore, withPreparationActivity } from "./preparation-store.js";
import {
  managedReleaseActivity,
  managedStoreDirectory,
  PreparationStore,
} from "../execution/environments/managed/managed-contract.mjs";
import { buildPaths } from "./builds.js";
import { linuxOfflineCommand } from "../execution/checks/check-isolation.js";
import { distributionRoot, rootOf } from "../projects/project-context.js";
import { readConfig, readLanguageRoots, selectProject } from "../projects/project-configuration.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { CacheBusy, CacheLockState, inspectCacheMetadataLock, withCacheLock } from "../storage/cache-lock.js";
import {
  inspectCacheOperations,
  recoverCacheDestination,
  recoverCacheOperation,
  removeOwnedCache,
  withCacheWriter,
} from "../storage/cache-operations.js";
import { cacheGenerationMarker, cacheSizeMarker } from "../storage/cache-generation.mjs";
import { userConfigValues } from "../configuration/user-config.js";
import { keptCacheAssets } from "../projects/project-registry.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { CheckCancellation } from "../execution/checks/check-cancellation.js";
import { runCommandAsync } from "../execution/checks/check-command.js";
import { gitRevision } from "../git/refs.js";
import { gitBytes } from "../git/git-snapshot.js";
import { createHash } from "node:crypto";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import { CILifecycle, withCIProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { materializeDistribution } from "../distribution/runtime-distribution.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { createOwnedScratch, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { required } from "../runtime/invariants.js";
import { ciCacheEnvironment } from "../execution/ci/support/ci-layout.mjs";
import { userDirectory } from "../storage/storage.js";
import { packReleaseDirectory, unpackReleaseDirectory } from "./release-directory.js";
import {
  hasPublisherSigningPolicy,
  publisherSigningPolicy,
  signPublisherFile,
  verifyPublisherFiles,
  type PublisherSigningPolicy,
} from "./publisher-signatures.mts";
import { nativeArtifactDownloads } from "../toolchains/native/native-tools.js";
import { withExecutionEnvironment } from "../execution/environments/execution-context.js";
import { executionEnvironment } from "../execution/environments/execution-resources.js";
import type { PreparedCIImage } from "../execution/ci/support/ci-image-contract.mjs";

const nativeArchiveSeed = ".workbench-archive-seed";
const digestPattern = /^[a-f0-9]{64}$/;
const fileExtensions = {
  "nix-export": "nix-export",
  "guix-export": "guix-export",
  squashfs: "squashfs",
  dmg: "dmg",
  apptainer: "sif",
} as const;

function fileRecipe(row: ArtifactPlanEntry): FileArtifactRecipe | StoreArtifactRecipe | NativeArchiveRecipe {
  if ("offlineProfile" in row.definition) throw new InvalidInput(`${row.profile}: use the OCI image operation`);
  return row.definition;
}

function nativeSelection(root: string, row: ArtifactPlanEntry, recipe: NativeArchiveRecipe) {
  if (row.builder !== "native" || row.kind === "release")
    throw new InvalidInput("Native input archives require a native toolchain or development profile");
  const profile = offlineProfile(root, recipe.nativeProfile);
  if (profile.builder !== "native" || (profile.offline.kind ?? "development") !== row.kind)
    throw new InvalidInput("Native input archive does not match the selected profile");
  return { profile, kind: row.kind, architecture: row.platform.endsWith("-arm64") ? "arm64" : "x64" };
}

function nativeArchiveIdentity(
  row: ArtifactPlanEntry,
  recipe: NativeArchiveRecipe,
  kind: NativeArchiveIdentity["kind"],
  inputs: string,
): NativeArchiveIdentity {
  return {
    platform: row.platform,
    kind,
    profile: recipe.nativeProfile,
    inputs,
    requirements: row.requirements,
    ...(recipe.bootstrapImage && row.platform.startsWith("linux-") ? { bootstrapImage: recipe.bootstrapImage } : {}),
  };
}

function preparedInputArchive(row: ArtifactPlanEntry): boolean {
  return "storeProfile" in row.definition || "nativeProfile" in row.definition;
}

function storeSelection(root: string, row: ArtifactPlanEntry, recipe: StoreArtifactRecipe) {
  if ((row.builder !== "nix" && row.builder !== "guix") || row.kind === "release")
    throw new InvalidInput("Managed store exports require a toolchain or development profile");
  const profile = offlineProfile(root, recipe.storeProfile);
  if (profile.builder !== row.builder || (profile.offline.kind ?? "development") !== row.kind)
    throw new InvalidInput("Managed store export does not match the selected profile");
  return {
    profile,
    expected: {
      builder: row.builder,
      architecture: row.platform === "linux-arm64" ? ("arm64" as const) : ("x64" as const),
      kind: row.kind,
      roots: profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path),
    },
  };
}

export function artifactFileName(row: ArtifactPlanEntry): string {
  const extension =
    row.archive ??
    (row.format in fileExtensions ? fileExtensions[row.format as keyof typeof fileExtensions] : undefined);
  if (!extension) throw new InvalidInput(`${row.profile}: ${row.format} is not a portable file artifact`);
  return `artifact.${extension}`;
}

function sourceFileReader(root: string, requested: readonly string[], repository: boolean) {
  const observations = new Map<string, [string, string, number]>();
  let gitPaths: string[] | undefined;
  const listGitPaths = () => {
    // One literal-path query serves all recipe directories in this observation.
    gitPaths ??= gitBytes(root, [
      "--literal-pathspecs",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "-z",
      "--",
      ...requested,
    ])
      .toString()
      .split("\0")
      .filter(Boolean);
    return gitPaths;
  };
  return (names: readonly string[]) => {
    const files = new Map<string, [string, string, number]>();
    const inspect = (name: string) => {
      const existing = observations.get(name);
      if (existing) {
        files.set(name, existing);
        return;
      }
      const path = ownedPath(root, name);
      const metadata = lstatSync(path);
      if (metadata.isDirectory()) {
        const children = repository
          ? listGitPaths().filter((child) => name === "." || child.startsWith(name + "/"))
          : readdirSync(path).map((child) => (name === "." ? child : `${name}/${child}`));
        for (const child of new Set(children)) if (existsSync(ownedPath(root, child))) inspect(child);
      } else if (metadata.isFile()) {
        const value: [string, string, number] = [name, hashFile(path), metadata.mode & 0o111];
        observations.set(name, value);
        files.set(name, value);
      } else throw new InvalidInput(`${name}: expected a regular recipe input`);
    };
    for (const name of [...new Set(names)].sort()) inspect(name);
    return [...files.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, entry]) => entry);
  };
}

function sourceFiles(root: string, names: readonly string[]) {
  return sourceFileReader(root, names, gitRevision(root, "HEAD") !== undefined)(names);
}

function recipeSourcePaths(rows: readonly ArtifactPlanEntry[]): string[] {
  const paths = new Set<string>();
  for (const row of rows) {
    const recipe = fileRecipe(row);
    if ("inputs" in recipe) for (const name of recipe.inputs) paths.add(name);
    if ("verifyInputs" in recipe) for (const name of recipe.verifyInputs) paths.add(name);
  }
  return [...paths].sort();
}

export function recipeKey(row: ArtifactPlanEntry, toolchain?: string) {
  const recipe = fileRecipe(row);
  return imageHash(
    JSON.stringify([
      row.builder,
      row.workspace,
      row.target,
      row.kind,
      row.format,
      row.archive,
      row.requirements,
      row.recipe,
      recipe.owner,
      ...("nativeProfile" in recipe
        ? [nativeArchiveVersion, recipe.nativeProfile, recipe.bootstrapImage]
        : "storeProfile" in recipe
          ? [recipe.storeProfile]
          : [recipe.inputs, recipe.build, ...(recipe.package ? [recipe.package] : [])]),
      toolchain ?? null,
      ...(row.releaseTag ? [row.releaseTag] : []),
    ]),
  );
}

/** Only an exact, clean checkout can claim a Git revision as its source. */
export function artifactSourceRevision(root: string, revision = gitRevision(root, "HEAD")): string | null {
  if (!revision) return null;
  const changed = gitBytes(root, [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=normal",
    "--ignore-submodules=none",
  ]);
  return changed.length ? null : revision;
}

function recipeImageProfile(root: string, row: ArtifactPlanEntry, command: readonly string[]) {
  if (!command.some((arg) => arg.includes("{ci_image_profile}"))) return undefined;
  if (!row.platform.startsWith("linux-")) throw new InvalidInput("Prepared CI images require a Linux target");
  const name = required(
    readConfig(root).ci?.images?.[row.builder],
    `Missing ci.images.${row.builder} for ${row.recipe}`,
  );
  const profile = offlineProfile(root, name);
  if (profile.builder !== row.builder)
    throw new InvalidInput(`ci.images.${row.builder} must select a ${row.builder} profile`);
  return profile;
}

function resolveFileRecipe(root: string, row: ArtifactPlanEntry) {
  const recipe = fileRecipe(row);
  if ("nativeProfile" in recipe) return { backend: "native" as const, recipe, ...nativeSelection(root, row, recipe) };
  if ("storeProfile" in recipe) return { backend: "store" as const, recipe, ...storeSelection(root, row, recipe) };
  return { backend: "command" as const, recipe };
}

function inputKey(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  revision = row.kind === "release" ? artifactSourceRevision(root) : null,
  readFiles = (names: readonly string[]) => sourceFiles(root, names),
  selected = resolveFileRecipe(root, row),
) {
  let inputs;
  if (selected.backend === "native") {
    const { profile, architecture } = selected;
    if (toolchain && profile.toolchain !== toolchain)
      throw new InvalidInput(`${row.profile}: select a recipe configured for toolchain '${toolchain}'`);
    inputs = offlineInputs(root, profile, architecture);
  } else if (selected.backend === "store") {
    const { profile, expected } = selected;
    if (toolchain && profile.toolchain !== toolchain)
      throw new InvalidInput(`${row.profile}: select a recipe configured for toolchain '${toolchain}'`);
    inputs = [offlineInputs(root, profile, expected.architecture), profile.offline.prepare];
  } else {
    const { recipe } = selected;
    inputs = readFiles(recipe.inputs);
    const image = recipeImageProfile(root, row, recipe.build);
    if (image) inputs = [inputs, image.name, offlineInputs(root, image, row.platform.slice("linux-".length))];
    if (recipe.package && row.builder !== "native") inputs = [inputs, readConfig(root).checks?.nix_docker_image];
  }
  return imageHash(JSON.stringify([recipeKey(row, toolchain), inputs, row.kind === "release" ? revision : undefined]));
}

function artifactStorage(root: string): string {
  return buildPaths(root, root, "native", {}, false).storageRoot;
}

function cachePath(root: string, generation: string): string {
  return ownedPath(artifactStorage(root), `artifacts/${imageHash(realpathSync(root))}/${generation}`);
}

function nativeArchiveScratch(root: string, purpose: "inputs" | "verify") {
  return createOwnedScratch(ownedPath(artifactStorage(root), "native-archives"), purpose);
}

function nativeArchiveWorkspace(root: string, artifactDirectory: string): string {
  // Keep installed executable paths short enough for Windows process creation.
  return ownedPath(artifactStorage(root), `native-archives/${imageHash(artifactDirectory)}`);
}

function matchesNativeArchiveSeed(cache: string, sha256: string): boolean {
  const receipt = join(cache, nativeArchiveSeed);
  return existsSync(receipt) && readBoundedFile(receipt, 64, "native archive seed").toString() === sha256;
}

function decodeManifest(
  value: Record<string, unknown>,
  row: ArtifactPlanEntry,
  toolchain?: string,
): FileArtifactManifest {
  return decodeArtifactManifest(value, {
    recipe: recipeKey(row, toolchain),
    file: artifactFileName(row),
    platform: row.platform,
    ...(row.releaseTag ? { releaseTag: row.releaseTag } : {}),
  });
}

function readManifest(directory: string, row: ArtifactPlanEntry, toolchain?: string): FileArtifactManifest {
  return decodeManifest(manifestValue(manifestBytes(directory)), row, toolchain);
}

function requireLocalHost(row: ArtifactPlanEntry) {
  if (row.platform !== artifactHost())
    throw new InvalidInput(`${row.profile}: ${row.format} requires a ${row.platform} builder or verifier`);
}

async function runRecipe(
  root: string,
  row: ArtifactPlanEntry,
  phase: "build" | "verify",
  output: string,
  options: {
    toolchain?: string | undefined;
    expectedInputs?: string;
    verifiedSha256?: string;
    archiveSigning?: PublisherSigningPolicy;
    sharedPackage?: string | undefined;
    preparedImage?: PreparedCIImage | undefined;
    selected?: ReturnType<typeof resolveFileRecipe>;
  },
): Promise<{ sha256: string; bytes: number } | undefined> {
  const { toolchain, expectedInputs, verifiedSha256, sharedPackage } = options;
  const selected = options.selected ?? resolveFileRecipe(root, row);
  const artifact = join(output, artifactFileName(row));
  if (selected.backend === "native") {
    const { profile, kind, recipe } = selected;
    const temporary = nativeArchiveScratch(root, "inputs");
    const lifecycle = new CILifecycle();
    try {
      return await withCIProcessOwner(temporary.owner, async () => {
        const source = join(temporary.directory, "source");
        await snapshotCIProject(root, source, lifecycle);
        const inputs = expectedInputs ?? inputKey(root, row, toolchain);
        if (inputKey(source, row, toolchain) !== inputs)
          throw new StateConflict("Native profile inputs changed while preparing the checkout");
        const identity = nativeArchiveIdentity(row, recipe, kind, inputs);
        const cache = join(temporary.directory, "cache");
        if (phase === "verify")
          await restoreNativeArchive(
            artifact,
            cache,
            identity,
            required(verifiedSha256, "Native archive verification needs its authenticated digest"),
            options.archiveSigning,
          );
        else mkdirSync(cache, { mode: 0o700 });
        await lifecycle.checkpoint();
        await runNativeArchivePreparation(root, source, cache, profile, recipe.bootstrapImage, kind, phase);
        await lifecycle.checkpoint();
        const packed = phase === "build" ? await writeNativeArchive(cache, artifact, identity) : undefined;
        await lifecycle.checkpoint();
        return packed;
      });
    } finally {
      lifecycle.close();
      temporary.release();
    }
  }
  if (phase === "build" && selected.backend === "store") {
    const { profile, expected } = selected;
    await prepareStoreArchive(root, profile.name, expected.architecture, artifact);
    await readManagedProfileArchive(artifact, expected);
    return;
  }
  const { recipe } = selected;
  const cancellation = new CheckCancellation("Artifact operation", process.stderr);
  try {
    let commandRoot = root;
    let distribution = distributionRoot(root);
    const env = { ...process.env };
    if (selected.backend === "store") {
      const { expected, profile, recipe } = selected;
      await readManagedProfileArchive(artifact, expected);
      commandRoot = join(output, "source");
      await snapshotCIProject(root, commandRoot);
      if (inputKey(commandRoot, row, toolchain) !== expectedInputs)
        throw new StateConflict("Managed profile inputs changed while preparing the verification checkout");
      if (recipe.bootstrapImage) {
        await verifyStoreArchive(root, profile, recipe.bootstrapImage, commandRoot, { file: artifact, expected });
        return;
      }
      distribution = materializeDistribution(root, commandRoot, "");
      env.WORKBENCH_OFFLINE = "1";
      env.WORKBENCH_PROJECT_ROOT = commandRoot;
      env.WORKBENCH_DISTRIBUTION_ROOT = distribution;
      env.WORKBENCH_LOCAL_CONFIG_ROOT = root;
      env.WORKBENCH_EPHEMERAL_CHECKOUT = "1";
    }
    const owner = selectProject(commandRoot, recipe.owner);
    const source = rootOf(commandRoot, owner);
    const roots = readLanguageRoots(commandRoot);
    const candidate = roots
      .filter(({ path }) => path === "." || owner.path === path || owner.path.startsWith(path + "/"))
      .sort((a, b) => b.path.length - a.path.length)[0];
    const directory = candidate ? ownedPath(commandRoot, candidate.path) : source;
    const packaging = "package" in recipe ? recipe.package : undefined;
    const packageReady = sharedPackage !== undefined && existsSync(sharedPackage);
    let packageDirectory;
    if (packaging && !packageReady) {
      packageDirectory = sharedPackage ?? join(output, "package");
      mkdirSync(packageDirectory, { mode: 0o700 });
      if (phase === "build") {
        env.WORKBENCH_PROJECT_ROOT = root;
        env.WORKBENCH_RELEASE_OUTPUT = packageDirectory;
        Object.assign(env, executionEnvironment(root));
      } else if (packaging.file) {
        copyFileSync(
          artifact,
          ownedPath(packageDirectory, packaging.file),
          constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE,
        );
      } else {
        packageDirectory = await unpackReleaseDirectory(
          artifact,
          packageDirectory,
          required(row.archive, "Expected the release archive format"),
          required(verifiedSha256, "Expected the authenticated release archive digest"),
          cancellation.signal,
        );
      }
    } else if (packageReady) packageDirectory = sharedPackage;
    const args = phase === "verify" ? recipe.verify : "build" in recipe ? recipe.build : [];
    const variables: Record<string, string> = {
      ci_image_profile: recipeImageProfile(root, row, args)?.name ?? "",
      root: commandRoot,
      source,
      output: packageDirectory ?? output,
      artifact: phase === "verify" ? (packageDirectory ?? artifact) : artifact,
      nix_image: packaging ? (readConfig(root).checks?.nix_docker_image ?? "") : "",
      target: row.target,
      tag: row.releaseTag ?? "",
      kind: row.kind,
      format: row.archive ?? row.format,
      workbench: distribution,
      node: process.execPath,
    };
    const expand = (values: Record<string, string>) =>
      args.map((arg) =>
        arg.replace(
          /\{(root|source|output|artifact|target|tag|kind|format|workbench|node|nix_image|ci_image_profile)\}/g,
          (parameter, key: string) => values[key] ?? parameter,
        ),
      );
    const command = expand(variables);
    if (!packageReady) {
      if ("storeProfile" in recipe) {
        const [executable, ...arguments_] = command;
        const selected = required(executable, "Managed artifact verification needs a command");
        const outcome = await runOwnedChild(selected, arguments_, {
          cwd: output,
          env,
          signal: cancellation.signal,
          stopDescendantsOnExit: true,
          output(stdout, stderr) {
            stdout.pipe(process.stderr, { end: false });
            stderr.pipe(process.stderr, { end: false });
          },
        });
        const failure = processFailure(selected, outcome);
        if (failure) throw failure;
        cancellation.checkpoint();
      } else if (phase === "verify") await cancellation.execute(command, output, env, true);
      else if (row.builder !== "native" && options.preparedImage) {
        const { profile, image } = options.preparedImage;
        await runPreparedManagedPackage(
          root,
          row.builder,
          profile,
          image,
          directory,
          packageDirectory ?? output,
          (workspace) =>
            expand({
              ...variables,
              root: workspace,
              source: posix.join(workspace, relative(root, source)),
              output: "/reports",
              artifact: packaging ? "/reports" : posix.join("/reports", artifactFileName(row)),
              workbench: "{workbench}",
              node: "node",
            }),
        );
      } else if (packaging && (row.builder === "nix" || row.builder === "guix")) {
        const store = await selectPreparationStore(row.builder, root);
        if (store === PreparationStore.Managed) {
          const guestRoot = "/preparation";
          const guest = expand({
            ...variables,
            root: guestRoot,
            source: join(guestRoot, relative(root, source)),
            output: "/output",
            artifact: "/output",
            workbench: "/workbench",
            node: "node",
          });
          const output = required(packageDirectory, "Missing package output directory");
          const cache = userDirectory("cache");
          await withPreparationActivity(
            managedStoreDirectory(cache, row.builder),
            managedReleaseActivity(cache, row.builder),
            (owner) =>
              cancellation.execute(
                [
                  process.execPath,
                  join(distribution, "scripts/prepare-managed-release.mjs"),
                  row.builder,
                  root,
                  relative(root, directory) || ".",
                  output,
                  ...guest,
                ],
                root,
                env,
                true,
                owner,
              ),
            { signal: cancellation.signal },
          );
        } else {
          if (row.builder === "nix") env.NIX_REMOTE = "daemon";
          await cancellation.execute(command, directory, env, true);
        }
      } else
        await withExecutionEnvironment(env, () =>
          runCommandAsync(
            cancellation,
            directory,
            `artifact ${row.recipe}`,
            command,
            row.builder,
            root,
            toolchain === undefined ? {} : { toolchain },
          ),
        );
    }
    let packed: { sha256: string; bytes: number } | undefined;
    if (phase === "build" && packaging && packageDirectory) {
      if (packaging.file) {
        const result = ownedPath(packageDirectory, packaging.file);
        const files = readdirSync(packageDirectory);
        if (files.length !== 1 || files[0] !== packaging.file || !lstatSync(result).isFile())
          throw new InvalidInput(`Release builder must produce only ${packaging.file}`);
        renameSync(result, artifact);
      } else
        packed = await packReleaseDirectory(
          packageDirectory,
          artifact,
          required(row.archive, "Expected the release archive format"),
          cancellation.signal,
        );
      if (!sharedPackage) rmSync(packageDirectory, { recursive: true });
    }
    return packed;
  } finally {
    cancellation.close();
  }
}

function verifierKey(
  root: string,
  row: ArtifactPlanEntry,
  readFiles = (names: readonly string[]) => sourceFiles(root, names),
  selected = resolveFileRecipe(root, row),
) {
  const recipe = selected.recipe;
  if (selected.backend === "native" || (selected.backend === "store" && selected.recipe.bootstrapImage))
    return imageHash(JSON.stringify([selected.recipe.bootstrapImage, selected.profile.offline.verify]));
  if ("nativeProfile" in recipe) throw new InvalidInput("Missing native verifier profile");
  const image = recipeImageProfile(root, row, recipe.verify);
  const verifier = image
    ? [recipe.verify, image.name, offlineInputs(root, image, row.platform.slice("linux-".length))]
    : recipe.verify;
  if ("verifyInputs" in recipe) {
    // CI can consume target evidence on another OS. File bytes and Git revision
    // are portable across filesystems with different executable-mode support.
    const files = readFiles(recipe.verifyInputs).map(([name, sha256]) => [name, sha256]);
    return imageHash(JSON.stringify([verifier, recipe.verifyInputs, files]));
  }
  return imageHash(JSON.stringify(verifier));
}

function discardStaleVerification(root: string, manifest: FileArtifactManifest, row: ArtifactPlanEntry) {
  if (manifest.verification && manifest.verification.verifier !== verifierKey(root, row)) delete manifest.verification;
}

function payloadManifest(
  stage: string,
  row: ArtifactPlanEntry,
  inputs: string,
  revision: string | null,
  toolchain?: string,
  packed?: { sha256: string; bytes: number },
): FileArtifactManifest {
  const file = artifactFileName(row);
  if (readdirSync(stage).some((name) => name !== file))
    throw new InvalidInput(`Artifact recipe must produce only ${file} in its output directory`);
  const payload = ownedPath(stage, file);
  const stat = lstatSync(payload);
  const { sha256, bytes } = packed ?? { sha256: hashFile(payload, undefined, "artifact payload"), bytes: stat.size };
  if (!stat.isFile() || stat.size !== bytes) throw new StateConflict("The archive changed during packaging");
  if (!bytes) throw new InvalidInput("Artifact recipe produced an empty file");
  return {
    version: 1,
    recipe: recipeKey(row, toolchain),
    inputs,
    revision,
    ...(row.releaseTag ? { releaseTag: row.releaseTag } : {}),
    file,
    bytes,
    sha256,
  };
}

async function verifyPayload(
  root: string,
  row: ArtifactPlanEntry,
  directory: string,
  data: FileArtifactManifest,
  toolchain?: string,
  archiveSigning?: PublisherSigningPolicy,
) {
  requireLocalHost(row);
  const selected = resolveFileRecipe(root, row);
  const revision = artifactSourceRevision(root);
  const prepareInputs = selected.backend !== "command";
  if (prepareInputs && inputKey(root, row, toolchain, revision, undefined, selected) !== data.inputs)
    throw new StateConflict("Prepared artifact does not match the receiving project profile inputs");
  const native = selected.backend === "native";
  const verifier = verifierKey(root, row, undefined, selected);
  const nativeScratch = native ? nativeArchiveScratch(root, "verify") : undefined;
  const scratch = nativeScratch?.directory ?? mkdtempSync(join(directory, ".verify-"));
  try {
    // Give the verifier its own path, outside the checkout and separate from the retained candidate.
    // Native restore authenticates this private copy before extraction and checks its complete inventory.
    await stageArtifactPayload(directory, data, scratch, { verifyClone: !native });
    await runRecipe(root, row, "verify", scratch, {
      selected,
      toolchain,
      expectedInputs: data.inputs,
      verifiedSha256: data.sha256,
      ...(archiveSigning
        ? { archiveSigning }
        : native && existsSync(join(directory, data.file + ".sig"))
          ? { archiveSigning: publisherSigningPolicy(root) }
          : {}),
    });
    if (artifactSourceRevision(root) !== revision) throw new StateConflict("Artifact verification source changed");
    const current = resolveFileRecipe(root, row);
    if (verifierKey(root, row, undefined, current) !== verifier)
      throw new StateConflict("Artifact verifier inputs changed during verification");
    if (prepareInputs && inputKey(root, row, toolchain, revision, undefined, current) !== data.inputs)
      throw new StateConflict("Prepared profile inputs changed during verification");
    if (!native) validatePayload(scratch, data);
    validatePayload(directory, data);
    const verified = {
      ...data,
      verification: {
        platform: row.platform,
        sha256: data.sha256,
        time: new Date().toISOString(),
        verifier,
        revision,
      },
    };
    manifestOutput(directory, verified);
    return verified;
  } finally {
    if (nativeScratch) nativeScratch.release();
    else rmSync(scratch, { recursive: true, force: true });
  }
}

export interface FileArtifact {
  generation: string;
  directory: string;
  manifest: FileArtifactManifest;
}

export interface FileArtifactState {
  state: "verified" | "unverified" | "outdated" | "missing" | "unavailable";
  artifact?: FileArtifact;
  measuredAt?: string;
  modifiedAt?: string;
  generationChoices?: string[];
  detail?: string;
}

function observeArtifactInputs(root: string, rows: readonly ArtifactPlanEntry[]) {
  let head: string | undefined;
  let revision: string | null | undefined;
  const currentHead = () => {
    head ??= gitRevision(root, "HEAD") ?? "";
    return head;
  };
  let reader: ReturnType<typeof sourceFileReader> | undefined;
  const files = (names: readonly string[]) => {
    reader ??= sourceFileReader(root, recipeSourcePaths(rows), currentHead() !== "");
    return reader(names);
  };
  return {
    inputs(row: ArtifactPlanEntry, toolchain?: string) {
      if (row.kind === "release" && revision === undefined)
        revision = currentHead() ? artifactSourceRevision(root, head) : null;
      return inputKey(root, row, toolchain, revision ?? null, files);
    },
    verifier(row: ArtifactPlanEntry) {
      return verifierKey(root, row, files);
    },
  };
}

/** Read owned manifests once; verification retains responsibility for hashing the payload. */
export function inspectFileArtifactStates(
  root: string,
  rows: readonly ArtifactPlanEntry[],
  toolchain?: string,
): Map<ArtifactPlanEntry, FileArtifactState> {
  const states = new Map<ArtifactPlanEntry, FileArtifactState>();
  if (!rows.length) return states;
  const recipes = new Map<string, ArtifactPlanEntry[]>();
  for (const row of rows) {
    try {
      const key = recipeKey(row, toolchain);
      const configured = recipes.get(key) ?? [];
      configured.push(row);
      recipes.set(key, configured);
      states.set(row, { state: "missing" });
    } catch (error) {
      states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
    }
  }
  const parent = resolve(cachePath(root, "overview"), "..");
  let names: string[];
  try {
    names = readdirSync(parent).filter((entry) => digestPattern.test(entry));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      for (const row of rows)
        states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
    return states;
  }
  const preference = { unavailable: 0, missing: 1, outdated: 2, unverified: 3, verified: 4 };
  const inputsByRecipe = new Map<string, string | null>();
  const observed = observeArtifactInputs(root, rows);
  const current = new Map<string, Map<string, FileArtifactState>>();
  const measuredAt = new Date().toISOString();
  for (const name of names.sort()) {
    let matches: ArtifactPlanEntry[] | undefined;
    try {
      const directory = ownedPath(parent, name);
      const data = manifestValue(manifestBytes(directory));
      matches = typeof data.recipe === "string" ? recipes.get(data.recipe) : undefined;
      const first = matches?.[0];
      if (!matches || !first) continue;
      const manifest = decodeManifest(data, first, toolchain);
      if (manifest.inputs !== name && transferGeneration(manifest) !== name)
        throw new Error("generation identity differs from its manifest");
      const payload = lstatSync(ownedPath(directory, manifest.file));
      if (!payload.isFile() || payload.size !== manifest.bytes)
        throw new Error("payload type or size differs from its manifest");
      if (manifest.verification && manifest.verification.verifier !== observed.verifier(first))
        delete manifest.verification;
      let inputs = inputsByRecipe.get(manifest.recipe);
      if (inputs === undefined) {
        try {
          inputs = observed.inputs(first, toolchain);
          inputsByRecipe.set(manifest.recipe, inputs);
        } catch (error) {
          inputsByRecipe.set(manifest.recipe, null);
          for (const row of matches)
            states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      if (inputs === null) continue;
      const state = manifest.inputs !== inputs ? "outdated" : manifest.verification ? "verified" : "unverified";
      const modifiedAt = payload.mtime.toISOString();
      const result: FileArtifactState = {
        state,
        artifact: { generation: name, directory, manifest },
        measuredAt,
        modifiedAt,
      };
      if (state === "outdated") {
        for (const row of matches) {
          const previous = states.get(row);
          if (
            !previous ||
            preference[state] > preference[previous.state] ||
            (state === previous.state && modifiedAt > (previous.modifiedAt ?? ""))
          )
            states.set(row, result);
        }
        continue;
      }
      const choices = current.get(manifest.recipe) ?? new Map<string, FileArtifactState>();
      const prior = choices.get(manifest.sha256);
      const exactSource = typeof manifest.verification?.revision === "string";
      const priorExactSource = typeof prior?.artifact?.manifest.verification?.revision === "string";
      if (
        !prior ||
        preference[state] > preference[prior.state] ||
        (state === prior.state &&
          ((exactSource && !priorExactSource) ||
            (exactSource === priorExactSource && modifiedAt > (prior.modifiedAt ?? ""))))
      )
        choices.set(manifest.sha256, result);
      current.set(manifest.recipe, choices);
    } catch (error) {
      for (const row of matches ?? [])
        if (states.get(row)?.state === "missing")
          states.set(row, {
            state: "unavailable",
            detail: `Artifact ${name.slice(0, 12)}: ${
              (error as NodeJS.ErrnoException).code === "ENOENT"
                ? "a required file is missing"
                : error instanceof Error
                  ? error.message
                  : String(error)
            }`,
          });
    }
  }
  for (const [recipe, candidates] of current) {
    const values = [...candidates.values()];
    const verified = values.filter((candidate) => candidate.state === "verified");
    const choices = verified.length ? verified : values;
    const first = required(choices[0], "Expected a current artifact");
    const result =
      choices.length === 1
        ? first
        : {
            state: first.state,
            generationChoices: choices
              .map(({ artifact }) => required(artifact, "Expected a current generation").generation)
              .sort(),
            detail: "Several current artifacts match this recipe. Select a generation explicitly.",
          };
    for (const row of recipes.get(recipe) ?? []) states.set(row, result);
  }
  return states;
}

/** Resolve the same exact retained outputs shown by the inventory. */
export function selectFileArtifacts(root: string, rows: readonly ArtifactPlanEntry[], toolchain?: string) {
  const states = inspectFileArtifactStates(root, rows, toolchain);
  return rows.map((row) => {
    const state = states.get(row);
    if (state?.generationChoices)
      throw new InvalidInput(
        `${row.profile}: several artifacts match current inputs. Select --generation from:\n${state.generationChoices.join("\n")}`,
      );
    if (state?.state === "unavailable") throw new InvalidInput(state.detail ?? "Artifact inventory is unavailable");
    return {
      row,
      artifact: state?.state === "verified" || state?.state === "unverified" ? state.artifact : undefined,
    };
  });
}

function transferGeneration({ recipe, inputs, revision, sha256 }: FileArtifactManifest): string {
  return imageHash(JSON.stringify(["transfer", recipe, inputs, revision, sha256]));
}

export async function stagePublishedFileArtifact(artifact: FileArtifact, destination: string): Promise<void> {
  if (!artifact.manifest.verification) throw new InvalidInput("Verify the selected artifact before publication");
  await withCacheLock(
    artifact.directory,
    async () => {
      const { manifest } = artifact;
      await transferArtifactPayload(ownedPath(artifact.directory, manifest.file), destination, manifest);
    },
    undefined,
    undefined,
    { mutable: false },
  );
}

function retainedFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  generation: string,
  directory: string,
  manifest: FileArtifactManifest,
): FileArtifact {
  if (manifest.inputs !== generation && transferGeneration(manifest) !== generation)
    throw new StateConflict("Artifact cache belongs to a different generation");
  discardStaleVerification(root, manifest, row);
  return { generation, directory, manifest };
}

export function inspectFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  selectedGeneration?: string,
): FileArtifact | undefined {
  if (selectedGeneration === undefined) return selectFileArtifacts(root, [row], toolchain)[0]?.artifact;
  const generation = digest(selectedGeneration, "generation");
  const directory = cachePath(root, generation);
  if (!existsSync(directory)) return undefined;
  return retainedFileArtifact(root, row, generation, directory, readManifest(directory, row, toolchain));
}

/** Match selected retained bytes to the current catalog without computing other targets' build inputs. */
export function inspectFileArtifactGenerations(
  root: string,
  rows: readonly ArtifactPlanEntry[],
  generations: readonly string[],
  toolchain?: string,
): { row: ArtifactPlanEntry; artifact: FileArtifact }[] {
  if (new Set(generations).size !== generations.length) throw new InvalidInput("Select distinct artifact generations");
  const recipes = new Map(rows.map((row) => [recipeKey(row, toolchain), row]));
  const matched = generations.map((id) => {
    const generation = digest(id, "generation");
    const directory = cachePath(root, generation);
    if (!existsSync(directory)) throw new InvalidInput(`Artifact generation ${generation} is unavailable`);
    const value = manifestValue(manifestBytes(directory));
    const row = recipes.get(digest(value.recipe, "recipe"));
    if (!row) throw new InvalidInput(`Artifact generation ${generation} does not match a selected artifact recipe`);
    return {
      row,
      artifact: retainedFileArtifact(root, row, generation, directory, decodeManifest(value, row, toolchain)),
    };
  });
  const profiles = new Set(matched.map(({ row }) => row.profile));
  for (const { profile } of rows)
    if (!profiles.has(profile)) throw new InvalidInput(`${profile}: select an artifact generation for this profile`);
  return matched;
}

export async function verifyFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  generation?: string,
): Promise<FileArtifact> {
  requireLocalHost(row);
  const existing = inspectFileArtifact(root, row, toolchain, generation);
  if (!existing)
    throw new InvalidInput(
      generation ? "This artifact generation is unavailable" : "Build or import an artifact first",
    );
  return withCacheLock(existing.directory, async () => {
    const selected = inspectFileArtifact(root, row, toolchain, existing.generation);
    if (!selected) throw new StateConflict("Artifact was removed before verification");
    const result = {
      ...selected,
      manifest: await verifyPayload(root, row, selected.directory, selected.manifest, toolchain),
    };
    await maintainFileArtifactCache(root, row, result, toolchain);
    return result;
  });
}

/** Keep the selected generation in use while its verified inputs supply the local session. */
export async function useDevelopmentArchive(
  root: string,
  rows: ArtifactPlanEntry[],
  command: string[],
  options: { path?: string; generation?: string; toolchain?: string },
): Promise<number> {
  const { generation, toolchain } = options;
  if (!generation && new Set(rows.map(({ target }) => target)).size > 1)
    throw new InvalidInput("Select one archive target with --target");
  const matches = generation
    ? inspectFileArtifactGenerations(root, rows, [generation], toolchain)
    : selectFileArtifacts(root, rows, toolchain).flatMap(({ row, artifact }) => (artifact ? [{ row, artifact }] : []));
  const verified = matches.filter(({ artifact }) => artifact.manifest.verification);
  const available = verified.length ? verified : matches;
  const [match] = available;
  if (!match) throw new InvalidInput("Build or import the selected archive before using it");
  if (available.length > 1)
    throw new InvalidInput(
      `Several archives are available. Select --generation from:\n${available.map(({ artifact }) => artifact.generation).join("\n")}`,
    );
  const { row, artifact: selected } = match;
  requireLocalHost(row);
  const recipe = row.definition;
  const native = "nativeProfile" in recipe ? nativeSelection(root, row, recipe) : undefined;
  const managed =
    "storeProfile" in recipe && recipe.bootstrapImage
      ? { ...storeSelection(root, row, recipe), bootstrap: recipe.bootstrapImage }
      : undefined;
  const profile = native?.profile ?? managed?.profile;
  if (!profile) throw new InvalidInput("Select a native archive or a managed export with a pinned bootstrap");
  const roots = profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path);
  const path = options.path ?? (roots.length === 1 ? roots[0] : roots.includes(".") ? "." : undefined);
  if (path === undefined || !roots.includes(path))
    throw new InvalidInput(`Select a language root covered by this archive with --path (${roots.join(", ")})`);
  const cancellation = processCancellation();
  try {
    return await withCacheLock(
      selected.directory,
      async () => {
        const artifact = inspectFileArtifact(root, row, toolchain, selected.generation);
        if (!artifact) throw new StateConflict("The selected archive is no longer available");
        if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
          throw new StateConflict("The archive does not match the current profile inputs");
        if (!artifact.manifest.verification) throw new InvalidInput("Verify the selected archive before using it");
        if (managed) {
          const scratch = mkdtempSync(join(artifact.directory, ".store-shell-"));
          try {
            const file = await stageArtifactPayload(artifact.directory, artifact.manifest, scratch, {
              signal: cancellation.signal,
            });
            if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
              throw new StateConflict("The project profile changed during archive activation");
            cancellation.signal.throwIfAborted();
            return await openStoreArchiveShell(
              root,
              profile,
              managed.bootstrap,
              { file, expected: managed.expected },
              path,
              command,
              cancellation.signal,
            );
          } finally {
            rmSync(scratch, { recursive: true, force: true });
          }
        }
        if (!("nativeProfile" in recipe) || !native) throw new InvalidInput("Expected a native archive selection");
        const identity = nativeArchiveIdentity(row, recipe, native.kind, artifact.manifest.inputs);
        const cache = nativeArchiveWorkspace(root, artifact.directory);
        await withCacheWriter(
          cache,
          async (publish) => {
            if (existsSync(cache)) return;
            await publish(
              async (stage) => {
                // Stage a private copy so the bytes authenticated here are the bytes restored below.
                const archive = await stageArtifactPayload(artifact.directory, artifact.manifest, stage, {
                  signal: cancellation.signal,
                  verifyClone: false,
                });
                const seed = join(stage, "cache");
                const signing = existsSync(join(artifact.directory, artifact.manifest.file + ".sig"))
                  ? publisherSigningPolicy(root)
                  : undefined;
                await restoreNativeArchive(archive, seed, identity, artifact.manifest.sha256, signing);
                cancellation.signal.throwIfAborted();
                writeAtomic(join(seed, nativeArchiveSeed), artifact.manifest.sha256);
                return "cache";
              },
              { mode: "create" },
            );
          },
          { signal: cancellation.signal },
        );
        if (!matchesNativeArchiveSeed(cache, artifact.manifest.sha256))
          throw new StateConflict(
            "The native archive workspace does not match its verified seed; rebuild or reimport in a fresh cache",
          );
        const distribution = distributionRoot(root);
        const launcher = join(distribution, "bin/workbench.mjs");
        const env = {
          ...process.env,
          ...ciCacheEnvironment(cache, userDirectory("data"), true),
          XDG_CACHE_HOME: join(cache, "xdg"),
          PATH: [join(distribution, "bin"), process.env.PATH ?? ""].join(delimiter),
          WORKBENCH_PROJECT_ROOT: root,
          WORKBENCH_TOOLCHAIN: profile.toolchain ?? "",
          WORKBENCH_TOOLCHAIN_ROOT: root,
          WORKBENCH_OFFLINE: "1",
        };
        const args = ["--path", path, ...(profile.toolchain ? ["--toolchain", profile.toolchain] : [])];
        const invocation = { cwd: root, env, signal: cancellation.signal, inheritOutput: true, inheritInput: true };
        const execute = ([program, ...arguments_]: string[]) =>
          runOwnedChild(required(program, "Offline archive command is empty"), arguments_, invocation);
        const install = await execute(
          linuxOfflineCommand([process.execPath, launcher, "tools", "install", ...args, "--exclude-tool", "miri"], env),
        );
        const failure = processFailure("Install tools from the archive", install);
        if (failure) throw failure;
        if (artifact.manifest.inputs !== inputKey(root, row, toolchain))
          throw new StateConflict("The project profile changed during archive activation");
        const session = await execute(
          linuxOfflineCommand(
            [process.execPath, launcher, "shell", "--environment", "native", ...args, "--", ...command],
            env,
          ),
        );
        if (session.error || session.signal !== null || session.status === null)
          throw processFailure("Run archive shell", session) ?? new Error("Archive shell returned no exit status");
        return session.status;
      },
      undefined,
      cancellation.signal,
    );
  } finally {
    cancellation.close();
  }
}

/** Retire only older local builds of a verified replacement. Transfers may carry unique target evidence. */
async function maintainFileArtifactCache(
  root: string,
  row: ArtifactPlanEntry,
  replacement: FileArtifact,
  toolchain?: string,
): Promise<void> {
  if (!replacement.manifest.verification) return;
  if (replacement.generation !== replacement.manifest.inputs) return;
  try {
    const settings = userConfigValues();
    const maximum = settings["cache.max_generations"] as number;
    const ageDays = settings["cache.max_age_days"] as number;
    if (!settings["cache.auto_prune"] || (!maximum && !ageDays)) return;
    const expiry = Date.now() - ageDays * 86_400_000;
    const newer = Date.parse(replacement.manifest.verification.time);
    const inspect = (directory: string) => {
      const manifest = readManifest(directory, row, toolchain);
      if (
        basename(directory) !== manifest.inputs ||
        !manifest.verification ||
        Date.parse(manifest.verification.time) >= newer ||
        readdirSync(directory).some(
          (name) => ![manifestName, manifest.file, cacheSizeMarker, cacheGenerationMarker].includes(name),
        )
      )
        return;
      return manifest;
    };
    const parent = dirname(replacement.directory);
    for (const operation of inspectCacheOperations(parent))
      if (operation.action === "delete" && operation.state === "pending") await recoverCacheOperation(operation);
    const candidates = readdirSync(parent).flatMap((generation) => {
      if (!digestPattern.test(generation) || generation === replacement.generation) return [];
      try {
        const directory = ownedPath(parent, generation);
        const manifest = inspect(directory);
        return manifest?.verification ? [{ directory, time: Date.parse(manifest.verification.time) }] : [];
      } catch {
        return []; // Unrecognized ownership supplies no removal authority.
      }
    });
    candidates.sort((a, b) => b.time - a.time || a.directory.localeCompare(b.directory));
    const selected = candidates.filter(
      ({ time }, index) => (maximum > 0 && index >= maximum - 1) || (ageDays > 0 && time <= expiry),
    );
    if (!selected.length || inputKey(root, row, toolchain) !== replacement.manifest.inputs) return;
    for (const { directory } of selected) {
      if (inspectCacheMetadataLock(directory).state !== CacheLockState.Unlocked) continue;
      try {
        await withCacheLock(
          directory,
          async () => {
            if (keptCacheAssets().has(directory)) return;
            const manifest = inspect(directory);
            if (!manifest) return;
            validatePayload(directory, manifest);
            if ("nativeProfile" in row.definition) {
              const workspace = nativeArchiveWorkspace(root, directory);
              if (existsSync(workspace)) {
                if (!matchesNativeArchiveSeed(workspace, manifest.sha256)) return;
                await removeOwnedCache(workspace);
              } else {
                await recoverCacheDestination(workspace);
              }
            }
            await removeOwnedCache(directory);
          },
          0,
        );
      } catch (error) {
        if (!(error instanceof CacheBusy)) throw error;
      }
    }
  } catch (error) {
    try {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.Command,
        DiagnosticOutcome.Failed,
        { command: "artifact cache maintenance" },
        error,
        "verified artifact retained; older artifacts could not be pruned",
      );
    } catch {
      // Optional maintenance cannot invalidate the verified replacement.
    }
  }
}

function sharedReleaseRecipe(row: ArtifactPlanEntry, toolchain: string | undefined) {
  const recipe = row.definition;
  if (
    row.kind === "release" &&
    row.archive &&
    "package" in recipe &&
    !recipe.package.file &&
    !recipe.build.some((argument) => argument.includes("{format}"))
  )
    return recipeKey({ ...row, archive: undefined }, toolchain);
  return undefined;
}

/** Share a prepared package only within one build request and only across encodings of the same inputs. */
export class FileArtifactBuilds {
  private readonly packages = new Map<string, { remaining: number; cached?: { key: string; scratch: OwnedScratch } }>();

  constructor(
    private readonly root: string,
    rows: readonly ArtifactPlanEntry[],
    private readonly toolchain?: string,
    private readonly preparedImages?: ReadonlyMap<ArtifactPlanEntry["builder"], PreparedCIImage>,
  ) {
    const recipes = new Map<string, { formats: Set<ArtifactPlanEntry["archive"]>; count: number }>();
    for (const row of rows) {
      const key = sharedReleaseRecipe(row, toolchain);
      if (key === undefined) continue;
      const recipe = recipes.get(key) ?? { formats: new Set(), count: 0 };
      recipe.formats.add(row.archive);
      recipe.count++;
      recipes.set(key, recipe);
    }
    for (const [key, recipe] of recipes)
      if (recipe.formats.size > 1) this.packages.set(key, { remaining: recipe.count });
  }

  async build(row: ArtifactPlanEntry, beforeVerification = false): Promise<FileArtifact> {
    const recipe = sharedReleaseRecipe(row, this.toolchain);
    const group = recipe === undefined ? undefined : this.packages.get(recipe);
    const clear = () => {
      group?.cached?.scratch.release();
      if (group) delete group.cached;
    };
    try {
      return await buildFileArtifact(
        this.root,
        row,
        this.toolchain,
        beforeVerification,
        (revision) => {
          if (!group) return undefined;
          const key = inputKey(this.root, { ...row, archive: undefined }, this.toolchain, revision);
          if (group.cached?.key !== key) {
            clear();
            group.cached = { key, scratch: createOwnedScratch(artifactStorage(this.root), "release-build") };
          }
          return join(group.cached.scratch.directory, "package");
        },
        this.preparedImages?.get(row.builder),
      );
    } catch (error) {
      clear();
      throw error;
    } finally {
      if (group && --group.remaining === 0) {
        clear();
        if (recipe !== undefined) this.packages.delete(recipe);
      }
    }
  }

  close(): void {
    for (const group of this.packages.values()) group.cached?.scratch.release();
    this.packages.clear();
  }
}

export async function buildFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  beforeVerification = false,
  sharedDirectory?: (revision: string | null) => string | undefined,
  preparedImage?: PreparedCIImage,
): Promise<FileArtifact> {
  requireLocalHost(row);
  if (row.workspace !== "host") throw new InvalidInput(`${row.profile}: file recipes require a host workspace`);
  artifactFileName(row);
  const revision = artifactSourceRevision(root);
  const selected = resolveFileRecipe(root, row);
  const sourceInputs = inputKey(root, row, toolchain, revision, undefined, selected);
  const inputs = preparedImage ? imageHash(JSON.stringify([sourceInputs, preparedImage.image])) : sourceInputs;
  const directory = cachePath(root, inputs);
  mkdirSync(resolve(directory, ".."), { recursive: true, mode: 0o700 });
  return withCacheWriter(directory, async (publish) => {
    if (existsSync(directory)) {
      const manifest = readManifest(directory, row, toolchain);
      if (manifest.inputs !== inputs) throw new StateConflict("Artifact cache belongs to a different input generation");
      validatePayload(directory, manifest);
      discardStaleVerification(root, manifest, row);
      const needsVerification =
        preparedInputArchive(row) ||
        !manifest.verification ||
        (row.kind === "release" && manifest.verification.revision !== revision);
      const result = {
        generation: inputs,
        directory,
        manifest:
          !beforeVerification && needsVerification
            ? await verifyPayload(root, row, directory, manifest, toolchain)
            : manifest,
      };
      if (!beforeVerification) await maintainFileArtifactCache(root, row, result, toolchain);
      return result;
    }
    let manifest: FileArtifactManifest | undefined;
    await publish(
      async (stage) => {
        const packed = await runRecipe(root, row, "build", stage, {
          toolchain,
          selected,
          expectedInputs: sourceInputs,
          sharedPackage: sharedDirectory?.(revision),
          preparedImage,
        });
        if (inputKey(root, row, toolchain) !== sourceInputs)
          throw new StateConflict("Artifact inputs changed during the build");
        manifest = payloadManifest(stage, row, inputs, revision, toolchain, packed);
        if (!beforeVerification) manifest = await verifyPayload(root, row, stage, manifest, toolchain);
        else manifestOutput(stage, manifest);
      },
      { mode: "create", externalWriters: true },
    );
    if (!manifest) throw new Error("Artifact preparation did not retain a manifest");
    const result = { generation: inputs, directory, manifest };
    await maintainFileArtifactCache(root, row, result, toolchain);
    return result;
  });
}

export async function exportFileArtifact(artifact: FileArtifact, destination: string, unverified = false) {
  if (!artifact.manifest.verification && !unverified)
    throw new InvalidInput("Verify the artifact before export or explicitly opt in to unverified transfer");
  const checkDestination = (path: string) => {
    const fromCache = relative(dirname(artifact.directory), path);
    if (!isAbsolute(fromCache) && fromCache !== ".." && !fromCache.startsWith(`..${sep}`))
      throw new InvalidInput("Export to a directory outside the artifact cache");
  };
  checkDestination(resolve(destination));
  mkdirSync(destination, { recursive: true });
  const parent = realpathSync(destination);
  checkDestination(parent);
  const contents = Buffer.from(encodeManifest(artifact.manifest));
  const checksum = createHash("sha256").update(contents).digest("hex");
  const directory = ownedPath(parent, `artifact-${checksum}`);
  const delivery = { directory, manifestSha256: checksum };
  return withCacheLock(
    artifact.directory,
    async () =>
      withCacheLock(
        directory,
        async () => {
          if (existsSync(directory)) {
            if (!manifestBytes(directory).equals(contents))
              throw new StateConflict(`Artifact export has a different manifest: ${directory}`);
            validatePayload(directory, artifact.manifest);
            return delivery;
          }
          const stage = mkdtempSync(join(parent, ".artifact-export-"));
          try {
            const file = ownedPath(artifact.directory, artifact.manifest.file);
            await transferArtifactPayload(file, join(stage, artifact.manifest.file), artifact.manifest);
            if (existsSync(file + ".sig"))
              writeAtomic(
                join(stage, artifact.manifest.file + ".sig"),
                readBoundedFile(file + ".sig", 64 * 1024, "artifact signature"),
              );
            writeAtomic(join(stage, manifestName), contents);
            renameSync(stage, directory);
            return delivery;
          } finally {
            rmSync(stage, { recursive: true, force: true });
          }
        },
        undefined,
        undefined,
        { mutable: false },
      ),
    undefined,
    undefined,
    { mutable: false },
  );
}

/** Package signed metadata around previously qualified inputs and qualify the resulting archive before delivery. */
export async function exportSignedNativeArchive(
  root: string,
  row: ArtifactPlanEntry,
  artifact: FileArtifact,
  destination: string,
  toolchain?: string,
) {
  const recipe = fileRecipe(row);
  if (!("nativeProfile" in recipe) || !artifact.manifest.verification)
    throw new InvalidInput("Select a verified native toolchain or development archive to sign");
  const { kind, profile } = nativeSelection(root, row, recipe);
  const identity = nativeArchiveIdentity(row, recipe, kind, artifact.manifest.inputs);
  const policy = publisherSigningPolicy(root);
  const scratch = nativeArchiveScratch(root, "inputs");
  const cancellation = processCancellation();
  try {
    const archive = join(scratch.directory, artifact.manifest.file);
    const cache = join(scratch.directory, "cache");
    const signed = await withCacheLock(
      artifact.directory,
      async () => {
        const source = validatePayload(artifact.directory, artifact.manifest);
        if (existsSync(source + ".sig")) {
          await verifyPublisherFiles(
            policy,
            "release",
            [{ file: source, signature: source + ".sig" }],
            cancellation.signal,
          );
          return true;
        }
        await restoreNativeArchive(source, cache, identity, artifact.manifest.sha256);
        return false;
      },
      undefined,
      undefined,
      { mutable: false },
    );
    let verified = artifact;
    if (!signed) {
      const paths = profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path);
      await writeNativeArchive(cache, archive, identity, {
        policy,
        revision: artifact.manifest.revision,
        downloads: nativeArtifactDownloads(root, paths, toolchain ?? profile.toolchain),
      });
      await signPublisherFile(policy, "release", archive, archive + ".sig", cancellation.signal);
      verified = await importFileArtifact(root, row, archive, undefined, toolchain ? { toolchain } : {});
    }
    const delivery = await exportFileArtifact(verified, destination);
    const file = ownedPath(delivery.directory, verified.manifest.file);
    await verifyPublisherFiles(policy, "release", [{ file, signature: file + ".sig" }], cancellation.signal);
    return delivery;
  } finally {
    scratch.release();
    cancellation.close();
  }
}

export async function importFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  source: string,
  expected: string | undefined,
  options: { toolchain?: string; verifiedOnTarget?: boolean } = {},
) {
  const { toolchain, verifiedOnTarget = false } = options;
  if (!verifiedOnTarget) requireLocalHost(row);
  const from = realpathSync(source);
  const sourceInfo = lstatSync(from);
  const standalone = sourceInfo.isFile();
  const native = "nativeProfile" in row.definition;
  const signaturePath = `${standalone ? from : ownedPath(from, artifactFileName(row))}.sig`;
  const signing =
    native && (hasPublisherSigningPolicy(root) || existsSync(signaturePath)) ? publisherSigningPolicy(root) : undefined;
  if (expected !== undefined || !signing) digest(expected, "transfer SHA-256");
  let manifest: FileArtifactManifest;
  if (standalone) {
    if (!native || verifiedOnTarget)
      throw new InvalidInput("Only native input archives support importing a standalone file");
    const sha256 = nativeArchiveDigest(from);
    if (expected !== undefined && sha256 !== expected)
      throw new StateConflict("Native archive does not match the supplied SHA-256");
    manifest = {
      version: 1,
      recipe: recipeKey(row, toolchain),
      inputs: inputKey(root, row, toolchain),
      revision: null,
      file: artifactFileName(row),
      sha256,
      bytes: sourceInfo.size,
    };
  } else {
    const contents = manifestBytes(from);
    if (expected !== undefined && createHash("sha256").update(contents).digest("hex") !== expected)
      throw new StateConflict("Artifact manifest does not match the supplied SHA-256");
    manifest = decodeManifest(manifestValue(contents), row, toolchain);
  }
  if (preparedInputArchive(row) && inputKey(root, row, toolchain) !== manifest.inputs)
    throw new StateConflict("Prepared artifact does not match the receiving project profile inputs");
  const revision = verifiedOnTarget ? artifactSourceRevision(root) : undefined;
  const proof = manifest.verification;
  if (
    verifiedOnTarget &&
    (row.kind !== "release" ||
      !revision ||
      manifest.revision !== revision ||
      proof?.revision !== revision ||
      proof.verifier !== verifierKey(root, row))
  )
    throw new StateConflict(
      "A verified release transfer requires target verification from this exact clean source revision",
    );
  const retainVerification = async (directory: string, candidate: FileArtifactManifest) => {
    if (signing) {
      const file = validatePayload(directory, candidate);
      const cancellation = processCancellation();
      const temporary = nativeArchiveScratch(root, "verify");
      try {
        const signature = join(temporary.directory, "archive.sig");
        const proof = readBoundedFile(signaturePath, 64 * 1024, "artifact signature");
        writeAtomic(signature, proof);
        await verifyPublisherFiles(signing, "release", [{ file, signature }], cancellation.signal);
        const verified = await verifyPayload(root, row, directory, candidate, toolchain, signing);
        writeAtomic(file + ".sig", proof);
        return verified;
      } finally {
        temporary.release();
        cancellation.close();
      }
    }
    if (!verifiedOnTarget || !proof) return verifyPayload(root, row, directory, candidate, toolchain);
    validatePayload(directory, candidate);
    if (artifactSourceRevision(root) !== revision) throw new StateConflict("Artifact import source changed");
    const verified: FileArtifactManifest = { ...candidate, verification: { ...proof, source: "transfer" } };
    manifestOutput(directory, verified);
    return verified;
  };
  const payload = standalone ? from : ownedPath(from, manifest.file);
  const generation = transferGeneration(manifest);
  const directory = cachePath(root, generation);
  mkdirSync(resolve(directory, ".."), { recursive: true, mode: 0o700 });
  return withCacheWriter(directory, async (publish) => {
    if (existsSync(directory)) {
      if (!standalone) validatePayload(from, manifest);
      const current = readManifest(directory, row, toolchain);
      if (transferGeneration(current) !== generation || !current.verification)
        throw new StateConflict("Existing artifact import is not verified");
      validatePayload(directory, current);
      return {
        generation,
        directory,
        manifest:
          !preparedInputArchive(row) &&
          current.verification.verifier === verifierKey(root, row) &&
          (verifiedOnTarget || current.verification.source !== "transfer") &&
          (row.kind !== "release" || current.verification.revision === (revision ?? artifactSourceRevision(root)))
            ? current
            : await retainVerification(directory, current),
      };
    }
    let verified: FileArtifactManifest | undefined;
    await publish(
      async (stage) => {
        const target = join(stage, manifest.file);
        await transferArtifactPayload(payload, target, manifest, { verifyClone: false });
        verified = await retainVerification(stage, manifest);
      },
      { mode: "create", externalWriters: true },
    );
    if (!verified) throw new Error("Artifact import did not retain verification");
    return { generation, directory, manifest: verified };
  });
}
