import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { decodeArtifactManifest, type FileArtifactManifest } from "./artifact-manifest.mjs";
import { imageHash } from "./image-contract.js";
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
  prepareStoreArchive,
  runPreparedManagedPackage,
  verifyStoreArchive,
} from "./offline-profiles.js";
import {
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
import { distributionRoot, rootOf } from "../projects/project-context.js";
import { readConfig, readLanguageRoots, selectProject } from "../projects/project-configuration.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { CheckCancellation } from "../execution/checks/check-cancellation.js";
import { runCommandAsync } from "../execution/checks/check-command.js";
import { gitRevision } from "../git/refs.js";
import { gitBytes } from "../git/git-snapshot.js";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import { CILifecycle, withCIProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { materializeDistribution } from "../distribution/runtime-distribution.js";
import { runOwnedChild } from "../runtime/owned-child.mjs";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { required } from "../runtime/invariants.js";
import { userDirectory } from "../storage/storage.js";
import { packReleaseDirectory, unpackReleaseDirectory } from "./release-directory.js";
import { type PublisherSigningPolicy } from "./publisher-signatures.mts";
import { withExecutionEnvironment } from "../execution/environments/execution-context.js";
import { executionEnvironment } from "../execution/environments/execution-resources.js";
import type { PreparedCIImage } from "../execution/ci/support/ci-image-contract.mjs";
export const nativeArchiveSeed = ".workbench-archive-seed";
export const digestPattern = /^[a-f0-9]{64}$/;
const fileExtensions = {
  "nix-export": "nix-export",
  "guix-export": "guix-export",
  squashfs: "squashfs",
  dmg: "dmg",
  apptainer: "sif",
} as const;

export function fileRecipe(row: ArtifactPlanEntry): FileArtifactRecipe | StoreArtifactRecipe | NativeArchiveRecipe {
  if ("offlineProfile" in row.definition) throw new InvalidInput(`${row.profile}: use the OCI image operation`);
  return row.definition;
}

export function nativeSelection(root: string, row: ArtifactPlanEntry, recipe: NativeArchiveRecipe) {
  if (row.builder !== "native" || row.kind === "release")
    throw new InvalidInput("Native input archives require a native toolchain or development profile");
  const profile = offlineProfile(root, recipe.nativeProfile);
  if (profile.builder !== "native" || (profile.offline.kind ?? "development") !== row.kind)
    throw new InvalidInput("Native input archive does not match the selected profile");
  return { profile, kind: row.kind, architecture: row.platform.endsWith("-arm64") ? "arm64" : "x64" };
}

export function nativeArchiveIdentity(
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

export function preparedInputArchive(row: ArtifactPlanEntry): boolean {
  return "storeProfile" in row.definition || "nativeProfile" in row.definition;
}

export function storeSelection(root: string, row: ArtifactPlanEntry, recipe: StoreArtifactRecipe) {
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

export function sourceFileReader(root: string, requested: readonly string[], repository: boolean) {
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

export function recipeSourcePaths(rows: readonly ArtifactPlanEntry[]): string[] {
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
          : [
              recipe.inputs,
              recipe.build,
              ...(recipe.path ? [recipe.path] : []),
              ...(recipe.package ? [recipe.package] : []),
            ]),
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

export function resolveFileRecipe(root: string, row: ArtifactPlanEntry) {
  const recipe = fileRecipe(row);
  if ("nativeProfile" in recipe) return { backend: "native" as const, recipe, ...nativeSelection(root, row, recipe) };
  if ("storeProfile" in recipe) return { backend: "store" as const, recipe, ...storeSelection(root, row, recipe) };
  return { backend: "command" as const, recipe };
}

export function inputKey(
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

export function artifactStorage(root: string): string {
  return buildPaths(root, root, "native", {}, false).storageRoot;
}

export function cachePath(root: string, generation: string): string {
  return ownedPath(artifactStorage(root), `artifacts/${imageHash(realpathSync(root))}/${generation}`);
}

export function nativeArchiveScratch(root: string, purpose: "inputs" | "verify") {
  return createOwnedScratch(ownedPath(artifactStorage(root), "native-archives"), purpose);
}

export function nativeArchiveWorkspace(root: string, artifactDirectory: string): string {
  // Keep installed executable paths short enough for Windows process creation.
  return ownedPath(artifactStorage(root), `native-archives/${imageHash(artifactDirectory)}`);
}

export function matchesNativeArchiveSeed(cache: string, sha256: string): boolean {
  const receipt = join(cache, nativeArchiveSeed);
  return existsSync(receipt) && readBoundedFile(receipt, 64, "native archive seed").toString() === sha256;
}

export function decodeManifest(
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

export function requireLocalHost(row: ArtifactPlanEntry) {
  if (row.platform !== artifactHost())
    throw new InvalidInput(`${row.profile}: ${row.format} requires a ${row.platform} builder or verifier`);
}

export async function runRecipe(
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
    verificationPackage?: string | undefined;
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
            lifecycle.signal,
          );
        else mkdirSync(cache, { mode: 0o700 });
        await lifecycle.checkpoint();
        await runNativeArchivePreparation(root, source, cache, profile, recipe.bootstrapImage, kind, phase);
        await lifecycle.checkpoint();
        const packed =
          phase === "build"
            ? await writeNativeArchive(cache, artifact, identity, undefined, lifecycle.signal)
            : undefined;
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
    const executionPath = "path" in recipe ? recipe.path : undefined;
    const directory = executionPath
      ? ownedPath(commandRoot, executionPath)
      : candidate
        ? ownedPath(commandRoot, candidate.path)
        : source;
    const packaging = "package" in recipe ? recipe.package : undefined;
    const packageReady = sharedPackage !== undefined && existsSync(sharedPackage);
    let packageDirectory = options.verificationPackage;
    if (packaging && !packageReady && !packageDirectory) {
      packageDirectory = sharedPackage ?? join(output, phase === "verify" ? "extracted release" : "package");
      mkdirSync(packageDirectory, { mode: 0o700 });
      if (phase === "build") {
        env.WORKBENCH_PROJECT_ROOT = root;
        env.WORKBENCH_RELEASE_OUTPUT = packageDirectory;
        Object.assign(env, executionEnvironment(root));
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

export function verifierKey(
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
  const invocation = image
    ? [recipe.verify, image.name, offlineInputs(root, image, row.platform.slice("linux-".length))]
    : recipe.verify;
  const inputs =
    ("verifyInputs" in recipe ? recipe.verifyInputs : undefined) ?? ("inputs" in recipe ? recipe.inputs : []);
  const nixImage = recipe.verify.some((argument) => argument.includes("{nix_image}"))
    ? readConfig(root).checks?.nix_docker_image
    : undefined;
  if (inputs.length) {
    // CI can consume target evidence on another OS. File bytes and Git revision
    // are portable across filesystems with different executable-mode support.
    const files = readFiles(inputs).map(([name, sha256]) => [name, sha256]);
    return imageHash(JSON.stringify([invocation, nixImage, inputs, files]));
  }
  return imageHash(JSON.stringify([invocation, nixImage]));
}
