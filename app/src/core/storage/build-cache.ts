import type { ToolAdmission } from "../toolchains/tool-cache-lock.js";
import { registeredSwitches } from "./short-opam.js";
import { groupByOwner } from "./cache-groups.js";
import { withConfigurationSnapshot } from "../configuration/configuration-snapshot.js";
import { cacheGenerationIdentity } from "./cache-plan-identity.js";
import { addBytes, totalBytes } from "../runtime/byte-size.js";
import {
  imageDisplayTag,
  filterPreparedImages,
  imageRemovalCount,
  logicalImageBytes,
} from "../artifacts/image-contract.js";
import { cachePruneSpace, type CachePruneSpace } from "./cache-prune-space.js";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { readBoundedFile } from "../runtime/file-reads.js";
import { basename, dirname, join, resolve } from "node:path";
import {
  buildCheckout,
  latestCheckResult,
  buildOwnerKey,
  buildStorageSettings,
  buildStorageRoots,
  pruneEmptyBuildGroups,
  readBuildGeneration,
  readCheckLogOwner,
  checkLogRunIdentity,
  withBuildLock,
  buildLockDirectory,
  assertBuildUnused,
  buildUseBlocker,
  type BuildIdentity,
  type BuildCacheKind,
} from "../artifacts/builds.js";
import { ownedPath } from "../runtime/paths.js";
import { withCacheLocksSync } from "./cache-lock.js";
import {
  cacheAmount,
  completeCacheInspection,
  completeCacheInspectionAsync,
  withCacheMeasurementLocks,
} from "./cache-size.js";
import {
  inspectToolCache,
  pruneToolCache,
  prunableTools,
  toolCacheGroup,
  type ToolCacheReport,
} from "../toolchains/tool-cache.js";
import { refreshToolReferences } from "../toolchains/tool-references.js";
import { keptCacheAssets } from "../projects/project-registry.js";
import { guixProfileRegistrations, releaseGuixProfiles } from "../artifacts/managed-profiles.js";
import {
  inspectBuilderCache,
  pruneBuilderCache,
  type BuilderCacheReport,
  type BuilderReclaim,
} from "./builder-cache.js";
import { pruneItem, type CachePruneObserver } from "./cache-prune-progress.js";
import { ChecksCancelled } from "../execution/checks/check-cancellation.js";
import {
  cacheOperationsDirectory,
  inspectCacheOperations,
  inspectUnownedCache,
  recoverCacheOperation,
  removeOwnedCache,
} from "./cache-operations.js";
import { cacheOperations, type CacheOperation } from "./cache-operation-contract.js";
import {
  inspectPreparedImages,
  inspectRegistryImages,
  prunePreparedImages,
  type PreparedImageReport,
} from "../artifacts/prepared-images.js";

export interface CacheEntry {
  generation?: string;
  measurement?: import("./cache-size.js").CacheSize;
  kind: BuildCacheKind;
  directory: string;
  bytes: number | undefined;
  identity: BuildIdentity;
  blockedBy?: string;
}

export interface CacheReport {
  owners?: ReturnType<typeof import("./cache-owners.js").cacheOwners>;
  storageRoot: string;
  checkout: string | null;
  entries: CacheEntry[];
  tools?: ToolCacheReport;
  builders?: BuilderCacheReport;
  builderReclaim?: BuilderReclaim[];
  images?: PreparedImageReport;
  retained?: string[];
  space?: CachePruneSpace;
  operations?: CacheOperation[];
}

function directoryEntries(root: string) {
  try {
    return readdirSync(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
function directories(root: string, pattern?: RegExp): string[] {
  return directoryEntries(root)
    .filter((entry) => entry.name !== cacheOperationsDirectory && (!pattern || pattern.test(entry.name)))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => {
      const path = ownedPath(root, entry.name);
      if (!entry.isDirectory()) throw new Error(`${path}: unexpected file in build storage`);
      return path;
    });
}

/** Discover the directory groups without measuring or opening their generation receipts. */
export function buildCacheGroups(storageRoot: string, checkout?: string) {
  const selected = checkout ? buildStorageRoots(storageRoot, { checkout, root: "." }) : undefined;
  return (["builds", "dependencies", "checks"] as const).flatMap((kind) => {
    const base = ownedPath(storageRoot, kind === "checks" ? "check-results" : kind);
    const checkouts = selected
      ? [
          dirname(
            kind === "builds" ? selected.roots : kind === "checks" ? selected.checkRoots : selected.dependencyRoots,
          ),
        ]
      : directories(base, /^[0-9a-z]{19}$/);
    return checkouts.flatMap((namespace) =>
      directories(namespace, /^[0-9a-z]{19}$/).map((directory) => ({ kind, directory })),
    );
  });
}

/** Inspect existing receipts only: no registry, missing-checkout probes, setup, or cache creation. */
function* buildCacheInspection(
  root?: string,
  all = false,
  checkout?: string,
  storage?: string,
  retained = keptCacheAssets(),
): Generator<void, CacheReport> {
  if (all && checkout !== undefined) throw new Error("select --all or --checkout, not both");
  if (root !== undefined) root = realpathSync(root);
  let selected = root && !all ? buildCheckout(root) : undefined;
  if (checkout !== undefined) {
    const requested = resolve(checkout);
    selected = existsSync(requested) ? realpathSync(requested) : requested;
    if (root === selected) selected = buildCheckout(root);
  }
  const storageRoot = storage ?? buildStorageSettings(root).root;
  const entries: CacheEntry[] = [];
  const operations: CacheOperation[] = [];
  const owners = new Map<string, CacheOwnerInspection>();
  for (const { kind, directory: languageRoot } of buildCacheGroups(storageRoot, selected)) {
    yield;
    operations.push(...inspectCacheOperations(languageRoot));
    for (const leaf of directoryEntries(languageRoot).sort((a, b) => a.name.localeCompare(b.name))) {
      yield;
      if (
        leaf.name === cacheOperationsDirectory ||
        leaf.name.endsWith(".lock") ||
        (kind === "checks" && leaf.name === latestCheckResult && leaf.isFile())
      )
        continue;
      const directory = join(languageRoot, leaf.name);
      if (!leaf.isDirectory() || leaf.isSymbolicLink()) {
        const uncertain = inspectUnownedCache(directory, "Cache entry is not an ordinary owned directory");
        if (uncertain) operations.push(uncertain);
        continue;
      }
      if (
        kind === "checks" &&
        existsSync(`${directory}.lock`) &&
        !existsSync(join(directory, ".workbench-check-result.json"))
      )
        continue;
      try {
        const identity = readBuildGeneration(storageRoot, directory, kind);
        if (!selected || identity.checkout === selected)
          entries.push(cacheEntry(storageRoot, kind, directory, identity, owners));
      } catch (error) {
        const uncertain = inspectUnownedCache(directory, error instanceof Error ? error.message : String(error));
        if (uncertain) operations.push(uncertain);
      }
    }
  }
  for (const namespace of directories(ownedPath(storageRoot, "check-logs"))) {
    yield;
    const owner = readCheckLogOwner(storageRoot, namespace);
    if (!owner || (selected && owner.checkout !== selected)) continue;
    for (const directory of directories(namespace, /^(?!.*\.lock$)[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/)) {
      yield;
      entries.push(cacheEntry(storageRoot, "logs", directory, checkLogRunIdentity(owner, basename(directory)), owners));
    }
  }
  const kept = retained;
  for (const entry of entries)
    if (kept.has(entry.directory) && !entry.blockedBy) entry.blockedBy = "explicitly retained";
  return { storageRoot, checkout: selected ?? null, entries, operations };
}

export function inspectBuildCache(...args: Parameters<typeof buildCacheInspection>): CacheReport {
  return completeCacheInspection(buildCacheInspection(...args));
}

export function inspectBuildCacheAsync(
  signal: AbortSignal,
  ...args: Parameters<typeof buildCacheInspection>
): Promise<CacheReport> {
  return completeCacheInspectionAsync(buildCacheInspection(...args), signal);
}

/** Automatic retention already has an ownership index. Inspect the named candidates directly. */
export function inspectReferencedBuilds(
  references: readonly {
    storageRoot: string;
    directory: string;
    kind: BuildCacheKind;
    identity: BuildIdentity;
  }[],
): CacheReport[] {
  const reports = new Map<string, CacheReport>();
  const owners = new Map<string, CacheOwnerInspection>();
  for (const { storageRoot, directory, kind, identity } of references) {
    try {
      readBuildGeneration(storageRoot, directory, kind, identity);
    } catch (error) {
      if (!existsSync(directory)) continue;
      throw error;
    }
    let report = reports.get(storageRoot);
    if (!report) {
      report = { storageRoot, checkout: identity.checkout, entries: [], operations: [] };
      reports.set(storageRoot, report);
    }
    report.entries.push(cacheEntry(storageRoot, kind, directory, identity, owners));
  }
  return [...reports.values()];
}

interface CacheOwnerInspection {
  lock?: string;
  user?: string | null;
}

function cacheEntry(
  storageRoot: string,
  kind: BuildCacheKind,
  directory: string,
  identity: BuildIdentity,
  owners: Map<string, CacheOwnerInspection>,
): CacheEntry {
  const key = buildOwnerKey(identity);
  let owner = owners.get(key);
  if (!owner) {
    const lock = buildLockDirectory(identity);
    owner = existsSync(lock) ? { lock } : {};
    owners.set(key, owner);
  }
  const switches = kind === "dependencies" ? registeredSwitches(storageRoot, directory) : [];
  const dependencies = [...managedDependencyDirectories(storageRoot, identity), ...switches];
  const size = cacheAmount(directory);
  if (switches.length) {
    // Keep individual paths in discovery so an asynchronous size scan visits both locations.
    const parts = [size.measurement, ...switches.map((path) => cacheAmount(path).measurement)];
    const bytes = totalBytes(parts.map((item) => item.bytes));
    const measurement = { ...size.measurement };
    measurement.state = parts.find((item) => item.state !== "ready")?.state ?? "ready";
    size.bytes = bytes;
    size.measurement = measurement;
    if (bytes === undefined) delete measurement.bytes;
    else measurement.bytes = bytes;
  }
  let blockedBy = owner.lock ?? [`${directory}.lock`, ...dependencies.map((path) => `${path}.lock`)].find(existsSync);
  if (!blockedBy) {
    if (owner.user === undefined) owner.user = buildUseBlocker(identity) ?? null;
    blockedBy = owner.user ?? undefined;
  }
  return {
    kind,
    directory,
    identity,
    generation: cacheGenerationIdentity(directory),
    ...size,
    ...(blockedBy ? { blockedBy } : {}),
  };
}

function managedDependencyDirectories(storageRoot: string, identity: BuildIdentity): string[] {
  if (identity.environment !== "nix" && identity.environment !== "guix") return [];
  return [
    join(buildStorageRoots(storageRoot, identity).dependencyRoots, `${identity.environment}-${identity.fingerprint}`),
  ];
}

/** Lock every selected root and validate the complete deletion set before removing any owned generation. */
export interface BuildPruneRequest {
  report: CacheReport;
  dependencies?: boolean | undefined;
  apply?: boolean;
  lease?: ToolAdmission;
  independentOwners?: boolean;
  progress?: CachePruneObserver | undefined;
  validate?: ((entries: readonly CacheEntry[]) => void) | undefined;
}
export function pruneBuildCache(request: BuildPruneRequest & { apply: true }): Promise<CacheEntry[]>;
export function pruneBuildCache(request: BuildPruneRequest & { apply?: false }): CacheEntry[];
export function pruneBuildCache({
  report,
  dependencies = false,
  apply = false,
  lease,
  independentOwners = false,
  progress,
  validate,
}: BuildPruneRequest): CacheEntry[] | Promise<CacheEntry[]> {
  const selected = report.entries.filter((entry) => dependencies || entry.kind !== "dependencies");
  if (!apply) return selected;
  async function removeGroup(group: CacheEntry[]) {
    const owners = [...new Map(group.map((entry) => [buildOwnerKey(entry.identity), entry.identity])).entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, identity]) => identity);
    async function locked(index: number): Promise<void> {
      const identity = owners[index];
      if (identity) {
        await withBuildLock({ identity }, () => locked(index + 1), lease);
        return;
      }
      await withCacheLocksSync(
        [
          ...new Set(
            group.flatMap((entry) => [
              ...(entry.kind !== "builds" ? [entry.directory] : []),
              ...(entry.kind === "checks" ? [ownedPath(dirname(entry.directory), latestCheckResult)] : []),
              ...managedDependencyDirectories(report.storageRoot, entry.identity),
              ...(entry.kind === "dependencies" ? registeredSwitches(report.storageRoot, entry.directory) : []),
            ]),
          ),
        ].sort(),
        () =>
          withCacheMeasurementLocks(
            group.flatMap((entry) => [
              entry.directory,
              ...(entry.kind === "dependencies" ? registeredSwitches(report.storageRoot, entry.directory) : []),
            ]),
            remove,
          ),
        { mutable: false },
      );
    }
    async function remove(): Promise<void> {
      for (const identity of owners) assertBuildUnused(identity);
      validate?.(group);
      const kept = keptCacheAssets();
      for (const entry of group) {
        if (kept.has(entry.directory))
          throw new Error(`${entry.directory}: explicitly retained; inspect a fresh cleanup selection`);
        readBuildGeneration(report.storageRoot, entry.directory, entry.kind, entry.identity);
        if (entry.generation !== undefined && cacheGenerationIdentity(entry.directory) !== entry.generation)
          throw new Error(`${entry.directory}: cache generation changed; inspect a fresh cleanup selection`);
        if (entry.kind === "dependencies") guixProfileRegistrations(entry.directory);
      }
      let removed = 0;
      for (const entry of group) {
        try {
          await pruneItem(
            `${basename(entry.identity.checkout)} / ${entry.identity.root} / ${entry.kind}`,
            async () => {
              if (entry.kind === "dependencies") {
                releaseGuixProfiles(entry.directory);
                for (const prefix of registeredSwitches(report.storageRoot, entry.directory))
                  await removeOwnedCache(prefix);
              }
              if (entry.kind === "checks") {
                const latest = ownedPath(dirname(entry.directory), latestCheckResult);
                if (
                  existsSync(latest) &&
                  readBoundedFile(latest, 64, "latest check result").toString("utf8") === basename(entry.directory)
                )
                  await rm(latest);
              }
              if (entry.kind === "logs") await rm(entry.directory, { recursive: true });
              else await removeOwnedCache(entry.directory);
            },
            progress,
          );
          removed++;
        } catch (error) {
          if (error instanceof ChecksCancelled) throw error;
          throw new Error(
            `${entry.directory}: cleanup failed after removing ${String(removed)} cache directories; inspect usage again`,
            { cause: error },
          );
        }
      }
    }
    await locked(0);
  }
  async function applySelection() {
    // A dependency/tool transaction or a plan-wide validator needs the whole
    // selection locked at once. Independent owners can finish even if a peer
    // acquired a lease since inspection.
    const errors: Error[] = [];
    let completed = 0;
    if (independentOwners && !validate && !lease) {
      const groups = groupByOwner(selected, (e) => buildOwnerKey(e.identity));
      for (const group of groups.values()) {
        const first = group[0];
        if (!first) continue;
        try {
          await removeGroup(group);
          completed += group.length;
        } catch (error) {
          if (error instanceof ChecksCancelled) throw error;
          errors.push(
            new Error(
              `${first.identity.checkout} / ${first.identity.root}: ${error instanceof Error ? error.message : String(error)}`,
              { cause: error },
            ),
          );
        }
      }
    } else if (selected.length) await removeGroup(selected);
    try {
      pruneEmptyBuildGroups(report.storageRoot, report.checkout ?? undefined);
    } catch (error) {
      errors.push(new Error("Removing empty cache groups failed", { cause: error }));
    }
    if (errors.length)
      throw new AggregateError(
        errors,
        `Removed ${String(completed)} entries in completed groups. ${errors.map((e) => e.message).join("\n")}`,
      );
    return selected;
  }
  return applySelection();
}

interface CacheUsage {
  builds: number | undefined;
  dependencies: number | undefined;
  checks: number | undefined;
  tools: number | undefined;
}

export interface CacheProject extends CacheUsage {
  checkout: string;
  count: number;
  rows: (CacheUsage & { root: string; target: string })[];
}

export async function recoverPendingCacheOperations(report: CacheReport): Promise<void> {
  for (const entry of cacheOperations(report)) if (entry.state === "pending") await recoverCacheOperation(entry);
}

/** One aggregation supplies table rows, checkout subtotals, and deletion selection estimates. */
export function groupCacheEntries(entries: CacheEntry[]): CacheProject[] {
  const projects = new Map<string, Omit<CacheProject, "rows"> & { rows: Map<string, CacheProject["rows"][number]> }>();
  for (const entry of entries) {
    const { checkout, root, localCI } = entry.identity;
    let project = projects.get(checkout);
    if (!project) {
      project = { checkout, count: 0, builds: 0, dependencies: 0, checks: 0, tools: 0, rows: new Map() };
      projects.set(checkout, project);
    }
    project.count++;
    const kind = entry.kind === "logs" ? "checks" : entry.kind;
    project[kind] = addBytes(project[kind], entry.bytes);
    const target = localCI?.target ?? "—";
    const key = JSON.stringify([root, target]);
    const row = project.rows.get(key) ?? { root, target, builds: 0, dependencies: 0, checks: 0, tools: 0 };
    row[kind] = addBytes(row[kind], entry.bytes);
    project.rows.set(key, row);
  }
  return [...projects.values()]
    .sort((a, b) => (a.checkout < b.checkout ? -1 : a.checkout > b.checkout ? 1 : 0))
    .map(({ rows, ...project }) => ({
      ...project,
      rows: [...rows.values()].sort((a, b) => a.root.localeCompare(b.root) || a.target.localeCompare(b.target)),
    }));
}

/** Tools are a virtual project; its language groups use the same totals and recursive selection. */
export function groupCacheReport(report: CacheReport): CacheProject[] {
  const projects = groupCacheEntries(report.entries);
  if (report.images?.entries.length)
    projects.push({
      checkout: "Images",
      count: report.images.entries.length,
      builds: report.images.location === "local" ? logicalImageBytes(report.images.entries) : undefined,
      dependencies: 0,
      checks: 0,
      tools: 0,
      rows: report.images.entries.map((entry) => ({
        root: `${entry.profile} (${imageDisplayTag(entry.reference)})`,
        target: report.images?.location === "registry" ? "GHCR" : "Docker image",
        builds: entry.bytes,
        dependencies: 0,
        checks: 0,
        tools: 0,
      })),
    });
  if (report.builders?.entries.length)
    projects.push({
      checkout: "Builders",
      count: report.builders.entries.length,
      builds: 0,
      dependencies: totalBytes(report.builders.entries.filter((entry) => !entry.cleanup).map((entry) => entry.bytes)),
      checks: 0,
      tools: 0,
      rows: report.builders.entries.map((entry) => ({
        root: entry.label ?? entry.key,
        target: entry.blockedBy ?? entry.status ?? "Docker volumes",
        builds: 0,
        dependencies: entry.bytes,
        checks: 0,
        tools: 0,
      })),
    });
  if (report.tools?.entries.length) {
    const groups = new Map<string, number | undefined>();
    for (const entry of report.tools.entries) {
      const group = toolCacheGroup(entry.tool);
      groups.set(group, addBytes(groups.has(group) ? groups.get(group) : 0, entry.bytes));
    }
    projects.push({
      checkout: "Tools",
      count: report.tools.entries.length,
      builds: 0,
      dependencies: 0,
      checks: 0,
      tools: totalBytes(report.tools.entries.map((entry) => entry.bytes)),
      rows: [...groups]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([root, tools]) => ({ root, target: "—", builds: 0, dependencies: 0, checks: 0, tools })),
    });
  }
  return projects;
}

export async function inspectCache(
  root?: string,
  all = false,
  checkout?: string,
  registry = false,
): Promise<CacheReport> {
  if (registry) {
    if (!root || all || checkout !== undefined)
      throw new Error("Registry inspection requires the current project without --all or --checkout");
    return {
      storageRoot: buildStorageSettings(root).root,
      checkout: "images",
      entries: [],
      images: await inspectRegistryImages(root),
    };
  }
  if (all && ["tools", "builders", "images"].includes(checkout ?? ""))
    throw new Error("select --all or --checkout, not both");
  const report =
    checkout === "tools" || checkout === "builders" || checkout === "images"
      ? { storageRoot: buildStorageSettings(root).root, checkout, entries: [] }
      : inspectBuildCache(root, all, checkout);
  return {
    ...report,
    ...(checkout === undefined || checkout === "tools"
      ? { tools: withConfigurationSnapshot(() => inspectToolCache(root), { fresh: true }) }
      : {}),
    ...(checkout !== "tools" && checkout !== "images"
      ? {
          builders: await inspectBuilderCache(
            report.checkout === "builders" ? undefined : (report.checkout ?? undefined),
          ),
        }
      : {}),
    ...(checkout === undefined || checkout === "images"
      ? { images: inspectPreparedImages(report.checkout === "images" ? undefined : (report.checkout ?? undefined)) }
      : {}),
  };
}

export interface CachePruneRequest {
  report: CacheReport;
  root?: string | undefined;
  dependencies?: boolean | undefined;
  apply?: boolean;
  progress?: CachePruneObserver | undefined;
}
export async function pruneCache({
  report,
  root,
  dependencies = false,
  apply = false,
  progress,
}: CachePruneRequest): Promise<CacheReport> {
  const candidates = cachePruneCandidates(report, dependencies);
  const entries = candidates.entries;
  const tools = report.tools
    ? {
        ...report.tools,
        entries: prunableTools(
          report.tools,
          entries.map((entry) => entry.directory),
        ),
      }
    : undefined;
  let builderReclaim: BuilderReclaim[] | undefined;
  if (apply) {
    await recoverPendingCacheOperations(report);
    progress?.begin(
      entries.length +
        (tools?.entries.length ?? 0) +
        (candidates.builders?.entries.length ?? 0) +
        imageRemovalCount(candidates.images),
    );
    if (candidates.images) await prunePreparedImages(candidates.images, progress);
    if (candidates.builders) builderReclaim = await pruneBuilderCache(candidates.builders, progress);
    if (tools?.entries.length)
      await pruneToolCache(
        tools,
        root,
        true,
        {
          directories: entries.map((entry) => entry.directory),
          remove: async (lease) => {
            await pruneBuildCache({
              report: { ...report, entries },
              dependencies: dependencies,
              apply: true,
              lease,
              progress: progress,
            });
          },
        },
        progress,
      );
    else
      await pruneBuildCache({
        report: { ...report, entries },
        dependencies: dependencies,
        apply: true,

        independentOwners: report.checkout === null,
        progress: progress,
      });
    if (report.images?.location !== "registry") refreshToolReferences();
  }
  return {
    ...report,
    ...(report.images?.location === "registry" ? {} : { space: cachePruneSpace(report, candidates) }),
    retained: candidates.retained ?? [],
    entries,
    ...(tools ? { tools } : {}),
    ...(candidates.builders ? { builders: candidates.builders } : {}),
    ...(builderReclaim?.length ? { builderReclaim } : {}),
    ...(candidates.images ? { images: candidates.images } : {}),
  };
}

/** Establish the offer before prompting; deletion revalidates it under locks. */
export function cachePruneCandidates(report: CacheReport, dependencies = false): CacheReport {
  const retained = [...(report.retained ?? [])];
  for (const entry of report.images?.entries ?? [])
    if (entry.blockedBy) retained.push(`Image ${entry.reference}: ${entry.blockedBy}; retained.`);
  for (const entry of report.builders?.entries ?? [])
    if (entry.blockedBy) retained.push(`Builder ${entry.key}: ${entry.blockedBy}; retained.`);
    else if (entry.cleanup?.release === "partial" && !entry.allowPartial)
      retained.push(`Builder ${entry.key}: use --abandoned-preparations to review this generation; retained.`);
  const busy = (entry: CacheEntry) =>
    entry.blockedBy !== undefined && (entry.blockedBy === "explicitly retained" || existsSync(entry.blockedBy));
  const blocked = new Set(report.entries.filter(busy).map((entry) => entry.identity.checkout));
  for (const checkout of [...blocked].sort())
    retained.push(`${checkout}: active or recovery-required cache locks; retained.`);
  const entries = pruneBuildCache({
    report: { ...report, entries: report.entries.filter((entry) => !busy(entry)) },
    dependencies: dependencies,
  });
  const toolCandidates = report.tools
    ? prunableTools(
        report.tools,
        entries.map((entry) => entry.directory),
      )
    : [];
  const protectedTools = (report.tools?.entries.length ?? 0) - toolCandidates.length;
  if (protectedTools)
    retained.push(
      `Tools: retained ${String(protectedTools)} protected installations${report.tools?.blockedBy ? `; active or recovery-required build lock: ${report.tools.blockedBy}` : " (retained results or active commands)"}.`,
    );
  return {
    ...report,
    entries,
    ...(report.tools ? { tools: { ...report.tools, entries: toolCandidates } } : {}),
    ...(report.builders
      ? {
          builders: {
            ...report.builders,
            entries: report.builders.entries.filter(
              (entry) => !entry.blockedBy && (entry.cleanup?.release !== "partial" || entry.allowPartial),
            ),
          },
        }
      : {}),
    ...(report.images ? { images: filterPreparedImages(report.images, (entry) => !entry.blockedBy) } : {}),
    retained,
  };
}
