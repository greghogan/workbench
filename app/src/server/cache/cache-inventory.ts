import { inspectBuildCacheAsync, type CacheReport } from "../../core/storage/build-cache.js";
import { describeError } from "../../core/diagnostics/diagnostic-errors.mjs";
import { inspectBuilderCache } from "../../core/storage/builder-cache.js";
import { buildStorageSettings } from "../../core/artifacts/builds.js";
import { discoverCacheSizesAsync, measureCacheSize, type CacheSize } from "../../core/storage/cache-size.js";
import { inspectPreparedImagesAsync } from "../../core/artifacts/prepared-images.js";
import { registeredProjectName } from "../../core/projects/project-registration.js";
import { projectRegistrySnapshot, type RegisteredProject } from "../../core/projects/project-registry.js";
import { projectRequirementSnapshot } from "../../core/projects/project-requirements.js";
import {
  inspectToolCache,
  prunableTools,
  type ToolCacheEntry,
  type ToolCacheReport,
  type ToolProtection,
} from "../../core/toolchains/tool-cache.js";
import { inspectToolReferencesAsync } from "../../core/toolchains/tool-references.js";
import { measureSizes } from "./cache-measurements.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { projectPaths } from "../../core/projects/project-paths.js";

export interface InventoryIssue {
  component: "registry" | "requirements" | "references" | "builds" | "tools" | "builders" | "images" | "size";
  phase: "discovery" | "measurement";
  message: string;
  path?: string;
}
export type InventoryTool = Omit<ToolCacheEntry, "protected" | "pinnedBy" | "protections"> & {
  protections: (Exclude<ToolProtection, { kind: "result" }> | { kind: "result"; reason: string })[];
};
type InventoryTools = Pick<ToolCacheReport, "issues" | "operations"> & { entries: InventoryTool[] };

export interface CacheInventory {
  pendingComponents?: InventoryIssue["component"][];
  pendingBuildkitOwners?: string[];
  inventory: Omit<CacheReport, "tools"> & { tools?: InventoryTools };
  projects: RegisteredProject[];
  prunable: string[];
  kept: string[];
  consumers: Record<string, string[]>;
  uncertainConsumers: string[];
  sizes: CacheSize[];
  issues: InventoryIssue[];
}
export type CacheProgress = { kind: "metadata"; value: CacheInventory } | { kind: "size"; size: CacheSize };

/** Show retention without transferring the detailed result references used for pruning. */
export function summarizeToolInventory(report: ToolCacheReport): InventoryTools {
  const { issues, operations } = report;
  const entries = report.entries.map(
    ({ id, provider, tool, version, platform, directory, identity, bytes, measurement, protections }) => {
      const reasons: InventoryTool["protections"] = [];
      let retainedResults = 0;
      for (const protection of protections) {
        if (protection.kind === "result") retainedResults++;
        else reasons.push(protection);
      }
      if (retainedResults)
        reasons.push({
          kind: "result",
          reason: `Retained by ${String(retainedResults)} ${retainedResults === 1 ? "result" : "results"}`,
        });
      return {
        id,
        provider,
        tool,
        version,
        platform,
        directory,
        identity,
        bytes,
        ...(measurement ? { measurement } : {}),
        protections: reasons,
      };
    },
  );
  return { entries, issues, ...(operations ? { operations } : {}) };
}

export function emptyInventory(): CacheInventory {
  return {
    inventory: { storageRoot: "", checkout: null, entries: [] },
    projects: [],
    prunable: [],
    kept: [],
    consumers: {},
    uncertainConsumers: [],
    sizes: [],
    issues: [],
  };
}
export function applyInventorySize(value: CacheInventory, size: CacheSize): CacheSize | undefined {
  let lookup = sizeIndexes.get(value);
  if (!lookup) {
    const entries = new Map<string, { bytes?: number | undefined; measurement?: CacheSize | undefined }[]>();
    for (const entry of [
      ...value.inventory.entries,
      ...(value.inventory.tools?.entries ?? []),
      ...(value.inventory.operations ?? []),
      ...(value.inventory.tools?.operations ?? []),
    ]) {
      const directory = entry.measurement?.directory ?? entry.directory;
      const group = entries.get(directory) ?? [];
      group.push(entry);
      entries.set(directory, group);
    }
    for (const entry of value.inventory.builders?.entries ?? []) {
      if (!entry.measurement) continue;
      const directory = entry.measurement.directory;
      const group = entries.get(directory) ?? [];
      group.push(entry);
      entries.set(directory, group);
    }
    lookup = { positions: new Map(value.sizes.map((entry, index) => [entry.directory, index])), entries };
    sizeIndexes.set(value, lookup);
  }
  const index = lookup.positions.get(size.directory) ?? -1;
  if (index < 0) return;
  const previous = value.sizes[index];
  const measured =
    size.bytes === undefined && previous?.bytes !== undefined
      ? { ...size, bytes: previous.bytes, ...(previous.measuredAt ? { measuredAt: previous.measuredAt } : {}) }
      : size;
  value.sizes[index] = measured;
  for (const entry of lookup.entries.get(size.directory) ?? []) {
    if (measured.bytes !== undefined) entry.bytes = measured.bytes;
    entry.measurement = measured;
  }
  return measured;
}
const sizeIndexes = new WeakMap<
  CacheInventory,
  {
    positions: Map<string, number>;
    entries: Map<string, { bytes?: number | undefined; measurement?: CacheSize | undefined }[]>;
  }
>();
/** Component discovery publishes useful partial results before any recursive size calculation. */
export async function collectCacheInventory(
  progress?: (event: CacheProgress) => void,
  force = false,
  priority?: string,
  parentSignal?: AbortSignal,
  view: "inventory" | "overview" | "assets" = "inventory",
): Promise<CacheInventory> {
  const overview = view === "overview";
  parentSignal?.throwIfAborted();
  const cancellation = new AbortController(),
    signal = cancellation.signal;
  const cancel = () => {
    cancellation.abort(parentSignal?.reason);
  };
  parentSignal?.addEventListener("abort", cancel, { once: true });
  let measurements: Promise<void> | undefined;
  const result = emptyInventory();
  result.pendingComponents = ["builders"];
  // Begin external discovery before synchronous filesystem metadata acquisition.
  const builders =
    view === "assets"
      ? undefined
      : inspectBuilderCache(undefined, signal, "project", undefined, (checkouts) => {
          result.pendingBuildkitOwners = checkouts;
        }).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
  try {
    async function component<T>(name: InventoryIssue["component"], action: () => T): Promise<Awaited<T> | undefined> {
      signal.throwIfAborted();
      try {
        const value = await action();
        signal.throwIfAborted();
        return value;
      } catch (error) {
        signal.throwIfAborted();
        result.issues.push({
          component: name,
          phase: "discovery",
          message: error instanceof Error ? error.message : String(error),
        });
        return undefined;
      }
    }
    const { sizes } = await discoverCacheSizesAsync(async () => {
      const registry = await component("registry", projectRegistrySnapshot);
      result.projects = (registry?.projects ?? []).map((project) => ({
        ...project,
        name: registeredProjectName(project),
      }));
      result.kept = [...(registry?.kept ?? [])];
      const references = (await component("references", () => inspectToolReferencesAsync(signal))) ?? {
        results: [],
        issues: ["Result references are unavailable"],
      };
      const requirements = (await component("requirements", () => projectRequirementSnapshot(result.projects))) ?? [];
      result.uncertainConsumers = requirements.filter((entry) => entry.unavailable).map((entry) => entry.project.path);
      for (const entry of requirements)
        if (entry.unavailable && existsSync(join(entry.project.path, projectPaths.projects)))
          result.issues.push({
            component: "requirements",
            phase: "discovery",
            path: entry.project.path,
            message: entry.problem ?? "Requirements unavailable",
          });
      const stores = new Set(references.results.map((entry) => entry.storageRoot));
      const defaultStore = await component("builds", () => buildStorageSettings().root);
      if (defaultStore) {
        stores.add(defaultStore);
        result.inventory.storageRoot = defaultStore;
      }
      for (const project of result.projects) {
        const store = await component("builds", () => buildStorageSettings(project.path).root);
        if (store) stores.add(store);
      }
      for (const store of stores) {
        const report = await component("builds", () =>
          inspectBuildCacheAsync(signal, undefined, true, undefined, store, registry?.kept ?? new Set()),
        );
        if (!registry && report) for (const entry of report.entries) entry.blockedBy ??= "Retention state unavailable";
        if (report) {
          result.inventory.entries.push(...report.entries);
          (result.inventory.operations ??= []).push(...(report.operations ?? []));
        }
      }
      if (registry) {
        const tools = await component("tools", () =>
          inspectToolCache(undefined, [], { registry, requirements, references, overview }),
        );
        if (tools) {
          result.inventory.tools = summarizeToolInventory(tools);
          if (!overview) result.prunable = prunableTools(tools).map((entry) => entry.id);
          const checkoutByResult = new Map(
            references.results.map((entry) => [entry.directory, entry.identity.checkout]),
          );
          const actual = new Map<string, Set<string>>();
          for (const tool of tools.entries) {
            const consumers = new Set(
              tool.protections.flatMap((entry) => (entry.kind === "project" ? [entry.project] : [])),
            );
            for (const directory of tool.pinnedBy) {
              const checkout = checkoutByResult.get(directory);
              if (checkout) consumers.add(checkout);
            }
            actual.set(tool.id, consumers);
          }
          result.consumers = Object.fromEntries([...actual].map(([key, value]) => [key, [...value]]));
        }
      }
      if (view === "assets") return;
      const images = await component("images", () => inspectPreparedImagesAsync(signal));
      if (images) result.inventory.images = images;
      for (const [name, report] of [
        ["tools", result.inventory.tools],
        ["images", images],
      ] as const)
        for (const message of report?.issues ?? [])
          result.issues.push({ component: name, phase: "discovery", message });
    });
    if (!builders) {
      delete result.pendingComponents;
      return result;
    }
    result.sizes = sizes;
    progress?.({ kind: "metadata", value: { ...result, inventory: { ...result.inventory } } });
    const preferred = new Set(
      result.inventory.entries.filter((entry) => entry.identity.checkout === priority).map((entry) => entry.directory),
    );
    const registered = new Set(result.projects.map((project) => project.path));
    const displaySizes = overview
      ? new Set([
          ...result.inventory.entries
            .filter((entry) => registered.has(entry.identity.checkout))
            .map(({ directory }) => directory),
          ...(result.inventory.tools?.entries ?? [])
            .filter(({ id }) => result.consumers[id]?.some((path) => registered.has(path)))
            .map(({ directory }) => directory),
        ])
      : undefined;
    const pending = sizes
      .filter(({ directory }) => !displaySizes || displaySizes.has(directory))
      .sort((left, right) => Number(preferred.has(right.directory)) - Number(preferred.has(left.directory)));
    const measure = async (size: CacheSize) => {
      signal.throwIfAborted();
      // An explicit size refresh on a project page reuses everyone else's valid measurements.
      const measured = await measureCacheSize(size, force && (!priority || preferred.has(size.directory)), signal);
      applyInventorySize(result, measured);
      if (measured.problem)
        result.issues.push({
          component: "size",
          phase: "measurement",
          path: size.directory,
          message: measured.problem,
        });
      if (measured !== size) progress?.({ kind: "size", size: measured });
    };
    measurements = measureSizes(pending, measure);
    void measurements.catch(() => undefined);
    let sharedSizes: CacheSize[] = [];
    try {
      const discovered = await builders;
      if ("error" in discovered) throw discovered.error;
      result.inventory.builders = discovered.value;
      sharedSizes = discovered.value.entries.flatMap((entry) => (entry.measurement ? [entry.measurement] : []));
      result.sizes.push(...sharedSizes);
      sizeIndexes.delete(result);
      for (const message of discovered.value.issues)
        result.issues.push({ component: "builders", phase: "discovery", message });
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === "AbortError")) {
        await measurements.catch(() => undefined);
        signal.throwIfAborted();
        throw error;
      }
      result.issues.push({ component: "builders", phase: "discovery", message: describeError(error) });
    }
    delete result.pendingComponents;
    delete result.pendingBuildkitOwners;
    progress?.({ kind: "metadata", value: result });
    await measurements;
    await measureSizes(force && priority ? [] : sharedSizes, measure);
    return result;
  } finally {
    cancellation.abort();
    await Promise.allSettled([builders, ...(measurements ? [measurements] : [])]);
    parentSignal?.removeEventListener("abort", cancel);
  }
}
