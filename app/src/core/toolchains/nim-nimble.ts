import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { release } from "node:os";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { managedCheckInputs } from "../execution/environments/managed/managed-check-inputs.mjs";
import { hashFile, hashFileAsync } from "../runtime/file-reads.js";
import { required } from "../runtime/invariants.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { ownedPath } from "../runtime/paths.js";
import { userDirectory } from "../storage/storage.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { artifactLimits } from "./acquisition/artifact-streams.js";
import {
  prepareDependencies,
  preparedPackageDirectory,
  preparedReceipt,
  preparedTreeReady,
  stagePreparedTree,
} from "./prepared-tree.js";
import { download, extractArchive, stageVerifiedPackageArchive, toolDownloadPath } from "./tool-downloads.js";
import { execute, executeOwnedTool, findSelectedTool } from "./tool-execution.js";

import { macosSDK } from "../execution/checks/check-macos-isolation.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { createOwnedScratch, createWindowsDirectoryAlias } from "../runtime/owned-scratch.mjs";
import { publishCheckedFiles, type CheckedFile } from "../runtime/file-publication.mjs";
import {
  frozenNimbleInputs,
  frozenNimbleTree,
  literalNimbleManifest,
  lockFile,
  nimbleBytes,
  nimbleCandidates,
  nimbleManifest,
  resolveNimbleGraph,
  sha256,
  sourcesFile,
  verifiedNimbleTree,
  type NimbleCandidate,
  type ResolvedNimbleCandidate,
  normalizedPackage,
} from "../../../../examples/languages/nim/scripts/nimble-inputs.mts";

const receipt = ".workbench-nimble";
const packageTree = "packages";
// Reserve space under MAX_PATH for archive roots and Nim's generated C and object filenames.
const nimDirectoryBudget = 128;

function selectedExecutable(name: string, env: NodeJS.ProcessEnv) {
  return required(findSelectedTool(name, env), `The Nim environment requires ${name}`);
}

function selectedNimTools(env: NodeJS.ProcessEnv) {
  const family = required(env.WORKBENCH_COMPILER, "Select a C compiler through Workbench");
  if (family !== "clang" && family !== "gcc" && family !== "msvc")
    throw new Error("Unsupported Nim C backend compiler");
  const compiler = env.WORKBENCH_CC ?? selectedExecutable(family === "msvc" ? "cl" : family, env);
  if (!isAbsolute(compiler)) throw new Error("Missing selected Workbench C compiler");
  const nim = selectedExecutable("nim", env);
  const nimble = selectedExecutable("nimble", env);
  return { nim, nimble, compiler, family };
}

function toolIdentity(root: string, tools: ReturnType<typeof selectedNimTools>, env: NodeJS.ProcessEnv) {
  const digests = [tools.nim, tools.nimble, tools.compiler].map((path) =>
    hashFile(realpathSync(path), artifactLimits.file, "Nim toolchain"),
  );
  const version = execute(tools.nim, ["--version"], { cwd: root, env, capture: true, timeout: 10_000 });
  if (!/^Nim Compiler Version 2\.(?:2|4)\.\d+\b/.test(version))
    throw new Error("The selected compiler must be from Nim 2.2 or 2.4");
  const nimbleVersion = execute(tools.nimble, ["--version"], { cwd: root, env, capture: true, timeout: 10_000 });
  if (!/^nimble v\d+\.\d+\.\d+\b/i.test(nimbleVersion))
    throw new Error("The selected Nimble executable did not report its version");
  const report = process.report.getReport() as { header: { glibcVersionRuntime?: string } };
  return [
    digests,
    version,
    nimbleVersion,
    tools.family,
    env.WORKBENCH_C_STANDARD,
    env.WORKBENCH_COMPILER_VERSION,
    env.SDKROOT,
    env.WindowsSDKVersion,
    env.VCToolsInstallDir,
    release(),
    report.header.glibcVersionRuntime,
  ];
}

function installation(root: string, env: NodeJS.ProcessEnv) {
  // The pinned Clang runs directly, bypassing Apple's compiler shim. Use the same SDK for the cache key and build.
  if (process.platform === "darwin" && !env.SDKROOT)
    env.SDKROOT = required(macosSDK(env), "Select an installed macOS SDK with xcode-select");
  const tools = selectedNimTools(env);
  const inputs = frozenNimbleInputs(root);
  const identity = createHash("sha256")
    .update(JSON.stringify([1, process.platform, process.arch, toolIdentity(root, tools, env), inputs.hashes]))
    .digest("hex");
  const cache = env.WORKBENCH_CACHE_HOME ?? userDirectory("cache");
  if (!isAbsolute(cache)) throw new Error("WORKBENCH_CACHE_HOME must be absolute");
  const destination = preparedPackageDirectory("nim", identity, env);
  return { tools, inputs, identity, destination, cache };
}

export async function scopedNimInstallation(root: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const { identity, destination } = installation(root, { ...env });
  if (
    !(await preparedTreeReady(join(destination, receipt), join(destination, packageTree), identity, "content", signal))
  )
    throw new Error("Scoped Nimble dependencies are missing or changed. Run Workbench preparation.");
  return destination;
}

async function acquireNimbleArchives(
  root: string,
  inputs: readonly NimbleCandidate[],
  env: NodeJS.ProcessEnv,
  cache: string,
  signal: AbortSignal,
  connected = false,
) {
  const managed = connected ? undefined : managedInputRepository(root);
  return mapWork(inputs, { capacity: 4, signal }, async ({ source, sha256 }) => {
    if (managed) return managedInputSource(managed, source.url, source.hash);
    if (env.WORKBENCH_MANAGED_COMPILER === "1")
      throw new Error("Verified Nimble archives are unavailable in the selected managed environment");
    const asset = { url: source.url, sha256 };
    if (env.WORKBENCH_OFFLINE !== "1") return download(asset, { signal });
    const file = toolDownloadPath(asset, cache);
    if (!existsSync(file)) throw new Error("Verified Nimble archives are unavailable in the offline cache");
    if ((await hashFileAsync(file, signal, artifactLimits.compressed)) !== sha256)
      throw new Error("Cached Nimble archive failed SHA-256 verification");
    return file;
  });
}

async function extractNimbleArchive(
  file: string,
  staging: string,
  tree: string,
  entry: NimbleCandidate,
  signal: AbortSignal,
) {
  const directory = join(tree, entry.source.name);
  const input = join(staging, entry.source.name + "-archive");
  mkdirSync(directory);
  mkdirSync(input, { mode: 0o700 });
  const asset = { url: entry.source.url, sha256: entry.sha256, format: "tar" as const };
  const archive = await stageVerifiedPackageArchive(file, input, asset, artifactLimits.compressed, signal);
  await extractArchive(archive, directory, { ...asset, strip: 0, bin: "." }, undefined, signal);
  return directory;
}

async function lockNimble(root: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  if (
    env.WORKBENCH_OFFLINE === "1" ||
    env.WORKBENCH_CHECK_SCOPED === "1" ||
    env.WORKBENCH_MANAGED_COMPILER === "1" ||
    (env.WORKBENCH_CHECK_ENVIRONMENT !== undefined && env.WORKBENCH_CHECK_ENVIRONMENT !== "native")
  )
    throw new Error(
      "Generate the Nimble lock with the explicit dependency-lock role in a connected native environment",
    );
  const cache = env.WORKBENCH_CACHE_HOME ?? userDirectory("cache");
  if (!isAbsolute(cache)) throw new Error("WORKBENCH_CACHE_HOME must be absolute");
  const manifest = nimbleManifest(root);
  const manifestBytes = nimbleBytes(root, manifest);
  const { candidates, sourceBytes } = nimbleCandidates(root);
  const project = literalNimbleManifest(manifest, manifestBytes);
  const optionalInput = (file: string) => (existsSync(ownedPath(root, file)) ? nimbleBytes(root, file) : undefined);
  const previousLock = optionalInput(lockFile);
  const managedFile = "managed-check-inputs.json";
  const previousManaged = optionalInput(managedFile);
  const nim = selectedExecutable("nim", env);
  const banner = execute(nim, ["--version"], { cwd: root, env, capture: true, timeout: 10_000 });
  const version = required(
    /^Nim Compiler Version (2\.(?:2|4)\.\d+)\b/.exec(banner)?.[1],
    "Missing selected Nim version",
  );
  const proposed = [...candidates.entries()];
  const archives = await acquireNimbleArchives(
    root,
    proposed.map(([, entry]) => entry),
    env,
    cache,
    signal,
    true,
  );
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const scratch = createOwnedScratch(cache, "nimble-lock");
  try {
    const packageRoot = join(scratch.directory, "packages");
    mkdirSync(packageRoot);
    const verified = new Map<string, ResolvedNimbleCandidate>();
    for (const [index, [key, entry]] of proposed.entries()) {
      const directory = await extractNimbleArchive(
        required(archives[index], "Missing verified Nimble archive"),
        scratch.directory,
        packageRoot,
        entry,
        signal,
      );
      const { root: extracted, sha1 } = await verifiedNimbleTree(directory, entry, signal);
      const file = nimbleManifest(extracted);
      if (normalizedPackage(file.slice(0, -".nimble".length)) !== key)
        throw new Error(`Nimble source archive has an unexpected manifest name: ${file}`);
      const metadata = literalNimbleManifest(file, nimbleBytes(extracted, file));
      if (metadata.srcDir !== entry.source.srcDir)
        throw new Error(`Nimble source directory differs from the reviewed inventory: ${entry.source.name}`);
      verified.set(key, { ...entry, ...metadata, sha1 });
    }
    const ordered = resolveNimbleGraph(project, verified, version);
    const stringify = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
    const lock = stringify({
      version: 2,
      packages: Object.fromEntries(
        ordered.map(({ source, version, repository, dependencies, sha1 }) => [
          source.name,
          {
            version,
            vcsRevision: source.revision,
            url: repository,
            downloadMethod: "git",
            dependencies,
            checksums: { sha1 },
          },
        ]),
      ),
      tasks: {},
    });
    const declaration = {
      schema_version: 1,
      source_hashes: Object.fromEntries(
        [[lockFile, sha256(Buffer.from(lock))] as const, [manifest, sha256(manifestBytes)] as const].sort(),
      ),
      inputs: ordered.map(({ source }) => source),
    };
    const declared = stringify(declaration);
    const output = (file: string, contents: string, expected: Buffer | undefined): CheckedFile => ({
      path: ownedPath(root, file),
      contents,
      expected,
      mode: 0o644,
    });
    const outputs = [output(lockFile, lock, previousLock), output(sourcesFile, declared, sourceBytes)];
    if (previousManaged)
      outputs.push(
        output(
          managedFile,
          stringify(
            managedCheckInputs(root, undefined, {
              inventory: Buffer.from(declared),
              sourceBytes: new Map([
                [lockFile, Buffer.from(lock)],
                [manifest, manifestBytes],
              ]),
            }),
          ),
          previousManaged,
        ),
      );
    publishCheckedFiles(outputs, (path) => {
      signal.throwIfAborted();
      if (!nimbleBytes(root, manifest).equals(manifestBytes))
        throw new Error("Nimble manifest changed during lock generation");
      ownedPath(root, relative(root, path).replaceAll("\\", "/"));
    });
  } finally {
    scratch.release();
  }
}

export async function executeNimNimbleRole(
  root: string,
  role: string,
  args: readonly string[] = [],
  base: NodeJS.ProcessEnv = process.env,
) {
  if (args.length) throw new Error("Nim check roles take no additional arguments");
  if (!["prepare", "format", "format-write", "lint", "test", "build", "release", "lock"].includes(role))
    throw new Error(`Unknown Nim check operation: ${role}`);
  const cancellation = processCancellation();
  const { signal } = cancellation;
  try {
    if (role === "lock") {
      await lockNimble(root, base, signal);
      return;
    }
    const env = Object.fromEntries(Object.entries(base).filter(([name]) => !/^(?:NIM|WORKBENCH_NIM)/i.test(name)));
    const script = ownedPath(root, "scripts/check.mjs");
    const run = async () => {
      if (!lstatSync(script, { throwIfNoEntry: false })?.isFile())
        throw new Error("This Nim project needs a project-owned scripts/check.mjs check recipe");
      const build = env.WORKBENCH_BUILD_DIR;
      const alias = build && (await createWindowsDirectoryAlias(build, nimDirectoryBudget));
      try {
        if (alias) env.WORKBENCH_BUILD_DIR = alias.path;
        await executeOwnedTool(process.execPath, [script, role], { cwd: root, env, signal });
      } finally {
        if (alias) alias.release();
      }
    };
    if (role === "format" || role === "format-write") {
      // Resolve the pinned environment's formatter even when dependency preparation is unavailable.
      env.WORKBENCH_NIMPRETTY = selectedExecutable("nimpretty", env);
      await run();
      return;
    }

    const { tools, inputs, identity, destination: cached, cache } = installation(root, env);
    const scoped = base.WORKBENCH_CHECK_SCOPED === "1";
    const destination = scoped
      ? required(base.WORKBENCH_CHECK_PREPARED_NIM, "Missing scoped Nimble dependencies")
      : cached;
    const payload = join(destination, packageTree);
    const ready = (verification: "shape" | "content") =>
      preparedTreeReady(join(destination, receipt), payload, identity, verification, signal);
    if (scoped && !preparedReceipt(join(destination, receipt), payload, identity))
      throw new Error("Scoped Nimble dependencies do not match the selected compiler and lock");
    if (!scoped && (role === "prepare" || role === "release")) {
      await prepareDependencies({
        destination,
        cache: "Nimble sources",
        signal,
        refresh: role === "prepare" && !!base.WORKBENCH_PREPARE_HOST_CACHE,
        ready,
        acquire: () => acquireNimbleArchives(root, inputs.ordered, base, cache, signal),
        build: async (archives, work, publish) => {
          const source = join(work.directory, packageTree);
          mkdirSync(source);
          for (const [index, entry] of inputs.ordered.entries()) {
            const directory = await extractNimbleArchive(
              required(archives[index], "Missing verified Nimble archive"),
              work.directory,
              source,
              entry,
              signal,
            );
            await frozenNimbleTree(directory, entry, signal);
          }
          if (JSON.stringify(frozenNimbleInputs(root).hashes) !== JSON.stringify(inputs.hashes))
            throw new Error("Nimble inputs changed during preparation");
          await publish(
            async (staging) => {
              await stagePreparedTree(source, staging, packageTree, receipt, identity, "Nimble sources", signal);
            },
            { mode: existsSync(destination) ? "replace-owned" : "create" },
          );
        },
      });
    }
    if (role === "prepare") return;
    const runPrepared = async () => {
      env.WORKBENCH_NIM = tools.nim;
      env.WORKBENCH_CC = tools.compiler;
      const alias = await createWindowsDirectoryAlias(payload, nimDirectoryBudget);
      try {
        const packages = alias?.path ?? payload;
        env.WORKBENCH_NIM_PACKAGE_PATHS = JSON.stringify(
          inputs.ordered.map((entry) => join(packages, entry.source.name, entry.archiveDir, entry.source.srcDir)),
        );
        await run();
      } finally {
        alias?.release();
      }
    };
    if (scoped) {
      await runPrepared();
      return;
    }
    if (!existsSync(destination)) throw new Error("Verified Nimble sources are missing. Run Workbench preparation.");
    await withCacheWriter(
      destination,
      async () => {
        if (!(await ready("content"))) throw new Error("Verified Nimble sources changed. Run Workbench preparation.");
        await runPrepared();
      },
      { signal },
    );
  } finally {
    cancellation.close();
  }
}
