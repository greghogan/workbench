import { collectionCache } from "../core/collections/collection-cache.js";
import { inspectBuildkitCache } from "../core/artifacts/buildkit.js";
import { userDirectory } from "../core/storage/storage.js";
import { inspectManagedStorePins } from "../core/storage/managed-store-pins.js";
import { cacheOwners } from "../core/storage/cache-owners.js";
import type { Command } from "commander";
import { statfsSync } from "node:fs";
import { imageDisplayTag, imageHolders } from "../core/artifacts/image-contract.js";
import { hasCollectionProject } from "../core/collections/collections.js";
import { writeDiagnosticText } from "../core/diagnostics/diagnostics.mjs";
import { terminalTable } from "../core/diagnostics/terminal-table.js";
import { CheckCancellation } from "../core/execution/checks/check-cancellation.js";
import { addBytes, formatBytes } from "../core/runtime/byte-size.js";
import { applyBrowserEvidencePlan, inspectBrowserEvidence } from "../core/storage/browser-evidence.js";
import {
  cachePruneCandidates,
  groupCacheReport,
  inspectCache,
  pruneCache,
  type CacheReport,
} from "../core/storage/build-cache.js";
import { cacheOperations } from "../core/storage/cache-operation-contract.js";
import { inspectKnownCacheOperations, recoverKnownCacheOperation } from "../core/storage/cache-operation-service.js";
import type { CachePruneObserver } from "../core/storage/cache-prune-progress.js";
import { cachePruneSelection, cachePruneSummary } from "../core/storage/cache-prune-selection.js";
import { cacheSpaceLines } from "../core/storage/cache-prune-space.js";
import { discoverCacheSizesAsync, measureCacheSize } from "../core/storage/cache-size.js";
import { inspectToolCacheActivity, withToolCacheAdmission } from "../core/toolchains/tool-cache-lock.js";
import { refreshToolReferences } from "../core/toolchains/tool-references.js";
import { registerCommand } from "./commands.js";
import { pruneRustCommand } from "./rust-cache-command.js";
import { CachePruneProgress } from "./terminal/cache-prune-progress.js";
import { chooseItems, terminalAvailable, type TerminalInput, type TerminalOutput } from "./terminal/terminal-choice.js";

function reportSnapshots(root: string | undefined, options: CacheSelectionOptions, prune = false) {
  if (
    Object.entries(options).some(
      ([key, value]) => value !== undefined && !["collections", "json", "apply", "verify"].includes(key),
    )
  )
    throw new Error("--collections selects snapshots independently of other caches");
  const entries = collectionCache(root, prune, options.apply, options.verify);
  if (options.json) {
    console.log(JSON.stringify({ entries }, null, 2));
    return;
  }
  for (const problem of entries[0]?.problems ?? []) console.log(problem);
  for (const entry of entries)
    console.log(
      `${entry.id} ${entry.revision}  ${entry.error ?? formatBytes(entry.bytes) + " logical, " + formatBytes(entry.allocated) + " allocated"}  ${entry.state}  ${entry.path} ${entry.owners.join(", ")}`,
    );
  if (!entries.length) console.log("No matching collection snapshots.");
  else if (prune)
    console.log(
      options.apply
        ? "Collection cleanup complete. Interrupted verified replacements have been recovered."
        : "Preview only. Check unregistered projects before repeating with --apply.",
    );
}

interface CacheSelectionOptions {
  local?: boolean;
  worker?: string;

  collections?: boolean;
  verify?: boolean;
  apply?: boolean;
  all?: boolean;
  checkout?: string;
  json?: boolean;
  registry?: boolean;
  path?: string;
  fresh?: boolean;
}

function availableCacheBytes(path: string): number | undefined {
  try {
    const { bavail, bsize } = statfsSync(path);
    return bavail * bsize;
  } catch {
    return undefined;
  }
}

export function printCacheReport(report: CacheReport): void {
  if (report.images?.location === "registry") {
    console.log("Prepared registry images (registry deletion is separate from local cleanup):");
    if (report.images.entries.length)
      console.log(
        terminalTable(
          ["PROFILE", "TAGS", "CREATED (UTC)", "STATUS"],
          report.images.entries.map((entry) => [
            entry.profile,
            entry.tags.join(", "),
            entry.created,
            entry.blockedBy ?? "removable",
          ]),
        ),
      );
    else console.log("No matching prepared images found.");
    printCacheNotices(report);
    return;
  }
  const projects = groupCacheReport(report).filter((project) => !["Images", "Builders"].includes(project.checkout));
  console.log(`Cache: ${report.storageRoot}`);
  console.log(
    `Selection: ${report.checkout === "tools" ? "Tools" : report.checkout === "builders" ? "Builders" : report.checkout === "images" ? "Images" : (report.checkout ?? "all checkouts")}${report.tools && report.checkout !== "tools" ? " and Tools" : ""}${report.builders?.entries.length && report.checkout !== "builders" ? " and Builders" : ""}${report.images?.entries.length && report.checkout !== "images" ? " and Images" : ""}`,
  );
  const table: string[][] = [],
    separators: { after: number; from?: number }[] = [];
  let builds: number | undefined = 0,
    dependencies: number | undefined = 0,
    checks: number | undefined = 0,
    tools: number | undefined = 0;
  for (const project of projects) {
    builds = addBytes(builds, project.builds);
    dependencies = addBytes(dependencies, project.dependencies);
    checks = addBytes(checks, project.checks);
    tools = addBytes(tools, project.tools);
    for (const [index, row] of project.rows.entries())
      table.push([
        index === 0 ? project.checkout : "",
        row.root,
        row.target,
        formatBytes(row.builds),
        formatBytes(row.dependencies),
        formatBytes(row.checks),
        formatBytes(row.tools),
        formatBytes(addBytes(row.builds, row.dependencies, row.checks, row.tools)),
      ]);
    if (project.rows.length > 1) {
      separators.push({ after: table.length - 1, from: 1 });
      table.push([
        "",
        "Project total",
        "",
        formatBytes(project.builds),
        formatBytes(project.dependencies),
        formatBytes(project.checks),
        formatBytes(project.tools),
        formatBytes(addBytes(project.builds, project.dependencies, project.checks, project.tools)),
      ]);
    }
    separators.push({ after: table.length - 1 });
  }
  if (projects.length)
    console.log(
      terminalTable(
        ["CHECKOUT", "ROOT", "LOCAL CI TARGET", "BUILDS", "DEPENDENCIES", "CHECKS", "TOOLS", "TOTAL"],
        table,
        { quantities: [3, 4, 5, 6, 7], separators },
      ),
    );
  else if (!["images", "builders"].includes(report.checkout ?? "")) console.log("No owned filesystem caches found.");
  if (projects.length || !["images", "builders"].includes(report.checkout ?? ""))
    console.log(
      `Estimated size: ${formatBytes(builds)} builds; ${formatBytes(dependencies)} installed dependencies; ${formatBytes(checks)} check logs/results; ${formatBytes(tools)} shared tools.`,
    );
  if (report.images?.entries.length) {
    console.log("Local Docker image tags (logical image sizes; reclaimed space unknown):");
    console.log(
      terminalTable(
        ["PROFILE", "TAG", "LOGICAL SIZE", "STATUS", "OWNERS / OTHER TAGS"],
        report.images.entries.map((entry) => [
          entry.profile,
          imageDisplayTag(entry.reference),
          formatBytes(entry.bytes),
          entry.blockedBy ?? "removable tag",
          "catalog" in entry ? imageHolders(entry).join(", ") : "",
        ]),
        { quantities: [2] },
      ),
    );
  } else if (report.checkout === "images") console.log("No owned local image tags found.");
  if (report.builders?.entries.length) {
    console.log("Owned builder stores and profile roots:");
    console.log(
      terminalTable(
        ["BUILDER", "SIZE", "STATUS", "KNOWN OWNERS"],
        report.builders.entries.map((entry) => [
          entry.label ?? entry.key,
          formatBytes(entry.bytes),
          entry.blockedBy ?? entry.status ?? "removable",
          entry.holders?.join(", ") ?? entry.checkout ?? "",
        ]),
        { quantities: [1] },
      ),
    );
  } else if (report.checkout === "builders") console.log("No owned Docker builder stores found.");
  if (report.owners?.length) {
    console.log(
      terminalTable(
        ["CHECKOUT", "REGISTRATION", "LAST USE", "SELECTABLE", "PROTECTED"],
        report.owners.map((owner) => [
          owner.checkout,
          owner.name ?? owner.reason,
          owner.lastUsed ?? "unknown",
          formatBytes(owner.selectableBytes),
          String(owner.protectedEntries),
        ]),
        { quantities: [3, 4] },
      ),
    );
  }
  printCacheSizeNotices(report);
  printCacheNotices(report);
  const operations = cacheOperations(report);
  if (operations.length) {
    console.log("Incomplete or uncertain cache operations:");
    console.log(
      terminalTable(
        ["PATH", "OPERATION", "SIZE", "STATUS", "REASON"],
        operations.map((entry) => [
          entry.directory,
          entry.action,
          formatBytes(entry.bytes),
          entry.state,
          entry.problem ?? "Ready to finish cleanup",
        ]),
      ),
    );
    console.log("Use workbench cache recover PATH to inspect and finish cleanup.");
  }
}

function printCacheSizeNotices(report: CacheReport): void {
  const measurements = [...report.entries, ...(report.tools?.entries ?? [])].map((entry) => entry.measurement);
  const measuredAt = measurements
    .flatMap((size) => (size?.measuredAt ? [new Date(size.measuredAt).toISOString()] : []))
    .sort();
  const first = measuredAt[0],
    last = measuredAt.at(-1);
  if (first) console.log(`Sizes measured: ${first}${last !== first ? ` to ${last ?? first}` : ""}`);
  if (measurements.some((size) => size && size.state !== "ready"))
    console.log("Some cache sizes are stale or unavailable; use --fresh to measure the selected filesystem caches.");
  for (const size of measurements)
    if (size?.problem) writeDiagnosticText(`Cache size ${size.directory}: ${size.problem}`);
}

function printCacheNotices(report: CacheReport): void {
  if (report.images?.location === "local" && report.images.entries.length)
    console.log(
      "Image sizes include shared layers; removing tags may not reclaim their full size. Image-tag deletion preserves build cache; select a dedicated BuildKit builder separately to remove its cache.",
    );
  const protectedCount = report.tools?.entries.filter((entry) => entry.protected.length).length ?? 0;
  if (protectedCount)
    console.log(
      `${String(protectedCount)} shared installations are protected; --json lists versions, identities, and protection reasons.`,
    );
  for (const issue of report.tools?.issues ?? []) writeDiagnosticText(`Shared tool inspection: ${issue}`);
  for (const issue of report.builders?.issues ?? []) writeDiagnosticText(`Docker builder inspection: ${issue}`);
  for (const issue of report.images?.issues ?? []) writeDiagnosticText(`Prepared image inspection: ${issue}`);
  for (const entry of report.images?.entries ?? [])
    if (entry.blockedBy) console.log(`Image ${entry.reference}: ${entry.blockedBy}; retained.`);
  for (const entry of report.builders?.entries ?? [])
    if (entry.blockedBy) console.log(`Builder ${entry.key}: ${entry.blockedBy}.`);
  for (const reason of report.retained ?? []) console.log(reason);
  if (
    report.images?.entries.some((entry) => entry.blockedReason === "attached") ||
    report.builders?.entries.some((entry) => entry.blockedBy === "attached to a Docker container") ||
    report.retained?.some((reason) => /(?:referenced by|attached to) a Docker container/.test(reason))
  )
    console.log(
      "Existing Docker containers are preserved, including stopped containers; selecting a BuildKit entry removes only its owned daemon. Inspect with docker ps -a; remove unneeded containers, then rerun cache prune. No option forces removal of other containers.",
    );
}

/** Selection and confirmation precede locking and deletion; cancellation leaves the cache untouched. */
export async function chooseCachePrune(
  report: CacheReport,
  dependencies = false,
  input: TerminalInput = process.stdin,
  output: TerminalOutput = process.stdout,
): Promise<CacheReport | undefined> {
  const candidates = cachePruneCandidates(report, dependencies),
    projects = groupCacheReport(report);
  if (!projects.length) return candidates;
  const model = cachePruneSelection(report, candidates, projects);
  const selected = await chooseItems(
    "Select caches to prune",
    model.items,
    model.initial,
    input,
    output,
    model.confirmation,
  );
  return selected === undefined ? undefined : model.report(selected);
}

async function hostCommand(
  root: string,
  options: CacheSelectionOptions & { dependencies?: boolean; buildkitCache?: boolean; abandonedPreparations?: boolean },
  prune: boolean,
) {
  if (options.registry || options.path || options.checkout || options.buildkitCache || options.abandonedPreparations) {
    if (options.worker || (options.local && options.registry))
      throw new Error("Select a host or a specialized cache group");
    return false;
  }
  const { cacheHosts, inspectHostCaches, applyHostCaches } = await import("../core/execution/ci/cache-hosts.js");
  const selection = { ...options, all: options.all ?? !hasCollectionProject(root), fresh: prune || !!options.fresh };
  if (!options.worker && !options.local && cacheHosts(root, selection).length === 1) {
    const { existsSync, realpathSync } = await import("node:fs");
    const { workerStorePath, workerRoot } = await import("../core/execution/ci/worker-store.js");
    if (!existsSync(selection.all ? workerRoot() : workerStorePath(realpathSync(root)))) return false;
  }
  const preview = await inspectHostCaches(root, selection);
  function print(hosts: typeof preview) {
    for (const host of hosts) {
      console.log(host.host + "   " + (host.measured ?? "") + "   available " + formatBytes(host.freeBytes));
      for (const group of host.groups ?? [])
        console.log(
          "  " +
            group.type +
            "   " +
            formatBytes(group.bytes) +
            " measured   " +
            formatBytes(group.reclaimable) +
            " reclaimable   " +
            String(group.protected) +
            " protected   " +
            String(group.unknown) +
            " unknown sizes" +
            (group.reason ? "   " + group.reason : ""),
        );
      if (host.removedBytes !== undefined) console.log("  Removed " + formatBytes(host.removedBytes));
      if (host.freeChange !== undefined)
        console.log("  Available space changed by " + String(host.freeChange) + " bytes");
      if (host.error || host.skipped) console.log("  " + (host.error ?? host.skipped ?? ""));
    }
  }
  if (!options.json) print(preview);
  let applied = prune && !!options.apply;
  if (prune && !applied && !options.json && terminalAvailable() && preview.some((item) => item.token)) {
    const { prompt } = await import("./terminal/project-prompt.js");
    applied = /^(y|yes)$/i.test(await prompt("Remove eligible caches on the listed hosts?", "no"));
  }
  const hosts = applied ? await applyHostCaches(root, selection, preview) : preview;
  if (options.json)
    console.log(
      JSON.stringify(
        { schema_version: 3, applied, hosts: hosts.map((host) => ({ ...host, token: undefined })) },
        null,
        2,
      ),
    );
  else if (applied) print(hosts);
  else if (prune) console.log("Preview only. Add --apply to remove the eligible caches.");
  if (hosts.some((host) => host.error !== undefined || (applied && host.skipped !== undefined))) process.exitCode = 1;
  return true;
}

export function registerCacheCommands(program: Command, root: string): void {
  const project = () => (hasCollectionProject(root) ? root : undefined);
  const selectRoot = (report: CacheReport, path?: string) => {
    if (path === undefined) return report;
    const selected = path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "") || ".";
    if (!report.entries.some((entry) => entry.identity.root === selected))
      throw new Error(
        "Select an existing build root shown by workbench cache; shared workspace builds are cleared together",
      );
    return {
      storageRoot: report.storageRoot,
      checkout: report.checkout,
      entries: report.entries.filter((entry) => entry.identity.root === selected),
    };
  };
  const inspect = async (options: CacheSelectionOptions): Promise<CacheReport> => {
    const { value } = await discoverCacheSizesAsync(() =>
      inspectCache(project(), options.all, options.checkout, options.registry),
    );
    const report = selectRoot(value, options.path);
    if (!options.fresh) return report;
    const cancellation = new CheckCancellation("Cache size refresh");
    try {
      for (const entry of [...report.entries, ...(report.tools?.entries ?? [])]) {
        cancellation.checkpoint();
        const previous = entry.measurement ?? { directory: entry.directory, state: "pending" as const };
        const measured = await measureCacheSize(previous, true, cancellation.signal);
        entry.measurement = measured;
        entry.bytes = measured.bytes;
      }
      cancellation.checkpoint();
      return report;
    } catch (error) {
      cancellation.checkpoint();
      throw error;
    } finally {
      cancellation.close();
    }
  };
  const cache = registerCommand(program, "cache")
    .description(
      "Show project caches, prepared images, Tools, and Builders; defaults to this checkout, or all outside a project",
    )
    .option("--collections", "Select shared original collection snapshots only")
    .option("--verify", "Verify snapshot contents with --collections")
    .option("--all", "Select all checkouts and authorized workers")
    .option("--local", "Select the coordinator only")
    .option("--worker <alias>", "Select one authorized SSH worker")
    .option("--checkout <path|tools|builders|images>", "Select a checkout or the Tools, Builders, or Images group")
    .option("--registry", "Inspect Prepared registry images for the current project instead of local caches")
    .option("--json", "Print ownership, locations, installed versions, and file sizes as JSON")
    .option("--fresh", "Remeasure selected filesystem caches instead of reusing saved sizes")
    .option("--path <path>", "Select one build root; shared workspace roots are cleared together")
    .action(async (options: CacheSelectionOptions) => {
      if (options.collections) {
        reportSnapshots(project(), options);
        return;
      }
      if (options.verify) throw new Error("--verify requires --collections");
      if (await hostCommand(root, options, false)) return;
      const report = await inspect(options);
      if (report.entries.length) report.owners = cacheOwners(report.entries);
      if (options.json) console.log(JSON.stringify({ schema_version: 2, ...report }, null, 2));
      else printCacheReport(report);
    });
  cache
    .command("recover <path>")
    .description("Inspect an incomplete cache operation; resume verified cleanup or confirm uncertain deletion")
    .option("--apply", "Finish a verified pending operation")
    .option("--confirm-delete <digest>", "Authorize deletion of the inspected uncertain files")
    .option("--json", "Print the inspected operation as JSON")
    .action(async (path: string, options: { apply?: boolean; confirmDelete?: string; json?: boolean }) => {
      const entry = inspectKnownCacheOperations().entries.find((entry) => entry.directory === path);
      if (!entry) throw new Error("Cache operation is unavailable; inspect workbench cache --all");
      if (options.apply || options.confirmDelete) {
        if (entry.state === "uncertain" && options.confirmDelete !== entry.digest)
          throw new Error("Inspect the uncertain cache and supply its exact --confirm-delete digest");
        await recoverKnownCacheOperation(entry.directory, entry.digest);
        console.log(options.json ? JSON.stringify({ applied: true }) : "Cache cleanup completed.");
      } else {
        console.log(
          options.json
            ? JSON.stringify(entry)
            : `${entry.directory}\n${entry.state}: ${entry.problem ?? "Verified interrupted operation"}\n${entry.state === "uncertain" ? `Deletion confirmation digest: ${entry.digest}` : "Add --apply to finish cleanup."}`,
        );
      }
    });
  cache
    .command("prune")
    .description("Select and confirm cache cleanup in a terminal; otherwise preview until --apply")
    .option("--collections", "Select shared original collection snapshots only")
    .option("--all", "Select all checkouts and authorized workers")
    .option("--local", "Select the coordinator only")
    .option("--worker <alias>", "Select one authorized SSH worker")
    .option("--checkout <path|tools|builders|images>", "Select a checkout or the Tools, Builders, or Images group")
    .option("--registry", "Explicitly select registry image deletion instead of any local cleanup")
    .option("--dependencies", "Also remove installed project dependencies")
    .option("--browser", "Prune completed browser evidence according to log age/size retention")
    .option("--rust", "Selectively prune owned Rust artifacts and incremental sessions using retention settings")
    .option("--buildkit-cache", "Prune unused data in running Workbench-owned BuildKit builders")
    .option("--abandoned-preparations", "Preview or prune verified partial managed image preparations")
    .option("--path <path>", "Select one build root; shared workspace roots are cleared together")
    .option("--fresh", "Remeasure selected caches")
    .option("--apply", "Delete the previewed selection instead of prompting")
    .option("--json", "Print the preview or completed deletion set as JSON")
    .addHelpText(
      "after",
      "\nSelecting a project includes all its roots. Tools groups shared installations by language. Retained results and active commands protect their tools. Selecting results for deletion releases their tool references in the same cleanup. Shared downloads are preserved.\n\nLocal image cleanup removes owned image tags; shared layers and build cache may remain. Selecting a dedicated BuildKit builder also removes its owned daemon and cache volume. Other containers (including stopped containers) protect their referenced images and volumes; inspect with docker ps -a and remove unneeded containers before retrying. --registry deletes published image versions or tags instead; it does not force local cleanup.",
    )
    .action(
      async (
        options: CacheSelectionOptions & {
          dependencies?: boolean;
          apply?: boolean;
          rust?: boolean;
          browser?: boolean;
          buildkitCache?: boolean;
          abandonedPreparations?: boolean;
        },
      ) => {
        if (
          (options.worker || options.local) &&
          (options.rust || options.browser || options.buildkitCache || options.abandonedPreparations)
        )
          throw new Error("Select ordinary cache cleanup with a host selector");
        if (options.collections) {
          reportSnapshots(project(), options, true);
          return;
        }
        if (
          (options.buildkitCache || options.abandonedPreparations) &&
          (options.registry ||
            options.browser ||
            options.rust ||
            options.dependencies ||
            options.path ||
            options.all ||
            (options.buildkitCache && options.abandonedPreparations) ||
            (options.checkout !== undefined && options.checkout !== "builders"))
        )
          throw new Error("Select one builder cleanup mode");
        if (options.browser) {
          if (options.registry || options.dependencies || options.rust || options.checkout || options.path)
            throw new Error("--browser selects browser evidence; use --all to include every project");
          let plan = inspectBrowserEvidence(options.all ? undefined : project());
          let applied = options.apply === true;
          if (!applied && !options.json && terminalAvailable()) {
            const selected = await chooseItems(
              "Select browser evidence to prune",
              plan.entries.map((entry) => ({
                name: entry.directory,
                label: `${entry.project}: ${entry.directory} (${formatBytes(entry.bytes)})`,
                reason: entry.blockedBy ?? (entry.selected ? "retention expired" : "retained by policy"),
                disabled: () => !entry.selected,
              })),
              plan.entries.filter((entry) => entry.selected).map((entry) => entry.directory),
            );
            if (!selected) {
              console.log("Cancelled; no caches removed.");
              return;
            }
            for (const entry of plan.entries) entry.selected &&= selected.includes(entry.directory);
            applied = true;
          }
          if (!options.json) {
            console.log(
              terminalTable(
                ["PROJECT", "DIRECTORY", "SIZE", "STATUS"],
                plan.entries.map((entry) => [
                  entry.project,
                  entry.directory,
                  formatBytes(entry.bytes),
                  entry.blockedBy ?? (entry.selected ? "prunable" : "retained by policy"),
                ]),
              ),
            );
            for (const issue of plan.issues) writeDiagnosticText(issue);
          }
          const cancellation = applied ? new CheckCancellation("Browser evidence pruning") : undefined;
          const progress = applied && !options.json ? new CachePruneProgress() : undefined;
          try {
            if (applied)
              plan = await applyBrowserEvidencePlan(plan, {
                ...(cancellation ? { signal: cancellation.signal } : {}),
                ...(progress ? { progress } : {}),
              });
            progress?.close(true);
          } catch (error) {
            progress?.close(false);
            throw error;
          } finally {
            cancellation?.close();
          }
          if (options.json) console.log(JSON.stringify({ ...plan, applied }));
          else if (!applied) console.log("Preview only; add --apply to delete the selected evidence.");
          return;
        }
        if (options.rust) {
          if (options.registry || options.dependencies)
            throw new Error("--rust cannot be combined with --registry or --dependencies");
          await pruneRustCommand(root, options);
          return;
        }
        if (await hostCommand(root, options, true)) return;
        if (!options.registry) {
          withToolCacheAdmission(() => {
            inspectToolCacheActivity(true);
          });
          refreshToolReferences();
        }
        let report: CacheReport =
          options.buildkitCache || options.abandonedPreparations
            ? {
                storageRoot: userDirectory("cache"),
                checkout: "builders",
                entries: [],
                builders: options.buildkitCache
                  ? await inspectBuildkitCache(undefined, undefined, false)
                  : await inspectManagedStorePins(undefined, undefined, undefined, "pending"),
              }
            : await inspect({ ...options, fresh: true });
        if (options.buildkitCache && report.builders)
          report.builders.entries = report.builders.entries
            .filter((entry) => entry.builder === "buildkit")
            .map((entry) => ({
              ...entry,
              clearBuildkit: true,
              label: entry.key + " unused BuildKit cache",
              status: "reclaimable space measured after cleanup",
              bytes: undefined,
              ...(!entry.blockedBy && !entry.buildkitRunning ? { blockedBy: "BuildKit daemon is stopped" } : {}),
            }));
        if (options.buildkitCache && report.builders?.issues.length)
          throw new Error("Cannot inspect BuildKit caches: " + report.builders.issues.join("; "));
        if (options.abandonedPreparations && report.builders?.issues.length)
          throw new Error("Cannot inspect pending preparations: " + report.builders.issues.join("; "));
        if (report.builders && options.abandonedPreparations)
          report.builders.entries = report.builders.entries
            .filter((entry) => entry.cleanup?.release === "partial")
            .map((entry) => ({ ...entry, allowPartial: true }));
        if (report.images?.location === "registry" && report.images.issues.length && !report.images.entries.length)
          throw new Error(`Cannot inspect registry images: ${report.images.issues.join("; ")}`);
        if (report.checkout === null && report.entries.length) {
          report.owners = cacheOwners(report.entries);
          if (options.apply && !options.all && report.owners.some((owner) => !owner.registeredProject))
            throw new Error(
              "Select a checkout with --checkout or explicitly select all with --all before removing unregistered caches.",
            );
        }
        const interactive = !options.apply && !options.json && terminalAvailable();
        if (interactive) {
          if (
            !options.buildkitCache &&
            report.images?.location === "local" &&
            (report.images.entries.length || report.builders?.entries.length)
          )
            console.log(
              "Local Docker cleanup removes selected image tags and owned builder state. Selecting BuildKit removes its owned daemon and cache; other containers and shared build cache are preserved. Image layers may remain.",
            );
          for (const issue of report.images?.issues ?? []) writeDiagnosticText(`Prepared image inspection: ${issue}`);
          for (const reason of cachePruneCandidates(report, options.dependencies).retained ?? []) console.log(reason);
          const chosen = await chooseCachePrune(report, options.dependencies);
          if (!chosen) {
            console.log("Cancelled; no caches removed.");
            return;
          }
          report = chosen;
        }
        const applied = interactive || (options.apply ?? false);
        const freeBefore = applied && !options.registry ? availableCacheBytes(report.storageRoot) : undefined;
        const progress = applied && !options.json ? new CachePruneProgress() : undefined;
        const cancellation = applied ? new CheckCancellation("Cache pruning") : undefined;
        const observer: CachePruneObserver | undefined = cancellation
          ? {
              begin: (total) => {
                progress?.begin(total);
                cancellation.checkpoint();
              },
              start: (label) => {
                cancellation.checkpoint();
                progress?.start(label);
              },
              complete: () => progress?.complete(),
            }
          : undefined;
        let result: CacheReport & { applied: boolean };
        try {
          const { value } = await discoverCacheSizesAsync(() =>
            pruneCache({
              report: report,
              root: project(),
              dependencies: options.dependencies,
              apply: applied,
              progress: observer,
            }),
          );
          result = { ...value, applied };
          cancellation?.checkpoint();
        } catch (error) {
          progress?.close(false);
          throw error;
        } finally {
          cancellation?.close();
        }
        progress?.close(true);
        const freeAfter = freeBefore === undefined ? undefined : availableCacheBytes(report.storageRoot);
        const observedFreeBytes =
          freeBefore === undefined || freeAfter === undefined ? undefined : freeAfter - freeBefore;
        if (options.json) console.log(JSON.stringify({ schema_version: 2, ...result, observedFreeBytes }, null, 2));
        else if (applied) {
          printCacheNotices(result);
          for (const { key, bytes } of result.builderReclaim ?? [])
            console.log(
              bytes === undefined
                ? "BuildKit " + key + " did not report a reclaimed size."
                : "BuildKit " + key + " reported " + formatBytes(bytes) + " reclaimed.",
            );
          if (observedFreeBytes !== undefined)
            console.log(
              `Observed free space at ${report.storageRoot}: ${formatBytes(Math.abs(observedFreeBytes))} ${observedFreeBytes < 0 ? "less" : "more"}.`,
            );
        } else {
          printCacheReport(result);
          const { description, details } = cachePruneSummary(result);
          console.log(
            result.images?.location === "registry"
              ? `Would delete ${description}; remote sizes are not provided by the registry.`
              : `Would remove ${description}.`,
          );
          for (const detail of details) console.log(detail);
          if (result.space) for (const line of cacheSpaceLines(result.space)) console.log(line);
          console.log("Preview only; add --apply to delete the listed caches.");
        }
      },
    );
}
