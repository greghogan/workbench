import { compilerCatalog, isCompilerFamily } from "../../toolchains/compiler-catalog.mjs";
import { join, relative } from "node:path";
import { existsSync } from "node:fs";
import { readToml } from "../../runtime/files.js";
import { readConfig, readLanguageRoots } from "../../projects/project-configuration.js";
import { projectPaths } from "../../projects/project-paths.js";
import { record, strings } from "../../runtime/values.mjs";
import { plannedCIJobs } from "./support/ci-operations.mjs";
import { toolProfiles } from "../../toolchains/tool-profiles.js";
import { ciToolProfileApplies } from "./support/ci-platforms.mjs";
import { ciMatrix } from "./ci.js";
import { targetPhases, type TargetSelection, type CIPhase } from "./support/ci-contract.mjs";
import { readChecks } from "../checks/check-configuration.js";
import { planChecks } from "../checks/check-plan.js";
import { terminalTable } from "../../diagnostics/terminal-table.js";
import { compatibilityArguments, compatibilityChecks } from "../checks/compatibility-checks.js";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";

export type CITarget = TargetSelection & {
  id: string;
  path: string;
  os: string;
  architecture: string;
  environment: string;
  phases: CIPhase[];
  checks: {
    name: string;
    role: string;
    command: string[];
    source: string | undefined;
    ciNetwork?: "offline" | "online";
  }[];
};

export function preparedTargetInputs(target: CITarget): { path: string; toolchain?: string } {
  return {
    path: target.path,
    ...(target.kind === "native" && target.toolchain ? { toolchain: target.toolchain } : {}),
  };
}

export function ciOperationJobs(root: string, selected: CITarget[]) {
  return ciOperationPlan(root, selected).jobs;
}
export function ciOperationPlan(root: string, selected: CITarget[]) {
  const scopes = new Map<string, Set<string>>();
  if (existsSync(join(root, projectPaths.projects)))
    for (const { path, language } of readLanguageRoots(root)) {
      const names = scopes.get(path) ?? new Set<string>();
      names.add(language);
      scopes.set(path, names);
    }
  // One check job owns a shared root. The shared consumer operation keeps
  // the remaining standalone journeys, regardless of registration order.
  const languages = new Map([...scopes].map(([path, names]) => [path, [...names].sort().join("+")]));
  const index = join(root, "languages/index.toml");
  const starters =
    selected.some((target) => target.kind === "native" && target.path === "." && target.integration) &&
    existsSync(join(root, "scripts/check-consumers.mts")) &&
    existsSync(index)
      ? strings(record(readToml(index), "Invalid starter registry").languages, "Invalid starter languages")
      : [];
  return { targets: selected, starters, jobs: plannedCIJobs(selected, languages, starters) };
}

/** One configured target catalog serves hosted matrices and local selection. */
export function ciTargets(root: string, includeWorkers = false): CITarget[] {
  return withConfigurationSnapshot(() => configuredTargets(root, includeWorkers));
}

function configuredTargets(root: string, includeWorkers: boolean): CITarget[] {
  const matrix = ciMatrix(root);
  const configured = readChecks(root);
  const targets: (TargetSelection & { path: string; os: string; architecture: string; environment: string })[] = [
    ...matrix.native.include.map((entry) => ({
      kind: "native" as const,
      path: entry.path,
      ...(entry.toolchain ? { toolchain: entry.toolchain } : {}),
      os: entry.os,
      architecture: entry.architecture,
      environment: "native",
      ...(!entry.toolchain &&
      configured.some(
        (check) =>
          (relative(root, check.directory).replaceAll("\\", "/") || ".") === entry.path &&
          check.role === "integration" &&
          check.stages.length === 0,
      )
        ? { integration: true }
        : {}),
      release:
        !entry.toolchain &&
        configured.some(
          (check) =>
            (relative(root, check.directory).replaceAll("\\", "/") || ".") === entry.path && check.role === "release",
        ),
    })),
    ...matrix.compatibility.include.map((entry) => ({
      kind: "compatibility" as const,
      path: entry.path,
      os: isCompilerFamily(entry.runtime) ? compilerCatalog[entry.runtime].compatibilityOS : "linux",
      architecture: entry.architecture ?? "x64",
      environment: "native",
      runtime: entry.runtime,
      version: entry.version,
      roles: entry.roles ?? ["test"],
      release: false as const,
    })),
    ...[
      ...matrix.environments.include,
      ...matrix.devcontainer.paths.map((path) => ({ path, environment: "devcontainer", architecture: "x64" })),
    ].map((entry) => ({
      kind: "environment" as const,
      path: entry.path,
      os: "linux",
      architecture: entry.architecture,
      environment: entry.environment,
      release: false as const,
    })),
  ];
  // Worker-only platforms have no hosted runner. Construct them before selecting
  // applicable checks, so a root never inherits another platform's commands.
  if (includeWorkers) {
    const names = new Set(targets.map((t) => JSON.stringify([t.path, t.os, t.architecture])));
    const profiles = readConfig(root).ci?.toolchains ?? [];
    for (const entry of readLanguageRoots(root))
      for (const platform of entry.worker_platforms ?? []) {
        const [os, architecture] = platform.split("-");
        if (!os || !architecture || names.has(JSON.stringify([entry.path, os, architecture]))) continue;
        names.add(JSON.stringify([entry.path, os, architecture]));
        const template = targets.find((t) => t.kind === "native" && !t.toolchain && t.path === entry.path);
        if (template?.kind !== "native") throw new Error("Missing native check definition for " + entry.path);
        const native = { ...template, os, architecture, release: false as const, integration: false };
        targets.push(native);
        for (const profile of toolProfiles(root))
          if (profiles.includes(profile.name) && ciToolProfileApplies(profile, entry.path, platform))
            targets.push({ ...native, toolchain: profile.name });
      }
  }
  return targets.map((target) => {
    const compiler = target.kind === "compatibility" && isCompilerFamily(target.runtime);
    const phases = targetPhases(target);
    const selections = compiler
      ? target.roles.map((role) => ({ role: [role] }))
      : [
          { stage: "ci" },
          ...(target.kind === "native" && target.integration ? [{ role: ["integration"] }] : []),
          ...(target.release ? [{ role: ["release"] }, { role: ["release-verify"] }] : []),
        ];
    const checks =
      target.kind === "compatibility" && !compiler
        ? compatibilityChecks(root, target.path, configured).map(({ name, role, command, source }) => ({
            name,
            role,
            command: compatibilityArguments(command, target.runtime, target.version),
            source,
          }))
        : selections.flatMap((selection) =>
            planChecks(root, configured, {
              ...selection,
              toolchain: false,
              ...(target.kind === "native" && target.toolchain ? { toolchain: target.toolchain } : {}),
              path: target.path,
              environment: target.environment,
              operatingSystem: target.os,
              architecture: target.architecture,
            }).sessions.flatMap((session) =>
              session.checks.map(({ name, role, command, source, online }) => ({
                name,
                role,
                command,
                source,
                ...("stage" in selection ? { ciNetwork: online ? ("online" as const) : ("offline" as const) } : {}),
              })),
            ),
          );
    return {
      ...target,
      id: [
        target.kind,
        target.os,
        target.architecture,
        target.environment,
        target.kind === "native" ? target.toolchain : undefined,
        target.runtime,
        target.version,
        target.path,
      ]
        .filter((part) => part !== undefined)
        .map(encodeURIComponent)
        .join(":"),
      checks,
      phases,
    };
  });
}

export function printCITargets(targets: CITarget[]): void {
  console.log(
    terminalTable(
      ["TARGET", "ROOT", "PLATFORM", "ENVIRONMENT", "VERSION"],
      targets.map((target) => [
        target.id,
        target.path,
        `${target.os}/${target.architecture}`,
        target.environment,
        target.runtime
          ? `${target.runtime} ${target.version}`
          : ((target.kind === "native" ? target.toolchain : undefined) ?? "development pins"),
      ]),
    ),
  );
}

/** Group setup work while retaining every configured root and exact target. */
export function groupedCIMatrix(matrix: ReturnType<typeof ciMatrix>) {
  function group<T extends { path: string }>(entries: T[], fields: string[]) {
    const groups = new Map<string, T & { paths: string[]; selections: T[]; msvc: boolean }>();
    for (const entry of entries) {
      const values = entry as Record<string, unknown>;
      const key = JSON.stringify(fields.map((field) => values[field] ?? ""));
      let target = groups.get(key);
      if (!target) {
        target = { ...entry, paths: [], selections: [], msvc: false };
        groups.set(key, target);
      }
      if (!target.paths.includes(entry.path)) target.paths.push(entry.path);
      target.selections.push(entry);
      target.msvc ||= [values.llvm, values.rust].some(Boolean);
    }
    return [...groups.values()];
  }
  return {
    ...matrix,
    native: { include: group(matrix.native.include, ["os", "architecture", "runner"]) },
    compatibility: {
      include: group(matrix.compatibility.include, ["runtime", "version", "architecture", "runner", "node", "roles"]),
    },
    environments: { include: group(matrix.environments.include, ["environment", "architecture", "runner", "node"]) },
  };
}
