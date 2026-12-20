import { mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { basename, join, resolve } from "node:path";
import {
  artifactHost,
  distinctArtifactBuilds,
  readArtifactCatalog,
  releasePackageRows,
  withArtifactTag,
  type ArtifactPlanEntry,
} from "../../artifacts/artifact-catalog.js";
import { artifactSourceRevision, FileArtifactBuilds, exportFileArtifact } from "../../artifacts/artifact-files.js";
import { InvalidInput, StateConflict } from "../../runtime/input-errors.js";
import { required } from "../../runtime/invariants.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { record, records, string } from "../../runtime/values.mjs";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readConfig, readProjects } from "../../projects/project-configuration.js";
import { parseReleaseVersion } from "../../artifacts/release-version.mjs";
import { acquireCIImage, ciPackageImageProfiles, restoreCIImage } from "./ci-images.js";
import { offlineInputs, offlineProfile } from "../../artifacts/offline-profiles.js";
import type { PreparedCIImage, HostedCIImage } from "./support/ci-image-contract.mjs";
import type { CIDestination } from "./ci-hosting.js";
import { installContainerTools } from "../../toolchains/native/native-tools.js";
import { errorMessage } from "./support/ci-results.mjs";
import { CILifecycle } from "./support/ci-lifecycle.mjs";

const resultName = "packages.json";

interface PackageEvidence {
  directory: string;
  manifestSha256: string;
}

export function readCIPackageEvidence(directory: string, revision: string): Map<string, PackageEvidence> {
  const report = record(
    JSON.parse(readBoundedFile(join(directory, resultName), 1024 * 1024, "CI package results").toString("utf8")),
    "Invalid CI package results",
  );
  if (report.version !== 1) throw new InvalidInput("Unsupported CI package results");
  if (report.rehearsal === true) throw new StateConflict("Local CI rehearsal results cannot be used for publication");
  if (report.revision !== revision) return new Map();
  const evidence = new Map<string, PackageEvidence>();
  for (const entry of records(report.packages, "Invalid CI package evidence")) {
    if (entry.status !== "verified") throw new StateConflict("CI package results contain unfinished verification");
    const recipe = string(entry.recipe, "Missing verified recipe");
    const checksum = string(entry.manifestSha256, "Missing verified manifest checksum");
    const source = string(entry.directory, "Missing verified package directory");
    if (
      !/^[a-f0-9]{64}$/.test(recipe) ||
      !/^[a-f0-9]{64}$/.test(checksum) ||
      source !== `artifact-${checksum}` ||
      evidence.has(recipe)
    )
      throw new StateConflict("Invalid or duplicate CI package evidence");
    evidence.set(recipe, { directory: source, manifestSha256: checksum });
  }
  return evidence;
}

function packageID({ profile, target, format, recipe, archive }: ArtifactPlanEntry): string {
  const suffix = archive && archive !== "tar.gz" && archive !== "zip" ? `.${archive}` : "";
  return `${profile}.${target}.${format}.${recipe}${suffix}`;
}

interface NativePackagePlatform {
  os: string;
  architecture: string;
  runner: string;
  paths: string[];
}

export interface CIPackageJob extends NativePackagePlatform {
  id: string;
  builder: ArtifactPlanEntry["builder"];
  abi?: string;
  packages: string[];
}

/** A profile alias cannot add a second build of the same recipe, target and format. */
export function plannedCIPackages(root: string, platforms?: ReadonlySet<string>) {
  const declared = releasePackageRows(readArtifactCatalog(root));
  const excluded = declared.flatMap((row) =>
    row.ciSkipReason ? [{ id: packageID(row), reason: row.ciSkipReason }] : [],
  );
  const selected = distinctArtifactBuilds(declared.filter((row) => !row.ciSkipReason)).map((row) => ({
    id: packageID(row),
    row,
  }));
  for (const { id, row } of selected) {
    if (row.workspace !== "host") throw new InvalidInput(`${id}: CI release packaging requires a host workspace`);
    if (platforms && !platforms.has(row.platform))
      throw new InvalidInput(`${id}: add a native ${row.platform} CI runner for this release package`);
  }
  return { selected, excluded };
}

/** Group formats sharing one project and builder while isolating independent store demands. */
export function ciPackageMatrix(root: string, native: readonly NativePackagePlatform[]) {
  const platforms = new Map(native.map((entry) => [`${entry.os}-${entry.architecture}`, entry]));
  const { selected, excluded } = plannedCIPackages(root, new Set(platforms.keys()));
  const owners = new Map(readProjects(root).map(({ id, path }) => [id, path]));
  const jobs = new Map<string, CIPackageJob>();
  for (const { id, row } of selected) {
    const platform = required(platforms.get(row.platform), "Package platform");
    const owner = row.definition.owner;
    const ownerPath = required(owners.get(owner), "Package owner");
    const executionPath = "path" in row.definition ? row.definition.path : undefined;
    const packagePath = executionPath ?? ownerPath;
    const path = platform.paths
      .filter(
        (path) => path === packagePath || (!executionPath && (path === "." || packagePath.startsWith(path + "/"))),
      )
      .sort((left, right) => right.length - left.length)[0];
    if (path === undefined)
      throw new InvalidInput(`${id}: add native ${row.platform} CI coverage for '${packagePath}'`);
    const subproject =
      executionPath && executionPath !== ownerPath
        ? "." + createHash("sha256").update(executionPath).digest("hex").slice(0, 12)
        : "";
    const key = `${owner}.${row.target}.${row.builder}${subproject}`;
    const job = jobs.get(key) ?? {
      id: key,
      os: platform.os,
      architecture: platform.architecture,
      runner: platform.runner,
      builder: row.builder,
      ...(row.requirements.abi ? { abi: row.requirements.abi } : {}),
      paths: [path],
      packages: [],
    };
    job.packages.push(id);
    jobs.set(key, job);
  }
  return { include: [...jobs.values()], excluded };
}

export async function prepareCIPackageImages(
  root: string,
  rows: readonly ArtifactPlanEntry[],
  supplied: readonly (PreparedCIImage | HostedCIImage)[] = [],
  destination?: CIDestination,
  requirePublished = false,
) {
  const profiles = ciPackageImageProfiles(root, rows);
  const images = new Map<ArtifactPlanEntry["builder"], PreparedCIImage>();
  const platform = artifactHost();
  for (const [builder, profile] of profiles) {
    const matches = supplied.filter((image) => image.profile === profile);
    const image = matches[0];
    if (image && "failure" in image)
      throw new StateConflict(`CI image ${image.profile} (${image.platform}): ${image.failure}`);
    if (
      matches.length > 1 ||
      (image && (image.platform !== platform || image.inputs !== offlineInputs(root, offlineProfile(root, profile))))
    )
      throw new StateConflict(`Prepared ${builder} package image does not match this source and target`);
    if (requirePublished && !image?.published)
      throw new StateConflict(`CI pipeline has no published image handoff for '${profile}' on ${platform}`);
    const acquired = image
      ? requirePublished || !("image" in image)
        ? await restoreCIImage(root, profile, image, destination)
        : image
      : await acquireCIImage(root, profile, destination);
    images.set(builder, acquired);
  }
  if (images.size) await installContainerTools(root);
  return images;
}

/** Run packaging on the target host using the normal artifact builder and verifier. */
export async function verifyCIPackages(
  root: string,
  ids: readonly string[],
  reports: string,
  tag?: string,
  options: {
    images?: (PreparedCIImage | HostedCIImage)[] | undefined;
    rehearsal?: boolean | undefined;
    destination?: CIDestination | undefined;
  } = {},
): Promise<void> {
  if (new Set(ids).size !== ids.length) throw new InvalidInput("Select distinct configured CI release packages");
  const { selected } = plannedCIPackages(root);
  const host = artifactHost();
  const requested = ids.length ? ids : selected.filter(({ row }) => row.platform === host).map(({ id }) => id);
  if (!requested.length) throw new InvalidInput(`No release packages are configured for ${host}`);
  const packages = requested.map((id) => {
    const entry = selected.find((candidate) => candidate.id === id);
    if (!entry) throw new InvalidInput(`Unknown CI release package '${id}'`);
    if (entry.row.platform !== host)
      throw new InvalidInput(`${id}: CI release verification requires a native ${entry.row.platform} host`);
    return entry;
  });
  const directory = resolve(root, reports);
  mkdirSync(directory, { recursive: true });
  const revision = artifactSourceRevision(root);
  const releaseTag = tag ? parseReleaseVersion(tag, readConfig(root).release?.versioning)?.tag : undefined;
  const result = join(directory, resultName);
  const outcomes = packages.map(({ id }) => ({ id, status: "pending" }));
  const save = () => {
    writeAtomic(
      result,
      JSON.stringify(
        {
          version: 1,
          revision,
          tag: releaseTag,
          ...(options.rehearsal ? { rehearsal: true } : {}),
          packages: outcomes,
        },
        null,
        2,
      ) + "\n",
    );
  };
  const failures: Error[] = [];
  const taggedPackages = packages.map(({ id, row }) => ({ id, row: withArtifactTag(row, releaseTag) }));
  const rows = taggedPackages.map(({ row }) => row);
  const images = await prepareCIPackageImages(
    root,
    rows,
    options.images,
    options.destination,
    !!options.images && !options.rehearsal,
  );
  const builds = new FileArtifactBuilds(root, rows, undefined, images);
  const lifecycle = new CILifecycle();
  try {
    save();
    for (const [builder, image] of images)
      writeAtomic(join(directory, `${builder}-image.json`), JSON.stringify(image, null, 2) + "\n");
    for (const [index, { id, row }] of taggedPackages.entries()) {
      await lifecycle.checkpoint();
      const outcome = required(outcomes[index], "CI package outcome");
      console.log(`Verify package ${id}`);
      try {
        const artifact = await builds.build(row);
        await lifecycle.checkpoint();
        if (
          revision &&
          (artifact.manifest.revision !== revision || artifact.manifest.verification?.revision !== revision)
        )
          throw new StateConflict(`${id}: source changed during CI package verification`);
        const exported = await exportFileArtifact(artifact, directory);
        Object.assign(outcome, {
          status: "verified",
          recipe: artifact.manifest.recipe,
          directory: basename(exported.directory),
          manifestSha256: exported.manifestSha256,
          sha256: artifact.manifest.sha256,
        });
      } catch (error) {
        await lifecycle.checkpoint();
        failures.push(new Error(id, { cause: error }));
        Object.assign(outcome, { status: "failed", error: errorMessage(error) });
      } finally {
        save();
      }
    }
  } finally {
    try {
      builds.close();
    } finally {
      lifecycle.close();
    }
  }
  if (failures.length) throw new AggregateError(failures, `CI release packages failed. Results at ${result}`);
}
