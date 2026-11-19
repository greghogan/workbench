import { imageCheckoutHolders, logicalImageBytes } from "../artifacts/image-contract.js";
import { formatBytes, totalBytes } from "../runtime/byte-size.js";
import type { CacheReport } from "./build-cache.js";

export interface HeldCache {
  resource: string;
  owners: string[];
  reason: string;
  bytes: number | null;
}

/** Logical image sizes and shared stores cannot be added to filesystem cleanup estimates. */
export function cachePruneSpace(report: CacheReport, selected: CacheReport) {
  const files = (part: CacheReport) => [
    ...part.entries.map((entry) => ({ path: entry.directory, bytes: entry.bytes })),
    ...(part.tools?.entries ?? []).map((entry) => ({ path: entry.directory, bytes: entry.bytes })),
    ...(part.builders?.entries ?? [])
      .filter((entry) => entry.builder === "buildkit")
      .map((entry) => ({ path: entry.key, bytes: entry.bytes })),
  ];
  const selectedFiles = files(selected);
  const selectedPaths = new Set(selectedFiles.map((entry) => entry.path));
  const filesystemBytes = totalBytes(selectedFiles.map((entry) => entry.bytes)) ?? null;
  const heldFilesystemBytes =
    totalBytes(
      files(report)
        .filter((entry) => !selectedPaths.has(entry.path))
        .map((entry) => entry.bytes),
    ) ?? null;
  const images = report.images?.location === "local" ? report.images.entries : [];
  const selectedImages = selected.images?.location === "local" ? selected.images.entries : [];
  const selectedTags = new Set(selectedImages.map((entry) => entry.reference));
  const held: HeldCache[] = [];
  const heldTags = new Set<string>();
  for (const entry of images) {
    const aliases = (entry.otherTags ?? []).filter((tag) => !selectedTags.has(tag));
    if ((selectedTags.has(entry.reference) && !aliases.length) || heldTags.has(entry.reference)) continue;
    heldTags.add(entry.reference);
    held.push({
      resource: entry.reference,
      owners: [...imageCheckoutHolders(entry), ...aliases],
      reason: entry.blockedBy ?? (aliases.length ? "image retained by another tag" : "tag outside selection"),
      bytes: entry.bytes,
    });
  }
  for (const entry of report.builders?.entries ?? []) {
    if (entry.builder === "buildkit" || (!entry.blockedBy && entry.cleanup?.release !== "archive")) continue;
    held.push({
      resource: entry.label ?? entry.key,
      owners: entry.holders ?? (entry.checkout ? [entry.checkout] : []),
      reason: entry.blockedBy ?? "staging archive can be released while the profile remains pinned",
      bytes: entry.bytes ?? null,
    });
  }
  for (const entry of report.tools?.entries ?? []) {
    if (selectedPaths.has(entry.directory) || !entry.protections.length) continue;
    held.push({
      resource: entry.directory,
      owners: [
        ...new Set(
          entry.protections.flatMap((p) => ("project" in p ? [p.project] : "directory" in p ? [p.directory] : [])),
        ),
      ],
      reason: entry.protections.map((p) => p.reason).join(", "),
      bytes: entry.bytes ?? null,
    });
  }
  const imageBytes =
    report.images?.issues.length ||
    selectedImages.some((entry) => !(entry.otherTags ?? []).some((tag) => !selectedTags.has(tag)))
      ? null
      : 0;
  const managedCleanup = selected.builders?.entries.some((entry) => entry.cleanup);
  return {
    filesystemBytes,
    heldFilesystemBytes,
    selectedImageFootprintBytes: logicalImageBytes(selectedImages),
    heldImageFootprintBytes: report.images?.issues.length
      ? null
      : logicalImageBytes(images.filter((entry) => heldTags.has(entry.reference))),
    imageReclaimableBytes: imageBytes,
    reclaimableBytes:
      imageBytes === null || managedCleanup || report.builders?.issues.length || report.tools?.issues.length
        ? null
        : filesystemBytes,
    held,
  };
}

export type CachePruneSpace = ReturnType<typeof cachePruneSpace>;

export function cacheSpaceLines(space: CachePruneSpace): string[] {
  const size = (value: number | null) => (value === null ? "unknown" : formatBytes(value));
  return [
    `Estimated filesystem cleanup: ${size(space.filesystemBytes)}. Filesystem storage retained: ${size(space.heldFilesystemBytes)}.`,
    ...(space.selectedImageFootprintBytes || space.heldImageFootprintBytes
      ? [
          `Logical image footprints: ${size(space.selectedImageFootprintBytes)} selected, ${size(space.heldImageFootprintBytes)} held. Footprints can overlap.`,
        ]
      : []),
    ...(space.reclaimableBytes === null && space.filesystemBytes !== null
      ? ["Total reclaimable space is unknown."]
      : []),
    ...space.held.map(
      (entry) =>
        `${entry.resource} · ${entry.bytes === null ? "" : size(entry.bytes) + " footprint · "}${entry.reason}${entry.owners.length ? ` · held by ${entry.owners.join(", ")}` : ""}`,
    ),
  ];
}
