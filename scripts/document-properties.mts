import { parsePreparedReceipt } from "../app/src/core/toolchains/prepared-receipt.ts";
import { requirePortableReleaseNames } from "../app/src/core/artifacts/release-assets.mts";
import { reusableCheckReceipt } from "../app/src/core/execution/checks/check-receipt.ts";
import { decodeState, hasCurrentAcceptance } from "../app/src/core/tasks/task-decision-state.ts";
import { decodeArtifactManifest } from "../app/src/core/artifacts/artifact-manifest.mts";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { parse } from "smol-toml";
import { editToml } from "../app/src/core/configuration/toml-edit.ts";
import { relativePath, registeredRootPath } from "../app/src/core/runtime/paths.ts";
import { projectsFromData } from "../app/src/core/projects/project-configuration.ts";

const scalar = fc.oneof(fc.string(), fc.boolean(), fc.integer());

export interface PropertyOptions {
  numRuns: number;
  seed: number;
  path?: string;
}
export interface PropertyOutcome {
  id: string;
  status: "passed" | "failed" | "aborted";
  seed: number;
  path?: string;
  counterexample?: unknown;
  error?: string;
}
export const propertyTitles = {
  "release-names": "asset names are portable and unique on case-insensitive filesystems",
  "prepared-tree": "only complete dependency proofs for the requested identity permit reuse",
  "cache-reuse": "cached checks require matching input identity and check count",
  "task-decision": "human decisions cannot be attached to a different task",
  "task-readiness": "only current acceptance satisfies a prerequisite",
  "artifact-proof": "artifact verification is bound to the exact file digest",
  "toml-values": "generated TOML edits preserve independent values, comments, and idempotence",
  "toml-structure": "generated TOML structural edits retain comments when values become tables or disappear",
  "relative-paths": "generated project names preserve spaces and Unicode while rejecting path escapes",
  "scope-ownership": "generated scope registrations preserve identities and reject ambiguous ownership",
} as const;
export type PropertyID = keyof typeof propertyTitles;
export function isPropertyID(value: string): value is PropertyID {
  return Object.hasOwn(propertyTitles, value);
}
export const documentProperties: Record<PropertyID, (options: PropertyOptions) => Promise<PropertyOutcome>> = {
  "release-names": (options) =>
    outcome(
      "release-names",
      replay(
        fc.property(fc.uuid(), (id) => {
          const filename = "archive-" + id + ".zip";
          requirePortableReleaseNames([filename, filename + ".sig"]);
          assert.throws(() => {
            requirePortableReleaseNames([filename, filename.toUpperCase()]);
          });
          assert.throws(() => {
            requirePortableReleaseNames(["NuL." + id]);
          });
        }),
        options,
      ),
    ),
  "prepared-tree": (options) =>
    outcome(
      "prepared-tree",
      replay(
        fc.property(fc.uuid(), (id) => {
          const shape = "a".repeat(64),
            content = "b".repeat(64);
          const raw = [id, shape, content, ""].join("\n");
          assert.deepEqual(parsePreparedReceipt(raw, id), { shape, content });
          assert.equal(parsePreparedReceipt(raw, id + "-changed"), undefined);
          for (const bad of [
            raw + "\n",
            raw + "junk",
            raw.slice(0, -1),
            raw.replace(content, content.slice(1)),
            raw.replace(shape, "x".repeat(64)),
          ])
            assert.equal(parsePreparedReceipt(bad, id), undefined);
        }),
        options,
      ),
    ),
  "cache-reuse": (options) =>
    outcome(
      "cache-reuse",
      replay(
        fc.property(fc.integer({ min: 1, max: 10000 }), fc.uuid(), (count, key) => {
          const saved = { version: 2, key, checks: count, completed: "2026-01-01T00:00:00Z" };
          assert.ok(reusableCheckReceipt(saved, key, count));
          assert.ok(!reusableCheckReceipt(saved, key + "-changed", count));
          assert.ok(!reusableCheckReceipt(saved, key, count + 1));
          assert.ok(!reusableCheckReceipt({ ...saved, completed: "invalid" }, key, count));
        }),
        options,
      ),
    ),
  "task-decision": (options) =>
    outcome(
      "task-decision",
      replay(
        fc.property(fc.nat(), fc.boolean(), (n, accepted) => {
          const reference = "demo:TSK-" + n.toString(36).toUpperCase();
          const decision = {
            reference,
            status: accepted ? "Accepted" : "Approved",
            digest: "0".repeat(64),
            updated: "2026-01-01T00:00:00Z",
          };
          const state = { revision: n, reference, decisions: [decision] };
          assert.deepEqual(decodeState(state).decisions, [decision]);
          assert.throws(() => decodeState({ ...state, reference: reference + "A" }), /Invalid task decision state/);
          assert.throws(() => decodeState({ ...state, decisions: [decision, decision] }), /Duplicate/);
        }),
        options,
      ),
    ),
  "task-readiness": (options) =>
    outcome(
      "task-readiness",
      replay(
        fc.property(fc.constantFrom("Planned", "Approved", "Accepted", "Canceled"), fc.boolean(), (status, stale) => {
          assert.equal(
            hasCurrentAcceptance({ metadata: { status }, acceptanceNeedsReview: stale }),
            status === "Accepted" && !stale,
          );
        }),
        options,
      ),
    ),
  "artifact-proof": (options) =>
    outcome(
      "artifact-proof",
      replay(
        fc.property(fc.integer({ min: 1, max: 100000 }), fc.uuid(), (bytes, file) => {
          const sha256 = "a".repeat(64);
          const expected = { file, recipe: "native", platform: "linux-x64" };
          const verification = {
            platform: expected.platform,
            sha256,
            verifier: "c".repeat(64),
            time: "2026-01-01T00:00:00Z",
          };
          const manifest = {
            version: 1,
            recipe: expected.recipe,
            file,
            inputs: "b".repeat(64),
            revision: null,
            bytes,
            sha256,
            verification,
          };
          assert.equal(decodeArtifactManifest(manifest, expected).verification?.sha256, sha256);
          assert.throws(
            () => decodeArtifactManifest({ ...manifest, sha256: "d".repeat(64) }, expected),
            /Invalid artifact verification/,
          );
        }),
        options,
      ),
    ),
  "toml-values": (options) => {
    return outcome(
      "toml-values",
      replay(
        fc.property(fc.oneof(scalar, fc.array(scalar, { maxLength: 12 })), (value) => {
          const source =
            '# document comment\n[values] # table comment\nkeep = "unchanged" # preserved comment\nchange = 0 # value comment\n';
          const desired = { values: { keep: "unchanged", change: value } };
          const edited = editToml(source, desired);
          assert.deepEqual(JSON.parse(JSON.stringify(parse(edited))) as unknown, desired);
          assert.ok(edited.includes('keep = "unchanged" # preserved comment'));
          for (const comment of ["# document comment", "# table comment", "# preserved comment", "# value comment"])
            assert.equal(edited.split(comment).length, 2);
          assert.equal(editToml(edited, desired), edited);
        }),
        options,
      ),
    );
  },
  "toml-structure": (options) => {
    return outcome(
      "toml-structure",
      replay(
        fc.property(fc.string(), fc.integer(), (name, count) => {
          const source = "# root\n[settings]\nreplace = 1 # retain this\nremove = true # retain that\n";
          const desired = { settings: { replace: { name, count } } };
          const edited = editToml(source, desired);
          assert.deepEqual(JSON.parse(JSON.stringify(parse(edited))) as unknown, desired);
          assert.ok(edited.includes("# retain this"));
          assert.ok(edited.includes("# retain that"));
          assert.equal(editToml(edited, desired), edited);
        }),
        options,
      ),
    );
  },
  "relative-paths": (options) => {
    const segment = fc
      .array(fc.constantFrom("a", "Z", "0", " ", "λ", "🍌", "-", "_"), { minLength: 1, maxLength: 16 })
      .map((parts) => parts.join(""));
    return outcome(
      "relative-paths",
      replay(
        fc.property(fc.array(segment, { minLength: 1, maxLength: 5 }), (parts) => {
          const path = parts.join("/");
          relativePath(path, "generated path");
          registeredRootPath(path, "generated scope");
          for (const escaped of [
            `../${path}`,
            `/${path}`,
            `${path}/..`,
            `C:\\${path}`,
            `${path}//child`,
            `${path}\\child`,
            `${path}:child`,
            `${path}/bad\0name`,
          ])
            assert.throws(() => {
              relativePath(escaped, "generated path");
            }, /unsafe relative path/);
          for (const reserved of [".git", ".workbench", "workbench", "target", "libexec"]) {
            assert.throws(() => {
              registeredRootPath(`${path}/${reserved}/nested`, "generated scope");
            }, /unsafe registered root/);
          }
        }),
        options,
      ),
    );
  },
  "scope-ownership": (options) => {
    return outcome(
      "scope-ownership",
      replay(
        fc.property(fc.uniqueArray(fc.integer({ min: 0, max: 100_000 }), { maxLength: 20 }), (ids) => {
          const project = [
            { id: "root", path: "." },
            { id: "anchor", path: "library" },
            ...ids.map((id) => ({ id: `scope-${String(id)}`, path: `components ${String(id)}/λ` })),
          ];
          assert.deepEqual(projectsFromData({ project }, "generated registry"), project);
          for (const duplicate of [
            { id: "other", path: "library" },
            { id: "anchor", path: "another" },
          ])
            assert.throws(
              () => projectsFromData({ project: [...project, duplicate] }, "generated registry"),
              /duplicate/,
            );
        }),
        options,
      ),
    );
  },
};

// Observe the final shrunk counterexample before the CLI serializes it for deterministic replay.
async function replay<T>(property: fc.Property<T>, options: PropertyOptions): Promise<fc.RunDetails<T>> {
  let result: fc.RunDetails<T> | undefined;
  await fc.assert(property, {
    ...options,
    noDefaultPlugins: true,
    plugins: [
      () => ({
        onAllRunsComplete(details) {
          result = details;
        },
      }),
    ],
  });
  if (!result) throw new Error("Missing property run details");
  return result;
}

async function outcome<T>(id: PropertyID, pending: Promise<fc.RunDetails<T>>): Promise<PropertyOutcome> {
  const result = await pending;
  return {
    id,
    status: result.interrupted ? "aborted" : result.failed ? "failed" : "passed",
    seed: result.seed,
    ...(result.failed
      ? {
          ...(result.counterexamplePath === null ? {} : { path: result.counterexamplePath }),
          counterexample: result.counterexample,
          error: String(result.errorInstance),
        }
      : {}),
  };
}
export async function verifyProperty(id: PropertyID, options: PropertyOptions): Promise<void> {
  const result = await documentProperties[id](options);
  assert.equal(result.status, "passed", JSON.stringify(result));
}

export function decodePropertyOutcome(value: unknown, id: PropertyID): PropertyOutcome {
  if (
    !value ||
    typeof value !== "object" ||
    !("id" in value) ||
    value.id !== id ||
    !("status" in value) ||
    !["passed", "failed", "aborted"].includes(String(value.status)) ||
    !("seed" in value) ||
    typeof value.seed !== "number" ||
    !Number.isSafeInteger(value.seed)
  )
    throw new Error("Invalid property outcome");
  if (
    value.status === "failed" &&
    (!("path" in value) ||
      typeof value.path !== "string" ||
      !("counterexample" in value) ||
      !Array.isArray(value.counterexample))
  )
    throw new Error("Missing property counterexample");
  return value as PropertyOutcome;
}
