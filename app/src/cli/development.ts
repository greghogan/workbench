import { Command, Option } from "commander";
import { resolve } from "node:path";
import {
  DevelopmentLock,
  inspectDevelopmentLocks,
  recoverDevelopmentLock,
} from "../core/artifacts/development-locks.js";
import {
  offlineImageReference,
  offlineProfile,
  prepareOfflineProfile,
  publishOfflineProfile,
  verifyOfflineProfile,
} from "../core/artifacts/offline-profiles.js";
import { hasPublisherSigningPolicy } from "../core/artifacts/publisher-signatures.mts";
import { signAndPublishOciImage } from "../core/artifacts/signed-oci-image.js";
import { configurePresentation } from "../core/diagnostics/presentation.js";
import { ciDestination } from "../core/execution/ci/ci-destinations.js";
import { ciImageReference } from "../core/execution/ci/ci-images.js";
import { decodeShellSession, shellSession } from "../core/execution/environments/shell-session.js";
import { developmentShell } from "../core/execution/environments/shell.js";
import { readLanguageRoots } from "../core/projects/project-configuration.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { installContainerTools } from "../core/toolchains/native/native-tools.js";
import { resolveCheckCommand } from "../core/toolchains/toolchains.js";
import { registerCommand } from "./commands.js";
import { developmentImages, runOfflineOperation, type ImageOptions } from "./development-images.js";
import { listDevelopment, useDevelopment } from "./development-selection.js";
export function registerDevelopmentCommands(program: Command, root: string): void {
  const development = registerCommand(program, "development")
    .description("Inspect named development profiles and local selection")
    .option("--json", "Print configured profiles and the selected environment as JSON")
    .action((options: { json?: boolean }) => {
      listDevelopment(root, options.json);
    });
  development
    .command("profiles")
    .description("List configured development profiles and the selected environment")
    .option("--json", "Print configured profiles and the selected environment as JSON")
    .action((options: { json?: boolean }) => {
      listDevelopment(root, options.json);
    });
  development
    .command("images")
    .description("Inspect development images and select preparation and publication in a terminal")
    .argument("[profiles...]", "Configured prepared profiles; defaults to all")
    .option("--list", "Show image status without preparation or publication prompts")
    .addOption(
      new Option("--explain", "Compare local recipe inputs with the last verified image for this target").conflicts(
        "require",
      ),
    )
    .option("--require", "Check registry availability without prompts; fail if any selected image is unavailable")
    .option("--json", "Print image status or the requested input comparison as JSON without prompts")
    .addOption(
      new Option("--architecture <architecture>", "Inspect images for this Linux architecture").choices([
        "x64",
        "arm64",
      ]),
    )
    .action(async (profiles: string[], options: ImageOptions) => developmentImages(root, profiles, options));
  development
    .command("locks")
    .description("Inspect preparation locks, ownership, recovery digests, and active work")
    .argument("<profile>")
    .addOption(new Option("--architecture <architecture>", "Linux target architecture").choices(["x64", "arm64"]))
    .action((profile: string, options: { architecture?: string }) => {
      console.log(JSON.stringify(inspectDevelopmentLocks(root, profile, options.architecture), null, 2));
    });
  development
    .command("recover")
    .description("Recover an inspected preparation lock only after its owner and work have stopped")
    .argument("<profile>")
    .addOption(new Option("--architecture <architecture>", "Linux target architecture").choices(["x64", "arm64"]))
    .addOption(
      new Option("--lock <kind>", "Select the preparation lock")
        .choices(Object.values(DevelopmentLock))
        .default(DevelopmentLock.Profile),
    )
    .requiredOption("--expect <digest>", "Exact lock digest returned by development locks")
    .action((profile: string, options: { lock: DevelopmentLock; expect: string; architecture?: string }) => {
      recoverDevelopmentLock(root, profile, options.lock, options.expect, options.architecture);
      console.log(`Recovered ${options.lock} lock for ${profile}.`);
    });
  development
    .command("export")
    .description("Export a verified worker image into a local directory")
    .argument("<profile>")
    .argument("<directory>")
    .requiredOption("--worker <alias>", "Worker retaining the verified image")
    .addOption(new Option("--architecture <architecture>", "Linux target architecture").choices(["x64", "arm64"]))
    .action(async (profile: string, directory: string, options: { worker: string; architecture?: string }) => {
      const { workerOutput } = await import("../core/execution/ci/worker-output.js");
      await workerOutput(root, options.worker, profile, options.architecture ?? process.arch, {
        operation: "export",
        directory,
      });
    });
  for (const operation of ["prepare", "verify", "publish"] as const) {
    const command = development
      .command(operation)
      .description(
        operation === "publish"
          ? "Push a verified development image and verify its registry digest"
          : operation === "prepare"
            ? "Build an image online, then verify offline without host dependency caches"
            : "Verify a prepared image without networking or host dependency caches",
      )
      .argument("<profile>");
    command.addOption(
      new Option(
        "--architecture <architecture>",
        "Linux target architecture; foreign execution uses configured binfmt",
      ).choices(["x64", "arm64"]),
    );
    if (operation === "publish")
      command
        .option("--worker <alias>", "Publish directly from this authorized worker")
        .option(
          "--replace <digest>",
          "Replace the signed image only if its current manifest matches this SHA-256 digest",
        )
        .option("--image <reference>", "Override the configured registry repository and input tag")
        .option("--destination <remote>", "Publish to this CI destination's declared registry");
    if (operation === "verify")
      command.option("--image <id>", "Qualify and accept this immutable image for the selected architecture");
    if (operation === "prepare")
      command
        .option("--build", "Build locally without reusing a registry image")
        .option("--fresh", "Execute offline verification even when matching local evidence exists")
        .option("--refresh-bootstrap", "Rebuild locally with a freshly acquired managed Guix bootstrap")
        .option(
          "--assemble-only",
          "Assemble without acceptance; offline verification is required before use or publication",
        )
        .option("--pull-only", "Require the configured registry image; never build locally");
    command.action(
      async (
        profile: string,
        options: {
          worker?: string;
          replace?: string;
          image?: string;
          build?: boolean;
          pullOnly?: boolean;
          fresh?: boolean;
          refreshBootstrap?: boolean;
          architecture?: string;
          assembleOnly?: boolean;
          destination?: string;
        },
      ) => {
        if (options.destination && options.image) throw new Error("Select either --destination or --image");
        const image = options.destination
          ? ciImageReference(
              root,
              profile,
              options.architecture ?? process.arch,
              ciDestination(root, options.destination),
            )
          : options.image;
        if (operation === "publish" && options.worker) {
          const { workerOutput } = await import("../core/execution/ci/worker-output.js");
          const architecture = options.architecture ?? process.arch;
          await workerOutput(root, options.worker, profile, architecture, {
            operation: "publish",
            reference: image ?? offlineImageReference(root, profile, architecture),
            ...(options.replace !== undefined ? { replace: options.replace } : {}),
          });
          return;
        }
        runOfflineOperation(root, operation, profile, { ...options, ...(image ? { image } : {}) });
      },
    );
  }
  registerCommand(program, "offline-exec", { hidden: true })
    .argument("<operation>")
    .argument("<profile>")
    .argument("[image]")
    .option("--build")
    .option("--fresh")
    .option("--refresh-bootstrap")
    .option("--assemble-only")
    .option("--replace <digest>")
    .option("--allow-hosted-build")
    .option("--pull-only")
    .addOption(new Option("--architecture <architecture>").choices(["x64", "arm64"]))
    .action(
      async (
        operation: string,
        profile: string,
        image: string | undefined,
        options: {
          build?: boolean;
          pullOnly?: boolean;
          fresh?: boolean;
          refreshBootstrap?: boolean;
          architecture?: string;
          assembleOnly?: boolean;
          replace?: string;
          allowHostedBuild?: boolean;
        },
      ) => {
        if (operation === "prepare" || operation === "verify" || operation === "publish") {
          offlineProfile(root, profile);
        }
        if (operation === "prepare") {
          const { prepareOnWorker } = await import("../core/execution/ci/worker-coordinator.js");
          if (await prepareOnWorker(root, profile, options)) return;
        }
        if (operation === "prepare" || operation === "verify" || operation === "publish")
          await installContainerTools(root);
        if (operation === "prepare") await prepareOfflineProfile(root, profile, options);
        else if (operation === "verify") await verifyOfflineProfile(root, profile, image, options.architecture);
        else if (operation === "publish") {
          const architecture = options.architecture ?? process.arch;
          const reference = image ?? offlineImageReference(root, profile, architecture);
          if (options.replace !== undefined && !hasPublisherSigningPolicy(root))
            throw new Error("--replace requires a publisher signing policy");
          if (hasPublisherSigningPolicy(root)) {
            const digest = await signAndPublishOciImage(root, profile, architecture, reference, options.replace);
            console.log(`Published and verified ${digest}`);
          } else await publishOfflineProfile(root, profile, reference, architecture);
        } else throw new Error("Unknown offline image operation");
      },
    );
  development
    .command("use")
    .description("Select an ignored local development profile; prompt when omitted")
    .argument("[profile]")
    .addOption(
      new Option(
        "--workspace <workspace>",
        "Select the local execution workspace independently of the builder",
      ).choices(["host", "devcontainer"]),
    )
    .action(async (profile: string | undefined, options: { workspace?: string }) => {
      await useDevelopment(root, profile, options.workspace);
    });
  registerCommand(program, "shell")
    .description("Use the selected environment and platform shell, or run a literal command")
    .option("--path <path>", "Registered language root relative to the repository")
    .option("--profile <profile>", "Select a named development profile")
    .option("--artifact <profile>", "Use a verified native, Nix, or Guix archive from an artifact profile")
    .option("--generation <id>", "Select an exact retained archive generation")
    .addOption(
      new Option("--kind <kind>", "Select the archive kind (default: development)").choices([
        "toolchain",
        "development",
      ]),
    )
    .option("--target <target>", "Select a declared archive target (default: this host)")
    .addOption(
      new Option("--workspace <workspace>", "Override the profile's workspace").choices(["host", "devcontainer"]),
    )
    .option("--toolchain <name>", "Select a named native compiler/runtime profile")
    .addOption(
      new Option("--environment <environment>", "Override the local selection").choices([
        "native",
        "nix",
        "guix",
        "devcontainer",
      ]),
    )
    .argument("[command...]", "Command and literal arguments after --; omit for an interactive shell")
    .action(
      async (
        command: string[],
        options: {
          path?: string;
          environment?: string;
          profile?: string;
          toolchain?: string;
          workspace?: string;
          artifact?: string;
          generation?: string;
          kind?: string;
          target?: string;
        },
      ) => {
        if (options.artifact) {
          if (options.profile || options.environment || options.workspace)
            throw new Error(
              "--artifact selects the environment; use it without --profile, --environment, or --workspace",
            );
          if (!command.length && !process.stdin.isTTY)
            throw new Error("An interactive shell needs a terminal; supply a command after -- for automation");
          const { artifactPlan, readArtifactCatalog } = await import("../core/artifacts/artifact-catalog.js");
          const { useDevelopmentArchive } = await import("../core/artifacts/artifact-files.js");
          const catalog = readArtifactCatalog(root);
          const builder = Object.hasOwn(catalog.profiles, options.artifact)
            ? catalog.profiles[options.artifact]?.builder
            : undefined;
          const rows = artifactPlan(catalog, {
            profiles: [options.artifact],
            kinds: [options.kind ?? "development"],
            format: builder === "nix" || builder === "guix" ? `${builder}-export` : "archive",
            ...(options.target ? { target: options.target } : {}),
          });
          process.exitCode = await useDevelopmentArchive(root, rows, command, options);
          return;
        }
        if (options.generation || options.kind || options.target)
          throw new Error("--generation, --kind, and --target require --artifact");
        await developmentShell(
          root,
          options.path ?? ".",
          options.environment,
          command,
          options.profile,
          options.toolchain,
          options.workspace,
        );
      },
    );
  registerCommand(program, "shell-session", { hidden: true })
    .argument("<context>")
    .action(async (text: string) => {
      const value = decodeShellSession(
        text,
        readLanguageRoots(root).map((entry) => entry.path),
      );
      const command = resolveCheckCommand(resolve(root, value.path), value.command, distributionRoot(root));
      configurePresentation(value.plain, false);
      if (value.noColor) process.env.NO_COLOR = "1";
      // The clean check environment deliberately excludes terminal presentation inputs.
      // Restore them only after entering the selected shell environment.
      if (value.term !== undefined) process.env.TERM = value.term;
      if (value.colorTerm !== undefined) process.env.COLORTERM = value.colorTerm;
      if (value.plain) process.env.TERM = "dumb";
      process.exitCode = await shellSession(root, distributionRoot(root), value, command);
    });
}
