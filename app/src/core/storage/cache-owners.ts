import { groupByOwner } from "./cache-groups.js";
import { projectPathComparison, projectRegistrySnapshot } from "../projects/project-registry.js";
import { totalBytes } from "../runtime/byte-size.js";
import { toolRetentionReferences } from "../toolchains/tool-references.js";
import type { CacheEntry } from "./build-cache.js";

/** Use recorded paths only. A moved project and an offline mount can both be
 * absent, and neither observation is authority to discard the stored work. */
export function cacheOwners(entries: readonly CacheEntry[]) {
  if (!entries.length) return [];
  const registered = new Map(projectRegistrySnapshot().projects.map((p) => [projectPathComparison(p.path), p]));
  const lastUse = new Map(toolRetentionReferences().map((item) => [item.directory, item.lastUsed]));
  return [...groupByOwner(entries, (entry) => entry.identity.checkout)]
    .map(([checkout, group]) => {
      const project = registered.get(projectPathComparison(checkout));
      const available = group.filter((e) => !e.blockedBy);
      const protectedEntries = group.length - available.length;
      const lastUsed = group
        .map((e) => lastUse.get(e.directory))
        .filter((date): date is string => !!date)
        .sort()
        .at(-1);
      return {
        checkout,
        ...(project ? { registeredProject: project.id, name: project.name } : {}),
        ...(lastUsed ? { lastUsed } : {}),
        protectedEntries,
        selectableBytes: totalBytes(available.map((e) => e.bytes)),
        reason: project ? "registered checkout" : "unregistered path, select explicitly",
      };
    })
    .sort((a, b) => a.checkout.localeCompare(b.checkout));
}
