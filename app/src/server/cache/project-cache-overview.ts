import type { RegisteredProject } from "../../core/projects/project-registry.js";
import type { CacheSize } from "../../core/storage/cache-size.js";
import { collectCacheInventory, type CacheInventory, type InventoryIssue } from "./cache-inventory.js";
import {
  cacheRowKey,
  InventoryIndex,
  ProjectCacheSizes,
  projectCacheTotals,
  type ProjectCacheTotals,
} from "./cache-view-model.js";
import type { ProjectCacheSizeUpdate } from "./inventory-protocol.js";

export interface ProjectCacheOverview {
  projects: RegisteredProject[];
  totals: Record<string, ProjectCacheTotals>;
  issues: InventoryIssue[];
}

export type ProjectCacheUpdate = Omit<ProjectCacheSizeUpdate, "revision">;
export type ProjectCacheProgress =
  { kind: "overview"; value: ProjectCacheOverview } | { kind: "project-size"; size: ProjectCacheUpdate };

export function emptyProjectCacheOverview(): ProjectCacheOverview {
  return { projects: [], totals: {}, issues: [] };
}

function projectOverview(index: InventoryIndex, sizes: ReadonlyMap<string, CacheSize>): ProjectCacheOverview {
  const snapshot = index.data;
  return {
    projects: snapshot.projects.map(({ id, path, name, state, updated }) => ({ id, path, name, state, updated })),
    totals: Object.fromEntries(
      snapshot.projects.map(({ path }) => [cacheRowKey("project-", path), projectCacheTotals(index, path, sizes)]),
    ),
    issues: snapshot.issues,
  };
}

function cacheOverviewInputs(snapshot: CacheInventory) {
  return {
    index: new InventoryIndex({ ...snapshot, complete: true, refreshing: true, problem: "" }),
    sizes: new Map(snapshot.sizes.map((size) => [size.directory, size])),
  };
}

export async function collectProjectCacheOverview(
  progress?: (event: ProjectCacheProgress) => void,
  signal?: AbortSignal,
): Promise<ProjectCacheOverview> {
  let measurements: ProjectCacheSizes | undefined;
  const result = await collectCacheInventory(
    (event) => {
      if (event.kind === "metadata") {
        const { index, sizes } = cacheOverviewInputs(event.value);
        measurements = new ProjectCacheSizes(index, sizes);
        progress?.({ kind: "overview", value: projectOverview(index, sizes) });
      } else {
        for (const size of measurements?.update(event.size) ?? []) progress?.({ kind: "project-size", size });
      }
    },
    undefined,
    undefined,
    signal,
    "overview",
  );
  const { index, sizes } = cacheOverviewInputs(result);
  return projectOverview(index, sizes);
}
