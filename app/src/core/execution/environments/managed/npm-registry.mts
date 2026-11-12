import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { required, record, string, stringRecord } from "../../../runtime/values.mjs";
import { pnpmPackages, pnpmIdentity } from "../../../toolchains/pnpm-lock.mjs";
import { readNpmLock } from "./managed-check-inputs.mjs";

interface NpmManifest {
  name?: string;
  version?: string;
  deprecated?: unknown;
  _npmUser?: unknown;
  dist?: {
    integrity?: string;
    tarball?: string | undefined;
    attestations?: { url?: string; provenance?: unknown } | undefined;
    revisions?: unknown;
  };
}
export interface NpmMetadata {
  name: string;
  time: Record<string, string>;
  "dist-tags"?: Record<string, string>;

  versions: Record<string, NpmManifest>;
}

export async function registryJSON(url: string, limit = 2 * 1024 ** 2, signal?: AbortSignal) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]),
  });
  if (!response.ok) throw new Error(`${url}: HTTP ${String(response.status)}`);
  const chunks = [];
  let length = 0;
  for await (const bytes of required(response.body, "Missing registry response body")) {
    length += bytes.length;
    if (length > limit) throw new Error(`${url}: metadata exceeds its size limit`);
    chunks.push(Buffer.from(bytes));
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return value;
}

export function npmManifest(value: unknown): NpmManifest {
  const entry = record(value, "Invalid npm manifest");
  for (const name of ["name", "version"])
    if (entry[name] !== undefined) string(entry[name], "Invalid npm manifest field");
  if (entry.dist !== undefined) {
    const dist = record(entry.dist, "Invalid npm distribution");
    for (const name of ["integrity", "tarball"])
      if (dist[name] !== undefined) string(dist[name], "Invalid npm distribution field");
    if (dist.attestations !== undefined) {
      const attestations = record(dist.attestations, "Invalid npm attestations");
      if (attestations.url !== undefined) string(attestations.url, "Invalid npm attestation URL");
    }
  }
  // Optional fields above are checked; historical metadata not used by this adapter remains intact.
  return entry;
}

function npmMetadata(value: unknown): NpmMetadata {
  const entry = record(value, "Invalid npm registry metadata");
  return {
    name: string(entry.name, "Missing registry package name"),
    time: stringRecord(entry.time, "Invalid publication times"),
    versions: Object.fromEntries(
      Object.entries(record(entry.versions, "Missing package versions")).map(([version, manifest]) => [
        version,
        npmManifest(manifest),
      ]),
    ),
  };
}

function lockedNpmVersions(lock: string) {
  const document = { packages: pnpmPackages(lock) };
  const locked = new Map<string, Map<string, string>>();
  for (const [key, entry] of Object.entries(readNpmLock(document).packages ?? {})) {
    const { name, version } = pnpmIdentity(key);
    const versions = locked.get(name) ?? new Map<string, string>();
    versions.set(version, string(entry.resolution?.integrity, `Missing locked npm integrity: ${key}`));
    locked.set(name, versions);
  }
  return locked;
}

// A later publication must not change frozen installs. Retain the trust history through the last
// locked publication, including older versions pnpm examines for publisher downgrades.
function projectRegistry(locked: ReturnType<typeof lockedNpmVersions>, metadata: Record<string, NpmMetadata>) {
  const packages = Object.create(null) as Record<string, NpmMetadata>;
  for (const [name, versions] of locked) {
    const value = metadata[name];
    if (value?.name !== name || !Object.hasOwn(value, "versions") || !Object.hasOwn(value, "time"))
      throw new Error(`Incomplete registry metadata: ${name}`);
    let cutoff = -Infinity;
    for (const [version, integrity] of versions) {
      if (value.versions[version]?.dist?.integrity !== integrity)
        throw new Error(`Registry metadata does not match locked integrity: ${name}@${version}`);
      cutoff = Math.max(cutoff, publication(value, version));
    }
    const history = Object.entries(value.versions).filter(([version]) => publication(value, version) <= cutoff);
    packages[name] = {
      name,
      // pnpm requires this key. A frozen installation never resolves a moving tag.
      "dist-tags": {},
      time: Object.fromEntries(
        history.map(([version]) => [version, required(value.time[version], "Missing npm publication")]),
      ),
      versions: Object.fromEntries(
        history.map(([version, manifest]) => [
          version,
          versions.has(version)
            ? manifest
            : {
                name,
                version,
                deprecated: manifest.deprecated,
                _npmUser: manifest._npmUser,
                dist: {
                  tarball: manifest.dist?.tarball,
                  attestations: manifest.dist?.attestations,
                  revisions: manifest.dist?.revisions,
                },
              },
        ]),
      ),
    };
  }
  // Registry responses can reorder keys. Canonicalize object keys without reordering lists.
  return Buffer.from(
    JSON.stringify(packages, (_key, value: unknown) => {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    }),
  );
}

function publication(value: NpmMetadata, version: string) {
  const stamp = Date.parse(value.time[version] ?? "");
  if (!Number.isFinite(stamp)) throw new Error(`Missing publication time: ${value.name}@${version}`);
  return stamp;
}

export function registryPin(bytes: Buffer) {
  return Buffer.from(createHash("sha256").update(bytes).digest("hex") + "\n");
}

export function npmRegistrySnapshot(directory: string, metadata: Record<string, NpmMetadata>) {
  return projectRegistry(lockedNpmVersions(readFileSync(join(directory, "pnpm-lock.yaml"), "utf8")), metadata);
}

export async function prepareNpmRegistry(
  lock: string,
  cache = new Map<string, Promise<NpmMetadata>>(),
  signal?: AbortSignal,
) {
  const locked = lockedNpmVersions(lock);
  const packages = [...locked.keys()];
  const metadata = Object.create(null) as Record<string, NpmMetadata>;
  for (let offset = 0; offset < packages.length; offset += 8) {
    signal?.throwIfAborted();
    await Promise.all(
      packages.slice(offset, offset + 8).map(async (name) => {
        if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) || name === "." || name === "..")
          throw new Error(`Invalid registry package: ${name}`);
        if (!cache.has(name))
          cache.set(name, registryJSON(`https://registry.npmjs.org/${name}`, 64 * 1024 ** 2, signal).then(npmMetadata));
        metadata[name] = await required(cache.get(name), `Missing registry request: ${name}`);
      }),
    );
  }
  return projectRegistry(locked, metadata);
}
