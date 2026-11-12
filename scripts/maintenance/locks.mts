import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parse as parseToml } from "smol-toml";
import { npmCommand } from "../../app/src/core/toolchains/npm-command.ts";
import { managedInputRoots } from "../managed-inputs.mjs";
import { developmentRoots } from "./workspace.mjs";
import {
  MaintenanceKind,
  MaintenanceProvider,
  MaintenanceState,
  requestedVersion,
  declaredVersion,
  type MaintenanceEntry,
  type MaintenanceCommand,
} from "./contract.mjs";

import { record, records, string, strings } from "../../app/src/core/runtime/values.mjs";

/** Declaration kinds choose authorities; lock refresh includes every manager in each affected root. */
export function maintenanceLockSelection(
  root: string,
  entries: MaintenanceEntry[],
  authorities: string[],
): MaintenanceEntry[] {
  const roots = developmentRoots(root).sort((a, b) => b.length - a.length);
  const known = new Set(entries.map((entry) => entry.path));
  const paths = authorities.filter((path) => known.has(path));
  const owningRoot = (path: string) => roots.find((root) => root === "." || path.startsWith(`${root}/`));
  const shared = paths.some((path) =>
    ["workbench/config.toml", "workbench/projects.toml", "channels.scm", "scripts/bootstrap-tools.json"].includes(path),
  );
  const selected = new Set(shared ? roots : paths.map(owningRoot));
  return entries.filter((entry) => selected.has(owningRoot(entry.path)));
}
interface LockContext {
  changes: MaintenanceEntry[];
  root: string;
  shell: (args: string[]) => MaintenanceCommand;
  step: (operation: string, command: MaintenanceCommand, outputs?: string[]) => void;
}

export interface MaintenanceLockStep {
  id: string;
  command: MaintenanceCommand;
  outputs: string[];
}
/** Use the package manager pinned by the selected workspace for both targeted and bulk updates. */
export function pnpmLockCommand(root: string, path: string, packages: string[] = []): MaintenanceCommand {
  const cli = join(root, "bin/workbench.mjs");
  return {
    command: process.execPath,
    arguments: [
      cli,
      "shell",
      "--path",
      path,
      "--environment",
      "native",
      "--",
      "node",
      cli,
      "package-manager-exec",
      "--",
      "update",
      "--no-save",
      "--lockfile-only",
      ...packages,
    ],
    cwd: root,
  };
}

const packageLockAdapters: Partial<Record<MaintenanceProvider, (context: LockContext) => void>> = {
  [MaintenanceProvider.Python]: ({ shell, step }) => {
    step("uv-lock", shell(["uv", "lock", "--upgrade"]), ["uv.lock"]);
  },
  [MaintenanceProvider.Cargo]: ({ shell, step }) => {
    step("cargo-update", shell(["cargo", "update"]), ["Cargo.lock"]);
  },
  [MaintenanceProvider.Ruby]: ({ root, shell, step }) => {
    step("ruby-lock", shell(["node", join(root, "scripts/maintenance/main.mjs"), "ruby-lock"]), ["Gemfile.lock"]);
  },
  [MaintenanceProvider.Go]: ({ changes, shell, step }) => {
    step(
      "go-update",
      shell([
        "go",
        "get",
        ...changes
          .filter((entry) => entry.provider === MaintenanceProvider.Go)
          .map((entry) => `${entry.name}@v${entry.selected?.version ?? declaredVersion(entry)}`),
      ]),
      ["go.mod", "go.sum"],
    );
    step("go-tidy", shell(["go", "mod", "tidy"]), ["go.mod", "go.sum"]);
  },
};
/** Resolve locks through their existing verified managers; the plan never supplies command text. */
export function maintenanceLockSteps(
  root: string,
  entries: MaintenanceEntry[],
  upgradePaths = entries
    .filter((entry) => entry.state === MaintenanceState.Available && entry.kind === MaintenanceKind.Dependencies)
    .map((entry) => entry.path),
  options: { nixDocker?: boolean } = {},
): MaintenanceLockStep[] {
  if (!entries.length) return [];
  const node = (args: string[], cwd = root, environment?: Record<string, string>): MaintenanceCommand => ({
    command: process.execPath,
    arguments: args,
    cwd,
    ...(environment ? { environment } : {}),
  });
  const cli = join(root, "bin/workbench.mjs");
  const result: MaintenanceLockStep[] = [];
  const add = (operation: string, scope: string, command: MaintenanceCommand, outputs: string[] = []) => {
    result.push({ id: `${operation}:${scope}`, command, outputs: outputs.map((file) => posix.join(scope, file)) });
  };
  const inputOutputs = [
    "managed-check-inputs.json",
    "check-inputs.nix",
    "check-inputs.scm",
    "managed-registry.json.br",
  ];

  // These locks can change before a Workbench shell can bootstrap the new package manager.
  const npmLock = (directory: string, regenerate: boolean): MaintenanceCommand => {
    const { command, prefix } = npmCommand({ sdkOnly: true });
    return {
      command,
      arguments: [
        ...prefix,
        regenerate ? "install" : "ci",
        "--prefix",
        join(root, directory),
        ...(regenerate ? ["--package-lock-only"] : []),
        "--ignore-scripts",
      ],
      cwd: root,
    };
  };
  const manager = entries.find((entry) => entry.path === "package.json" && entry.name === "packageManager");
  const bootstrapLock = join(root, "scripts/package-manager/package-lock.json");
  const managedRoots = new Set(managedInputRoots(root));
  const bootstrapPackageLock =
    manager && existsSync(bootstrapLock)
      ? record(JSON.parse(readFileSync(bootstrapLock, "utf8")), "Invalid bootstrap lock")
      : undefined;
  let updateBootstrapLock = manager?.state === MaintenanceState.Available;
  if (manager && bootstrapPackageLock) {
    const packages = record(bootstrapPackageLock.packages, "Missing bootstrap packages");
    const name = manager.current.split("@")[0] ?? "";
    const version = record(packages[`node_modules/${name}`], "Missing locked package manager").version;
    updateBootstrapLock ||= version !== (manager.selected?.version ?? requestedVersion(manager.current));
  }
  if (updateBootstrapLock)
    add("npm-lock", "scripts/package-manager", npmLock("scripts/package-manager", true), ["package-lock.json"]);
  // The npm lock can already have been checkpointed while its managed proofs are still stale.
  const refreshBootstrap =
    updateBootstrapLock ||
    (bootstrapPackageLock &&
      [...managedRoots].some((path) => {
        if (!existsSync(join(root, path, "pnpm-lock.yaml"))) return false;
        const evidence = join(root, path, "managed-bootstrap.json");
        return (
          !existsSync(evidence) ||
          !isDeepStrictEqual(
            record(JSON.parse(readFileSync(evidence, "utf8")), "Invalid managed bootstrap").package_lock,
            bootstrapPackageLock,
          )
        );
      }));
  const containerManifest = "scripts/container-tools/package.json";
  const containerTools = entries.filter(
    (entry) => entry.path === containerManifest && entry.provider === MaintenanceProvider.Npm,
  );
  if (containerTools.length) {
    const lockPath = join(root, "scripts/container-tools/package-lock.json");
    const declarations = record(
      JSON.parse(readFileSync(join(root, containerManifest), "utf8")),
      "Invalid container tools",
    );
    const lock = existsSync(lockPath)
      ? record(JSON.parse(readFileSync(lockPath, "utf8")), "Invalid container tools lock")
      : undefined;
    const packages = record(lock?.packages ?? {}, "Invalid container tools lock packages");
    const locked = record(packages[""] ?? {}, "Invalid container tools lock root");
    const upgrade =
      upgradePaths.includes(containerManifest) ||
      containerTools.some((entry) => entry.state === MaintenanceState.Available) ||
      !isDeepStrictEqual(declarations.dependencies, locked.dependencies);
    add(upgrade ? "npm-lock" : "npm-verify", "scripts/container-tools", npmLock("scripts/container-tools", upgrade), [
      "package-lock.json",
    ]);
  }
  const configuration = parseToml(readFileSync(join(root, "workbench/config.toml"), "utf8"));
  const profiles = records(
    record(configuration.toolchains ?? {}, "Invalid toolchain configuration").profiles ?? [],
    "Invalid toolchain profiles",
  );
  const prepareProfiles = new Set<string>();
  const host = `${process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform}-${process.arch}`;
  const supported = (profile: Record<string, unknown>) =>
    profile.platforms === undefined || strings(profile.platforms, "Invalid profile platforms").includes(host);
  for (const entry of entries) {
    const index =
      entry.path === "workbench/config.toml"
        ? entry.locator?.kind === "field" &&
          entry.locator.path[0] === "toolchains" &&
          entry.locator.path[1] === "profiles"
          ? entry.locator.path[2]
          : undefined
        : undefined;
    const profile = index ? profiles[Number(index)] : undefined;
    if (profile && supported(profile)) prepareProfiles.add(string(profile.name, "Missing toolchain profile name"));
    if (entry.path === "workbench/projects.toml")
      for (const profile of profiles)
        if (profile.compiler === entry.name && supported(profile))
          prepareProfiles.add(string(profile.name, "Missing compiler profile name"));
  }
  for (const profile of prepareProfiles)
    add("toolchain", profile, node([cli, "tools", "install", "--toolchain", profile, "--exclude-tool", "miri"]));
  const roots = [...new Set([".", ...managedRoots])].sort((a, b) => b.length - a.length);
  const supplemental = new Set<string>();
  const derived = new Set<string>();
  for (const path of roots) {
    const directory = path === "." ? root : join(root, path);
    const changes = entries.filter(
      (entry) =>
        entry.path !== containerManifest &&
        roots.find((candidate) => candidate === "." || entry.path.startsWith(`${candidate}/`)) === path,
    );
    if (!changes.length) {
      if (managedRoots.has(path) && refreshBootstrap && existsSync(join(directory, "pnpm-lock.yaml"))) {
        supplemental.add(path);
        derived.add(path);
      }
      continue;
    }
    const providers = new Set(changes.map((entry) => entry.provider));
    const shell = (command: string[]) =>
      node([cli, "shell", "--path", path, "--environment", "native", "--", ...command], root);
    const step: LockContext["step"] = (operation, command, outputs) => {
      add(operation, path, command, outputs);
    };
    step("tools", node([cli, "tools", "install", "--path", path, "--exclude-tool", "miri"]));
    const upgrade = changes.some((entry) => upgradePaths.includes(entry.path));
    if (upgrade && providers.has(MaintenanceProvider.Npm))
      step("pnpm-lock", pnpmLockCommand(root, path), ["pnpm-lock.yaml"]);
    if (managedRoots.has(path)) {
      derived.add(path);
      if (
        refreshBootstrap ||
        ["uv.lock", "go.sum", ".composer-version"].some((file) => existsSync(join(directory, file)))
      )
        supplemental.add(path);
    }
    for (const provider of providers) {
      const adapter = packageLockAdapters[provider];
      if (upgrade && adapter) adapter({ changes, root, shell, step });
    }
    if (!upgrade) {
      if (
        [
          MaintenanceProvider.Npm,
          MaintenanceProvider.Python,
          MaintenanceProvider.Ruby,
          MaintenanceProvider.Composer,
          MaintenanceProvider.Maven,
        ].some((provider) => providers.has(provider))
      )
        step("setup", node([cli, "check", "--path", path, "--environment", "native", "--role", "setup", "--plain"]));
      if (providers.has(MaintenanceProvider.Cargo))
        step("cargo-fetch", shell(["cargo", "fetch", "--locked"]), ["Cargo.lock"]);
      if (providers.has(MaintenanceProvider.Go)) {
        step("go-list", shell(["go", "list", "-mod=readonly", "-m", "all"]));
        step("go-verify", shell(["go", "mod", "verify"]), ["go.mod", "go.sum"]);
      }
    }
    if (upgrade && providers.has(MaintenanceProvider.Composer))
      step(
        "composer-lock",
        node([cli, "check", "--path", path, "--environment", "native", "--role", "dependency-lock", "--plain"]),
        ["composer.lock", "tools/composer.lock", "tools/compat/composer.lock"],
      );
    if (upgrade && providers.has(MaintenanceProvider.Maven)) {
      const proposal = join(
        root,
        "build/maintenance",
        "maven-" +
          createHash("sha256")
            .update(directory)
            .update(readFileSync(join(directory, "pom.xml")))
            .digest("hex")
            .slice(0, 24),
      );
      step("maven-lock", node([join(root, "scripts/maintenance/main.mjs"), "maven-lock", directory, proposal]), [
        ".mvn/checksums/checksums.sha256",
        ".mvn/checksums/authentication.json",
      ]);
      const project = records(
        parseToml(readFileSync(join(root, "workbench/projects.toml"), "utf8")).language_root,
        "Missing roots",
      ).find((entry) => entry.path === path);
      const environments = strings(
        project?.ci_environments ?? [
          "native",
          ...strings(
            record(configuration.ci ?? {}, "Invalid CI settings").environments ?? [],
            "Invalid managed environments",
          ),
        ],
        "Invalid Maven environments",
      );
      if (environments.some((environment) => environment !== "native"))
        step("maven-managed-inputs", node([join(root, "scripts/managed-inputs.mjs"), "--path", path]), inputOutputs);
      for (const environment of environments) {
        if (!["native", "nix", "guix"].includes(environment))
          throw new Error(`Unsupported Maven environment: ${environment}`);
        const command =
          environment === "nix" && options.nixDocker
            ? [cli, "check", "--path", path, "--environment", "nix-docker", "--role", "dependency-verify", "--plain"]
            : [
                cli,
                "shell",
                "--path",
                path,
                "--environment",
                environment,
                "--",
                "node",
                "scripts/check.mjs",
                "dependency-verify",
                root,
              ];
        step(`maven-verify-${environment}`, {
          ...node(command),
          checksums: { project: directory, path: join(directory, ".mvn/checksums/checksums.sha256"), environment },
        });
      }
    }
    // An update must not silently move the application's Go support boundary.
    if (providers.has(MaintenanceProvider.Go)) {
      const minimum = /^go (\S+)$/m.exec(readFileSync(join(directory, "go.mod"), "utf8"))?.[1];
      if (!minimum) throw new Error(`Missing Go support boundary: ${path}`);
      step(
        "go-support-boundary",
        node(
          [
            "-e",
            "const f=require('node:fs'); const s=f.readFileSync('go.mod','utf8'); if (/^go (\\S+)$/m.exec(s)?.[1] !== process.argv[1]) throw Error('The module update changed the declared Go minimum; review before retaining it');",
            minimum,
          ],
          directory,
        ),
      );
    }
  }
  if (supplemental.size)
    add(
      "supplemental-inputs",
      ".",
      node([
        join(root, "scripts/refresh-managed-inputs.mjs"),
        ...[...supplemental].flatMap((path) => ["--supplemental", path]),
      ]),
      [...supplemental].flatMap((path) => [
        posix.join(path, "managed-bootstrap.json"),
        posix.join(path, "managed-extra-inputs.json"),
      ]),
    );
  for (const path of derived)
    add(
      "managed-inputs",
      path,
      existsSync(join(root, path, "pnpm-lock.yaml"))
        ? node([join(root, "scripts/refresh-managed-inputs.mjs"), "--pnpm-lock", path])
        : node([join(root, "scripts/managed-inputs.mjs"), "--path", path]),
      inputOutputs,
    );
  add("prune-catalog", ".", node([cli, "native-assets-prune"]), ["scripts/native-assets.json"]);
  return result;
}

export function maintenanceLockCommands(
  root: string,
  entries: MaintenanceEntry[],
  upgradePaths?: string[],
  options?: { nixDocker?: boolean },
): MaintenanceCommand[] {
  return maintenanceLockSteps(root, entries, upgradePaths, options).map(({ command }) => command);
}
