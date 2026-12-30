import { projectOptionDefaults } from "../../configuration/config-schema.js";
import { readConfig, readLanguageRoots } from "../../projects/project-configuration.js";
import type { Config } from "../../projects/project-model.js";
import { toolProfiles } from "../../toolchains/tool-profiles.js";
import { selectedValues as selection } from "../checks/check-targets.js";
import { ciPlatforms } from "./ci-hosting.js";
import { ciToolProfileApplies } from "./support/ci-platforms.mjs";

const environments = ["guix", "nix", "nix-docker", "devcontainer"];

export function ciArchitectures(config: Pick<Config, "ci">, os: "linux" | "macos" | "windows"): string[] {
  const supported = Object.values(ciPlatforms)
    .filter((platform) => platform.os === os)
    .map((platform) => platform.architecture);
  const selected = selection(
    config.ci?.architectures?.[os] ?? projectOptionDefaults["ci.architectures"].value[os],
    supported,
    `ci.architectures.${os}`,
  );
  if (!selected.length) throw new Error(`ci.architectures.${os} must select at least one architecture`);
  return selected;
}

/** CI coverage is independent of the local check default. Roots may narrow the selected environments. */
export function ciCoverage(root: string, config: Pick<Config, "ci"> = readConfig(root)) {
  const roots = readLanguageRoots(root);
  if (config.ci === undefined) {
    if (
      roots.some(
        (entry) =>
          entry.ci_environments !== undefined ||
          entry.ci_managed_architectures !== undefined ||
          entry.ci_versions !== undefined ||
          entry.ci_platforms !== undefined ||
          entry.worker_platforms !== undefined ||
          entry.ci_compatibility !== undefined,
      )
    )
      throw new Error("language_root CI selections require [ci] configuration");
    return undefined;
  }
  const operatingSystems = selection(
    config.ci.operating_systems,
    [...new Set(Object.values(ciPlatforms).map((platform) => platform.os))],
    "ci.operating_systems",
  );
  if (!operatingSystems.length) throw new Error("ci.operating_systems must select at least one operating system");
  const selected = selection(config.ci.environments ?? [], environments, "ci.environments");
  const platforms = operatingSystems.flatMap((os) =>
    ciArchitectures(config, os as "linux" | "macos" | "windows").map((architecture) => ({ os, architecture })),
  );
  const paths = new Map<
    string,
    {
      path: string;
      languages: string[];
      environments: string[];
      managedArchitectures: Record<string, string[]>;
      platforms: typeof platforms;
      compatibility: boolean;
    }
  >();
  for (const entry of roots) {
    if (entry.ci_compatibility === false && entry.ci_versions !== undefined)
      throw new Error(`${entry.path}: ci_versions conflicts with ci_compatibility = false`);
    const enabled = [
      ...selection(entry.ci_environments ?? selected, selected, `${entry.path}: ci_environments`),
    ].sort();
    const restrictions = entry.ci_managed_architectures ?? {};
    if (Object.keys(restrictions).some((environment) => !enabled.includes(environment)))
      throw new Error(`${entry.path}: ci_managed_architectures names a disabled environment`);
    const managedArchitectures = Object.fromEntries(
      enabled.map((environment) => {
        const available = environment === "devcontainer" ? ["x64"] : ciArchitectures(config, "linux");
        const chosen = selection(
          restrictions[environment] ?? available,
          available,
          `${entry.path}: ci_managed_architectures.${environment}`,
        );
        if (!chosen.length) throw new Error(`${entry.path}: use ci_environments to disable an environment`);
        return [environment, available.filter((architecture) => chosen.includes(architecture))];
      }),
    );
    const allowed = platforms.map((platform) => `${platform.os}-${platform.architecture}`);
    const selectedPlatforms = selection(entry.ci_platforms ?? allowed, allowed, `${entry.path}: ci_platforms`);
    if (!selectedPlatforms.length) throw new Error(`${entry.path}: ci_platforms must select at least one platform`);
    const rootPlatforms = platforms.filter((platform) =>
      selectedPlatforms.includes(`${platform.os}-${platform.architecture}`),
    );
    const compatibility = entry.ci_compatibility ?? true;
    const existing = paths.get(entry.path);
    if (existing) {
      if (
        JSON.stringify(existing.managedArchitectures) !== JSON.stringify(managedArchitectures) ||
        JSON.stringify(existing.platforms) !== JSON.stringify(rootPlatforms) ||
        existing.compatibility !== compatibility
      )
        throw new Error(
          `${entry.path}: languages sharing a check root must select the same CI environments, platforms, and compatibility policy`,
        );
      existing.languages.push(entry.language);
    } else
      paths.set(entry.path, {
        path: entry.path,
        languages: [entry.language],
        environments: enabled,
        managedArchitectures,
        platforms: rootPlatforms,
        compatibility,
      });
  }
  const profiles = toolProfiles(root);
  const selectedProfiles = config.ci.toolchains ?? [];
  if (
    new Set(selectedProfiles).size !== selectedProfiles.length ||
    selectedProfiles.some((name) => !profiles.some((p) => p.name === name))
  )
    throw new Error("ci.toolchains must select distinct configured tool profiles");
  if (!paths.size) throw new Error("[ci] requires at least one registered language root");
  const enabledProfiles = profiles.filter((profile) => selectedProfiles.includes(profile.name));
  return {
    operatingSystems,
    platforms,
    roots: [...paths.values()].map((entry) => ({
      ...entry,
      platforms: entry.platforms.map((platform) => ({
        ...platform,
        toolchains: enabledProfiles.filter((profile) =>
          ciToolProfileApplies(profile, entry.path, `${platform.os}-${platform.architecture}`),
        ),
      })),
    })),
  };
}
