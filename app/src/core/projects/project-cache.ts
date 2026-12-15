import { recoveredCICheckout } from "./ci-checkout-retirement.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { basename } from "node:path";
import { buildStorageSettings } from "../artifacts/builds.js";
import { inspectPreparedImages, inspectPreparedImagesAsync } from "../artifacts/prepared-images.js";
import { checkCoordinationDirectory } from "../execution/checks/check-coordination.js";
import { cachePruneSpace, type CachePruneSpace } from "../storage/cache-prune-space.js";
import { logicalImageBytes } from "../artifacts/image-contract.js";
import { totalBytes } from "../runtime/byte-size.js";
import { StateConflict } from "../runtime/input-errors.js";
import {
  cachePruneCandidates,
  inspectBuildCache,
  inspectBuildCacheAsync,
  pruneCache,
  type CacheReport,
} from "../storage/build-cache.js";
import { inspectBuilderCache } from "../storage/builder-cache.js";
import { cacheDeletionIdentity, withoutMeasurement } from "../storage/cache-plan-identity.js";
import { acquireProcessLock } from "../storage/process-lock.js";
import { withToolCacheAdmission } from "../toolchains/tool-cache-lock.js";
import { inspectToolReferences, inspectToolReferencesAsync } from "../toolchains/tool-references.js";
import {
  canonicalProject,
  declineProject,
  keptCacheAssets,
  projectRegistrySnapshot,
  withProjectRegistryWrite,
} from "./project-registry.js";

export interface ProjectCachePlan {
  project: string;
  registration: string;
  root: string;
  reports: CacheReport[];
  digest: string;
  bytes: number | undefined;
  footprintBytes: number | undefined;
  retainedBytes: number | undefined;
  imageFootprintBytes: number | undefined;
  reclaimableImageBytes: number | null;
  space: CachePruneSpace;
  blocked: string[];
}
function identity(plan: Omit<ProjectCachePlan, "digest">): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        project: plan.project,
        root: plan.root,
        registration: plan.registration,
        blocked: plan.blocked.filter((reason) => reason !== checkCoordinationDirectory(plan.project)),
        reports: plan.reports.map((report) => ({
          storage: report.storageRoot,
          entries: report.entries.map((entry) => [
            entry.directory,
            entry.identity,
            entry.generation ?? cacheDeletionIdentity(entry.directory),
            entry.blockedBy ?? null,
          ]),
          builders: report.builders?.entries.map(withoutMeasurement),
          images: report.images?.entries.map(withoutMeasurement),
        })),
      }),
    )
    .digest("hex");
}
export async function projectCachePlan(
  projectInput: string,
  root = "",
  signal?: AbortSignal,
): Promise<ProjectCachePlan> {
  const project = canonicalProject(projectInput);
  const references = signal ? await inspectToolReferencesAsync(signal) : inspectToolReferences();
  const stores = [
    ...new Set([
      buildStorageSettings(existsSync(project) ? project : undefined).root,
      ...references.results.filter((entry) => entry.identity.checkout === project).map((entry) => entry.storageRoot),
    ]),
  ];
  const kept = keptCacheAssets();
  const reports: CacheReport[] = [];
  for (const storage of stores) {
    const report = signal
      ? await inspectBuildCacheAsync(signal, undefined, false, project, storage)
      : inspectBuildCache(undefined, false, project, storage);
    report.entries = report.entries.filter((entry) => !root || entry.identity.root === root);
    for (const entry of report.entries) if (kept.has(entry.directory)) entry.blockedBy = "explicitly retained";
    reports.push(report);
  }
  const first = reports[0];
  if (first && !root) {
    first.builders = await inspectBuilderCache(project, signal);
    first.images = signal ? await inspectPreparedImagesAsync(signal, project) : inspectPreparedImages(project);
  }
  const blocked = reports.flatMap((report) => [
    ...report.entries.flatMap((entry) => (entry.blockedBy ? [`${entry.directory}: ${entry.blockedBy}`] : [])),
    ...(report.builders?.entries ?? []).flatMap((entry) =>
      entry.blockedBy ? [`${entry.key}: ${entry.blockedBy}`] : [],
    ),
    ...(report.images?.entries ?? []).flatMap((entry) =>
      entry.blockedBy ? [`${entry.reference}: ${entry.blockedBy}`] : [],
    ),
    ...(report.images?.issues ?? []),
    ...(report.builders?.issues ?? []),
  ]);
  blocked.push(...references.issues);
  const gate = checkCoordinationDirectory(project);
  if (existsSync(gate)) blocked.push(gate);
  const combined: CacheReport = {
    storageRoot: first?.storageRoot ?? "",
    checkout: project,
    ...first,
    entries: reports.flatMap((report) => report.entries),
  };
  const available = cachePruneCandidates(combined, true);
  const space = cachePruneSpace(combined, available);
  const plan = {
    project,
    registration: JSON.stringify(projectRegistrySnapshot().atPath(project) ?? null),
    root,
    reports,
    blocked,
    bytes: space.filesystemBytes ?? undefined,
    footprintBytes: totalBytes([space.filesystemBytes ?? undefined, space.heldFilesystemBytes ?? undefined]),
    retainedBytes: space.heldFilesystemBytes ?? undefined,
    imageFootprintBytes: logicalImageBytes(combined.images?.entries ?? []),
    reclaimableImageBytes: space.imageReclaimableBytes,
    space,
  };
  return { ...plan, digest: identity(plan) };
}
/** Every invocation reconstructs and verifies the reviewed selection; failures keep registration intact. */
export async function applyProjectCachePlan(reviewed: ProjectCachePlan, remove = false): Promise<void> {
  const gate = checkCoordinationDirectory(reviewed.project);
  const owner = remove ? withToolCacheAdmission(() => acquireProcessLock(gate)) : undefined;
  if (remove && !owner)
    throw new StateConflict("Project checks are active or need recovery; registration was preserved");
  try {
    const current = await projectCachePlan(reviewed.project, reviewed.root);
    if (current.digest !== reviewed.digest)
      throw new StateConflict("Project caches changed; inspect a fresh cleanup plan");
    if (remove && current.blocked.some((path) => path !== gate))
      throw new StateConflict(`Project removal is blocked: ${current.blocked.join("; ")}`);
    for (const report of current.reports) {
      const candidates = cachePruneCandidates(report, true);
      // Explicitly retained entries are protected even though their reason is not a filesystem lock.
      candidates.entries = candidates.entries.filter((entry) => !entry.blockedBy);
      await pruneCache({
        report: candidates,
        root: existsSync(current.project) ? current.project : undefined,
        dependencies: true,
        apply: true,
      });
    }
    if (remove) {
      const remaining = await projectCachePlan(current.project);
      if (
        remaining.reports.some(
          (report) =>
            report.entries.length > 0 ||
            (report.builders?.entries.length ?? 0) > 0 ||
            (report.images?.entries.length ?? 0) > 0,
        )
      )
        throw new StateConflict("Project caches remain; registration was preserved");
      const name = projectRegistrySnapshot().atPath(current.project)?.name ?? basename(current.project);
      await withProjectRegistryWrite(() => {
        declineProject(current.project, name, current.registration);
      });
    }
  } finally {
    owner?.release();
  }
}

export function retiredCIRegistrations() {
  return projectRegistrySnapshot().projects.flatMap((entry) =>
    recoveredCICheckout(entry) ? [projectRetirement(entry.path, true)] : [],
  );
}

export function projectRetirement(path: string, temporary = false) {
  const project = canonicalProject(path);
  const entry = projectRegistrySnapshot().atPath(project);
  if (entry?.state !== "registered") throw new StateConflict("Select a registered checkout to retire");
  if (temporary && !recoveredCICheckout(entry))
    throw new StateConflict("No completed local CI recovery proves ownership of this checkout");
  const registration = JSON.stringify(entry);
  const digest = createHash("sha256")
    .update(JSON.stringify(temporary ? ["retire-ci", registration] : ["retire", registration]))
    .digest("hex");
  return { project, name: entry.name, registration, digest };
}

export async function retireProject(path: string, expected: string, temporary = false): Promise<void> {
  const reviewed = projectRetirement(path, temporary);
  if (expected !== reviewed.digest)
    throw new StateConflict("Project registration changed; inspect a fresh retirement plan");
  const gate = checkCoordinationDirectory(reviewed.project);
  const owner = withToolCacheAdmission(() => acquireProcessLock(gate));
  if (!owner) throw new StateConflict("Project checks are active or need recovery; registration was preserved");
  try {
    await withProjectRegistryWrite(() => {
      if (projectRetirement(path, temporary).digest !== expected)
        throw new StateConflict("Project registration changed; inspect a fresh retirement plan");
      declineProject(reviewed.project, reviewed.name, reviewed.registration);
    });
  } finally {
    owner.release();
  }
}
