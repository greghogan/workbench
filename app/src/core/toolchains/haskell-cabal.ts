import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { validateCabalPlan } from "../../../../examples/languages/haskell/scripts/cabal-plan.mts";
import {
  hackageArchiveLimit,
  hackageArchives,
  hackageRegistry,
} from "../../../../examples/languages/haskell/scripts/hackage-lock.mts";
import { packageOutputAsync } from "../artifacts/package-output.js";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { hashFile } from "../runtime/file-reads.js";
import { required } from "../runtime/invariants.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import { ownedPath } from "../runtime/paths.js";
import { lockedArchives } from "./locked-archives.js";
import { readCabalMetadata, readHackageLock, verifyCabalProject } from "./hackage-metadata.js";
import {
  prepareDependencies,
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

function selectedInstallation(directory: string, env: NodeJS.ProcessEnv) {
  const tools = selectedHaskellTools(env);
  const lock = readHackageLock(directory);
  const identity = createHash("sha256")
    .update(JSON.stringify([1, process.platform, process.arch, tools, lock]))
    .digest("hex");
  const destination = preparedPackageDirectory("haskell", identity, env);
  return { tools, lock, identity, destination };
}

export async function scopedHaskellInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const { destination, identity } = selectedInstallation(directory, env);
  if (
    !(await preparedTreeReady(
      join(destination, receiptName),
      join(destination, "repository"),
      identity,
      "content",
      signal,
    ))
  )
    throw new Error("Scoped Hackage dependencies are missing or damaged. Run Workbench preparation.");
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
  for (const [index, archive] of archives.entries())
    copyFileSync(required(sources[index], "Missing verified Hackage archive"), join(destination, archive.file));
}

function haskellSources(directory: string, root = directory): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      if (entry.name.startsWith(".") || ["dist", "dist-newstyle", "coverage"].includes(entry.name)) return [];
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return haskellSources(path, root);
      return entry.isFile() && /\.l?hs$/.test(entry.name) ? [relative(root, path)] : [];
    })
    .sort();
}

export async function executeHaskellCabal(directory: string, role: string) {
  const cancellation = processCancellation();
  try {
    await runHaskellCabal(directory, role, cancellation.signal);
  } finally {
    cancellation.close();
  }
}

async function runHaskellCabal(directory: string, role: string, signal: AbortSignal) {
  if (role === "coverage" && (process.platform !== "linux" || process.arch !== "x64"))
    throw new Error("The Haskell HPC coverage role is qualified for Linux x64");
  const run = (tool: string, args: string[], env = process.env, cwd = directory) =>
    executeOwnedTool(tool, args, { cwd, env, signal });
  if (["format", "format-write", "lint"].includes(role)) {
    const files = haskellSources(directory);
    if (!files.length) throw new Error("No Haskell source files found in the selected root");
    if (role === "lint")
      await run(
        haskellTool("hlint", process.env, process.env.WORKBENCH_HLINT),
        files.map((file) => `./${file}`),
      );
    else
      await run(haskellTool("ormolu", process.env, process.env.WORKBENCH_ORMOLU), [
        "--mode",
        role === "format" ? "check" : "inplace",
        ...files.map((file) => `./${file}`),
      ]);
    return;
  }

  const { tools, lock, identity, destination } = selectedInstallation(directory, process.env);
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
  const runCabal = (args: string[], env: NodeJS.ProcessEnv, cwd = directory) => run(tools.cabal, args, env, cwd);

  if (!scoped && (role === "prepare" || role === "release")) {
    await prepareDependencies({
      destination,
      cache: "Hackage dependencies",
      signal,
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
        if (JSON.stringify(readHackageLock(directory)) !== JSON.stringify(lock))
          throw new Error("Hackage lock changed during preparation");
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

  if (!(await preparedTreeReady(receipt, repository, identity, "content", signal)))
    throw new Error("Verified Hackage dependencies are missing or damaged. Run Workbench preparation first.");
  const scratch = createOwnedScratch(build, "cabal-check");
  let failure: unknown;
  try {
    const localRepository = join(scratch.directory, "repository");
    mkdirSync(localRepository);
    for (const archive of archives) {
      const localFile = join(localRepository, archive.file);
      copyFileSync(join(repository, archive.file), localFile);
      if (hashFile(localFile, hackageArchiveLimit, "Hackage input") !== archive.sha256)
        throw new Error(`Hackage input changed: ${archive.file}`);
    }
    const env = cabalEnvironment(
      join(scratch.directory, "cabal"),
      join(build, `cabal-store-${identity.slice(0, 16)}`),
      "repository workbench-hackage\n  url: file+noindex:repository",
    );
    const builddir = join(build, `cabal-${role}-build`);
    const arguments_ = [...common, `--builddir=${builddir}`];
    if (role === "coverage") arguments_.push("--enable-coverage");
    // Cabal treats a local repository copy as a fetch and refuses it with --offline.
    // The only configured repository is the verified scratch copy.
    const buildCabal = (args: string[]) => runCabal([...args, ...arguments_], env, scratch.directory);
    await runCabal(["update"], env, scratch.directory);
    await buildCabal(["build", "all", "--dry-run"]);
    const executables = validateCabalPlan(
      readCabalMetadata(join(builddir, "cache", "plan.json")),
      directory,
      lock,
      "repository",
    );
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
            ...test,
            ...arguments_,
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
      const builtFile = ownedPath(buildRoot, relative(buildRoot, realpathSync(file)).split(sep).join("/"));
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
