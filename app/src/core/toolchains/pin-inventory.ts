import { resolve } from "node:path";
import { describeError } from "../diagnostics/diagnostic-errors.mjs";
import { checkoutWorkbenchPin, workbenchPinMetadata } from "../distribution/workbench-pin-metadata.js";
import { registeredProjectName } from "../projects/project-registration.js";
import { projectPathComparison, projectRegistrySnapshot } from "../projects/project-registry.js";
import { projectPaths } from "../projects/project-paths.js";
import { declaredNativePins } from "../projects/project-requirements.js";
import { discoverCacheSizes, discoverCacheSizesAsync } from "../storage/cache-size.js";
import { formatBytes } from "../runtime/byte-size.js";
import { compareVersions, stableVersion } from "./release-versions.mts";
import { inspectToolCache } from "./tool-cache.js";
import { matchesToolRequirement } from "./tool-requirements.js";
import { toolPinIdentity, type ToolPin } from "./tool-pin.js";

export interface PinConsumer {
  project: string;
  path: string;
  id?: string | undefined;
  root: string;
  profile: string;
  source: string;
}

interface PinInstallation {
  path: string;
  bytes: number | undefined;
}

export interface ToolPinVersion {
  pin: string;
  repository?: string | undefined;
  packageVersion?: string | undefined;
  committedAt?: string | undefined;
  consumers: PinConsumer[];
  installations: number;
  installedBytes: number;
  sizeComplete: boolean;
}

export interface ToolPins {
  tool: string;
  languages: string[];
  projects: number;
  installedBytes: number;
  sizeComplete: boolean;
  versions: ToolPinVersion[];
}

export interface PinInventory {
  tools: ToolPins[];
  issues: string[];
}

export interface PinOverview {
  tools: (Omit<ToolPins, "versions"> & { count: number; repositories?: string[]; versions?: ToolPinVersion[] })[];
  issues: string[];
}

interface PinOptions {
  checkout?: string;
  tool?: string;
  signal?: AbortSignal;
}

type Pin = Omit<ToolPinVersion, "installations" | "installedBytes" | "sizeComplete"> & {
  installations: Map<string, PinInstallation>;
};

function addInstallation(pin: Pin, installation: PinInstallation) {
  pin.installations.set(projectPathComparison(installation.path), installation);
}

function size(installations: Map<string, PinInstallation>) {
  const bytes = [...installations.values()].map((entry) => entry.bytes);
  return {
    installedBytes: bytes.reduce<number>((sum, value) => sum + (value ?? 0), 0),
    sizeComplete: bytes.every((value) => value !== undefined),
  };
}

const compare = (left: string, right: string) =>
  left.localeCompare(right, "en", { numeric: true, sensitivity: "base" }) || left.localeCompare(right, "en");

function pinOrder(left: Pin, right: Pin) {
  if (left.repository && right.repository)
    return (
      compare(left.repository, right.repository) ||
      compare(right.committedAt ?? "", left.committedAt ?? "") ||
      compare(left.pin, right.pin)
    );
  const a = stableVersion(left.pin),
    b = stableVersion(right.pin);
  return (a && b ? compareVersions(b, a) : 0) || compare(right.pin, left.pin);
}

/** Compare current declarations using read-only local installation evidence. */
export function pinInventory(
  distribution: string,
  options: PinOptions & { summary: true; expand?: string },
): Promise<PinOverview>;
export function pinInventory(distribution: string, options?: PinOptions): Promise<PinInventory>;
export async function pinInventory(
  distribution: string,
  options: PinOptions & { summary?: true; expand?: string } = {},
): Promise<{ tools: (ToolPins | PinOverview["tools"][number])[]; issues: string[] }> {
  const registry = projectRegistrySnapshot();
  const projects = options.checkout
    ? [registry.atPath(options.checkout) ?? { path: resolve(options.checkout), name: options.checkout }]
    : registry.projects;
  const reports = new Map<string, Map<string, Pin>>();
  const issues: string[] = [];
  const projectsByTool = new Map<string, Set<string>>();
  const expanded = options.expand?.trim().toLowerCase();
  const includeConsumers = (tool: string) => !options.summary || tool === expanded;
  const languagesByTool = new Map<string, Set<string>>();
  const workbench = new Map<string, { source: ToolPin; pin: Pin }>();
  const native = new Map<string, { pin: Pin; requirement: ReturnType<typeof declaredNativePins>[number] }[]>();
  const selected = options.tool?.trim().toLowerCase();
  const insert = (tool: string, key: string, version: string, use: PinConsumer, repository?: string) => {
    const versions = reports.get(tool) ?? new Map<string, Pin>();
    reports.set(tool, versions);
    const pin: Pin = versions.get(key) ?? {
      pin: version,
      ...(repository ? { repository } : {}),
      consumers: [],
      installations: new Map(),
    };
    versions.set(key, pin);
    const consumers = projectsByTool.get(tool) ?? new Set<string>();
    consumers.add(use.path);
    projectsByTool.set(tool, consumers);
    if (includeConsumers(tool)) pin.consumers.push(use);
    return pin;
  };
  for (const project of projects) {
    options.signal?.throwIfAborted();
    const checkout = {
      path: project.path,
      project: registeredProjectName(project),
      ...("id" in project ? { id: project.id } : {}),
    };
    if (selected !== "workbench") {
      try {
        for (const requirement of declaredNativePins(project.path)) {
          if (selected && requirement.tool !== selected) continue;
          const { tool, version, root, profile, source, languages } = requirement;
          const usedBy = languagesByTool.get(tool) ?? new Set<string>();
          for (const language of languages) usedBy.add(language);
          languagesByTool.set(tool, usedBy);
          const pin = insert(tool, version, version, { ...checkout, root, profile, source });
          const key = JSON.stringify([tool, version]);
          const entries = native.get(key) ?? [];
          entries.push({ pin, requirement });
          native.set(key, entries);
        }
      } catch (error) {
        issues.push(`${project.path}: ${describeError(error)}`);
      }
    }
    if (!selected || selected === "workbench") {
      try {
        const source = checkoutWorkbenchPin(project.path, distribution);
        if (source) {
          const key = toolPinIdentity(source);
          const pin = insert(
            "workbench",
            key,
            source.revision,
            {
              ...checkout,
              root: ".",
              profile: "",
              source:
                projectPathComparison(project.path) === projectPathComparison(distribution)
                  ? "Git checkout"
                  : projectPaths.config,
            },
            key.slice(0, key.lastIndexOf("#")),
          );
          workbench.set(key, { source, pin });
        }
      } catch (error) {
        const details = `${project.path}: ${describeError(error)}`;
        if (!issues.includes(details)) issues.push(details);
      }
    }
  }

  if (native.size) {
    const { value: installed } = discoverCacheSizes(() =>
      inspectToolCache(undefined, [], {
        registry,
        requirements: [],
        references: { results: [], issues: [] },
        overview: true,
        tools: new Set(reports.keys()),
      }),
    );
    for (const entry of installed.entries)
      for (const { pin, requirement } of native.get(JSON.stringify([entry.tool, entry.version])) ?? [])
        if (matchesToolRequirement(requirement, entry))
          addInstallation(pin, { path: entry.directory, bytes: entry.bytes });
    issues.push(...installed.issues);
  }

  const timeout = AbortSignal.timeout(4_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  await discoverCacheSizesAsync(async () => {
    const pins = [...workbench.values()].map(({ source }) => source);
    for (const [key, metadata] of await workbenchPinMetadata(distribution, pins, signal)) {
      options.signal?.throwIfAborted();
      const pin = workbench.get(key)?.pin;
      if (!pin) continue;
      pin.packageVersion = metadata.packageVersion;
      pin.committedAt = metadata.committedAt;
      if (metadata.installation) addInstallation(pin, metadata.installation);
    }
  });
  options.signal?.throwIfAborted();
  return {
    tools: [...reports]
      .sort(([left], [right]) => compare(left, right))
      .map(([tool, versions]) => {
        const installations = new Map<string, PinInstallation>();
        for (const pin of versions.values())
          for (const [key, installation] of pin.installations) installations.set(key, installation);
        const details = () =>
          [...versions.values()].sort(pinOrder).map(({ installations: local, ...pin }) => ({
            ...pin,
            consumers: pin.consumers.sort(
              (a, b) =>
                compare(a.project, b.project) ||
                compare(a.path, b.path) ||
                compare(a.root, b.root) ||
                compare(a.profile, b.profile),
            ),
            installations: local.size,
            ...size(local),
          }));
        const metadata = {
          tool,
          languages: [...(languagesByTool.get(tool) ?? [])].sort(compare),
          projects: projectsByTool.get(tool)?.size ?? 0,
          ...size(installations),
        };
        if (!options.summary) return { ...metadata, versions: details() };
        return {
          ...metadata,
          count: versions.size,
          ...(tool === "workbench"
            ? {
                repositories: [
                  ...new Set(
                    [...versions.values()].sort(pinOrder).flatMap(({ repository }) => (repository ? [repository] : [])),
                  ),
                ],
              }
            : {}),
          ...(includeConsumers(tool) ? { versions: details() } : {}),
        };
      }),
    issues: [...new Set(issues)],
  };
}

export function pinSize(bytes: number, complete: boolean): string {
  return complete ? formatBytes(bytes) : bytes ? `At least ${formatBytes(bytes)}` : "Unknown";
}
