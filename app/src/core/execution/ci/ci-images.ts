import { acquireRegistryImage } from "../../toolchains/acquisition/image-acquisition.mts";
import { UserFacingError, formatDiagnosticSections } from "../../diagnostics/diagnostics.mjs";
import { mapWork } from "../checks/work-admission.mjs";
import { processCancellation } from "../../runtime/owned-child.mjs";
import { record, string, strings } from "../../runtime/values.mjs";
import { imageDigest, RegistryAvailability } from "../../artifacts/image-contract.js";
import { readArtifactCatalog, releasePackageRows, type ArtifactPlanEntry } from "../../artifacts/artifact-catalog.js";
import { executeCI, CILifecycle } from "./support/ci-lifecycle.mjs";
import { offlineProfile, offlineInputs, imageReferenceForInputs } from "../../artifacts/offline-profiles.js";
import { readConfig } from "../../projects/project-configuration.js";
import { InvalidInput } from "../../runtime/input-errors.js";
import { ciTargets } from "./ci-targets.js";
import { registryImageDigest, registryImageStatus } from "../../artifacts/registry-images.js";
import { pushCIDestinations } from "./ci-destinations.js";
import type { CIDestination } from "./ci-hosting.js";

import { readAcquiredCIImage, readPublishedCIImage, type AcquiredCIImage } from "./support/ci-image-contract.mjs";

/** Check the actual image before it can execute, independently of a mutable registry tag. */
export function checkedCIImage(
  value: unknown,
  expected: Pick<AcquiredCIImage, "profile" | "platform" | "inputs" | "reference"> &
    Partial<Pick<AcquiredCIImage, "published">>,
  builder: string,
): AcquiredCIImage {
  const image = record(value, "Invalid CI image inspection"),
    config = record(image.Config, "Missing CI image configuration"),
    labels = record(config.Labels, "Missing prepared-image input labels"),
    architecture = expected.platform === "linux-x64" ? "amd64" : "arm64";
  const id = string(image.Id, "Missing CI image identity");
  if (
    image.Os !== "linux" ||
    image.Architecture !== architecture ||
    !imageDigest.test(id) ||
    labels["org.workbench.inputs"] !== expected.inputs ||
    labels["org.workbench.builder"] !== builder ||
    Object.keys(record(config.Volumes ?? {}, "Invalid image volumes")).length
  )
    throw new Error("CI image identity, native platform, or declared inputs do not match this revision");
  const repository = expected.reference.slice(0, expected.reference.lastIndexOf(":"));
  const published = strings(image.RepoDigests ?? [], "Invalid registry image identities").find((digest) =>
    expected.published
      ? digest === expected.published
      : digest.startsWith(repository + "@") && imageDigest.test(digest.slice(repository.length + 1)),
  );
  if (!published) throw new Error("Acquired CI image has no immutable registry identity");
  return readAcquiredCIImage({ version: 1, ...expected, image: id, ...(published ? { published } : {}) });
}

/** Acquire inputs for a fresh CI gate; standalone preparation retains its own offline verification. */
export function ciImageReference(
  root: string,
  name: string,
  architecture: string,
  destination?: CIDestination,
): string {
  const profile = offlineProfile(root, name);
  return destinationReference(
    imageReferenceForInputs(root, profile, offlineInputs(root, profile, architecture), architecture),
    profile.builder,
    destination,
  );
}
function destinationReference(
  reference: string,
  builder: "native" | "nix" | "guix",
  destination?: CIDestination,
): string {
  const registry = destination?.registries[builder];
  return registry ? `${registry}:${reference.slice(reference.lastIndexOf(":") + 1)}` : reference;
}

export async function acquireCIImage(
  root: string,
  name: string,
  destination?: CIDestination,
  preserveLocalTag = false,
): Promise<AcquiredCIImage> {
  if (process.platform !== "linux" || !["x64", "arm64"].includes(process.arch))
    throw new Error("Prepared CI images require native Linux x64 or ARM64");
  const lifecycle = new CILifecycle();
  try {
    const profile = offlineProfile(root, name),
      inputs = offlineInputs(root, profile),
      reference = destinationReference(imageReferenceForInputs(root, profile, inputs), profile.builder, destination);
    await lifecycle.checkpoint();
    if (!profile.offline.registry && !destination?.registries[profile.builder])
      throw new Error("CI requires a configured image registry");
    const published = preserveLocalTag ? await registryImageDigest(reference) : undefined;
    if (preserveLocalTag && !published) throw new Error(`Required CI image is not published: ${reference}`);
    const source = published ?? reference;
    await acquireRegistryImage(source, {
      platform: `linux/${process.arch === "x64" ? "amd64" : "arm64"}`,
      profile: name,
    });
    await lifecycle.checkpoint();
    const inspected: unknown = JSON.parse(
      await executeCI("docker", ["image", "inspect", "--format", "{{json .}}", source], { capture: true }),
    );
    const result = checkedCIImage(
      inspected,
      {
        profile: name,
        platform: process.arch === "x64" ? "linux-x64" : "linux-arm64",
        inputs,
        reference,
        ...(published ? { published } : {}),
      },
      profile.builder,
    );
    if (offlineInputs(root, offlineProfile(root, name)) !== inputs)
      throw new Error("Prepared-image inputs changed during CI acquisition");
    await lifecycle.checkpoint();
    return result;
  } finally {
    lifecycle.close();
  }
}

/** Prepare the immutable registry handoff. The executing runner checks the platform and labels after pulling. */
export async function resolveCIImage(
  root: string,
  name: string,
  architecture: string,
  destination: CIDestination | undefined,
  signal: AbortSignal,
) {
  if (architecture !== "x64" && architecture !== "arm64") throw new Error("Unsupported CI image architecture");
  const profile = offlineProfile(root, name);
  if (!profile.offline.registry && !destination?.registries[profile.builder])
    throw new Error(`CI profile '${name}' requires a configured registry`);
  const inputs = offlineInputs(root, profile, architecture);
  const reference = destinationReference(
    imageReferenceForInputs(root, profile, inputs, architecture),
    profile.builder,
    destination,
  );
  const published = await registryImageDigest(reference, signal);
  if (!published) throw new Error(`Required CI image is not published: ${reference}`);
  return readPublishedCIImage({
    version: 1,
    profile: name,
    platform: `linux-${architecture}`,
    inputs,
    reference,
    published,
  });
}

export function ciPackageImageProfiles(root: string, rows: readonly ArtifactPlanEntry[]) {
  const profiles = new Map<"nix" | "guix", string>();
  for (const { builder } of rows) {
    if (builder === "native" || profiles.has(builder)) continue;
    const name = readConfig(root).ci?.images?.[builder];
    if (!name) throw new InvalidInput(`${builder} CI release packaging requires ci.images.${builder}`);
    const profile = offlineProfile(root, name);
    if (profile.builder !== builder || profile.offline.kind !== "toolchain")
      throw new InvalidInput(`ci.images.${builder} must select a ${builder} toolchain image for release packaging`);
    profiles.set(builder, name);
  }
  return profiles;
}

/** Check published image manifests required by source checks, release packaging, and tagged releases. */
export async function verifyCIImages(root: string, remote?: string, url?: string): Promise<void> {
  const configured: Partial<Record<string, string>> = readConfig(root).ci?.images ?? {};
  const targets = Object.keys(configured).length ? ciTargets(root) : [];
  const selections = new Map<string, { name: string; architecture: string }>();
  for (const target of targets) {
    if (target.os !== "linux") continue;
    const builder = target.environment === "nix-docker" ? "nix" : target.environment;
    const name = configured[builder];
    if (!name) continue;
    selections.set(`${name}/${target.architecture}`, { name, architecture: target.architecture });
  }
  const catalog = readArtifactCatalog(root);
  const packages = releasePackageRows(catalog).filter((row) => !row.ciSkipReason);
  const tag = catalog.publication.tag;
  if (tag)
    packages.push(
      ...releasePackageRows(catalog, { profiles: tag.profiles, targets: tag.targets.map(({ name }) => name) }),
    );
  const packageProfiles = ciPackageImageProfiles(root, packages);
  for (const { builder, platform } of packages) {
    const name = builder === "native" ? undefined : packageProfiles.get(builder);
    if (!name) continue;
    const architecture = platform.slice("linux-".length);
    selections.set(`${name}/${architecture}`, { name, architecture });
  }
  if (!selections.size) return;
  const references = new Map<string, string>();
  const destinations = pushCIDestinations(root, remote, url);
  for (const { name, architecture } of selections.values()) {
    const profile = offlineProfile(root, name);
    const base = imageReferenceForInputs(root, profile, offlineInputs(root, profile, architecture), architecture);
    for (const destination of destinations) {
      if (!profile.offline.registry && !destination?.registries[profile.builder])
        throw new Error(`Prepared CI profile '${name}' requires a published registry image`);
      const reference = destinationReference(base, profile.builder, destination);
      references.set(reference, `${destination ? destination.remote + "/" : ""}${name} (linux-${architecture})`);
    }
  }
  const cancellation = processCancellation();
  let results;
  try {
    results = await mapWork(
      [...references],
      { capacity: 4, signal: cancellation.signal },
      async ([reference, label]) => ({
        reference,
        label,
        status: await registryImageStatus(reference, cancellation.signal),
      }),
    );
  } finally {
    cancellation.close();
  }
  const failures = results.filter(({ status }) => status.state !== RegistryAvailability.Available);
  if (failures.length) {
    const missing = failures.filter(({ status }) => status.state === RegistryAvailability.Missing);
    const unavailable = failures.filter(({ status }) => status.state === RegistryAvailability.Unavailable);
    throw new UserFacingError(
      formatDiagnosticSections({
        summary: "Required CI images are unavailable.",
        groups: [
          { heading: "Not published", items: missing.map(({ label }) => label) },
          { heading: "Registry check failed", items: unavailable.map(({ label }) => label) },
        ],
        next: [
          ...(missing.length
            ? [
                "Prepare and publish the listed targets. See workbench development publish --help for architecture and destination options.",
              ]
            : []),
          ...(unavailable.length ? ["Check registry connectivity and authentication, then retry."] : []),
        ].join("\n\n"),
      }),
      {
        cause: new AggregateError(
          failures.map(
            ({ reference, label, status }) =>
              new Error(`${label}: ${status.state}\n${reference}${status.detail ? `\n${status.detail}` : ""}`),
          ),
          "Prepared CI image availability failed",
        ),
      },
    );
  }
  console.log(`Published prepared CI images available (${String(references.size)}).`);
}

/** Restore a preparation handoff by immutable registry digest and recheck current input labels. */
export async function restoreCIImage(
  root: string,
  name: string,
  value: unknown,
  destination?: CIDestination,
): Promise<AcquiredCIImage> {
  const lifecycle = new CILifecycle();
  try {
    await lifecycle.checkpoint();
    const expected = readPublishedCIImage(value);
    const profile = offlineProfile(root, name),
      inputs = offlineInputs(root, profile);
    const reference = destinationReference(
      imageReferenceForInputs(root, profile, inputs),
      profile.builder,
      destination,
    );
    if (
      expected.profile !== name ||
      expected.inputs !== inputs ||
      expected.reference !== reference ||
      expected.platform !== `linux-${process.arch}`
    )
      throw new Error("Prepared CI image handoff does not match current inputs");
    await acquireRegistryImage(expected.published, { profile: name });
    await lifecycle.checkpoint();
    const inspected: unknown = JSON.parse(
      await executeCI("docker", ["image", "inspect", "--format", "{{json .}}", expected.published], { capture: true }),
    );
    const actual = checkedCIImage(inspected, expected, profile.builder);
    if (offlineInputs(root, offlineProfile(root, name)) !== inputs)
      throw new Error("Prepared-image inputs changed during CI acquisition");
    await lifecycle.checkpoint();
    return actual;
  } finally {
    lifecycle.close();
  }
}
