import { executeLuaCheck } from "../core/toolchains/lua-check.js";
import { executeHaskellCabal } from "../core/toolchains/haskell-cabal.js";
import { executeOcamlOpamRole } from "../core/toolchains/ocaml-opam.js";
import { executeNimNimbleRole } from "../core/toolchains/nim-nimble.js";
import { executeZigRole } from "../core/toolchains/zig-packages.js";
import { executeRacketPackageRole } from "../core/toolchains/racket-packages.js";
import { executeElixirMix } from "../core/toolchains/elixir-mix.js";
import { executeKotlinGradleCheck, verifyKotlinGradleArchive } from "../core/toolchains/kotlin-gradle.js";
import { Argument, Command, Option } from "commander";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, relative, resolve } from "node:path";
import { buildProjectImage, prepareVerifierImage } from "../core/artifacts/buildkit.js";
import { buildPaths, prepareBuild } from "../core/artifacts/builds.js";
import { executeDevcontainer } from "../core/artifacts/devcontainers.js";
import { finalizeImage } from "../core/artifacts/image-finalization.js";
import { imageRoots, prepareHostManagedImage } from "../core/artifacts/managed-image.js";
import { prepareNativeImageInputs } from "../core/artifacts/native-image-inputs.js";
import { packageManagerCommand, packageManagerInstallationPlan } from "../core/artifacts/package-manager.js";
import { runCommand } from "../core/execution/checks/check-command.js";
import { nativeCheckEnvironment } from "../core/execution/checks/check-environment.js";
import { executeManagedCommand } from "../core/execution/environments/managed-input-environment.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { readConfig } from "../core/projects/project-configuration.js";
import { required } from "../core/runtime/invariants.js";
import { withCacheSizeChanges } from "../core/storage/cache-size.js";
import { managedGuixBootstrap, prepareManagedBuilderStore } from "../core/storage/managed-builder-store.js";
import { recordManagedPreparation } from "../core/storage/managed-preparation.js";
import { compilerFamilies, type CompilerFamily } from "../core/toolchains/compiler-catalog.mjs";
import { runMiri } from "../core/toolchains/miri.js";
import {
  nativeAssetPruningPlan,
  pruneNativeAssets,
  publishNativeAssets,
} from "../core/toolchains/native/native-asset-maintenance.js";
import {
  installContainerTools,
  nativeArtifactDownloads,
  installNativeTools,
  type NativeToolSelection,
} from "../core/toolchains/native/native-tools.js";
import {
  abiPrefix,
  nativeAbiBaseline,
  nativeAbiChanges,
  inspectNativeElfAbi,
} from "../core/toolchains/native/native-elf-abi.js";
import { executePhpCoverage } from "../core/toolchains/php-coverage.js";
import { composerBootstrap, executeComposer } from "../core/toolchains/php-manager.js";
import { executeBundler } from "../core/toolchains/ruby-manager.js";
import { executeRakuCheck } from "../core/toolchains/raku-manager.js";
import { cleanPerlEnvironment, executePerlCheck, perlAbi } from "../core/toolchains/perl-manager.js";
import { withToolCacheUse } from "../core/toolchains/tool-cache-lock.js";
import { execute, findSelectedTool } from "../core/toolchains/tool-execution.js";
import { recordResultTools, selectedToolRequirements } from "../core/toolchains/tool-references.js";
import { guardToolchains } from "../core/toolchains/toolchains.js";
import { prepareVcpkg } from "../core/toolchains/vcpkg.js";
import { collect, registerCommand } from "./commands.js";

export function registerToolInternals(program: Command, root: string): void {
  registerCommand(program, "tools-install", { hidden: true })
    .argument("[path]")
    .option("--devcontainer")
    .option("--compiler <family>")
    .option("--compiler-version <version>")
    .option("--toolchain <name>")
    .option("--tool <name>")
    .option("--image-installations <path>")
    .option("--exclude-tool <name>", "", collect, [])
    .action(
      async (
        path: string | undefined,
        options: NativeToolSelection & {
          devcontainer?: boolean;
          tool?: string;
          imageInstallations?: string;
        },
      ) => {
        if (options.devcontainer) return installContainerTools(root);
        const installed = await installNativeTools(root, path, options, options.tool);
        if (options.imageInstallations)
          writeFileSync(options.imageInstallations, JSON.stringify(installed), { flag: "wx", mode: 0o600 });
      },
    );
  registerCommand(program, "image-roots", { hidden: true })
    .option("--path <path>", "Select registered language roots", collect, [])
    .action((options: { path: string[] }) => {
      console.log(
        JSON.stringify(
          imageRoots(
            root,
            options.path.length
              ? options.path
              : process.env.WORKBENCH_IMAGE_ROOTS
                ? (JSON.parse(process.env.WORKBENCH_IMAGE_ROOTS) as unknown)
                : undefined,
          ),
        ),
      );
    });
  registerCommand(program, "managed-builder-store", { hidden: true })
    .argument("<builder>")
    .argument("[bootstrap-image]")
    .option("--recipe <digest>")
    .action(async (builder: string, image: string | undefined, options: { recipe?: string }) => {
      if (options.recipe && builder !== "guix") throw new Error("Only Guix supports bootstrap recipes");
      const store = options.recipe
        ? await managedGuixBootstrap(options.recipe, image)
        : await prepareManagedBuilderStore(
            builder,
            required(image, "Managed store selection requires a bootstrap image"),
          );
      const profile = process.env.WORKBENCH_PREPARATION_PROFILE;
      if (store && profile)
        recordManagedPreparation({
          checkout: process.env.WORKBENCH_CONTAINER_CHECKOUT,
          profile,
          architecture: process.env.WORKBENCH_IMAGE_ARCHITECTURE ?? process.arch,
          inputs: process.env.WORKBENCH_IMAGE_INPUTS,
          builder,
          key: store.key,
        });
      console.log(JSON.stringify(store ?? null));
    });
  registerCommand(program, "image-finalize", { hidden: true })
    .argument("<source>")
    .argument("<target>")
    .option("--materialize <files...>", "Materialize declared container account files")
    .action((source: string, target: string, options: { materialize?: string[] }) =>
      finalizeImage(source, target, {}, options.materialize ?? []),
    );
  registerCommand(program, "buildkit-build", { hidden: true })
    .allowUnknownOption()
    .argument("<arguments...>")
    .action((args: string[]) => buildProjectImage(root, args));
  registerCommand(program, "buildkit-verifier-image", { hidden: true })
    .argument("<context>")
    .argument("<image>")
    .argument("<resources>")
    .action(async (context: string, image: string, resources: string) => {
      console.log(await prepareVerifierImage(root, context, image, resources));
    });
  registerCommand(program, "managed-image-prepare", { hidden: true })
    .argument("<builder>")
    .argument("<image>")
    .argument("<roots-file>")
    .argument("<output>")
    .action((builder: string, image: string, rootsFile: string, output: string) =>
      prepareHostManagedImage(root, builder, image, rootsFile, output),
    );
  registerCommand(program, "managed-inputs-exec", { hidden: true })
    .argument("<command...>")
    .action((command: string[]) => executeManagedCommand(process.cwd(), command));
  registerCommand(program, "package-manager-exec", { hidden: true })
    .option("--plan", "Print the verified bootstrap selection without installing it")
    .argument("[command...]")
    .action(async (command: string[], options: { plan?: boolean }) => {
      if (options.plan) {
        if (command.length) throw new Error("package-manager --plan does not execute a command");
        console.log(JSON.stringify(packageManagerInstallationPlan(process.cwd(), distributionRoot(root))));
        return;
      }
      if (!command.length) throw new Error("package-manager execution requires a command");
      const invocation = await packageManagerCommand(process.cwd(), distributionRoot(root));
      withCacheSizeChanges([process.env.WORKBENCH_BUILD_DIR, process.env.WORKBENCH_DEPENDENCIES_DIR], () => {
        execute(required(invocation[0], "package-manager execution needs a command"), [
          ...invocation.slice(1),
          ...command,
        ]);
      });
    });
  registerCommand(program, "php-coverage-exec", { hidden: true })
    .argument("<command...>")
    .action((command: string[]) => executePhpCoverage(process.cwd(), distributionRoot(root), command));

  registerCommand(program, "native-image-inputs", { hidden: true }).action(() =>
    prepareNativeImageInputs(process.cwd(), distributionRoot(root)),
  );
  registerCommand(program, "language-lock-verify", { hidden: true })
    .addArgument(new Argument("<language>").choices(["perl", "raku"]))
    .argument("<inputs>")
    .action((language: "perl" | "raku", inputs: string) => {
      const prepare = language === "perl" ? executePerlCheck : executeRakuCheck;
      return prepare(resolve(inputs), distributionRoot(root), ["prepare"]);
    });
  registerCommand(program, "lua-check-exec", { hidden: true })
    .argument("<role>")
    .action((role: string) => executeLuaCheck(root, process.cwd(), distributionRoot(root), role));
  registerCommand(program, "haskell-cabal-exec", { hidden: true })
    .addArgument(
      new Argument("<role>").choices([
        "prepare",
        "format",
        "format-write",
        "lint",
        "compile",
        "coverage",
        "test",
        "release",
      ]),
    )
    .action((role: string) => executeHaskellCabal(process.cwd(), role));
  registerCommand(program, "ocaml-package-exec", { hidden: true })
    .addArgument(
      new Argument("<role>").choices([
        "prepare",
        "format",
        "format-write",
        "lint",
        "compile",
        "coverage",
        "test",
        "build",
        "release",
      ]),
    )
    .action((role: string) => executeOcamlOpamRole(process.cwd(), role));
  registerCommand(program, "zig-build-exec", { hidden: true })
    .addArgument(new Argument("<role>").choices(["prepare", "format", "format-write", "test", "build", "release"]))
    .action((role: string) => executeZigRole(process.cwd(), role));
  registerCommand(program, "nim-package-exec", { hidden: true })
    .addArgument(
      new Argument("<role>").choices(["prepare", "format", "format-write", "lint", "lock", "test", "build", "release"]),
    )
    .action((role: string) => executeNimNimbleRole(process.cwd(), role));
  registerCommand(program, "racket-package-exec", { hidden: true })
    .addArgument(
      new Argument("<role>").choices([
        "prepare",
        "format",
        "format-write",
        "lint",
        "compile",
        "test",
        "coverage",
        "release",
      ]),
    )
    .action((role: string) => executeRacketPackageRole(process.cwd(), role));
  registerCommand(program, "elixir-mix-exec", { hidden: true })
    .addArgument(
      new Argument("<role>").choices([
        "prepare",
        "format",
        "format-write",
        "compile",
        "test",
        "coverage",
        "release",
        "advisory",
      ]),
    )
    .action((role: string) => executeElixirMix(process.cwd(), distributionRoot(root), role));
  registerCommand(program, "kotlin-gradle-exec", { hidden: true })
    .argument("<role>")
    .argument("[selection]")
    .action((role: string, selection?: string) =>
      executeKotlinGradleCheck(process.cwd(), distributionRoot(root), role, selection),
    );
  registerCommand(program, "kotlin-gradle-verify-archive", { hidden: true })
    .argument("<source>")
    .argument("<artifact>")
    .action((source: string, artifact: string) => verifyKotlinGradleArchive(source, distributionRoot(root), artifact));
  registerCommand(program, "raku-check-exec", { hidden: true })
    .argument("<command...>")
    .action((command: string[]) => executeRakuCheck(process.cwd(), distributionRoot(root), command));
  registerCommand(program, "perl-check-exec", { hidden: true })
    .argument("<command...>")
    .action((command: string[]) => executePerlCheck(process.cwd(), distributionRoot(root), command));
  registerCommand(program, "perl-compare-abi", { hidden: true })
    .argument("<directory>")
    .action((directory: string) => {
      const env = cleanPerlEnvironment();
      if (perlAbi(process.cwd(), env) !== perlAbi(resolve(directory), env))
        throw new Error("Perl ABI changed with the working directory");
    });
  registerCommand(program, "image-tool-probe", { hidden: true })
    .addArgument(new Argument("<builder>").choices(["native", "nix", "guix"]))
    .option("--path <path>", "Select registered language roots", collect, [])
    .option("--toolchain <name>")
    .addOption(new Option("--compiler <family>").choices(compilerFamilies))
    .option("--compiler-version <version>")
    .option("--selected-only")
    .option("--compare-abi <log>", "Compare native ELF requirements with an earlier inspection log")
    .option("--inspect-abi", "Report Linux ELF library and symbol-version requirements for verified installations")
    .action(
      (
        builder: "native" | "nix" | "guix",
        options: NativeToolSelection & {
          path: string[];
          selectedOnly?: boolean;
          inspectAbi?: boolean;
          compareAbi?: string;
        },
      ) => {
        const readelf =
          options.inspectAbi || options.compareAbi !== undefined
            ? required(
                builder === "native" && process.platform === "linux"
                  ? findSelectedTool("readelf", process.env)
                  : undefined,
                "ABI inspection requires the native Linux builder and readelf (binutils)",
              )
            : undefined;
        const config = readConfig(root);
        const platform = `linux-${process.arch}`;
        const baseline =
          options.compareAbi === undefined
            ? undefined
            : nativeAbiBaseline(readFileSync(resolve(root, options.compareAbi), "utf8"), platform);
        const installations = new Map<string, ReturnType<typeof nativeArtifactDownloads>[number]>();
        const profiles =
          builder === "native" && !options.toolchain && !options.compiler && !options.selectedOnly
            ? (config.toolchains?.profiles ?? [])
            : [];
        for (const path of imageRoots(root, options.path.length ? options.path : undefined)) {
          const alternate = profiles.filter(
            ({ name, paths, platforms }) =>
              config.ci?.toolchains?.includes(name) &&
              paths.includes(path) &&
              (!platforms || platforms.includes(platform)),
          );
          for (const toolchain of [options.toolchain, ...alternate.map(({ name }) => name)]) {
            const selection = {
              ...(toolchain === undefined ? {} : { toolchain }),
              ...(options.compiler === undefined ? {} : { compiler: options.compiler }),
              ...(options.compilerVersion === undefined ? {} : { compilerVersion: options.compilerVersion }),
            };
            runCommand(
              resolve(root, path),
              `verify tools for ${path}`,
              ["node", "--version"],
              builder,
              root,
              undefined,
              true,
              false,
              { ...selection, verbose: true },
              { toolProbesOnly: true },
            );
            if (readelf)
              for (const artifact of nativeArtifactDownloads(root, [path], selection))
                installations.set(artifact.destination, artifact);
          }
        }
        if (readelf)
          withToolCacheUse(() => {
            for (const { tool, version, sha256, destination, asset } of installations.values()) {
              const components = inspectNativeElfAbi(destination, readelf);
              if (!components.length) continue;
              console.log(
                abiPrefix +
                  JSON.stringify({
                    platform,
                    tool,
                    version,
                    sha256,
                    installation: basename(destination),
                    ...(asset.build ? { build: asset.build } : {}),
                    ...(asset.runtimeLibraries === undefined ? {} : { runtimeLibraries: asset.runtimeLibraries }),
                    components,
                    ...(baseline
                      ? { comparison: nativeAbiChanges(baseline, tool, components, basename(destination)) }
                      : {}),
                  }),
              );
              if ((tool === "llvm" || tool === "clang") && asset.runtimeLibraries === undefined)
                throw new Error(`${tool} ${version} (${platform}): qualify runtimeLibraries for this archive`);
            }
          });
      },
    );

  registerCommand(program, "php-package-manager-exec", { hidden: true })
    .option("--bootstrap-path", "Verify and print the Composer PHAR used for API analysis")
    .argument("[command...]")
    .action(async (command: string[], options: { bootstrapPath?: boolean }) => {
      if (options.bootstrapPath) console.log(await composerBootstrap(process.cwd(), distributionRoot(root)));
      else {
        if (!command.length) throw new Error("Composer execution requires a command");
        await executeComposer(process.cwd(), distributionRoot(root), command);
      }
    });

  registerCommand(program, "ruby-package-manager-exec", { hidden: true })
    .option("--prepare", "Prepare the locked check dependencies")
    .argument("<command...>")
    .action((command: string[], options: { prepare?: boolean }) => {
      // Starter scripts generated before the explicit action still use the standard install invocation.
      const legacySetup =
        command.length === 3 && command[0] === "install" && command[1] === "--jobs" && /^\d+$/.test(command[2] ?? "");
      if (options.prepare && command[0] !== "install") throw new Error("Ruby preparation requires bundle install");
      return executeBundler(process.cwd(), distributionRoot(root), command, options.prepare ?? legacySetup);
    });
  registerCommand(program, "native-assets-prune", { hidden: true })
    .option("--check", "Reject obsolete entries without changing files")
    .option("--plan", "Emit the read-only replacement plan as JSON")
    .option("--apply", "Publish a formatted replacement received as JSON on stdin")
    .action((options: { check?: boolean; plan?: boolean; apply?: boolean }) => {
      if ([options.check, options.plan, options.apply].filter(Boolean).length > 1)
        throw new Error("native asset pruning modes are mutually exclusive");
      const distribution = distributionRoot(root);
      if (options.plan) {
        console.log(JSON.stringify(nativeAssetPruningPlan(distribution)));
        return;
      }
      const replacement = options.apply
        ? (JSON.parse(readFileSync(0, "utf8")) as { original: string; contents: string })
        : undefined;
      const removed = replacement
        ? publishNativeAssets(distribution, replacement.original, replacement.contents)
        : pruneNativeAssets(distribution, options.check);
      for (const entry of removed) console.log(`Removed obsolete native asset ${entry}.`);
    });
  registerCommand(program, "native-exec", { hidden: true })
    .argument("<directory>")
    .argument("<command...>")
    .action((directory: string, command: string[]) => {
      withToolCacheUse(
        () => {
          const paths = buildPaths(
            root,
            directory,
            process.env.WORKBENCH_DEVCONTAINER === "1" ? "devcontainer" : "native",
          );
          prepareBuild(paths);
          if (paths.external && paths.identity.environment === "native") {
            const tools = selectedToolRequirements(root, relative(root, directory).replaceAll("\\", "/") || ".");
            recordResultTools({
              directory: paths.directory,
              storageRoot: paths.storageRoot,
              identity: paths.identity,
              kind: "builds",
              tools,
            });
          }
          const guarded = guardToolchains(directory, command);
          withCacheSizeChanges([paths.directory, paths.dependencies], () => {
            execute(required(guarded[0], "expected guarded[0]"), guarded.slice(1), {
              cwd: directory,
              env: nativeCheckEnvironment(root, paths.projectDirectory, {}, undefined, paths),
            });
          });
        },
        selectedToolRequirements(root, relative(root, directory).replaceAll("\\", "/") || "."),
      );
    });
  registerCommand(program, "managed-exec", { hidden: true })
    .argument("<builder>")
    .argument("<directory>")
    .argument("<command...>")
    .action((builder: string, directory: string, command: string[]) => {
      if (builder !== "nix" && builder !== "guix") throw new Error("managed-exec requires nix or guix");
      runCommand(directory, "managed container command", command, builder, root);
    });
  registerCommand(program, "devcontainer-exec", { hidden: true })
    .argument("<repository>")
    .argument("<directory>")
    .argument("<command...>")
    .action((repository: string, directory: string, command: string[]) =>
      executeDevcontainer(repository, directory, command),
    );
  registerCommand(program, "vcpkg-prepare", { hidden: true })
    .argument("<directory>")
    .argument("<build>")
    .addOption(new Option("--compiler <family>").choices(compilerFamilies))
    .option("--sanitizers", "Match dependency instrumentation where required by the target ABI")
    .action((directory: string, build: string, options: { compiler?: CompilerFamily; sanitizers?: boolean }) =>
      prepareVcpkg(directory, build, options.compiler, options.sanitizers),
    );
  registerCommand(program, "miri-exec", { hidden: true })
    .argument("<arguments...>")
    .action((args: string[]) => {
      runMiri(process.cwd(), args);
    });
}
