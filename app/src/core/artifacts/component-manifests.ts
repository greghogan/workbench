import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { InvalidInput } from "../runtime/input-errors.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, records } from "../runtime/values.mjs";
import { archivePath } from "../toolchains/acquisition/archive-paths.js";
import {
  type PublisherSigningPolicy,
  type SignedFile,
  type PublisherSigner,
  verifyPublisherFiles,
} from "./publisher-signatures.mts";

export const componentDirectory = "components";
export const componentIndexName = "workbench-components.json";
const metadataLimit = 64 * 1024 ** 2;
const componentLimit = 4096;
const sha256 = /^[a-f0-9]{64}$/;
const componentId = /^[a-z0-9][a-z0-9_.-]{0,159}$/;

export interface ComponentIdentity {
  kind: "toolchain" | "development";
  target: string;
  profile: string;
  inputs: string;
}

export type ComponentFile =
  | { path: string; type: "directory"; mode: number }
  | { path: string; type: "file"; mode: number; bytes: number; sha256: string }
  | { path: string; type: "symlink" | "hardlink"; mode: number; target: string };

export interface ComponentManifest {
  id: string;
  version?: string;
  payload: "installed" | "inputs";
  roots?: string[];
  downloads: { name: string; sha256: string }[];
  files: ComponentFile[];
  requires: string[];
}

// RFC 8785 orders object properties by UTF-16 code units and preserves array order.
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const contents = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(contents)
        .sort()
        .filter((key) => contents[key] !== undefined)
        .map((key) => canonicalJson(key) + ":" + canonicalJson(contents[key]))
        .join(",") +
      "}"
    );
  }
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new InvalidInput("Artifact manifest contains a non-finite number");
    if (typeof value === "string" && /[\uD800-\uDFFF]/u.test(value))
      throw new InvalidInput("Artifact manifest contains invalid Unicode");
    return JSON.stringify(value);
  }
  throw new InvalidInput("Artifact manifest is not JSON-compatible");
}

function componentPath(root: string, id: string): string {
  if (!componentId.test(id)) throw new InvalidInput("Invalid artifact component identifier");
  return join(root, componentDirectory, archivePath(id + ".json"));
}

function document(root: string, name: string) {
  const file = join(root, name);
  return { file, signature: file + ".sig" };
}

function readDocument({ file }: SignedFile) {
  const bytes = readBoundedFile(file, metadataLimit, "artifact component metadata");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  const value: unknown = JSON.parse(text);
  if (canonicalJson(value) !== text) throw new InvalidInput("Artifact component metadata is not canonical JSON");
  return { bytes, value: record(value, "Invalid artifact component metadata") };
}

export async function signComponentIndex(
  root: string,
  identity: ComponentIdentity,
  revision: string | null,
  components: readonly ComponentManifest[],
  signer: PublisherSigner,
  signal: AbortSignal,
): Promise<void> {
  if (
    !components.length ||
    components.length > componentLimit ||
    new Set(components.map(({ id }) => id)).size !== components.length
  )
    throw new InvalidInput("Artifact component index requires distinct, bounded components");
  const signed: SignedFile[] = [];
  const sign = async (paths: SignedFile, contents: unknown) => {
    const bytes = Buffer.from(canonicalJson(contents));
    if (bytes.length > metadataLimit) throw new InvalidInput("Artifact component metadata exceeds its size limit");
    await writeFile(paths.file, bytes, { flag: "wx", mode: 0o644 });
    await signer.sign("toolchain", paths.file, paths.signature, signal);
    signed.push(paths);
    return createHash("sha256").update(bytes).digest("hex");
  };
  await mkdir(join(root, componentDirectory), { mode: 0o755 });
  const entries = [];

  // The signed index binds each component ID to its authenticated manifest bytes.
  for (const component of [...components].sort((left, right) => compare(left.id, right.id))) {
    const file = componentPath(root, component.id);
    const digest = await sign(
      { file, signature: file + ".sig" },
      {
        schema_version: 1,
        target: identity.target,
        ...component,
        files: [...component.files].sort((left, right) => compare(left.path, right.path)),
      },
    );
    entries.push({ id: component.id, sha256: digest });
  }
  await sign(document(root, componentIndexName), { schema_version: 1, ...identity, revision, components: entries });
  await verifyPublisherFiles(signer.policy, "toolchain", signed, signal);
}

function compare(left: string, right: string): number {
  return left === right ? 0 : left < right ? -1 : 1;
}

export async function readSignedComponentIndex(
  root: string,
  identity: ComponentIdentity,
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
) {
  const index = document(root, componentIndexName);
  await verifyPublisherFiles(policy, "toolchain", [index], signal);
  const { value } = readDocument(index);
  if (
    value.schema_version !== 1 ||
    Object.entries(identity).some(([field, expected]) => value[field] !== expected) ||
    (value.revision !== null &&
      (typeof value.revision !== "string" || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value.revision)))
  )
    throw new InvalidInput("Signed component index does not match the selected artifact");
  const entries = records(value.components, "Invalid artifact component index");
  if (!entries.length || entries.length > componentLimit) throw new InvalidInput("Invalid artifact component count");
  const digests = new Map<string, string>();
  for (const { id, sha256: digest } of entries) {
    if (
      typeof id !== "string" ||
      !componentId.test(id) ||
      digests.has(id) ||
      typeof digest !== "string" ||
      !sha256.test(digest)
    )
      throw new InvalidInput("Invalid or duplicate artifact component");
    digests.set(id, digest);
  }
  return digests;
}

/** The caller stages the payload privately before trusting metadata or activating any files. */
export async function verifyComponentIndex(
  root: string,
  identity: ComponentIdentity,
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
  selected?: readonly string[],
) {
  const digests = await readSignedComponentIndex(root, identity, policy, signal);
  const requested = new Set(selected ?? digests.keys());
  const manifests = new Map<string, Record<string, unknown>>();
  const files = new Map<string, Record<string, unknown>>();
  const signatures: SignedFile[] = [];
  for (const id of requested) {
    const digest = digests.get(id);
    if (!digest) throw new InvalidInput(`Component '${id}' is not available in this artifact`);
    const file = componentPath(root, id);
    const proof = { file, signature: file + ".sig" };
    const { bytes, value: manifest } = readDocument(proof);
    // The signature on the index authenticates the digest before reading any component requirements.
    if (
      createHash("sha256").update(bytes).digest("hex") !== digest ||
      manifest.schema_version !== 1 ||
      manifest.id !== id ||
      manifest.target !== identity.target ||
      !["installed", "inputs"].includes(String(manifest.payload)) ||
      !Array.isArray(manifest.requires) ||
      !manifest.requires.every((dependency) => typeof dependency === "string")
    )
      throw new InvalidInput(`Component '${id}' does not match its signed index`);
    for (const dependency of manifest.requires) requested.add(dependency);
    for (const entry of records(manifest.files, "Invalid component file inventory")) {
      if (typeof entry.path !== "string" || entry.path !== archivePath(entry.path) || files.has(entry.path))
        throw new InvalidInput("Invalid or duplicate artifact component path");
      files.set(entry.path, entry);
    }
    manifests.set(id, manifest);
    signatures.push(proof);
  }
  await verifyPublisherFiles(policy, "toolchain", signatures, signal);
  return {
    manifests,
    /** The authenticated set is scoped to this selection and its dependency closure.
     * Compare paths as well as counts so a duplicate cannot conceal an omitted file. */
    matches: (entries: Iterable<ComponentFile>) => {
      const remaining = new Set(files.keys());
      for (const entry of entries)
        if (!remaining.delete(entry.path) || canonicalJson(files.get(entry.path)) !== canonicalJson(entry))
          return false;
      return !remaining.size;
    },
  };
}
