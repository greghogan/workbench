import { randomUUID } from "node:crypto";
import { isAbsolute, posix, relative } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { localCIJobDirectory } from "../execution/ci/ci-workspace.js";
import { CILifecycle, ciProcessOwner, executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { measureCIPhase, recordCIPhase, type CIPhaseTiming } from "../execution/ci/support/ci-results.mjs";
import { executionEnvironment } from "../execution/environments/execution-resources.js";
import { mountFields, managedBuilderPermissions } from "../execution/environments/managed/managed-contract.mjs";
import { distributionRoot } from "../projects/project-context.js";
import { strings } from "../runtime/values.mjs";
import { required } from "../runtime/invariants.js";
import { runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { ownedPath } from "../runtime/paths.js";
import { nativeEnvironment } from "../toolchains/native/native-tools.js";
import { validateContainerOwnership } from "./container-startup.js";
import { containerCLI } from "./container-tools.js";
import { imageOperationLabel } from "./image-contract.js";
import { profileRequiresBinfmt } from "./image-emulation.js";
import type { DevelopmentProfile } from "./profile-schema.js";
import { type NativeDependencyMount } from "./prepared-ci-inputs.js";
import { type readManagedProfileArchive } from "../execution/environments/managed/profile-transfer.mjs";
import { offlineProfile, offlineInputs } from "./offline-inputs.js";

export interface StoreVerification {
  file: string;
  expected: Parameters<typeof readManagedProfileArchive>[1];
}

export interface ContainerDefinition {
  image?: string;
  build?: unknown;
  features?: Record<string, unknown>;
  mounts?: unknown[];
  runArgs?: string[];
  containerUser?: string;
  containerEnv?: Record<string, string>;
  remoteUser?: string;
  remoteEnv?: Record<string, string>;
  workspaceFolder?: string;
  overrideCommand?: boolean;
  dockerComposeFile?: unknown;
  [key: string]: unknown;
}
const lifecycleCommands = [
  "initializeCommand",
  "onCreateCommand",
  "updateContentCommand",
  "postCreateCommand",
  "postStartCommand",
  "postAttachCommand",
];

export function validateOfflineDefinition(config: ContainerDefinition): void {
  if (config.dockerComposeFile || config.mounts?.length || lifecycleCommands.some((key) => config[key]))
    throw new Error(
      "Offline profiles require one image, no additional mounts, and preparation in the image build rather than lifecycle commands",
    );
  if (!config.workspaceFolder?.startsWith("/") || /[,\s]/.test(config.workspaceFolder))
    throw new Error("Offline profiles require a literal absolute workspaceFolder");
  if (
    config.runArgs?.some(
      (arg) => !["--security-opt=seccomp=unconfined", "--security-opt=systempaths=unconfined"].includes(arg),
    )
  )
    throw new Error("Offline profiles support only the declared namespace security options in runArgs");
  if (
    [config.containerEnv, config.remoteEnv].some(
      (env) =>
        env &&
        Object.entries(env).some(
          ([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || typeof value !== "string" || value.includes("${"),
        ),
    )
  )
    throw new Error("Offline containerEnv and remoteEnv must contain literal environment values");
}

export function devcontainerCLI(root: string): { cli: string; env: NodeJS.ProcessEnv } {
  const distribution = distributionRoot(root);
  return {
    cli: containerCLI(distribution),
    env: { ...nativeEnvironment(distribution, distribution, { onlyTool: "node" }), ...executionEnvironment(root) },
  };
}

export async function definition(
  root: string,
  profile: DevelopmentProfile,
  workspace = root,
  container?: string,
): Promise<ContainerDefinition> {
  const cli = containerCLI(distributionRoot(root));
  const result = JSON.parse(
    await executeCI(
      process.execPath,
      [
        cli,
        "read-configuration",
        "--workspace-folder",
        workspace,
        "--config",
        ownedPath(workspace, profile.container_config ?? ""),
        ...(container ? ["--container-id", container, "--include-merged-configuration"] : []),
      ],
      { env: { ...process.env, ...executionEnvironment(root) }, capture: true },
    ),
  ) as { configuration: ContainerDefinition; mergedConfiguration?: ContainerDefinition };
  validateContainerOwnership(result, profile.builder);
  validateOfflineDefinition(result.configuration);
  validateOfflineDefinition(result.mergedConfiguration ?? result.configuration);
  return result.configuration;
}

export async function assertNativeDockerHost(): Promise<void> {
  const hostArchitecture = (
    await executeCI("docker", ["info", "--format", "{{.Architecture}}"], { capture: true })
  ).trim();
  if (!(process.arch === "arm64" ? ["arm64", "aarch64"] : ["amd64", "x86_64"]).includes(hostArchitecture))
    throw new Error("Image execution requires a Docker host matching the CLI host architecture");
}

export async function verifyExecutionImage(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  image: string,
  architecture: string,
  storeBootstrap = false,
  inputs?: string,
): Promise<string> {
  await assertNativeDockerHost();
  if (architecture !== process.arch && profileRequiresBinfmt(architecture))
    throw new Error("Foreign image verification requires enabled binfmt_misc with a persistent F-flag emulator");
  const platform = JSON.parse(
    await executeCI("docker", ["image", "inspect", "--format", "{{json .}}", image], { capture: true }),
  ) as {
    Id?: string;
    Os: string;
    Architecture: string;
    Config: { Volumes?: Record<string, unknown>; Labels?: Record<string, string> };
  };
  if (
    platform.Os !== "linux" ||
    platform.Architecture !== (architecture === "x64" ? "amd64" : "arm64") ||
    Object.keys(platform.Config.Volumes ?? {}).length ||
    (!storeBootstrap &&
      (platform.Config.Labels?.["org.workbench.inputs"] !== (inputs ?? offlineInputs(root, profile, architecture)) ||
        platform.Config.Labels["org.workbench.builder"] !== profile.builder))
  )
    throw new Error(
      "Offline image must match the selected architecture, declared inputs and builder, without implicit volumes",
    );
  return platform.Id ?? image;
}

export async function imageExecutionIdentity(
  image: string,
  user: string | undefined,
  architecture: string,
): Promise<string> {
  const operation = ciProcessOwner()?.resourceToken;
  const identity = (
    await executeCI(
      "docker",
      [
        "run",
        "--rm",
        "--pull=never",
        "--network=none",
        ...(operation ? ["--label", `${imageOperationLabel}=${operation}`] : []),
        ...(architecture === process.arch ? [] : ["--platform", `linux/${architecture === "x64" ? "amd64" : "arm64"}`]),
        ...(user ? ["--user", user] : []),
        "--entrypoint",
        "/bin/sh",
        image,
        "-ec",
        'printf "%s:%s\\n" "$(id -u)" "$(id -g)"',
      ],
      { capture: true },
    )
  ).trim();
  if (!/^\d+:\d+$/.test(identity)) throw new Error("Could not identify the configured container user");
  return identity;
}

export const hostExecutionIdentity = () => `${String(process.getuid?.())}:${String(process.getgid?.())}`;

export async function preparedProfileSharesHostIdentity(
  root: string,
  profile: DevelopmentProfile,
  image: string,
): Promise<boolean> {
  return (await preparedProfileExecution(root, profile, image)).identity === hostExecutionIdentity();
}

interface PreparedImageExecution {
  image: string;
  user: string | null;
  identity: string;
}

export async function preparedProfileExecution(
  root: string,
  profile: DevelopmentProfile,
  image: string,
): Promise<PreparedImageExecution> {
  const config = await definition(root, profile);
  const user = config.remoteUser ?? config.containerUser ?? null;
  return { image, user, identity: await imageExecutionIdentity(image, user ?? undefined, process.arch) };
}

export function localImageExecution(
  root: string,
  image: string | undefined,
  inputs: string,
  config: ContainerDefinition,
): string | undefined {
  const receipt = process.env.WORKBENCH_CI_IMAGE_EXECUTION;
  if (!receipt || !localCIJobDirectory(root)) return undefined;
  const parsed = JSON.parse(receipt) as (Partial<PreparedImageExecution> & { inputs?: string }) | null;
  if (
    !image ||
    parsed?.image !== image ||
    parsed.inputs !== inputs ||
    parsed.user !== (config.remoteUser ?? config.containerUser ?? null) ||
    typeof parsed.identity !== "string" ||
    !/^\d+:\d+$/.test(parsed.identity)
  )
    return undefined;
  return parsed.identity;
}

export const preparedBuildStorage = "/run/workbench-build-storage";

export async function runImage(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  config: ContainerDefinition,
  image: string,
  source: string,
  options: {
    architecture?: string;
    command?: string[];
    network?: "host" | "bridge" | "none";
    env?: Record<string, string>;
    reports?: string;
    consumerScratch?: { volume: string; candidate?: string };
    githubAPI?: boolean;
    copyTimings?: CIPhaseTiming[];
    distributionMount?: string;
    managedInputs?: { root: string; directory: string }[];
    nativeDependencyMounts?: NativeDependencyMount[];
    hostBuildStorage?: string;
    acquisitionTimings?: CIPhaseTiming[];
    executionIdentity?: string;
    linkedGitDirectory?: string;
    gitObjects?: string;
    verifiedImage?: string;
    managedPreparation?: { image: string; builder: "nix" | "guix"; dependencyLabel?: string | undefined };
    packageRoot?: { path: string; builder: "nix" | "guix" };
    stderr?: boolean;
    storeArchive?: StoreVerification;
    session?: { user: string; gitDirectories: string[]; signal: AbortSignal };
  } = {},
): Promise<number> {
  const architecture = options.architecture ?? process.arch;
  const store = options.storeArchive;
  const session = options.session;
  const preparation = options.managedPreparation;
  const packageRoot = options.packageRoot;
  if (options.verifiedImage !== image)
    await verifyExecutionImage(root, profile, image, architecture, store !== undefined);
  const workspace = config.workspaceFolder ?? "/workbench";
  const user = session?.user ?? config.remoteUser ?? config.containerUser;
  if (packageRoot && (!user || ["0", "root"].includes(user.split(":")[0] ?? "")))
    throw new Error("Prepared release packaging requires a non-root container user");
  const identity =
    session || preparation
      ? undefined
      : (options.executionIdentity ?? (await imageExecutionIdentity(image, user, architecture)));
  // A guest with a different UID/GID writes to disposable container storage.
  const copyWorkspace = identity !== undefined && identity !== hostExecutionIdentity();
  if (options.linkedGitDirectory && copyWorkspace)
    throw new Error("Prepared CI worktree requires matching host and container user and group IDs");
  const sourceMount = copyWorkspace ? "/run/workbench-host-source" : workspace;
  const reportsMount = copyWorkspace ? "/run/workbench-host-reports" : "/reports";
  const container = `workbench-offline-${randomUUID()}`;
  const operation = ciProcessOwner()?.resourceToken;
  const inside = relative(root, distributionRoot(root));
  const distributionPath =
    isAbsolute(inside) || inside === ".." || inside.startsWith("../") ? ".git/workbench/runtime" : inside;
  const guestDistribution = options.distributionMount
    ? "/opt/workbench-runtime"
    : posix.join(workspace, distributionPath.replaceAll("\\", "/"));
  const command = (options.command ?? profile.offline.verify).map((part) =>
    part.replaceAll("{workbench}", guestDistribution),
  );
  const docker = (args: string[], settings?: Parameters<typeof executeCI>[2]) =>
    executeCI(
      "docker",
      args,
      session ? { ...settings, capture: true } : options.stderr ? { ...settings, stderr: true } : settings,
    );
  let created = false;
  let reportsReady = false;
  let failure: unknown;
  const nativeDependencies = options.nativeDependencyMounts ?? [];
  const setupStarted = performance.now();
  const lifecycle = new CILifecycle();
  const dependencies = (options.managedInputs ?? []).map(({ root, directory }, index) => ({
    root,
    directory,
    guest: `/opt/workbench-ci-inputs/${String(index)}`,
  }));
  const archivePath = "/tmp/workbench-store-archive";
  const start =
    store?.expected.builder === "guix"
      ? "exec guix-daemon --no-substitutes --disable-chroot --build-users-group=guixbuild"
      : "exec nix-daemon --option substitute false --option max-jobs 0";
  try {
    await lifecycle.checkpoint();
    await docker([
      "create",
      ...(architecture === process.arch ? [] : ["--platform", `linux/${architecture === "x64" ? "amd64" : "arm64"}`]),
      "--name",
      container,
      ...(operation ? ["--label", `${imageOperationLabel}=${operation}`] : []),
      ...(process.env.WORKBENCH_LOCAL_CI_WORKSPACE
        ? ["--label", `workbench.ci.workspace=${process.env.WORKBENCH_LOCAL_CI_WORKSPACE}`]
        : []),
      `--network=${preparation ? "bridge" : store ? "none" : (options.network ?? "none")}`,
      ...(packageRoot
        ? managedBuilderPermissions(packageRoot.builder)
        : preparation?.builder === "guix"
          ? managedBuilderPermissions("guix")
          : []),
      ...(config.runArgs ?? []),
      ...(config.containerUser ? ["--user", config.containerUser] : []),
      ...Object.entries(config.containerEnv ?? {}).flatMap(([key, value]) => ["--env", `${key}=${value}`]),
      "--mount",
      mountFields(
        "type=bind",
        `src=${source}`,
        `dst=${sourceMount}`,
        ...(preparation || copyWorkspace || packageRoot ? ["readonly"] : []),
      ),
      ...(session?.gitDirectories ?? []).flatMap((directory) => [
        "--mount",
        mountFields("type=bind", `src=${directory}`, `dst=${directory}`),
      ]),
      // The worktree registration also points back to the checkout's host path.
      ...(options.linkedGitDirectory
        ? [
            "--mount",
            mountFields("type=bind", `src=${options.linkedGitDirectory}`, `dst=${options.linkedGitDirectory}`),
            ...(source === sourceMount
              ? []
              : ["--mount", mountFields("type=bind", `src=${source}`, `dst=${source}`, "readonly")]),
          ]
        : []),
      ...(options.gitObjects
        ? ["--mount", mountFields("type=bind", `src=${options.gitObjects}`, `dst=${options.gitObjects}`, "readonly")]
        : []),
      ...(store ? ["--mount", mountFields("type=bind", `src=${store.file}`, `dst=${archivePath}`, "readonly")] : []),
      ...(options.distributionMount
        ? [
            "--mount",
            mountFields("type=bind", `src=${options.distributionMount}`, `dst=${guestDistribution}`, "readonly"),
          ]
        : []),
      ...(options.reports
        ? [
            "--mount",
            mountFields(
              "type=bind",
              `src=${options.reports}`,
              `dst=${reportsMount}`,
              ...(copyWorkspace ? ["readonly"] : []),
            ),
          ]
        : []),
      ...(options.consumerScratch
        ? [
            "--mount",
            mountFields(
              "type=volume",
              `src=${options.consumerScratch.volume}`,
              "dst=/run/workbench-consumer",
              "volume-nocopy",
            ),
          ]
        : []),
      ...(options.consumerScratch?.candidate
        ? [
            "--mount",
            mountFields(
              "type=bind",
              `src=${options.consumerScratch.candidate}`,
              "dst=/run/workbench-candidate",
              "readonly",
            ),
          ]
        : []),
      ...dependencies.flatMap(({ directory, guest }) => [
        "--mount",
        mountFields("type=bind", `src=${directory}`, `dst=${guest}`, "readonly"),
      ]),
      ...nativeDependencies.flatMap(({ type, source, guest, readOnly }) => [
        "--mount",
        mountFields(
          `type=${type}`,
          `src=${source}`,
          `dst=${guest}`,
          ...(type === "volume" ? ["volume-nocopy"] : []),
          ...(readOnly ? ["readonly"] : []),
        ),
      ]),
      ...(options.hostBuildStorage
        ? ["--mount", mountFields("type=bind", `src=${options.hostBuildStorage}`, `dst=${preparedBuildStorage}`)]
        : []),
      ...(config.overrideCommand === false ? [] : ["--entrypoint", "/bin/sh"]),
      image,
      ...(config.overrideCommand === false ? [] : ["-c", store ? start : "while :; do sleep 3600; done"]),
    ]);
    created = true;
    await lifecycle.checkpoint();
    // Resolve inherited metadata from the selected image, without fetching its Dockerfile base.
    if (!store) await definition(root, profile, source, container);
    await lifecycle.checkpoint();
    await docker(["start", container]);
    const machine = (await executeCI("docker", ["exec", container, "uname", "-m"], { capture: true })).trim();
    const machines = architecture === "arm64" ? ["arm64", "aarch64"] : ["amd64", "x86_64"];
    if (!machines.includes(machine))
      throw new Error(`Container execution reports ${JSON.stringify(machine)}; expected linux-${architecture}`);
    if (profile.builder !== "native") {
      const socket =
        profile.builder === "guix" ? "/var/guix/daemon-socket/socket" : "/nix/var/nix/daemon-socket/socket";
      await docker([
        "exec",
        container,
        "/bin/sh",
        "-ec",
        'attempt=0; until test -S "$1"; do attempt=$((attempt + 1)); if test "$attempt" -ge 60; then echo "Package manager did not create $1" >&2; exit 1; fi; sleep 1; done',
        "workbench-store-ready",
        socket,
      ]);
    }
    if (store)
      await docker([
        "exec",
        "--user",
        "0",
        container,
        "node",
        posix.join(guestDistribution, "scripts/restore-store-archive.mjs"),
        archivePath,
        JSON.stringify(store.expected),
        ...(session ? [session.user] : []),
      ]);
    const privateVolumes = nativeDependencies.filter(({ type }) => type === "volume");
    if (identity && (copyWorkspace || privateVolumes.length)) {
      if (privateVolumes.length)
        await docker([
          "exec",
          "--user",
          "0",
          container,
          "chown",
          identity,
          ...privateVolumes.map(({ guest }) => guest),
        ]);
      if (copyWorkspace) {
        const copy = (from: string, to: string) =>
          docker([
            "exec",
            "--user",
            "0",
            container,
            "/bin/sh",
            "-ec",
            'mkdir -p "$2"; cp -a "$1/." "$2"; chown -R "$3" "$2"',
            "workbench-copy",
            from,
            to,
            identity,
          ]);
        const timedCopy = (from: string, to: string, phase: string) =>
          options.copyTimings ? measureCIPhase(options.copyTimings, phase, () => copy(from, to)) : copy(from, to);
        await timedCopy(sourceMount, workspace, "copy container source");
        if (options.reports) {
          await timedCopy(reportsMount, "/reports", "copy container reports");
          reportsReady = true;
        }
      }
    }
    if (options.consumerScratch?.candidate) {
      const prepareConsumer = () =>
        docker([
          "exec",
          "--user",
          "0",
          container,
          "/bin/sh",
          "-ec",
          'cp -a /run/workbench-candidate /run/workbench-consumer/candidate; chown -R "$1" /run/workbench-consumer',
          "workbench-consumer-init",
          required(identity, "Consumer fixture requires a container execution identity"),
        ]);
      if (options.copyTimings) await measureCIPhase(options.copyTimings, "stage consumer candidate", prepareConsumer);
      else await prepareConsumer();
    }
    const environment: Record<string, string> = {
      ...config.remoteEnv,
      ...executionEnvironment(root),
      WORKBENCH_DEVCONTAINER: "1",
      WORKBENCH_PREPARED: "1",
      ...(!preparation && (options.network ?? "none") === "none" ? { WORKBENCH_OFFLINE: "1" } : {}),
      WORKBENCH_PROJECT_ROOT: workspace,
      WORKBENCH_DISTRIBUTION_ROOT: guestDistribution,
      ...(process.env.CI ? { CI: process.env.CI } : {}),
      ...(dependencies.length
        ? {
            WORKBENCH_CI_MANAGED_INPUTS: JSON.stringify(
              Object.fromEntries(dependencies.map(({ root, guest }) => [root, guest])),
            ),
          }
        : {}),
      ...options.env,
    };
    if (options.githubAPI && options.network !== "none" && !store && !preparation && !packageRoot) {
      const token = environment.GH_TOKEN ?? process.env.GH_TOKEN;
      if (token !== undefined) environment.GH_TOKEN = token;
    } else delete environment.GH_TOKEN;
    delete environment.GITHUB_TOKEN;
    if (packageRoot) {
      environment.WORKBENCH_RELEASE_OUTPUT = "/reports";
      if (packageRoot.builder === "nix") environment.NIX_REMOTE = "daemon";
      else {
        const environments = config.containerEnv?.WORKBENCH_ENVIRONMENTS ?? "/opt/workbench-environments";
        const roots = strings(
          JSON.parse(
            await docker(["exec", container, "cat", posix.join(environments, "roots.json")], { capture: true }),
          ),
          "Invalid prepared Guix roots",
        );
        const index = roots.indexOf(packageRoot.path);
        if (index < 0) throw new Error(`Prepared Guix image does not cover '${packageRoot.path}'`);
        environment.WORKBENCH_RELEASE_GUIX = posix.join(environments, "runtimes", String(index), "bin/guix");
      }
    }
    await lifecycle.checkpoint();
    const execution = [
      ...(user ? ["--user", user] : []),
      "--workdir",
      packageRoot ? posix.join(workspace, packageRoot.path) : workspace,
      // Inherit the GitHub token from Docker's process environment to keep its value out of argv.
      ...Object.entries(environment).flatMap(([key, value]) => ["--env", key === "GH_TOKEN" ? key : `${key}=${value}`]),
      container,
    ];
    if (session) {
      await docker([
        "exec",
        ...execution,
        "node",
        posix.join(guestDistribution, "bin/workbench.mjs"),
        "project",
        "add",
        workspace,
      ]);
      const terminal = process.stdin.isTTY && process.stdout.isTTY ? ["--tty"] : [];
      const result = await runOwnedChild("docker", ["exec", "--interactive", ...terminal, ...execution, ...command], {
        cwd: root,
        env: process.env,
        signal: session.signal,
        inheritInput: true,
        inheritOutput: true,
      });
      if (result.error || result.signal !== null || result.status === null)
        throw processFailure("Archive shell", result) ?? new Error("Archive shell returned no exit status");
      return result.status;
    }
    const availableCredentials = { ...process.env, GH_TOKEN: environment.GH_TOKEN, GITHUB_TOKEN: undefined };
    const invoke = () =>
      docker(["exec", ...execution, ...command], {
        env: availableCredentials,
      });
    if (options.acquisitionTimings) {
      recordCIPhase(options.acquisitionTimings, "prepare and verify acquisition container", setupStarted);
      await measureCIPhase(options.acquisitionTimings, "acquire and verify locked dependencies", invoke);
    } else await invoke();
    if (preparation) {
      await lifecycle.checkpoint();
      await docker(["stop", container]);
      const label = preparation.dependencyLabel;
      await docker([
        "commit",
        ...(label
          ? [
              "--change",
              `LABEL ${label.slice(0, label.indexOf("="))}=${JSON.stringify(label.slice(label.indexOf("=") + 1))}`,
            ]
          : []),
        container,
        preparation.image,
      ]);
    }
    return 0;
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      [
        async () => {
          if (reportsReady && options.reports) await docker(["cp", `${container}:/reports/.`, options.reports]);
        },
        async () => {
          if (created) await docker(["rm", "--force", container]);
        },
        () => {
          lifecycle.close();
        },
      ],
      failure,
    );
  }
}
