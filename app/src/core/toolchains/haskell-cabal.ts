import { projectRelative } from "../runtime/files.js";
import { createHash } from "node:crypto";
import {
  constants,
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { validateCabalPlan } from "./cabal-plan.mts";
import { hackageArchiveLimit, hackageArchives, hackageRegistry } from "./hackage-lock.mts";
import { packageOutputAsync } from "../artifacts/package-output.js";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { copyFileDigest } from "../runtime/file-reads.js";
import { required } from "../runtime/invariants.js";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { createOwnedScratch, withWindowsToolDirectory } from "../runtime/owned-scratch.mjs";
import { ownedPath } from "../runtime/paths.js";
import { lockedArchives } from "./locked-archives.js";
import { readCabalMetadata, readHackageLock, verifyCabalProject } from "./hackage-metadata.js";
import {
  toolFingerprints,
  verifiedInstallation,
  prepareDependencies,
  requirePreparedInput,
  preparedPackageDirectory,
  preparedTreeReady,
  stagePreparedTree,
} from "./prepared-tree.js";
import { executeOwnedTool, findSelectedTool } from "./tool-execution.js";

const receiptName = ".workbench-hackage";

function haskellTool(name: string, env: NodeJS.ProcessEnv, selected?: string) {
  if (selected !== undefined && !isAbsolute(selected))
    throw new Error(`The selected ${name} executable must be an absolute path`);
  return realpathSync(
    required(
      findSelectedTool(selected ?? name, env),
      `The Haskell environment requires the selected ${name} executable`,
    ),
  );
}

export function selectedHaskellTools(env: NodeJS.ProcessEnv) {
  const ghc = haskellTool("ghc", env, env.WORKBENCH_GHC);
  return {
    cabal: haskellTool("cabal", env, env.WORKBENCH_CABAL),
    ghc,
    ghcPkg: haskellTool("ghc-pkg", env, join(dirname(ghc), "ghc-pkg")),
  };
}

async function selectedInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const tools = selectedHaskellTools(env);
  const lock = readHackageLock(directory);
  const identity = createHash("sha256")
    .update(
      JSON.stringify([1, process.platform, process.arch, await toolFingerprints(Object.values(tools), signal), lock]),
    )
    .digest("hex");
  const destination = preparedPackageDirectory("haskell", identity, env);
  return { tools, lock, identity, destination };
}

export async function scopedHaskellInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const { destination, identity } = await selectedInstallation(directory, env, signal);
  await requirePreparedInput(
    "Scoped Hackage dependencies",
    join(destination, receiptName),
    join(destination, "repository"),
    identity,
    signal,
  );
  return destination;
}

export function cabalEnvironment(home: string, store: string, repository: string, base = process.env) {
  mkdirSync(home, { recursive: true });
  const config = join(home, "workbench.config");
  const path = (file: string) => {
    if (/[\r\n]/.test(file)) throw new Error("Cabal state paths cannot contain line breaks");
    // Hackage Security needs a native drive root (D:\) when updating the Windows index.
    return file;
  };
  writeFileSync(
    config,
    [
      repository,
      `remote-repo-cache: ${path(join(home, "packages"))}`,
      `store-dir: ${path(store)}`,
      "write-ghc-environment-files: never",
      "",
    ].join("\n"),
  );
  const env = Object.fromEntries(
    Object.entries(base).filter(([name]) => !/^(?:CABAL(?:_|$)|GHC(?:_|$)|GHC_PACKAGE_PATH$|HPCTIXFILE$)/i.test(name)),
  );
  return { ...env, CABAL_DIR: home, CABAL_CONFIG: config, GHC_ENVIRONMENT: "-" };
}

/** The scratch repository is the sole source. Validate the dry run before Cabal may compile anything. */
export async function planLocalCabalBuild(
  tools: ReturnType<typeof selectedHaskellTools>,
  project: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  lock: ReturnType<typeof readHackageLock>,
  options: string[],
  builddir: string,
  executable?: string,
) {
  const run = (args: string[]) => executeOwnedTool(tools.cabal, args, { cwd, env, signal });
  const command = (args: string[]) => [...args, ...options, "--builddir=" + builddir];
  const build = (args: string[]) => run(command(args));
  await run(["update"]);
  await build(["build", "all", "--dry-run"]);
  const executables = validateCabalPlan(
    readCabalMetadata(join(builddir, "cache", "plan.json")),
    project,
    lock,
    "repository",
    executable,
  );
  return { run: build, executables, command };
}

/** Resolve package hashes and revisions against the Hackage Security index before acquiring sources. */
export async function resolveAuthenticatedCabalPlan(
  tools: ReturnType<typeof selectedHaskellTools>,
  directory: string,
  state: string,
  arguments_: string[],
  lock: ReturnType<typeof readHackageLock>,
  signal: AbortSignal,
  base?: NodeJS.ProcessEnv,
) {
  const env = cabalEnvironment(
    join(state, "cabal"),
    join(state, "store"),
    `repository hackage.haskell.org\n  url: ${hackageRegistry}\n  secure: True`,
    base,
  );
  const builddir = join(state, "plan");
  await executeOwnedTool(tools.cabal, ["update"], { cwd: directory, env, signal });
  await executeOwnedTool(tools.cabal, ["build", "all", "--dry-run", ...arguments_, `--builddir=${builddir}`], {
    cwd: directory,
    env,
    signal,
  });
  validateCabalPlan(readCabalMetadata(join(builddir, "cache", "plan.json")), directory, lock);
}

export async function copyHackageArchives(
  directory: string,
  destination: string,
  archives: ReturnType<typeof hackageArchives>,
  signal: AbortSignal,
) {
  mkdirSync(destination);
  const sources = await lockedArchives(directory, directory, archives, signal);
  for (const [index, archive] of archives.entries()) {
    const source = required(sources[index], "Missing verified Hackage archive");
    const copied = await copyFileDigest(source, join(destination, archive.file), hackageArchiveLimit, signal);
    if (copied.digest !== archive.sha256) throw new Error("Hackage input changed during preparation: " + archive.file);
  }
}

/** Restrict scans only when each Cabal component supplies literal source directories.
 * Imports of common stanzas, defaults and conditional/multiline syntax retain the full scan. */
function declaredSourceRoots(directory: string) {
  const manifests = readdirSync(directory, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".cabal"),
  );
  if (!manifests.length) return ["."];
  // A multi-package project can include local packages outside these manifests.
  if (existsSync(join(directory, "cabal.project"))) {
    const project = readCabalMetadata(join(directory, "cabal.project"));
    const fields = [...project.matchAll(/^[ \t]*packages[ \t]*:(.*)$/gim)];
    if (/^\s*(?:import|optional-packages)\s*:/im.test(project) || fields.length > 1) return ["."];
    const field = fields[0];
    if (field) {
      const rest = project.slice(field.index + field[0].length).trimStart();
      if (field[1]?.trim() !== "." || (rest && !/^[\w-]+\s*:/.test(rest))) return ["."];
    }
  }
  const roots = new Set<string>();
  for (const manifest of manifests) {
    const text = readCabalMetadata(join(directory, manifest.name));
    // A common stanza, conditional, brace layout or tab can change a field's scope.
    // Narrow only the simple case. Ambiguous metadata must never drop modules from lint.
    if (/[{}\t]/.test(text) || /^ +(?:library|executable|test-suite|foreign-library|benchmark|common)\b/im.test(text))
      return ["."];
    const components = text.split(/^(?:library|executable|test-suite|benchmark|foreign-library)\b/gim).slice(1);
    if (!components.length || /^common\s|^\s*(?:import\s*:|if\b|else\b)/im.test(text)) return ["."];
    for (const component of components) {
      const fields = [...component.matchAll(/^[ \t]*hs-source-dirs[ \t]*:[ \t]*([^\r\n]*)/gim)];
      const value = fields[0]?.[1]?.trim();
      if (fields.length !== 1 || !value || !/^[\w./-]+(?:[ ,]+[\w./-]+)*$/.test(value)) return ["."];
      const rest = component.slice((fields[0]?.index ?? 0) + (fields[0]?.[0].length ?? 0)).trimStart();
      if (rest && !/^[\w-]+\s*:/.test(rest)) return ["."];
      for (const source of value.split(/[ ,]+/).filter(Boolean)) {
        if (source === "." || source.includes("..") || isAbsolute(source) || source.startsWith(".")) return ["."];
        roots.add(source);
      }
    }
  }
  return [...roots];
}

export function haskellSources(root: string) {
  const files = new Set<string>();
  function visit(directory: string) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || ["dist", "dist-newstyle", "coverage"].includes(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.l?hs$/.test(entry.name)) files.add("./" + projectRelative(root, path));
    }
  }
  for (const source of declaredSourceRoots(root)) visit(source === "." ? root : ownedPath(root, source));
  return [...files].sort();
}

/** A command line may carry thousands of module paths. Keep space for pinned options
 * and Windows quoting overhead. Source paths are always relative, even for tools run from PATH. */
export function* haskellFileBatches(files: readonly string[], limit = 24000) {
  let batch: string[] = [],
    size = 0;
  for (const file of files) {
    const cost = Math.max(Buffer.byteLength(file), file.length + (file.match(/[\\"]/g)?.length ?? 0)) + 3;
    if (cost > limit) throw new Error("Haskell source path exceeds the command line budget: " + file);
    if (size + cost > limit) {
      yield batch;
      batch = [];
      size = 0;
    }
    batch.push(file);
    size += cost;
  }
  if (batch.length) yield batch;
}

export async function executeHaskellCabal(directory: string, role: string) {
  return withProcessCancellation((signal) => runHaskellCabal(directory, role, signal));
}

async function runHaskellCabal(directory: string, role: string, signal: AbortSignal) {
  if (role === "coverage" && (process.platform !== "linux" || process.arch !== "x64"))
    throw new Error("The Haskell HPC coverage role is qualified for Linux x64");
  const run = (tool: string, args: string[], env = process.env, cwd = directory) =>
    executeOwnedTool(tool, args, { cwd, env, signal });
  if (["format", "format-write", "lint"].includes(role)) {
    const files = haskellSources(directory);
    if (!files.length) throw new Error("No Haskell source files found in the selected root");
    const tool =
      role === "lint"
        ? haskellTool("hlint", process.env, process.env.WORKBENCH_HLINT)
        : haskellTool("ormolu", process.env, process.env.WORKBENCH_ORMOLU);
    const args = role === "lint" ? [] : ["--mode", role === "format" ? "check" : "inplace"];
    for (const batch of haskellFileBatches(files)) await run(tool, [...args, ...batch]);
    return;
  }

  const { tools, lock, identity, destination } = await selectedInstallation(directory, process.env, signal);
  verifyCabalProject(directory, lock);
  const build = required(process.env.WORKBENCH_BUILD_DIR, "Run Cabal preparation and checks through Workbench");
  const scoped = process.env.WORKBENCH_CHECK_SCOPED === "1";
  const prepared = scoped
    ? required(process.env.WORKBENCH_CHECK_PREPARED_HASKELL, "Missing scoped Hackage dependencies")
    : destination;
  const repository = join(prepared, "repository");
  const receipt = join(prepared, receiptName);
  const archives = lock.packages.flatMap(hackageArchives);
  const common = [
    `--project-dir=${directory}`,
    `--with-compiler=${tools.ghc}`,
    `--with-hc-pkg=${tools.ghcPkg}`,
    "--enable-tests",
    `--jobs=${String(cpuBudget(process.env))}`,
  ];

  if (!scoped && (role === "prepare" || role === "release")) {
    await prepareDependencies({
      destination,
      cache: "Hackage dependencies",
      signal,
      verifyInputs: () => {
        verifyCabalProject(directory, lock);
        if (JSON.stringify(readHackageLock(directory)) !== JSON.stringify(lock))
          throw new Error("Hackage lock changed during preparation");
      },
      refresh: false,
      ready: (level) => preparedTreeReady(receipt, repository, identity, level, signal),
      acquire: () => {
        const managed = managedInputRepository(directory);
        if (!managed && archives.length && process.env.WORKBENCH_OFFLINE === "1") {
          throw new Error("Verified Hackage sources are missing. Run Workbench preparation with networking first.");
        }
        return Promise.resolve(managed);
      },
      build: async (managed, work, publish) => {
        const candidate = join(work.directory, "repository");
        if (!managed && archives.length)
          await resolveAuthenticatedCabalPlan(tools, directory, work.directory, common, lock, signal);
        await copyHackageArchives(directory, candidate, archives, signal);
        await publish(
          async (staging) => {
            await stagePreparedTree(
              candidate,
              staging,
              "repository",
              receiptName,
              identity,
              "Hackage dependencies",
              signal,
            );
          },
          { mode: existsSync(prepared) ? "replace-owned" : "create" },
        );
      },
    });
  }

  if (
    !(await verifiedInstallation(
      receipt,
      repository,
      identity,
      scoped ? { mount: "verified" } : { verify: "shape" },
      signal,
    ))
  )
    throw new Error("Verified Hackage dependencies are missing or damaged. Run Workbench preparation first.");
  // GHC writes package metadata with long temporary suffixes in this subtree.
  // Keep one directory spelling for planning, compilation, coverage and relocation.
  return withWindowsToolDirectory(build, 72, async (shortBuild) => {
    const scratch = createOwnedScratch(shortBuild, "cabal-check");
    let failure: unknown;
    try {
      const localRepository = join(scratch.directory, "repository");
      mkdirSync(localRepository);
      for (const archive of archives) {
        const localFile = join(localRepository, archive.file);
        // Cabal maintains its own mutable index. Clone archives when possible and never hard-link them.
        const source = join(repository, archive.file);
        if (scoped) copyFileSync(source, localFile, constants.COPYFILE_FICLONE);
        else {
          // Verify the actual bytes given to Cabal in one pass over the mutable cache.
          const copied = await copyFileDigest(source, localFile, hackageArchiveLimit, signal);
          if (copied.digest !== archive.sha256) throw new Error("Hackage input changed: " + archive.file);
        }
      }
      const env = cabalEnvironment(
        join(scratch.directory, "cabal"),
        join(build, `cabal-store-${identity.slice(0, 16)}`),
        "repository workbench-hackage\n  url: file+noindex:repository",
      );
      const builddir = join(shortBuild, process.platform === "win32" ? role : `cabal-${role}-build`);
      const arguments_ = role === "coverage" ? [...common, "--enable-coverage"] : common;
      // Cabal treats a local repository copy as a fetch and refuses it with --offline.
      // The only configured repository is the verified scratch copy.
      const {
        run: buildCabal,
        executables,
        command,
      } = await planLocalCabalBuild(tools, directory, scratch.directory, env, signal, lock, arguments_, builddir);
      switch (role) {
        case "prepare":
          break;
        case "compile":
          await buildCabal(["build", "all"]);
          break;
        case "test":
          await buildCabal(["test", "all", "--test-show-details=direct"]);
          break;
        case "coverage": {
          const hpc = haskellTool("hpc", env, join(dirname(tools.ghc), "hpc"));
          const test = ["test", "all", "--test-show-details=direct"];
          await run(
            process.execPath,
            [
              join(directory, "scripts", "coverage.mjs"),
              hpc,
              tools.cabal,
              builddir,
              scratch.directory,
              ...command(test),
            ],
            env,
          );
          break;
        }
        case "release":
          if (!executables.length) throw new Error("The Haskell release requires at least one executable");
          await buildCabal(["build", "all"]);
          await packageHaskellRelease(directory, builddir, executables);
          break;
        default:
          throw new Error(`Unknown Cabal operation: ${role}`);
      }
    } catch (error) {
      failure = error;
    }
    await settleCleanup([scratch.release], failure);
  });
}

async function packageHaskellRelease(
  directory: string,
  builddir: string,
  executables: ReturnType<typeof validateCabalPlan>,
) {
  const output = resolve(
    process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? join(directory, "dist"),
    "haskell",
  );
  const buildRoot = realpathSync(builddir);
  await packageOutputAsync(directory, output, (staged) => {
    const bin = ownedPath(staged, "bin");
    mkdirSync(bin);
    chmodSync(bin, 0o755);
    for (const { file } of executables) {
      const builtFile = ownedPath(buildRoot, projectRelative(buildRoot, realpathSync(file)));
      const target = ownedPath(bin, basename(file));
      if (existsSync(target)) throw new Error(`Duplicate Haskell release executable: ${basename(file)}`);
      copyFileSync(builtFile, target);
      chmodSync(target, 0o755);
    }
    for (const file of ["LICENSE", "SPLIT-LICENSE"]) {
      const license = join(directory, file);
      if (existsSync(license)) {
        const target = join(staged, file);
        copyFileSync(license, target);
        chmodSync(target, 0o644);
      }
    }
    return Promise.resolve();
  });
}
