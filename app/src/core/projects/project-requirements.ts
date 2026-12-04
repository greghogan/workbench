import { projectPaths } from "./project-paths.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { declaredToolPin } from "../distribution/launcher-identity.js";
import { workbenchInstallation } from "../distribution/managed-workbench.js";
import { withConfigurationSnapshot } from "../configuration/configuration-snapshot.js";
import { nativePinDeclarations } from "../toolchains/native/native-tools.js";
import { matchesToolRequirement, toolRequirement } from "../toolchains/tool-requirements.js";
import { readConfig, readLanguageRoots } from "./project-configuration.js";
import {
  registeredProjects,
  updateProjectRequirements,
  type ProjectRequirement,
  type RegisteredProject,
} from "./project-registry.js";

export interface SuccessfulGateEvidence {
  paths?: string[];
  profile?: string;
  browser?: boolean;
  refreshArtifacts?: boolean;
}

export function projectRequirements(root: string): ProjectRequirement[] {
  const requirements = declaredNativePins(root).map(({ root, profile, tool, version, directory }) => ({
    ...toolRequirement({ name: tool, version }, directory),
    root,
    profile,
  }));
  const pin = declaredToolPin(root);
  if (pin)
    requirements.push({
      ...toolRequirement({ name: "workbench", version: pin.revision }, workbenchInstallation(pin).directory),
      root: ".",
      profile: "",
    });
  return requirements;
}

type ProjectPin = ProjectRequirement & { source: string; languages: string[] };

export function declaredNativePins(root: string): ProjectPin[] {
  return withConfigurationSnapshot(() => configuredPins(root));
}

function configuredPins(root: string): ProjectPin[] {
  if (!existsSync(join(root, projectPaths.projects))) throw new Error(`Registered project is unavailable: ${root}`);
  const languages = new Map<string, string[]>();
  for (const { path, language } of readLanguageRoots(root)) {
    const entries = languages.get(path) ?? [];
    entries.push(language);
    languages.set(path, entries);
  }
  if (!languages.size) return [];
  const platform = `${process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform}-${process.arch}`;
  const profiles = (readConfig(root).toolchains?.profiles ?? []).filter(
    (profile) => !profile.platforms || profile.platforms.includes(platform),
  );
  return [
    ...nativePinDeclarations(root, undefined, { toolchain: false }).map((entry) => ({ ...entry, profile: "" })),
    ...profiles.flatMap((profile) =>
      profile.paths.flatMap((path) =>
        nativePinDeclarations(root, path, { toolchain: profile.name }).map((entry) => ({
          ...entry,
          profile: profile.name,
        })),
      ),
    ),
  ].map((entry) => ({
    ...toolRequirement(
      { name: entry.tool, version: entry.version },
      "directory" in entry ? entry.directory : undefined,
    ),
    root: entry.root,
    profile: entry.profile,
    source: entry.source,
    languages: languages.get(entry.root) ?? [],
  }));
}
export function refreshProjectRequirements(
  root: string,
  successful?: SuccessfulGateEvidence,
  checkedRoot = root,
): void {
  try {
    const requirements = projectRequirements(root);
    const working = successful
      ? (checkedRoot === root ? requirements : projectRequirements(checkedRoot)).filter(
          (entry) =>
            entry.profile === (successful.profile ?? "") &&
            (entry.tool !== "chromium-headless-shell" || successful.browser === true) &&
            (!successful.paths || successful.paths.includes(entry.root)),
        )
      : undefined;
    updateProjectRequirements(root, requirements, "", working);
  } catch (error) {
    updateProjectRequirements(root, [], error instanceof Error ? error.message : String(error));
  }
}
/** Declared pins and last working selections protect replacements until their checks succeed. */
export function projectRequirementSnapshot(projects: RegisteredProject[] = registeredProjects()) {
  return projects.map((project) => {
    try {
      return {
        project,
        requirements: [...projectRequirements(project.path), ...(project.working ?? [])],
        unavailable: false,
      };
    } catch (error) {
      return {
        project,
        requirements: [],
        unavailable: true,
        problem: error instanceof Error ? error.message : String(error),
      };
    }
  });
}
export function projectToolProtection(
  installation: {
    provider: string;
    directory: string;
    tool: string;
    version: string;
  },
  snapshot = projectRequirementSnapshot(),
): string[] {
  return projectToolRelations(installation, snapshot).map((relation) => relation.reason);
}
export function projectToolRelations(
  installation: { provider: string; directory: string; tool: string; version: string },
  snapshot = projectRequirementSnapshot(),
): { kind: "project" | "unavailable-project"; project: string; reason: string }[] {
  const reasons: { kind: "project" | "unavailable-project"; project: string; reason: string }[] = [];
  for (const { project, requirements, unavailable } of snapshot) {
    if (unavailable) {
      reasons.push({
        kind: "unavailable-project",
        project: project.path,
        reason: `requirements unavailable: ${project.path}`,
      });
      continue;
    }
    if (
      requirements.some(
        (requirement) =>
          matchesToolRequirement(requirement, installation) ||
          (!requirement.directory &&
            requirement.tool === installation.tool &&
            requirement.version === installation.version),
      )
    )
      reasons.push({ kind: "project", project: project.path, reason: `registered project: ${project.path}` });
  }
  return reasons;
}
