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
import {
  ImageSignatureError,
  verifyPublishedImage,
  withPublishedImageVerification,
} from "../../artifacts/oci-signatures.js";
import type { ComponentIdentity } from "../../artifacts/component-manifests.js";
import { hasPublisherSigningPolicy } from "../../artifacts/publisher-signatures.mts";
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
    const immutable = preserveLocalTag || hasPublisherSigningPolicy(root);
    const published = immutable ? await registryImageDigest(reference, lifecycle.signal) : undefined;
    if (immutable && !published) throw new Error(`Required CI image is not published: ${reference}`);
    const platform = process.arch === "x64" ? "linux-x64" : "linux-arm64";
    if (published)
      await verifyPublishedImage(
        root,
        published,
        {
          profile: name,
          inputs,
          target: platform,
          kind: profile.offline.kind ?? "development",
        },
        lifecycle.signal,
      );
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
        platform,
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
  verify = (reference: string, identity: ComponentIdentity) => verifyPublishedImage(root, reference, identity, signal),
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
  await verify(published, {
    profile: name,
    inputs,
    target: `linux-${architecture}`,
    kind: profile.offline.kind ?? "development",
  });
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

export interface CIImageDemand {
  profile: string;
  architecture: string;
}

/** Both CI paths resolve the same managed package inputs and deduplicate them across phases. */
export function ciRequiredImages(
  root: string,
  checks: readonly CIImageDemand[],
  packages: readonly ArtifactPlanEntry[],
  profiles = ciPackageImageProfiles(root, packages),
) {
  const demands = [...checks];
  for (const { builder, platform } of packages) {
    if (builder === "native") continue;
    const profile = profiles.get(builder);
    if (profile) demands.push({ profile, architecture: platform.slice("linux-".length) });
  }
  return [...new Map(demands.map((image) => [JSON.stringify([image.profile, image.architecture]), image])).values()];
}

/** Check published image manifests required by source checks, release packaging, and tagged releases. */
export async function verifyCIImages(root: string, remote?: string, url?: string): Promise<void> {
  const configured: Partial<Record<string, string>> = readConfig(root).ci?.images ?? {};
  const targets = Object.keys(configured).length ? ciTargets(root) : [];
  const checks: CIImageDemand[] = [];
  for (const target of targets) {
    if (target.os !== "linux") continue;
    const builder = target.environment === "nix-docker" ? "nix" : target.environment;
    const name = configured[builder];
    if (!name) continue;
    checks.push({ profile: name, architecture: target.architecture });
  }
  const catalog = readArtifactCatalog(root);
  const packages = releasePackageRows(catalog).filter((row) => !row.ciSkipReason);
  const tag = catalog.publication.tag;
  if (tag)
    packages.push(
      ...releasePackageRows(catalog, { profiles: tag.profiles, targets: tag.targets.map(({ name }) => name) }),
    );
  const selections = ciRequiredImages(root, checks, packages);
  if (!selections.length) return;
  const references = new Map<string, { label: string; identity: ComponentIdentity }>();
  const destinations = pushCIDestinations(root, remote, url);
  for (const { profile: name, architecture } of selections) {
    const profile = offlineProfile(root, name);
    const inputs = offlineInputs(root, profile, architecture);
    const base = imageReferenceForInputs(root, profile, inputs, architecture);
    for (const destination of destinations) {
      if (!profile.offline.registry && !destination?.registries[profile.builder])
        throw new Error(`Prepared CI profile '${name}' requires a published registry image`);
      const reference = destinationReference(base, profile.builder, destination);
      references.set(reference, {
        label: `${destination ? destination.remote + "/" : ""}${name} (linux-${architecture})`,
        identity: {
          profile: name,
          inputs,
          target: `linux-${architecture}`,
          kind: profile.offline.kind ?? "development",
        },
      });
    }
  }
  const cancellation = processCancellation();
  const signing = hasPublisherSigningPolicy(root);
  let results;
  try {
    results = await withPublishedImageVerification(root, cancellation.signal, (verify) =>
      mapWork(
        [...references],
        { capacity: 4, signal: cancellation.signal },
        async ([reference, { label, identity }]) => {
          const signal = cancellation.signal;
          const status = async () => {
            if (!signing) return registryImageStatus(reference, signal);
            try {
              const published = await registryImageDigest(reference, signal);
              if (!published) return { state: "missing" as const };
              await verify(published, identity);
              return { state: "available" as const };
            } catch (error) {
              signal.throwIfAborted();
              return {
                state:
                  error instanceof ImageSignatureError
                    ? (`signature-${error.kind}` as const)
                    : ("unavailable" as const),
                detail: error instanceof Error ? error.message : String(error),
              };
            }
          };
          return { reference, label, status: await status() };
        },
      ),
    );
  } finally {
    cancellation.close();
  }
  const failures = results.filter(({ status }) => status.state !== RegistryAvailability.Available);
  if (failures.length) {
    const missing = failures.filter(({ status }) => status.state === RegistryAvailability.Missing);
    const unavailable = failures.filter(({ status }) => status.state === RegistryAvailability.Unavailable);
    const unsigned = failures.filter(({ status }) => status.state === "signature-missing");
    const invalid = failures.filter(({ status }) => status.state === "signature-invalid");
    throw new UserFacingError(
      formatDiagnosticSections({
        summary: "Required CI images are unavailable.",
        groups: [
          { heading: "Not published", items: missing.map(({ label }) => label) },
          { heading: "Publisher signature missing", items: unsigned.map(({ label }) => label) },
          { heading: "Publisher signature invalid", items: invalid.map(({ label }) => label) },
          { heading: "Registry check failed", items: unavailable.map(({ label }) => label) },
        ],
        next: [
          ...(missing.length
            ? [
                "Prepare and publish the listed targets. See workbench development publish --help for architecture and destination options.",
              ]
            : []),
          ...(unsigned.length || invalid.length
            ? ["Publish valid signatures for the listed image digests, then retry."]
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
    await verifyPublishedImage(
      root,
      expected.published,
      {
        profile: name,
        inputs,
        target: expected.platform,
        kind: profile.offline.kind ?? "development",
      },
      lifecycle.signal,
    );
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
