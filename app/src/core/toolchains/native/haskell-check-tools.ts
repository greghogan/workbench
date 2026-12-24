import { createHash } from "node:crypto";
import { lstatSync, copyFileSync, cpSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hackageArchives, type HackageLock } from "../hackage-lock.mts";
import { configurationValue } from "../../configuration/configuration-snapshot.js";
import { cpuBudget } from "../../execution/checks/cpu-budget.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { safeRelative } from "../../runtime/files.js";
import { required } from "../../runtime/invariants.js";
import { ownedPath } from "../../runtime/paths.js";
import { userDirectory } from "../../storage/storage.js";
import { acquisitionIdentity } from "../acquisition/artifact-policy.js";
import { extractVerifiedTar } from "../filtered-artifacts.js";
import { readHackageLock } from "../hackage-metadata.js";
import {
  cabalEnvironment,
  planLocalCabalBuild,
  copyHackageArchives,
  resolveAuthenticatedCabalPlan,
  selectedHaskellTools,
} from "../haskell-cabal.js";
import { preparedDirectory, prepareDependencies, preparedTreeReady, stagePreparedTree } from "../prepared-tree.js";
import { installAsset } from "../tool-downloads.js";
import { executeOwnedTool } from "../tool-execution.js";
import { NativeToolUnavailable } from "../tool-probes.js";
import { haskellCheckToolBootstrap, haskellCheckToolRecipe } from "./haskell-check-tool-recipes.js";
import { assetFor, sourceBuildHost, toolDirectory, type Tool } from "./native-assets.js";
import { recordNativeArtifact } from "./native-artifact-records.js";

const artifactReceipt = ".workbench-artifact";
const buildReceipt = ".workbench-haskell-tool";

export function resolveHaskellCheckTool(distribution: string, tool: Tool, target: string) {
  const recipe = haskellCheckToolRecipe(tool, target);
  if (!recipe) return;
  return configurationValue(
    JSON.stringify(["haskell-check-tool", distribution, recipe.name, recipe.version, target]),
    () => {
      const lockDirectory = join(distribution, "scripts", "haskell-check-tools", `${recipe.name}-${recipe.version}`);
      const lock = readHackageLock(lockDirectory);
      const root = required(
        lock.packages.find(({ name, version }) => name === tool.name && version === tool.version),
        `Hackage build lock does not select ${tool.name} ${tool.version}`,
      );
      const bootstrap = haskellCheckToolBootstrap(recipe).map((tool) => {
        const asset = required(
          assetFor(distribution, tool, undefined, target),
          `Missing Hackage build tool ${tool.name} ${tool.version} for ${target}`,
        );
        return { tool, asset, destination: toolDirectory(tool, asset, target) };
      });
      const sha256 = createHash("sha256")
        .update(
          JSON.stringify([
            1,
            recipe.name,
            target,
            sourceBuildHost(),
            lock,
            bootstrap.map(({ asset }) => acquisitionIdentity(asset)),
          ]),
        )
        .digest("hex");
      const destination = ownedPath(
        userDirectory("cache"),
        `toolchains/${tool.name}/${tool.version}/${target}/${sha256.slice(0, 16)}`,
      );
      return { destination, sha256, lockDirectory, lock, root, bootstrap, bin: "bin" };
    },
  );
}

export type HaskellCheckToolInstallation = NonNullable<ReturnType<typeof resolveHaskellCheckTool>>;

/** Only replace a private installation with an exact ownership receipt. Never follow a redirected marker. */
function hasHaskellToolReceipt({ destination, sha256 }: HaskellCheckToolInstallation) {
  if (!preparedDirectory(destination)) return false;
  const receipt = join(destination, artifactReceipt);
  const info = lstatSync(receipt, { throwIfNoEntry: false });
  return (
    !!info?.isFile() &&
    info.size <= 256 &&
    readBoundedFile(receipt, 256, "Hackage tool receipt").toString().trim() === sha256
  );
}

export function haskellCheckToolExecutable(tool: Tool, build: HaskellCheckToolInstallation) {
  if (hasHaskellToolReceipt(build)) {
    const root = realpathSync(build.destination);
    const program = join(root, build.bin, tool.name);
    if (preparedDirectory(join(root, build.bin)) && lstatSync(program, { throwIfNoEntry: false })?.isFile()) {
      const path = realpathSync(program);
      safeRelative(root, path);
      return path;
    }
  }
  throw new NativeToolUnavailable(
    `Pinned ${tool.name} ${tool.version} is missing from its Hackage installation. Run workbench tools install.`,
  );
}

/** Use the frozen versions and flags for both qualified build inputs and the isolated build. */
function writeHaskellToolProject(directory: string, tool: Tool, lock: HackageLock) {
  mkdirSync(directory);
  writeFileSync(join(directory, "Main.hs"), "main :: IO ()\nmain = pure ()\n");
  writeFileSync(
    join(directory, "workbench-check-tool.cabal"),
    [
      "cabal-version: 3.0",
      "name: workbench-check-tool",
      "version: 1.0",
      "build-type: Simple",
      "executable workbench-check-tool",
      "  main-is: Main.hs",
      "  default-language: Haskell2010",
      "  build-depends: base",
      `  build-tool-depends: ${tool.name}:${tool.name} == ${tool.version}`,
      "",
    ].join("\n"),
  );
  const constraints = lock.packages.flatMap(({ name, version, flags = {} }) => [
    `any.${name} == ${version}`,
    ...Object.entries(flags).map(([flag, enabled]) => {
      if (!/^[a-z0-9][a-z0-9_-]*$/.test(flag)) throw new Error(`Invalid Hackage flag for ${name}: ${flag}`);
      return `any.${name} ${enabled ? "+" : "-"}${flag}`;
    }),
  ]);
  writeFileSync(
    join(directory, "cabal.project"),
    [
      "packages: .",
      `index-state: ${lock.index_state}`,
      "executable-dynamic: False",
      `constraints: ${constraints.join(",\n  ")}`,
      "",
    ].join("\n"),
  );
}

export async function installHaskellCheckTool(
  tool: Tool,
  installation: HaskellCheckToolInstallation,
  base: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const { destination, sha256, lock, root, bootstrap, bin } = installation;
  const inventory = join(destination, buildReceipt);
  await prepareDependencies({
    destination,
    signal,
    cache: `${tool.name} Hackage installation`,
    verifyInputs: () => {
      if (JSON.stringify(readHackageLock(installation.lockDirectory)) !== JSON.stringify(lock))
        throw new Error(tool.name + ": the Hackage tool lock changed during installation");
    },
    refresh: false,
    ready: (level) =>
      hasHaskellToolReceipt(installation)
        ? preparedTreeReady(inventory, join(destination, bin), sha256, level, signal)
        : Promise.resolve(false),
    acquire: async () => {
      if (lstatSync(destination, { throwIfNoEntry: false }) && !hasHaskellToolReceipt(installation))
        throw new Error(
          `${destination}: unrecognized Hackage tool directory. Inspect its ownership receipt and move the directory aside before retrying.`,
        );
      if (base.WORKBENCH_OFFLINE === "1")
        throw new Error(`Pinned ${tool.name} ${tool.version} needs a connected Hackage installation or repair`);
      for (const input of bootstrap) {
        await installAsset(input.destination, input.asset, signal);
        recordNativeArtifact(input.tool, input.asset);
      }
      const selected = (name: string) => {
        const input = required(
          bootstrap.find(({ tool }) => tool.name === name),
          `Missing ${name} bootstrap metadata`,
        );
        return join(input.destination, input.asset.bin, name);
      };
      return selectedHaskellTools({ ...base, WORKBENCH_GHC: selected("ghc"), WORKBENCH_CABAL: selected("cabal") });
    },
    build: async (tools, work, publish) => {
      const directory = join(work.directory, "project");
      const repository = join(work.directory, "repository");
      const store = join(work.directory, "compiled");
      const builddir = join(work.directory, "build");
      writeHaskellToolProject(directory, tool, lock);
      const arguments_ = [
        `--project-dir=${directory}`,
        `--with-compiler=${tools.ghc}`,
        `--with-hc-pkg=${tools.ghcPkg}`,
        `--jobs=${String(cpuBudget(base))}`,
      ];
      await resolveAuthenticatedCabalPlan(tools, directory, work.directory, arguments_, lock, signal, base);
      await copyHackageArchives(directory, repository, lock.packages.flatMap(hackageArchives), signal);
      const env = cabalEnvironment(
        join(work.directory, "local-cabal"),
        store,
        "repository workbench-hackage\n  url: file+noindex:repository",
        base,
      );
      const { run, executables } = await planLocalCabalBuild(
        tools,
        directory,
        work.directory,
        env,
        signal,
        lock,
        arguments_,
        builddir,
        tool.name,
      );
      const executable = required(
        executables.find(({ name }) => name === tool.name),
        `Cabal did not resolve the ${tool.name} executable`,
      );
      await run(["build", "all"]);
      const source = realpathSync(executable.file);
      safeRelative(realpathSync(store), source);
      const output = join(work.directory, "output");
      mkdirSync(output);
      const installed = join(output, tool.name);
      copyFileSync(source, installed);
      if (tool.name === "hlint") {
        const archive = required(hackageArchives(root)[0], "Missing HLint data archive");
        const content = await extractVerifiedTar(
          join(repository, archive.file),
          work.directory,
          { ...archive, strip: 1 },
          ["data"],
          signal,
        );
        cpSync(join(content, "data"), join(output, "data"), { recursive: true, errorOnExist: true, force: false });
      }
      const version = await executeOwnedTool(installed, ["--version"], {
        cwd: work.directory,
        env,
        signal,
        captureLimit: 4096,
      });
      const firstLine = version.split(/\r?\n/, 1)[0] ?? "";
      const matches =
        tool.name === "hlint"
          ? firstLine.startsWith(`HLint v${tool.version},`)
          : firstLine === `ormolu ${tool.version}` || firstLine.startsWith(`ormolu ${tool.version} `);
      if (!matches) throw new Error(`Hackage build did not produce ${tool.name} ${tool.version}: ${version.trim()}`);
      await publish(
        async (staging) => {
          await stagePreparedTree(output, staging, bin, buildReceipt, sha256, "Hackage check tool", signal);
          writeFileSync(join(staging, artifactReceipt), `${sha256}\n`);
        },
        { mode: hasHaskellToolReceipt(installation) ? "replace-owned" : "create" },
      );
    },
  });
}
