import { Command, Option } from "commander";
import { runCommand } from "../core/execution/checks/check-command.js";
import { compilerFamilies } from "../core/toolchains/compiler-catalog.mjs";
import type { NativeToolSelection } from "../core/toolchains/native/native-tools.js";
import { collect, registerCommand } from "./commands.js";
import { registerMavenCommands } from "./maven.js";
import { listNativeTools } from "./native-tool-output.js";
import { listToolProfiles } from "./tool-profile-output.js";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { nativeCheckEnvironment } from "../core/execution/checks/check-environment.js";
import { readLanguageRoots } from "../core/projects/project-configuration.js";
import { safeRelative } from "../core/runtime/files.js";
import { refreshOcamlLock } from "../core/toolchains/ocaml-opam.js";
import { projectPaths } from "../core/projects/project-paths.js";
import { listToolPins } from "./tool-pin-output.js";
import { requireProjectRegistration } from "./project-admission.js";

export function registerToolCommands(program: Command, root: string): void {
  const tools = registerCommand(program, "tools")
    .description("Show native tool pins and installation locations")
    .option("--toolchain <name>", "Select a named native compiler/runtime profile")
    .option("--all", "Compare native and Workbench executable pins across registered checkouts")
    .option("--tool <name>", "Show only the selected tool")
    .option("--path <path>", "Select one registered language root; default: all roots")
    .option(
      "--json",
      "Show native pins, receipt state, SDK executable paths, and acquisition policies without running tools",
    )
    .option("--exclude-tool <name>", "Omit a declared tool from this plan; repeat to omit several", collect, [])
    .addOption(new Option("--compiler <family>", "Inspect a supported C/C++ compiler").choices(compilerFamilies))
    .option("--compiler-version <version>", "Inspect an exact compiler compatibility target")
    .action(async (options: NativeToolSelection & { path?: string; json?: boolean; all?: boolean; tool?: string }) => {
      if ((options.compiler || options.compilerVersion) && options.path === undefined)
        throw new Error("compiler overrides require --path");
      const scoped =
        (options.path ?? options.toolchain ?? options.compiler) !== undefined || Boolean(options.excludeTool?.length);
      if (options.all && scoped) throw new Error("Select --all or checkout-specific tool selectors");
      const tool = options.tool?.trim().toLowerCase();
      if (tool === "") throw new Error("--tool requires a tool name");
      const inProject = existsSync(join(root, projectPaths.projects));
      if (scoped && !inProject)
        throw new Error("Checkout-specific tool selectors require a configured Workbench project");
      if (inProject && !options.all) await requireProjectRegistration(root);
      if (scoped || (!options.all && inProject && options.json && !tool)) {
        listNativeTools(root, options.path, options.json, options, tool);
        return;
      }
      await listToolPins(root, {
        ...(options.all || !inProject ? {} : { checkout: root }),
        ...(tool ? { tool } : {}),
        json: options.json ?? false,
      });
    });
  registerMavenCommands(tools, root);
  tools
    .command("ocaml-lock")
    .description("Resolve a native OCaml lock against a pinned opam repository without building packages")
    .option("--path <path>", "Registered OCaml root relative to the project; defaults to the current directory")
    .option("--compiler <version>", "Select an exact OCaml compiler instead of the development pin")
    .option("--snapshot <commit>", "Select an opam repository commit")
    .option("--sha256 <digest>", "Expected SHA-256 of the pinned opam repository archive")
    .option("--with-coverage", "Include Bisect_ppx in the native profile")
    .action(
      async (options: {
        path?: string;
        compiler?: string;
        snapshot?: string;
        sha256?: string;
        withCoverage?: boolean;
      }) => {
        const directory = options.path === undefined ? process.cwd() : resolve(root, options.path);
        const path = safeRelative(root, directory).replaceAll("\\", "/") || ".";
        if (!readLanguageRoots(root).some((entry) => entry.path === path && entry.language === "ocaml"))
          throw new Error("Select a registered OCaml root with --path");
        const env = nativeCheckEnvironment(root, directory);
        if (options.compiler !== undefined) env.WORKBENCH_OCAML_COMPILER = options.compiler;
        await refreshOcamlLock(directory, env, options);
      },
    );
  tools
    .command("profiles")
    .description("List named compiler/runtime selections shared by local execution and CI")
    .option("--json", "Print configured profiles as JSON")
    .action((options: { json?: boolean }) => {
      listToolProfiles(root, options.json);
    });
  tools
    .command("install")
    .description("Explicitly install and verify pinned native tools")
    .option("--path <path>", "Select one registered language root; default: all roots")
    .option("--toolchain <name>", "Install a named native compiler/runtime profile")
    .option("--tool <name>", "Install only one declared native tool in the selected roots")
    .option("--exclude-tool <name>", "Skip installing a tool; existing toolchain checks still apply", collect, [])
    .addOption(new Option("--image-installations <path>").hideHelp())
    .addOption(new Option("--compiler <family>", "Select a supported C/C++ compiler").choices(compilerFamilies))
    .option("--compiler-version <version>", "Install an exact compiler compatibility target")
    .option("--devcontainer", "Install only the host Node runtime and locked Dev Container CLI")
    .addOption(
      new Option("--environment <environment>", "Install native tools on the host or inside its Dev Container").choices(
        ["native", "devcontainer"],
      ),
    )
    .action(
      (
        options: NativeToolSelection & {
          path?: string;
          tool?: string;
          devcontainer?: boolean;
          environment?: "native" | "devcontainer";
          imageInstallations?: string;
        },
      ) => {
        if ((options.compiler || options.compilerVersion) && (options.path === undefined || options.devcontainer))
          throw new Error("compiler installation overrides require --path");
        if (options.devcontainer && options.path !== undefined) throw new Error("select --devcontainer or --path");
        if (options.devcontainer && options.tool !== undefined) throw new Error("select --devcontainer or --tool");
        if (options.devcontainer && options.excludeTool?.length)
          throw new Error("select --devcontainer or --exclude-tool");
        if (options.tool !== undefined && options.excludeTool?.length)
          throw new Error("select --tool or --exclude-tool");
        if (options.tool === "") throw new Error("--tool requires a nonempty declared tool name");
        if (options.devcontainer && options.environment === "devcontainer")
          throw new Error(
            "--devcontainer installs the host CLI; select --environment devcontainer to install tools inside the container",
          );
        runCommand(
          root,
          "native tool installation",
          [
            "node",
            "{workbench}/bin/workbench.mjs",
            "tools-install",
            ...(options.devcontainer ? ["--devcontainer"] : options.path === undefined ? [] : [options.path]),
            ...(options.compiler ? ["--compiler", options.compiler] : []),
            ...(options.compilerVersion ? ["--compiler-version", options.compilerVersion] : []),
            ...(options.toolchain ? ["--toolchain", options.toolchain] : []),
            ...(options.tool ? ["--tool", options.tool] : []),
            ...(options.imageInstallations ? ["--image-installations", options.imageInstallations] : []),
            ...(options.excludeTool ?? []).flatMap((tool) => ["--exclude-tool", tool]),
          ],
          options.environment ?? "native",
          root,
          undefined,
          false,
        );
      },
    );
}
