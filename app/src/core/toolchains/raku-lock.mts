import { sha256Integrity } from "./dependency-identity.mjs";
import { join, posix } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { isRecord, record, string, stringRecord } from "../runtime/values.mjs";

export const rakuLockFile = "raku.lock.json";
export const rakuInputFiles = ["META6.json", rakuLockFile] as const;

interface RakuIdentity {
  name: string;
  version: string;
  auth: string;
  api: string;
}

export interface RakuArchive extends RakuIdentity {
  url: string;
  sha256: string;
  pause?: string;
}

export interface RakuMetadata extends RakuIdentity {
  provides: readonly string[];
  depends: readonly string[];
}

function readJson(directory: string, file: string): unknown {
  return JSON.parse(readBoundedFile(join(directory, file), 1024 * 1024, "Raku input").toString("utf8"));
}

const moduleName = /^[A-Za-z0-9_-]+(?:::[A-Za-z0-9_-]+)*$/;
const pausePath = /^[A-Z]\/[A-Z]{2}\/[A-Z0-9-]+(?:\/[A-Za-z0-9_.+-]+)*\/[A-Za-z0-9_.+-]+\.tar\.gz$/;

function identity(value: Record<string, unknown>, label: string): RakuIdentity {
  const name = string(value.name, `${label}: missing distribution name`);
  const version = string(value.version, `${label}: missing distribution version`);
  const auth = string(value.auth ?? "", `${label}: invalid distribution authority`);
  const api = string(value.api ?? "", `${label}: invalid distribution API`);
  if (!name.trim() || !version.trim() || [name, version, auth, api].some((part) => /[\r\n\0]/.test(part)))
    throw new Error(`${label}: invalid distribution identity`);
  return { name, version, auth, api };
}

export function readRakuLock(directory: string): RakuArchive[] {
  const lock = record(readJson(directory, rakuLockFile), "Expected a Raku distribution lock");
  if (lock.schema_version !== 1 || !Array.isArray(lock.distributions))
    throw new Error(`${rakuLockFile}: expected schema version 1 and a distributions array`);
  const unique = new Set<string>();
  return lock.distributions.map((entry: unknown) => {
    const label = `${rakuLockFile} distribution`;
    const value = record(entry, label);
    const distribution = identity(value, label);
    if (typeof value.auth !== "string" || typeof value.api !== "string")
      throw new Error(`${label}: record auth and api explicitly, using empty strings for absent values`);
    const key = JSON.stringify(distribution);
    if (unique.has(key)) throw new Error(`${label}: duplicate identity for ${distribution.name}`);
    unique.add(key);
    const url = new URL(string(value.url, `${label}: expected an archive URL`));
    const sha256 = string(value.sha256, `${label}: missing SHA-256`);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || !url.pathname.endsWith(".tar.gz"))
      throw new Error(`${label}: use an HTTPS tar.gz archive URL without credentials or fragments`);
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`${label}: invalid SHA-256`);
    const pause = value.pause === undefined ? undefined : string(value.pause, `${label}: invalid PAUSE archive path`);
    if (pause !== undefined) {
      if (!pausePath.test(pause) || pause.split("/").some((part) => part === "." || part === ".."))
        throw new Error(`${label}: invalid PAUSE archive path`);
      if (url.href !== `https://cpan.metacpan.org/authors/id/${pause}`)
        throw new Error(`${label}: PAUSE path must match the archive URL`);
    } else {
      const unavailable = record(value.authentication_unavailable, `${label}: publisher authentication is required`);
      if (!string(unavailable.reason, `${label}: explain unavailable authentication`).trim())
        throw new Error(`${label}: explain unavailable authentication`);
      const source = new URL(string(unavailable.source, `${label}: indicate where authentication was checked`));
      if (source.protocol !== "https:" || source.username || source.password)
        throw new Error(`${label}: invalid authentication source`);
    }
    return { ...distribution, url: url.href, sha256, ...(pause === undefined ? {} : { pause }) };
  });
}

function dependencyList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.every((key) => ["requires", "recommends", "suggests"].includes(key)))
      return dependencyList(value.requires, label);
    if (keys.every((key) => ["runtime", "build", "test"].includes(key)))
      return Object.values(value).flatMap((section) => dependencyList(section, label));
  }
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string"))
    throw new Error(`${label}: use Raku dependency specifications as strings`);
  return value as string[];
}

export function readRakuMetadata(directory: string): RakuMetadata {
  const label = join(directory, "META6.json");
  const value = record(readJson(directory, "META6.json"), `${label}: expected a Raku distribution`);
  const provides = Object.keys(stringRecord(value.provides ?? {}, `${label}: invalid provides map`));
  if (provides.some((name) => !moduleName.test(name))) throw new Error(`${label}: invalid provided module name`);
  const depends = ["depends", "build-depends", "test-depends"].flatMap((key) =>
    dependencyList(value[key], `${label} ${key}`),
  );
  return { ...identity(value, label), provides, depends };
}

interface RakuRequirement {
  name: string;
  version?: string;
  auth?: string;
  api?: string;
}

function requirement(value: string): RakuRequirement {
  const name = /^[A-Za-z0-9_-]+(?:::[A-Za-z0-9_-]+)*/.exec(value)?.[0];
  if (!name) throw new Error(`Invalid Raku dependency specification: ${value}`);
  const result: RakuRequirement = { name };
  const suffix = value.slice(name.length);
  let length = 0;
  for (const match of suffix.matchAll(/:(ver|auth|api)<([^<>\r\n]+)>/g)) {
    const [, attribute, selection] = match;
    const key = attribute === "ver" ? "version" : attribute === "auth" ? "auth" : "api";
    if (match.index !== length || !selection || result[key] !== undefined) break;
    result[key] = selection;
    length += match[0].length;
  }
  if (length !== suffix.length) throw new Error(`Unsupported Raku dependency specification: ${value}`);
  return result;
}

export function assertRakuIdentity(archive: RakuArchive, metadata: RakuMetadata): void {
  for (const key of ["name", "version", "auth", "api"] as const)
    if (archive[key] !== metadata[key])
      throw new Error(`Locked Raku distribution ${archive.name} has a different ${key} in its archive`);
}

type RakuProbe = [kind: "version" | "core", value: string, constraint: string];

function rakuProviders<T extends RakuMetadata>(locked: readonly T[]): Map<string, T[]> {
  const providers = new Map<string, T[]>();
  for (const distribution of locked) {
    for (const name of new Set([distribution.name, ...distribution.provides])) {
      const entries = providers.get(name);
      if (entries) entries.push(distribution);
      else providers.set(name, [distribution]);
    }
  }
  return providers;
}

/** Parse the frozen graph once. Only unqualified names may use the
 * compiler's core repository, including names containing namespace separators. */
export function rakuDependencyGraph<T extends RakuMetadata>(root: RakuMetadata, locked: readonly T[]) {
  const providers = rakuProviders(locked);
  const probes = new Map<string, RakuProbe>();
  const add = (...probe: RakuProbe) => probes.set(JSON.stringify(probe), probe);
  const edges = new Map(
    [root, ...locked].map(
      (distribution) =>
        [
          distribution,
          distribution.depends.map((specification) => {
            const { name, version, auth, api } = requirement(specification);
            const core = !version && !auth && !api;
            if (core) add("core", name, "");
            const possible = (providers.get(name) ?? []).filter((entry) => !auth || auth === entry.auth);
            for (const entry of possible) {
              if (version && entry.version && entry.version !== version) add("version", entry.version, version);
              if (api && entry.api && entry.api !== api) add("version", entry.api, api);
            }
            return { name, specification, core, version, api, possible };
          }),
        ] as const,
    ),
  );
  function order(matchesVersion: (actual: string, constraint: string) => boolean, builtIn: (name: string) => boolean) {
    const ordered: T[] = [];
    const visited = new Set<T>(),
      visiting = new Set<T>();
    // A frame remembers the next dependency to examine. Complete a distribution
    // only after its last prerequisite, without recursing on the JS stack.
    const pending: { distribution: RakuMetadata; next: number; locked?: T }[] = [{ distribution: root, next: 0 }];
    while (pending.length) {
      const frame = pending[pending.length - 1];
      if (!frame) break;
      const edge = edges.get(frame.distribution)?.[frame.next++];
      if (!edge) {
        pending.pop();
        if (frame.locked) {
          visited.add(frame.locked);
          visiting.delete(frame.locked);
          ordered.push(frame.locked);
        }
        continue;
      }
      const { name, core, possible, version, api, specification } = edge;
      const candidates = possible.filter(
        (entry) => (!version || matchesVersion(entry.version, version)) && (!api || matchesVersion(entry.api, api)),
      );
      const dependency = candidates[0];
      if (!dependency && core && builtIn(name)) continue;
      if (!dependency || candidates.length !== 1)
        throw new Error(
          `${frame.distribution.name}: expected one locked provider of ${specification}, found ${String(candidates.length)}`,
        );
      if (visiting.has(dependency)) throw new Error(`Raku dependency cycle at ${dependency.name}`);
      if (visited.has(dependency)) continue;
      visiting.add(dependency);
      pending.push({ distribution: dependency, locked: dependency, next: 0 });
    }
    if (visited.size !== locked.length) throw new Error(`${rakuLockFile}: contains unused distributions`);
    return ordered;
  }
  return { probes, order };
}

export function rakuArchiveIntegrity(archive: RakuArchive): string {
  return sha256Integrity(archive.sha256);
}

export function rakuArchiveDestination(archive: RakuArchive): string {
  return `raku/${archive.sha256}-${posix.basename(new URL(archive.url).pathname)}`;
}
