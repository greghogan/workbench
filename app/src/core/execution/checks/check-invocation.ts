import { guixChannelFile, mountFields } from "../environments/managed/managed-contract.mjs";
import { required } from "../../runtime/invariants.js";
import { builderCPUArguments } from "./cpu-budget.mjs";
import { existsSync, lstatSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { distributionRoot } from "../../projects/project-context.js";
import { quote } from "../../toolchains/toolchains.js";
import { devcontainerCommand } from "../../artifacts/devcontainers.js";
import { type CheckEnvironment } from "../environments/environments.js";
import { type BuildPaths } from "../../artifacts/builds.js";
import { selfHostedCheckSource } from "../../distribution/launcher-identity.js";
import { cachedGuixManager } from "../environments/managed/guix-manager-cache.mjs";
import { projectRegistryPath } from "../../projects/project-registry.js";

export function checkInvocation(
  directory: string,
  selected: CheckEnvironment,
  command: string[],
  repositoryRoot?: string,
  dockerImage?: string,
  builds?: BuildPaths,
  cpus?: string,
  profile?: string,
): string[] {
  const builderArguments = (builder: string) => (cpus === undefined ? [] : builderCPUArguments(builder, cpus));
  if (selected === "native") return command;
  if (selected === "devcontainer") {
    if (process.env.WORKBENCH_OFFLINE === "1" && process.env.WORKBENCH_DEVCONTAINER !== "1")
      throw new Error("Open the prepared offline Dev Container before running offline checks");
    return devcontainerCommand(repositoryRoot ?? directory, directory, command);
  }
  if (process.platform === "win32")
    throw new Error("managed check environments require a POSIX host; use Linux CI from Windows");
  const sharedDistribution = repositoryRoot ? distributionRoot(repositoryRoot) : undefined;
  const source = resolve(repositoryRoot ?? directory);
  const selfHosted = selfHostedCheckSource(source, sharedDistribution);
  const identity = selfHosted ? ["WORKBENCH_EPHEMERAL_CHECKOUT", "WORKBENCH_SELF_HOSTED_SOURCE"] : [];
  const environments = process.env.WORKBENCH_ENVIRONMENTS;
  if (environments && (selected === "nix" || selected === "guix")) {
    if (process.env.WORKBENCH_DEVCONTAINER !== "1")
      throw new Error("Prepared environments require the selected container");
    const roots = JSON.parse(readFileSync(join(environments, "roots.json"), "utf8")) as string[];
    const name = repositoryRoot ? relative(repositoryRoot, directory).replaceAll("\\", "/") || "." : ".";
    const index = roots.indexOf(name);
    if (index < 0) throw new Error(`The prepared image does not contain environment '${name}'`);
    const profile = join(environments, String(index));
    return selected === "guix"
      ? [
          join(environments, "runtimes", String(index), "bin/guix"),
          "shell",
          `--profile=${profile}`,
          "--",
          "sh",
          "-eu",
          "-c",
          'export LD_LIBRARY_PATH="$1/lib:$1/lib64${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"; shift; exec "$@"',
          "workbench-guix-runtime",
          profile,
          ...command,
        ]
      : [
          "nix",
          "--extra-experimental-features",
          "nix-command flakes",
          "--option",
          "flake-registry",
          "",
          "develop",
          "--offline",
          profile,
          "--command",
          ...command,
        ];
  }

  if (selected === "guix") {
    const runtimeRelative = sharedDistribution ? relative(repositoryRoot ?? directory, sharedDistribution) : undefined;
    const externalRuntime =
      runtimeRelative !== undefined &&
      (isAbsolute(runtimeRelative) || runtimeRelative === ".." || runtimeRelative.startsWith(`..${sep}`));
    const channels = guixChannelFile(repositoryRoot ?? directory, directory);
    for (const file of [channels, join(directory, "manifest.scm")]) {
      if (!existsSync(file)) throw new Error(`${file}: Guix check environment needs this input`);
    }
    const registrations = projectRegistryPath();
    const shellOptions = [
      ...builderArguments("guix"),
      "--container",
      "--emulate-fhs",
      "--network",
      "--preserve=^WORKBENCH_PROJECT_ROOT$",
      ...identity.map((name) => `--preserve=^${name}$`),
      ...(selfHosted && existsSync(registrations)
        ? [`--expose=${registrations}`, "--preserve=^WORKBENCH_STATE_HOME$", "--preserve=^XDG_STATE_HOME$"]
        : []),
      ...(sharedDistribution
        ? [
            ...(externalRuntime ? [`--expose=${sharedDistribution}`] : []),
            "--preserve=^WORKBENCH_DISTRIBUTION_MATERIALIZED$",
          ]
        : []),
      ...(builds
        ? [`--share=${builds.directory}`, `--share=${builds.dependencyRoots}`, `--share=${builds.pnpmStore}`]
        : []),
      ...(repositoryRoot && resolve(repositoryRoot) !== resolve(directory)
        ? [`--share=${resolve(repositoryRoot)}`]
        : []),
    ];
    if (process.env.WORKBENCH_OFFLINE === "1" || process.env.WORKBENCH_PREPARED === "1") {
      if (process.env.WORKBENCH_DEVCONTAINER !== "1") {
        if (!profile || !existsSync(profile))
          throw new Error("The Guix profile is missing. Run 'workbench prepare --environment guix' for this checkout.");
        // FHS setup adds a package and Guix rejects package options alongside an existing profile.
        return [
          "guix",
          "shell",
          `--profile=${profile}`,
          ...shellOptions.filter((option) => option !== "--emulate-fhs"),
          "--",
          ...command,
        ];
      }
      const timeMachine = required(
        process.env.WORKBENCH_GUIX_TIME_MACHINE_PROFILE,
        "Offline Guix image must declare its retained time-machine profile",
      );
      return [
        timeMachine + "/bin/guix",
        "shell",
        "--rebuild-cache",
        ...builderArguments("guix"),
        "-m",
        "manifest.scm",
        "--",
        ...command,
      ];
    }
    const manager = cachedGuixManager(channels);
    return [
      ...(sharedDistribution ? ["env", "WORKBENCH_DISTRIBUTION_MATERIALIZED=1"] : []),
      ...(profile
        ? [
            process.execPath,
            join(sharedDistribution ?? distributionRoot(directory), "scripts/guix-profile-command.mjs"),
            profile,
          ]
        : []),
      ...(manager ? [manager] : ["guix", "time-machine", "-C", channels, ...builderArguments("guix"), "--"]),
      "shell",
      // Guix's manifest cache does not observe changes to imported package definitions.
      "--rebuild-cache",
      ...(profile ? [`--root=${profile}-pending`] : []),
      ...shellOptions,
      "-m",
      "manifest.scm",
      "--",
      ...command,
    ];
  }
  for (const file of ["flake.nix", "flake.lock"]) {
    if (!existsSync(join(directory, file))) throw new Error(`${directory}: Nix check environment needs '${file}'`);
  }
  if (selected === "nix-docker") {
    if (!dockerImage) throw new Error("nix-docker requires checks.nix_docker_image");
    const subdirectory = relative(source, resolve(directory));
    if (subdirectory === ".." || subdirectory.startsWith(`..${sep}`) || isAbsolute(subdirectory))
      throw new Error(`${directory}: check root is outside the project tree`);
    const reports = join(directory, "coverage");
    mkdirSync(reports, { recursive: true });
    if (lstatSync(reports).isSymbolicLink()) throw new Error(`${reports}: report output must be a real directory`);
    const owner = `${String(required(process.getuid, "expected process.getuid")())}:${String(required(process.getgid, "expected process.getgid")())}`;
    const digest = required(dockerImage.split("@sha256:")[1], 'expected dockerImage.split("@sha256:")[1]');
    const keptEnvironment = ["HOME", "WORKBENCH_PROJECT_ROOT", "WORKBENCH_DISTRIBUTION_MATERIALIZED", ...identity];
    return [
      process.env.WORKBENCH_CI_DOCKER ?? "docker",
      "run",
      "--rm",
      ...(process.env.WORKBENCH_OFFLINE === "1" ? ["--network=none", "--pull=never"] : []),
      "--mount",
      mountFields("type=bind", `src=${source}`, "dst=/source", "readonly"),
      ...(sharedDistribution
        ? [
            "--mount",
            mountFields("type=bind", `src=${sharedDistribution}`, `dst=${sharedDistribution}`, "readonly"),
            "--env",
            "WORKBENCH_DISTRIBUTION_MATERIALIZED=1",
          ]
        : []),
      "--mount",
      mountFields("type=bind", `src=${reports}`, "dst=/reports"),
      ...(builds
        ? [
            "--mount",
            mountFields("type=bind", `src=${builds.directory}`, `dst=${builds.directory}`),
            "--mount",
            mountFields("type=bind", `src=${builds.dependencies}`, `dst=${builds.dependencies}`),
            "--mount",
            mountFields("type=bind", `src=${builds.pnpmStore}`, `dst=${builds.pnpmStore}`),
          ]
        : []),
      "--mount",
      `type=volume,src=workbench-nix-${digest.slice(0, 16)},dst=/nix`,
      "--env",
      "WORKBENCH_PROJECT_ROOT=/work",
      ...(selfHosted ? ["--env", "WORKBENCH_EPHEMERAL_CHECKOUT=1", "--env", "WORKBENCH_SELF_HOSTED_SOURCE=/work"] : []),
      dockerImage,
      "sh",
      "-ceu",
      [
        "mkdir -p /work",
        "tar -C /source --exclude=.git --exclude=node_modules --exclude=.pnpm-store --exclude=target --exclude=build --exclude=coverage --exclude=.venv --exclude=.mypy_cache --exclude=.ruff_cache --exclude=__pycache__ -cf /tmp/workbench-source.tar .",
        "tar -C /work -xf /tmp/workbench-source.tar; rm /tmp/workbench-source.tar",
        'cd "$1"; shift',
        "status=0",
        `nix ${builderArguments("nix").map(quote).join(" ")} --extra-experimental-features "nix-command flakes" develop --no-update-lock-file --ignore-environment ${keptEnvironment.map((name) => `--keep ${name}`).join(" ")} --command "$@" || status=$?`,
        // Only report artifacts leave the disposable copy, including on a failed check.
        `if [ -d coverage ]; then cp -R coverage/. /reports/; chown -R ${quote(owner)} /reports; fi`,
        ...(builds ? [`chown -R ${quote(owner)} ${quote(builds.directory)} ${quote(builds.dependencies)}`] : []),
        'exit "$status"',
      ].join("\n"),
      "workbench-nix-docker",
      join("/work", subdirectory),
      // Native package-manager binaries expect the ELF loader at its conventional Linux path.
      // Only the disposable container is changed; the selected Nix shell supplies the loader.
      "sh",
      "-eu",
      "-c",
      [
        'if [ -n "${NIX_CC:-}" ] && [ -f "$NIX_CC/nix-support/dynamic-linker" ]; then',
        '  dynamic_linker=$(cat "$NIX_CC/nix-support/dynamic-linker")',
        "  for library_directory in /lib /lib64; do",
        '    mkdir -p "$library_directory"',
        '    loader_path="$library_directory/${dynamic_linker##*/}"',
        '    if [ ! -e "$loader_path" ]; then ln -s "$dynamic_linker" "$loader_path"; fi',
        "  done",
        "fi",
        ...(builds
          ? [
              "status=0",
              '"$@" || status=$?',
              `node --input-type=module -e ${quote(readFileSync(join(distributionRoot(repositoryRoot ?? directory), "scripts/cache-ownership.mjs"), "utf8"))} -- workbench-cache-ownership ${quote(owner)} ${quote(builds.pnpmStore)} || status=$?`,
              'exit "$status"',
            ]
          : ['exec "$@"']),
      ].join("\n"),
      "workbench-nix-runtime",
      ...command,
    ];
  }
  const offline = process.env.WORKBENCH_OFFLINE === "1";
  if (offline && profile && !existsSync(profile))
    throw new Error("The Nix profile is missing. Run 'workbench prepare --environment nix' for this checkout.");
  return [
    "nix",
    ...builderArguments("nix"),
    "--extra-experimental-features",
    "nix-command flakes",
    ...(offline ? ["--offline"] : []),
    "develop",
    offline && profile ? profile : `path:${directory}`,
    "--no-update-lock-file",
    ...(profile && !offline ? ["--profile", profile] : []),
    ...(process.env.WORKBENCH_OFFLINE === "1" || process.env.WORKBENCH_PREPARED === "1"
      ? []
      : [
          "--ignore-environment",
          ...["HOME", "WORKBENCH_PROJECT_ROOT", ...identity].flatMap((name) => ["--keep", name]),
        ]),
    "--command",
    ...command,
  ];
}
