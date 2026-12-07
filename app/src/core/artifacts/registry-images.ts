import { acquireCommand } from "../toolchains/acquisition/network-command.mts";
import { acquisitionReason, AcquisitionReason } from "../toolchains/acquisition/network-retry.mts";
import { ciProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { describeError } from "../diagnostics/diagnostic-errors.mjs";
import { type ImageBuilder } from "../execution/ci/ci-hosting.js";
import {
  RegistryProvider,
  managedRegistryImages,
  revalidateManagedRegistryImage,
  deleteManagedRegistryImage,
  type RegistryManagement,
} from "./registry-management.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { existsSync } from "node:fs";
import { readConfig } from "../projects/project-configuration.js";
import { imageReference } from "./container-references.js";
import {
  imageDigest,
  imageHash as hash,
  imageProfileLock,
  imageProfileMaintenanceLock,
  parsePreparedTag,
  imageProtection,
  type RegistryImageReport,
  RegistryAvailability,
  type RegistryImageEntry,
} from "./image-contract.js";
export async function registryImageStatus(
  reference: string,
  signal?: AbortSignal,
): Promise<{
  state: Exclude<RegistryAvailability, "not configured">;
  detail?: string;
}> {
  if (!imageReference(reference)) throw new Error("Invalid registry image reference");
  try {
    const owner = ciProcessOwner();
    const manifest = JSON.parse(
      await acquireCommand("Inspect registry image", "docker", ["manifest", "inspect", reference], {
        capture: true,
        timeoutMs: 60_000,
        attemptTimeoutMs: 15_000,
        ...(signal ? { signal } : {}),
        ...(owner ? { owner } : {}),
      }),
    ) as { schemaVersion?: unknown; layers?: { mediaType?: string }[] };
    if (manifest.schemaVersion !== 2) throw new Error("Registry returned an unsupported image manifest");
    const encodings = new Set(
      manifest.layers?.map(({ mediaType }) =>
        mediaType?.endsWith("+zstd")
          ? "zstd"
          : mediaType?.endsWith("+gzip") || mediaType?.endsWith(".gzip")
            ? "gzip"
            : mediaType?.endsWith(".tar")
              ? "raw"
              : "unknown",
      ),
    );
    return {
      state: RegistryAvailability.Available,
      ...(encodings.size ? { detail: "Layers: " + [...encodings].join(", ") } : {}),
    };
  } catch (error) {
    signal?.throwIfAborted();
    const detail = describeError(error);
    return acquisitionReason(error) === AcquisitionReason.Missing
      ? { state: RegistryAvailability.Missing }
      : { state: RegistryAvailability.Unavailable, detail };
  }
}

/** Resolve the tag at the registry, independent of any local tags or repository digests. */
export async function registryImageDigest(reference: string, signal?: AbortSignal): Promise<string | undefined> {
  if (!imageReference(reference)) throw new Error("Invalid registry image reference");
  const owner = ciProcessOwner();
  let result: string;
  try {
    result = await acquireCommand(
      "Resolve registry image digest",
      "docker",
      ["buildx", "imagetools", "inspect", "--format", "{{json .Manifest.Digest}}", reference],
      {
        capture: true,
        timeoutMs: 60_000,
        attemptTimeoutMs: 15_000,
        ...(signal ? { signal } : {}),
        ...(owner ? { owner } : {}),
      },
    );
  } catch (error) {
    if (acquisitionReason(error) === AcquisitionReason.Missing) return undefined;
    throw error;
  }
  const digest: unknown = JSON.parse(result);
  if (typeof digest !== "string" || !imageDigest.test(digest))
    throw new Error(`Registry returned an invalid manifest digest for ${reference}`);
  return `${reference.slice(0, reference.lastIndexOf(":"))}@${digest}`;
}

function managementFor(root: string, repository: string): RegistryManagement {
  const explicit = readConfig(root).ci?.registry_management?.[repository];
  if (explicit && explicit.provider !== "none") return explicit;
  if (!explicit && repository.startsWith("ghcr.io/")) return { provider: RegistryProvider.GHCR, host: "github.com" };
  throw new Error("Image transport is supported; no registry management capability is configured for this repository");
}

/** Registry inventory is explicit and uses provider CLI authentication, separately from Docker transport. */
export async function inspectRegistryImages(root: string, signal?: AbortSignal): Promise<RegistryImageReport> {
  const owner = signal ? undefined : processCancellation();
  const active = signal ?? owner?.signal;
  if (!active) throw new Error("Registry inventory requires an operation owner");
  try {
    const report: RegistryImageReport = { location: "registry", entries: [], issues: [] };
    const repositories = new Map<string, Set<string>>();
    const config = readConfig(root);
    const declared = [
      ...(config.development?.profiles ?? []).flatMap((profile) =>
        profile.offline?.registry ? [{ name: profile.name, repository: profile.offline.registry }] : [],
      ),
      ...(config.ci?.destinations ?? []).flatMap((destination) =>
        Object.entries(destination.registries).flatMap(([builder, repository]) => {
          const name = config.ci?.images?.[builder as ImageBuilder];
          return name ? [{ name, repository }] : [];
        }),
      ),
    ];
    for (const { repository, name } of declared) {
      if (!repository) continue;
      const profiles = repositories.get(repository) ?? new Set<string>();
      profiles.add(name);
      repositories.set(repository, profiles);
    }
    for (const [repository, names] of repositories) {
      active.throwIfAborted();
      const profiles = [...names];
      const [profile] = profiles;
      if (!profile) continue;
      try {
        const management = managementFor(root, repository);
        const images = await managedRegistryImages(repository, management, active);
        for (const version of images) {
          const tags = version.tags;
          const prepared = tags.flatMap((tag) => {
            const parsed = parsePreparedTag(tag);
            return parsed ? [{ tag, ...parsed }] : [];
          });
          const first = prepared[0];
          if (!first) continue;
          report.entries.push({
            key: hash(`${management.provider}/${management.host}/${version.endpoint}`),
            checkout: root,
            profile,
            profiles,
            reference: `${repository}:${first.tag}`,
            image: version.image,
            bytes: 0,
            lock: imageProfileLock(root, profile, first.architecture),
            identity: version.identity,
            endpoint: version.endpoint,
            management,
            tags,
            created: version.created,
            ...imageProtection(
              tags.length !== prepared.length
                ? "unrelatedTags"
                : profiles.some(
                      (name) =>
                        existsSync(`${imageProfileMaintenanceLock(root, name)}.lock`) ||
                        prepared.some(({ architecture }) =>
                          existsSync(`${imageProfileLock(root, name, architecture)}.lock`),
                        ),
                    )
                  ? "locked"
                  : undefined,
            ),
          });
        }
      } catch (error) {
        active.throwIfAborted();
        report.issues.push(`${repository}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return report;
  } finally {
    owner?.close();
  }
}

export async function revalidateRegistryImage(entry: RegistryImageEntry, signal?: AbortSignal): Promise<void> {
  await revalidateManagedRegistryImage(entry.management, entry.endpoint, entry.identity, signal);
}

export async function deleteRegistryImage(entry: RegistryImageEntry, signal?: AbortSignal): Promise<void> {
  await deleteManagedRegistryImage(entry.management, entry.endpoint, signal);
}
