import { existsSync, lstatSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import {
  artifactDigest as digest,
  artifactManifestValue as manifestValue,
  type FileArtifactManifest,
} from "./artifact-manifest.mjs";
import { imageHash } from "./image-contract.js";
import { manifestBytes, transferArtifactPayload } from "./artifact-file-payload.js";
import { type ArtifactPlanEntry } from "./artifact-catalog.js";
import { ownedPath } from "../runtime/paths.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { gitRevision } from "../git/refs.js";
import { required } from "../runtime/invariants.js";
import {
  digestPattern,
  sourceFileReader,
  recipeSourcePaths,
  recipeKey,
  artifactSourceRevision,
  inputKey,
  cachePath,
  decodeManifest,
  requireLocalHost,
  verifierKey,
} from "./artifact-recipe.js";
import {
  readManifest,
  discardStaleVerification,
  verifyPayload,
  type FileArtifact,
  type FileArtifactState,
} from "./artifact-payload-state.js";
import { maintainFileArtifactCache } from "./artifact-retention.js";

function observeArtifactInputs(root: string, rows: readonly ArtifactPlanEntry[]) {
  let head: string | undefined;
  let revision: string | null | undefined;
  const currentHead = () => {
    head ??= gitRevision(root, "HEAD") ?? "";
    return head;
  };
  let reader: ReturnType<typeof sourceFileReader> | undefined;
  const files = (names: readonly string[]) => {
    reader ??= sourceFileReader(root, recipeSourcePaths(rows), currentHead() !== "");
    return reader(names);
  };
  return {
    inputs(row: ArtifactPlanEntry, toolchain?: string) {
      if (row.kind === "release" && revision === undefined)
        revision = currentHead() ? artifactSourceRevision(root, head) : null;
      return inputKey(root, row, toolchain, revision ?? null, files);
    },
    verifier(row: ArtifactPlanEntry) {
      return verifierKey(root, row, files);
    },
  };
}

/** Read owned manifests once; verification retains responsibility for hashing the payload. */
export function inspectFileArtifactStates(
  root: string,
  rows: readonly ArtifactPlanEntry[],
  toolchain?: string,
): Map<ArtifactPlanEntry, FileArtifactState> {
  const states = new Map<ArtifactPlanEntry, FileArtifactState>();
  if (!rows.length) return states;
  const recipes = new Map<string, ArtifactPlanEntry[]>();
  for (const row of rows) {
    try {
      const key = recipeKey(row, toolchain);
      const configured = recipes.get(key) ?? [];
      configured.push(row);
      recipes.set(key, configured);
      states.set(row, { state: "missing" });
    } catch (error) {
      states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
    }
  }
  const parent = resolve(cachePath(root, "overview"), "..");
  let names: string[];
  try {
    names = readdirSync(parent).filter((entry) => digestPattern.test(entry));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      for (const row of rows)
        states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
    return states;
  }
  const preference = { unavailable: 0, missing: 1, outdated: 2, unverified: 3, verified: 4 };
  const inputsByRecipe = new Map<string, string | null>();
  const observed = observeArtifactInputs(root, rows);
  const current = new Map<string, Map<string, FileArtifactState>>();
  const measuredAt = new Date().toISOString();
  for (const name of names.sort()) {
    let matches: ArtifactPlanEntry[] | undefined;
    try {
      const directory = ownedPath(parent, name);
      const data = manifestValue(manifestBytes(directory));
      matches = typeof data.recipe === "string" ? recipes.get(data.recipe) : undefined;
      const first = matches?.[0];
      if (!matches || !first) continue;
      const manifest = decodeManifest(data, first, toolchain);
      if (manifest.inputs !== name && transferGeneration(manifest) !== name)
        throw new Error("generation identity differs from its manifest");
      const payload = lstatSync(ownedPath(directory, manifest.file));
      if (!payload.isFile() || payload.size !== manifest.bytes)
        throw new Error("payload type or size differs from its manifest");
      if (manifest.verification && manifest.verification.verifier !== observed.verifier(first))
        delete manifest.verification;
      let inputs = inputsByRecipe.get(manifest.recipe);
      if (inputs === undefined) {
        try {
          inputs = observed.inputs(first, toolchain);
          inputsByRecipe.set(manifest.recipe, inputs);
        } catch (error) {
          inputsByRecipe.set(manifest.recipe, null);
          for (const row of matches)
            states.set(row, { state: "unavailable", detail: error instanceof Error ? error.message : String(error) });
          continue;
        }
      }
      if (inputs === null) continue;
      const state = manifest.inputs !== inputs ? "outdated" : manifest.verification ? "verified" : "unverified";
      const modifiedAt = payload.mtime.toISOString();
      const result: FileArtifactState = {
        state,
        artifact: { generation: name, directory, manifest },
        measuredAt,
        modifiedAt,
      };
      if (state === "outdated") {
        for (const row of matches) {
          const previous = states.get(row);
          if (
            !previous ||
            preference[state] > preference[previous.state] ||
            (state === previous.state && modifiedAt > (previous.modifiedAt ?? ""))
          )
            states.set(row, result);
        }
        continue;
      }
      const choices = current.get(manifest.recipe) ?? new Map<string, FileArtifactState>();
      const prior = choices.get(manifest.sha256);
      const exactSource = typeof manifest.verification?.revision === "string";
      const priorExactSource = typeof prior?.artifact?.manifest.verification?.revision === "string";
      if (
        !prior ||
        preference[state] > preference[prior.state] ||
        (state === prior.state &&
          ((exactSource && !priorExactSource) ||
            (exactSource === priorExactSource && modifiedAt > (prior.modifiedAt ?? ""))))
      )
        choices.set(manifest.sha256, result);
      current.set(manifest.recipe, choices);
    } catch (error) {
      for (const row of matches ?? [])
        if (states.get(row)?.state === "missing")
          states.set(row, {
            state: "unavailable",
            detail: `Artifact ${name.slice(0, 12)}: ${
              (error as NodeJS.ErrnoException).code === "ENOENT"
                ? "a required file is missing"
                : error instanceof Error
                  ? error.message
                  : String(error)
            }`,
          });
    }
  }
  for (const [recipe, candidates] of current) {
    const values = [...candidates.values()];
    const verified = values.filter((candidate) => candidate.state === "verified");
    const choices = verified.length ? verified : values;
    const first = required(choices[0], "Expected a current artifact");
    const result =
      choices.length === 1
        ? first
        : {
            state: first.state,
            generationChoices: choices
              .map(({ artifact }) => required(artifact, "Expected a current generation").generation)
              .sort(),
            detail: "Several current artifacts match this recipe. Select a generation explicitly.",
          };
    for (const row of recipes.get(recipe) ?? []) states.set(row, result);
  }
  return states;
}

/** Resolve the same exact retained outputs shown by the inventory. */
export function selectFileArtifacts(root: string, rows: readonly ArtifactPlanEntry[], toolchain?: string) {
  const states = inspectFileArtifactStates(root, rows, toolchain);
  return rows.map((row) => {
    const state = states.get(row);
    if (state?.generationChoices)
      throw new InvalidInput(
        `${row.profile}: several artifacts match current inputs. Select --generation from:\n${state.generationChoices.join("\n")}`,
      );
    if (state?.state === "unavailable") throw new InvalidInput(state.detail ?? "Artifact inventory is unavailable");
    return {
      row,
      artifact: state?.state === "verified" || state?.state === "unverified" ? state.artifact : undefined,
    };
  });
}

export function transferGeneration({ recipe, inputs, revision, sha256 }: FileArtifactManifest): string {
  return imageHash(JSON.stringify(["transfer", recipe, inputs, revision, sha256]));
}

export async function stagePublishedFileArtifact(artifact: FileArtifact, destination: string): Promise<void> {
  if (!artifact.manifest.verification) throw new InvalidInput("Verify the selected artifact before publication");
  await withCacheLock(
    artifact.directory,
    async () => {
      const { manifest } = artifact;
      await transferArtifactPayload(ownedPath(artifact.directory, manifest.file), destination, manifest);
    },
    undefined,
    undefined,
    { mutable: false },
  );
}

function retainedFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  generation: string,
  directory: string,
  manifest: FileArtifactManifest,
): FileArtifact {
  if (manifest.inputs !== generation && transferGeneration(manifest) !== generation)
    throw new StateConflict("Artifact cache belongs to a different generation");
  discardStaleVerification(root, manifest, row);
  return { generation, directory, manifest };
}

export function inspectFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  selectedGeneration?: string,
): FileArtifact | undefined {
  if (selectedGeneration === undefined) return selectFileArtifacts(root, [row], toolchain)[0]?.artifact;
  const generation = digest(selectedGeneration, "generation");
  const directory = cachePath(root, generation);
  if (!existsSync(directory)) return undefined;
  return retainedFileArtifact(root, row, generation, directory, readManifest(directory, row, toolchain));
}

/** Match selected retained bytes to the current catalog without computing other targets' build inputs. */
export function inspectFileArtifactGenerations(
  root: string,
  rows: readonly ArtifactPlanEntry[],
  generations: readonly string[],
  toolchain?: string,
): { row: ArtifactPlanEntry; artifact: FileArtifact }[] {
  if (new Set(generations).size !== generations.length) throw new InvalidInput("Select distinct artifact generations");
  const recipes = new Map(rows.map((row) => [recipeKey(row, toolchain), row]));
  const matched = generations.map((id) => {
    const generation = digest(id, "generation");
    const directory = cachePath(root, generation);
    if (!existsSync(directory)) throw new InvalidInput(`Artifact generation ${generation} is unavailable`);
    const value = manifestValue(manifestBytes(directory));
    const row = recipes.get(digest(value.recipe, "recipe"));
    if (!row) throw new InvalidInput(`Artifact generation ${generation} does not match a selected artifact recipe`);
    return {
      row,
      artifact: retainedFileArtifact(root, row, generation, directory, decodeManifest(value, row, toolchain)),
    };
  });
  const profiles = new Set(matched.map(({ row }) => row.profile));
  for (const { profile } of rows)
    if (!profiles.has(profile)) throw new InvalidInput(`${profile}: select an artifact generation for this profile`);
  return matched;
}

export async function verifyFileArtifact(
  root: string,
  row: ArtifactPlanEntry,
  toolchain?: string,
  generation?: string,
): Promise<FileArtifact> {
  requireLocalHost(row);
  const existing = inspectFileArtifact(root, row, toolchain, generation);
  if (!existing)
    throw new InvalidInput(
      generation ? "This artifact generation is unavailable" : "Build or import an artifact first",
    );
  return withCacheLock(existing.directory, async () => {
    const selected = inspectFileArtifact(root, row, toolchain, existing.generation);
    if (!selected) throw new StateConflict("Artifact was removed before verification");
    const result = {
      ...selected,
      manifest: await verifyPayload(root, row, selected.directory, selected.manifest, toolchain),
    };
    await maintainFileArtifactCache(root, row, result, toolchain);
    return result;
  });
}
