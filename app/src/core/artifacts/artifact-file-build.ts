import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { type FileArtifactManifest } from "./artifact-manifest.mjs";
import { imageHash } from "./image-contract.js";
import { manifestOutput, validatePayload } from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { createOwnedScratch, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import type { PreparedCIImage } from "../execution/ci/support/ci-image-contract.mjs";
import {
  preparedInputArchive,
  artifactFileName,
  recipeKey,
  artifactSourceRevision,
  resolveFileRecipe,
  inputKey,
  artifactStorage,
  cachePath,
  requireLocalHost,
  runRecipe,
} from "./artifact-recipe.js";
import {
  readManifest,
  discardStaleVerification,
  payloadManifest,
  verifyPayload,
  type FileArtifact,
} from "./artifact-payload-state.js";
import { maintainFileArtifactCache } from "./artifact-retention.js";

function sharedReleaseRecipe(row: ArtifactPlanEntry, toolchain: string | undefined) {
  const recipe = row.definition;
  if (
    row.kind === "release" &&
    row.archive &&
    "package" in recipe &&
    !recipe.package.file &&
    !recipe.build.some((argument) => argument.includes("{format}"))
  )
    return recipeKey({ ...row, archive: undefined }, toolchain);
  return undefined;
}

/** Share a prepared package only within one build request and only across encodings of the same inputs. */
export class FileArtifactBuilds {
  private readonly packages = new Map<string, { remaining: number; cached?: { key: string; scratch: OwnedScratch } }>();

  constructor(
    private readonly root: string,
    rows: readonly ArtifactPlanEntry[],
    private readonly toolchain?: string,
    private readonly preparedImages?: ReadonlyMap<ArtifactPlanEntry["builder"], PreparedCIImage>,
  ) {
    const recipes = new Map<string, { formats: Set<ArtifactPlanEntry["archive"]>; count: number }>();
    for (const row of rows) {
      const key = sharedReleaseRecipe(row, toolchain);
      if (key === undefined) continue;
      const recipe = recipes.get(key) ?? { formats: new Set(), count: 0 };
      recipe.formats.add(row.archive);
      recipe.count++;
      recipes.set(key, recipe);
    }
    for (const [key, recipe] of recipes)
      if (recipe.formats.size > 1) this.packages.set(key, { remaining: recipe.count });
  }

  async build(row: ArtifactPlanEntry, beforeVerification = false): Promise<FileArtifact> {
    const recipe = sharedReleaseRecipe(row, this.toolchain);
    const group = recipe === undefined ? undefined : this.packages.get(recipe);
    const clear = () => {
      group?.cached?.scratch.release();
      if (group) delete group.cached;
    };
    try {
      return await buildFileArtifact(
        this.root,
        row,
        this.toolchain,
        beforeVerification,
        (revision) => {
          if (!group) return undefined;
          const key = inputKey(this.root, { ...row, archive: undefined }, this.toolchain, revision);
          if (group.cached?.key !== key) {
            clear();
            group.cached = { key, scratch: createOwnedScratch(artifactStorage(this.root), "release-build") };
          }
          return join(group.cached.scratch.directory, "package");
        },
        this.preparedImages?.get(row.builder),
      );
    } catch (error) {
      clear();
      throw error;
    } finally {
      if (group && --group.remaining === 0) {
        clear();
        if (recipe !== undefined) this.packages.delete(recipe);
      }
    }
  }

  close(): void {
    for (const group of this.packages.values()) group.cached?.scratch.release();
    this.packages.clear();
  }
}

export async function buildFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  beforeVerification = false,
  sharedDirectory?: (revision: string | null) => string | undefined,
  preparedImage?: PreparedCIImage,
): Promise<FileArtifact> {
  requireLocalHost(row);
  if (row.workspace !== "host") throw new InvalidInput(`${row.profile}: file recipes require a host workspace`);
  artifactFileName(row);
  const revision = artifactSourceRevision(root);
  const selected = resolveFileRecipe(root, row);
  const sourceInputs = inputKey(root, row, toolchain, revision, undefined, selected);
  const inputs = preparedImage ? imageHash(JSON.stringify([sourceInputs, preparedImage.image])) : sourceInputs;
  const directory = cachePath(root, inputs);
  mkdirSync(resolve(directory, ".."), { recursive: true, mode: 0o700 });
  return withCacheWriter(directory, async (publish) => {
    if (existsSync(directory)) {
      const manifest = readManifest(directory, row, toolchain);
      if (manifest.inputs !== inputs) throw new StateConflict("Artifact cache belongs to a different input generation");
      validatePayload(directory, manifest);
      discardStaleVerification(root, manifest, row);
      const needsVerification =
        preparedInputArchive(row) ||
        !manifest.verification ||
        (row.kind === "release" && manifest.verification.revision !== revision);
      const result = {
        generation: inputs,
        directory,
        manifest:
          !beforeVerification && needsVerification
            ? await verifyPayload(root, row, directory, manifest, toolchain)
            : manifest,
      };
      if (!beforeVerification) await maintainFileArtifactCache(root, row, result, toolchain);
      return result;
    }
    let manifest: FileArtifactManifest | undefined;
    await publish(
      async (stage) => {
        const packed = await runRecipe(root, row, "build", stage, {
          toolchain,
          selected,
          expectedInputs: sourceInputs,
          sharedPackage: sharedDirectory?.(revision),
          preparedImage,
        });
        if (inputKey(root, row, toolchain) !== sourceInputs)
          throw new StateConflict("Artifact inputs changed during the build");
        manifest = payloadManifest(stage, row, inputs, revision, toolchain, packed);
        if (!beforeVerification) manifest = await verifyPayload(root, row, stage, manifest, toolchain);
        else manifestOutput(stage, manifest);
      },
      { mode: "create", externalWriters: true },
    );
    if (!manifest) throw new Error("Artifact preparation did not retain a manifest");
    const result = { generation: inputs, directory, manifest };
    await maintainFileArtifactCache(root, row, result, toolchain);
    return result;
  });
}
