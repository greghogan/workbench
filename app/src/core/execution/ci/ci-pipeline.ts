import { compareOrdinal } from "../../runtime/invariants.js";
import { inputScopeMatcher } from "../checks/check-input-scope.js";
import { readChecks } from "../checks/check-configuration.js";
import { createHash } from "node:crypto";
import { projectPaths } from "../../projects/project-paths.js";
import { relative } from "node:path";
import { ciJobGroups, type CIJobGroup } from "./ci-job-plan.js";
import { plannedCIPackages } from "./ci-packages.js";
import { ciRequiredImages, resolveCIImage } from "./ci-images.js";
import type { CIImageFailure, HostedCIImage } from "./support/ci-image-contract.mjs";
import { withPublishedImageVerification } from "../../artifacts/oci-signatures.js";
import { processCancellation } from "../../runtime/owned-child.mjs";
import { mapWork } from "../checks/work-admission.mjs";
import { readGitTree } from "../../git/git-snapshot.js";
import { nativeToolVersionFiles } from "../../toolchains/native/native-assets.js";
import { redact, writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import type { CIDestination } from "./ci-hosting.js";
import { acquisitionFile } from "./ci-acquisition-files.js";
import { acquisitionRoles } from "../checks/check-roles.js";

export interface PreparedPipeline {
  images: ReadonlyMap<string, readonly HostedCIImage[]>;
  cacheKeys: ReadonlyMap<string, string>;
}

export async function resolveHostedPipelineImages(
  root: string,
  destination?: CIDestination,
  groups = ciJobGroups(root),
  packages = packageImageInputs(
    root,
    new Set(
      groups
        .filter(({ environment }) => environment === "native")
        .map(({ os, architecture }) => os + "-" + architecture),
    ),
  ),
): Promise<Map<string, HostedCIImage[]>> {
  const selections = ciRequiredImages(
    root,
    [...groups.flatMap(({ profile, architecture }) => (profile ? [{ profile, architecture }] : [])), ...packages],
    [],
  );
  const owner = processCancellation();
  try {
    const images = new Map<string, HostedCIImage[]>();
    const failed = (profile: string, architecture: string, error: unknown): CIImageFailure => {
      owner.signal.throwIfAborted();
      const platform = architecture === "arm64" ? "linux-arm64" : "linux-x64";
      const failure = redact(error instanceof Error ? error.message : String(error)).slice(0, 2048);
      writeDiagnosticText(`CI image ${profile} (${platform}): ${failure}`);
      return { profile, platform, failure };
    };
    let resolved: HostedCIImage[];
    try {
      resolved = !selections.length
        ? []
        : await withPublishedImageVerification(root, owner.signal, (verify) =>
            mapWork(selections, { capacity: 4, signal: owner.signal }, async ({ profile, architecture }) => {
              try {
                return await resolveCIImage(root, profile, architecture, destination, owner.signal, verify);
              } catch (error) {
                return failed(profile, architecture, error);
              }
            }),
          );
    } catch (error) {
      resolved = selections.map(({ profile, architecture }) => failed(profile, architecture, error));
    }
    for (const image of resolved) {
      const platform = images.get(image.platform) ?? [];
      platform.push(image);
      images.set(image.platform, platform);
    }
    return images;
  } finally {
    owner.close();
  }
}

function packageImageInputs(root: string, platforms: ReadonlySet<string>) {
  const packages = plannedCIPackages(root, platforms).selected.map(({ row }) => row);
  return ciRequiredImages(root, [], packages);
}

export async function preparePipeline(
  root: string,
  context: { groups: CIJobGroup[]; bootstrap: string[]; packagePlatforms: ReadonlySet<string> },
  destination: CIDestination,
): Promise<PreparedPipeline> {
  const packageProfiles = packageImageInputs(root, context.packagePlatforms);
  const images = await resolveHostedPipelineImages(root, destination, context.groups, packageProfiles);
  // Hosted caches contain downloads and tools; the verified source receipt still binds the complete tree.
  const tree = [...readGitTree(root, "HEAD")];
  const checks = readChecks(root);
  const acquisitionByRoot = new Map<string, typeof checks>();
  for (const check of checks) {
    if (!acquisitionRoles.includes(check.role)) continue;
    const path = relative(root, check.directory).replaceAll("\\", "/") || ".";
    const preparation = acquisitionByRoot.get(path);
    if (preparation) preparation.push(check);
    else acquisitionByRoot.set(path, [check]);
  }
  const inputsFor = (group: CIJobGroup) => {
    const selected = new Set(group.targets.map(({ path }) => path));
    const preparation = [...selected].flatMap((path) => acquisitionByRoot.get(path) ?? []);
    const within = inputScopeMatcher([...selected]);
    const scoped = inputScopeMatcher(preparation.flatMap((check) => check.inputs?.paths ?? []));
    const fallback = inputScopeMatcher(
      [...selected].filter(
        (path) => !acquisitionByRoot.get(path)?.length || acquisitionByRoot.get(path)?.some((check) => !check.inputs),
      ),
    );
    return tree.flatMap(([path, { mode, oid }]) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const fallbackManifest = fallback(path) && acquisitionFile(path, name);
      return scoped(path) ||
        fallbackManifest ||
        ((within(path) || path === name) && nativeToolVersionFiles.some((file) => file === name)) ||
        path.startsWith("scripts/keys/") ||
        (within(path) && /\/workbench\/[^/]+\.toml$/.test(path)) ||
        path === projectPaths.config ||
        path === projectPaths.automation ||
        path === projectPaths.profiles ||
        path === projectPaths.projects ||
        /^scripts\/(?:native-assets|bootstrap-tools|package-managers)\.json$/.test(path) ||
        /^app\/src\/core\/toolchains\/(?:acquisition\/|native\/)/.test(path)
        ? [[path, mode, oid]]
        : [];
    });
  };
  const cacheKeys = new Map(
    context.groups.map((group) => [
      group.id,
      createHash("sha256")
        .update(
          JSON.stringify([
            "ci-acquisition-v3",
            group.id,
            context.bootstrap,
            inputsFor(group),
            hostedImageInputs(images.get(group.os + "-" + group.architecture) ?? [], group, packageProfiles),
          ]),
        )
        .digest("hex"),
    ]),
  );
  return { images, cacheKeys };
}

/** Publication still validates every image. A download cache only depends
 * on images used by this group's checks and assigned package operations. */
export function hostedImageInputs(
  images: readonly HostedCIImage[],
  group: Pick<CIJobGroup, "environment" | "profile" | "architecture">,
  packages: readonly { profile: string; architecture: string }[],
) {
  const profiles = new Set([group.profile]);
  if (group.environment === "native")
    for (const image of packages) if (image.architecture === group.architecture) profiles.add(image.profile);
  return images
    .filter((image) => profiles.has(image.profile) && !("failure" in image))
    .sort((a, b) => compareOrdinal(a.profile, b.profile));
}
