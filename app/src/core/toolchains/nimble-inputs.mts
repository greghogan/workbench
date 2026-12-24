import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, createReadStream, lstatSync, readdirSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";

export const lockFile = "nimble.lock";
export const sourcesFile = "managed-extra-inputs.json";
const inputLimit = 4 * 1024 * 1024;
const gitArchive = /^https:\/\/codeload\.github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tar\.gz\/([a-f0-9]{40})$/;
const versionPattern = /^\d+\.\d+\.\d+$/;

export interface NimbleSource {
  name: string;
  revision: string;
  srcDir: string;
  url: string;
  hash: string;
  destination: string;
}

export interface NimbleCandidate {
  source: NimbleSource;
  repository: string;
  archiveDir: string;
  sha256: string;
}

export interface LockedNimblePackage extends NimbleCandidate {
  version: string;
  dependencies: string[];
  sha1: string;
}

export function nimbleBytes(root: string, file: string) {
  const path = join(root, file);
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK),
  );
  try {
    const info = fstatSync(descriptor);
    const leaf = lstatSync(path);
    if (!info.isFile() || !leaf.isFile() || leaf.dev !== info.dev || leaf.ino !== info.ino || info.size > inputLimit)
      throw new Error(`Invalid Nimble input: ` + file);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, null);
      if (!count) throw new Error("Truncated Nimble input: " + file);
      offset += count;
    }
    if (fstatSync(descriptor).size !== info.size) throw new Error("Changed Nimble input: " + file);
    return bytes;
  } finally {
    closeSync(descriptor);
  }
}

export function sha256(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}

function record(value: unknown, name: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`Invalid ${name}`);
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string) {
  if (typeof value !== "string") throw new Error(`Invalid ${name}`);
  return value;
}

export function normalizedPackage(name: string) {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))
    throw new Error(`Invalid Nimble package name: ${name}`);
  return name.toLowerCase().replaceAll("_", "");
}

export function nimbleManifest(root: string) {
  const [manifest, additional] = readdirSync(root, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".nimble"),
  );
  if (!manifest || additional) throw new Error("The Nimble root requires exactly one project .nimble manifest");
  return manifest.name;
}

export function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function portablePath(value: string, root = false) {
  if (root && value === ".") return value;
  if (
    !value ||
    isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /[\\:]/.test(value) ||
    hasControlCharacter(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error(`Invalid Nimble source path: ${value}`);
  return value;
}

export function nimbleCandidates(root: string) {
  const sourceBytes = nimbleBytes(root, sourcesFile);
  const inventory = record(JSON.parse(sourceBytes.toString("utf8")), "Nimble source inventory");
  if (inventory.schema_version !== 1 || !Array.isArray(inventory.inputs))
    throw new Error("Unsupported Nimble source inventory");
  const sourceHashes = record(inventory.source_hashes ?? {}, "Nimble input hashes");
  const candidates = new Map<string, NimbleCandidate>();
  const destinations = new Set<string>();
  for (const input of inventory.inputs as unknown[]) {
    const entry = record(input, "Nimble source");
    const source = {
      name: text(entry.name, "Nimble source name"),
      revision: text(entry.revision, "Nimble source revision"),
      srcDir: portablePath(text(entry.srcDir, "Nimble source directory"), true),
      url: text(entry.url, "Nimble source URL"),
      hash: text(entry.hash, "Nimble source SHA-256"),
      destination: portablePath(text(entry.destination, "Nimble archive destination")),
    };
    const key = normalizedPackage(source.name);
    if (key === "nim") throw new Error("Select Nim through Workbench's compiler pin");
    const url = gitArchive.exec(source.url);
    const owner = url?.[1];
    const repository = url?.[2];
    if (
      !owner ||
      !repository ||
      [owner, repository].some((part) => part === "." || part === "..") ||
      source.revision !== url[3] ||
      !source.destination.endsWith(".tar.gz")
    )
      throw new Error(`Nimble source ${source.name} requires a GitHub revision TAR/GZip archive`);
    const digest = /^sha256-([A-Za-z0-9+/]{43}=)$/.exec(source.hash)?.[1];
    if (!digest || Buffer.from(digest, "base64").toString("base64") !== digest)
      throw new Error(`Invalid SHA-256 for Nimble source ${source.name}`);
    if (candidates.has(key) || destinations.has(source.destination.toLowerCase()))
      throw new Error(`Duplicate Nimble source or archive destination: ${source.name}`);
    destinations.add(source.destination.toLowerCase());
    candidates.set(key, {
      source,
      repository: `https://github.com/${owner}/${repository}`,
      archiveDir: `${repository}-${source.revision}`,
      sha256: Buffer.from(digest, "base64").toString("hex"),
    });
  }
  return { candidates, sourceHashes, sourceBytes };
}

export function orderedNimblePackages(
  packages: ReadonlyMap<string, LockedNimblePackage>,
  roots = [...packages.keys()],
) {
  const ordered: LockedNimblePackage[] = [];
  const active = new Set<string>();
  const seen = new Set<string>();
  function visit(key: string) {
    if (seen.has(key)) return;
    if (active.has(key)) throw new Error(`Cyclic dependency in Nimble lock: ${key}`);
    const entry = packages.get(key);
    if (!entry) throw new Error(`Nimble lock is missing dependency ${key}`);
    active.add(key);
    for (const dependency of entry.dependencies) visit(normalizedPackage(dependency));
    active.delete(key);
    seen.add(key);
    ordered.push(entry);
  }
  for (const key of roots) visit(key);
  return ordered;
}

export function frozenNimbleInputs(root: string) {
  const manifest = nimbleManifest(root);
  const manifestBytes = nimbleBytes(root, manifest);
  const lockBytes = nimbleBytes(root, lockFile);
  const { candidates, sourceBytes, sourceHashes } = nimbleCandidates(root);
  const lock = record(JSON.parse(lockBytes.toString("utf8")), "nimble.lock");
  if (lock.version !== 1 && lock.version !== 2) throw new Error("Unsupported Nimble lock version");
  if (Object.keys(record(lock.tasks ?? {}, "Nimble task dependencies")).length)
    throw new Error("Task-specific Nimble dependencies require explicit source support");
  for (const [file, bytes] of [
    [manifest, manifestBytes],
    [lockFile, lockBytes],
  ] as const)
    if (sourceHashes[file] !== sha256(bytes))
      throw new Error(`${file} changed. Refresh the Nimble lock and verified source inventory together.`);

  const packages = new Map<string, LockedNimblePackage>();
  for (const [name, value] of Object.entries(record(lock.packages, "Nimble dependency graph"))) {
    const key = normalizedPackage(name);
    const candidate = candidates.get(key);
    const entry = record(value, `locked Nimble package ${name}`);
    const version = text(entry.version, `version of ${name}`);
    const url = text(entry.url, `GitHub repository for ${name}`)
      .replace(/\/$/, "")
      .replace(/\.git$/, "");
    if (
      !candidate ||
      packages.has(key) ||
      !versionPattern.test(version) ||
      url !== candidate.repository ||
      entry.downloadMethod !== "git" ||
      entry.vcsRevision !== candidate.source.revision ||
      !Array.isArray(entry.dependencies)
    )
      throw new Error(`Invalid or missing verified archive for locked Nimble package: ${name}`);
    const sha1 = text(record(entry.checksums, `Nimble checksums for ${name}`).sha1, `Nimble checksum for ${name}`);
    if (!/^[a-f0-9]{40}$/.test(sha1)) throw new Error(`Invalid Nimble checksum for ${name}`);
    const dependencies = (entry.dependencies as unknown[]).map((dep) => text(dep, `dependency of ${name}`));
    if (new Set(dependencies.map(normalizedPackage)).size !== dependencies.length)
      throw new Error(`Duplicate Nimble dependency of ${name}`);
    packages.set(key, { ...candidate, version, dependencies, sha1 });
  }
  if (packages.size !== candidates.size) throw new Error("Nimble source inventory has an archive absent from the lock");
  return {
    ordered: orderedNimblePackages(packages),
    hashes: [manifestBytes, lockBytes, sourceBytes].map(sha256),
  };
}

export async function verifiedNimbleTree(directory: string, entry: NimbleCandidate, signal: AbortSignal) {
  const root = join(directory, entry.archiveDir);
  const [top, sibling] = readdirSync(directory);
  if (top !== entry.archiveDir || sibling || !lstatSync(root).isDirectory())
    throw new Error(`Archive for ${entry.source.name} does not contain its locked revision`);
  const files: string[] = [];
  function visit(base: string, prefix = "") {
    signal.throwIfAborted();
    for (const item of readdirSync(base, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (item.isFile()) files.push(name);
      else if (item.isDirectory()) visit(join(base, item.name), name + "/");
      else throw new Error(`Unexpected entry in Nimble source archive: ${name}`);
    }
  }
  visit(root);
  const checksum = createHash("sha1");
  for (const file of files.sort()) {
    checksum.update(file);
    for await (const bytes of createReadStream(join(root, file), { signal })) checksum.update(bytes as Buffer);
  }
  const path = join(root, entry.source.srcDir);
  if (!lstatSync(path).isDirectory()) throw new Error(`Missing locked source directory for ${entry.source.name}`);
  return { root, path, sha1: checksum.digest("hex") };
}

export async function frozenNimbleTree(directory: string, entry: LockedNimblePackage, signal: AbortSignal) {
  const tree = await verifiedNimbleTree(directory, entry, signal);
  if (tree.sha1 !== entry.sha1)
    throw new Error(`Nimble lock checksum mismatch for ${entry.source.name} ${entry.version}`);
  return tree;
}

interface Requirement {
  name: string;
  range: string;
}

/** Lock authoring accepts literal metadata and requires statements without evaluating NimScript. */
export function literalNimbleManifest(filename: string, bytes: Buffer) {
  const requirements: Requirement[] = [];
  let version: string | undefined;
  let srcDir = ".";
  for (const line of bytes.toString("utf8").split(/\r?\n/)) {
    const content = /^(?:"(?:\\.|[^"\\])*"|[^"#])*/.exec(line)?.[0]?.trim();
    if (!content) continue;
    const item = /^(version|srcDir)\s*=\s*("(?:\\.|[^"\\])*")$/.exec(content);
    if (item) {
      const value = text(JSON.parse(item[2] ?? ""), `${filename} manifest value`);
      if (item[1] === "version") {
        if (version !== undefined || !versionPattern.test(value))
          throw new Error(`${filename}: expected one exact version`);
        version = value;
      } else srcDir = portablePath(value, true);
      continue;
    }

    const requires = /^requires\s+("(?:\\.|[^"\\])*"(?:\s*,\s*"(?:\\.|[^"\\])*")*)$/.exec(content)?.[1];
    if (requires) {
      for (const literal of requires.matchAll(/"(?:\\.|[^"\\])*"/g)) {
        const value = text(JSON.parse(literal[0]), `${filename} dependency`);
        const match = /^([A-Za-z][A-Za-z0-9_]*)(.*)$/.exec(value.trim());
        if (!match?.[1]) throw new Error(`${filename}: unsupported Nimble dependency ${value}`);
        requirements.push({ name: match[1], range: match[2]?.trim() ?? "" });
      }
      continue;
    }

    // These literal assignments describe package metadata or output paths.
    if (/^(?:author|description|license|binDir|backend)\s*=\s*"(?:\\.|[^"\\])*"$/.test(content)) continue;
    if (
      /^(?:bin|installDirs|installExt|installFiles|skipDirs|skipExt|skipFiles)\s*=\s*@?\[\s*(?:"(?:\\.|[^"\\])*"(?:\s*,\s*"(?:\\.|[^"\\])*")*\s*,?)?\s*\]$/.test(
        content,
      )
    )
      continue;
    if (
      /^namedBin\s*=\s*\{\s*"[^"\\]*"\s*:\s*"[^"\\]*"(?:\s*,\s*"[^"\\]*"\s*:\s*"[^"\\]*")*\s*\}\.toTable$/.test(content)
    )
      continue;
    throw new Error(
      `${filename}: guarded Nimble lock authoring requires literal top-level metadata and requires statements`,
    );
  }
  if (version === undefined) throw new Error(`${filename}: missing package version`);
  return { version, srcDir, requirements };
}

function resolveRequirement(requirement: Requirement, version: string) {
  if (!requirement.range) return;
  for (const part of requirement.range.split("&&")) {
    const match = /^\s*(>=|<=|==|>|<)?\s*(\d+\.\d+\.\d+)\s*$/.exec(part);
    if (!match?.[2]) throw new Error(`Unsupported Nimble version range: ${requirement.name} ${requirement.range}`);
    const order = version.localeCompare(match[2], "en", { numeric: true });
    const satisfies = { "==": order === 0, ">=": order >= 0, "<=": order <= 0, ">": order > 0, "<": order < 0 };
    if (satisfies[(match[1] ?? "==") as keyof typeof satisfies]) continue;
    throw new Error(`Nimble dependency ${requirement.name} ${requirement.range} does not accept version ${version}`);
  }
}

export type ResolvedNimbleCandidate = Omit<LockedNimblePackage, "dependencies"> & { requirements: Requirement[] };

export function resolveNimbleGraph(
  manifest: ReturnType<typeof literalNimbleManifest>,
  verified: ReadonlyMap<string, ResolvedNimbleCandidate>,
  nimVersion: string,
) {
  function resolve(requirements: Requirement[]) {
    const dependencies = new Set<string>();
    for (const requirement of requirements) {
      const key = normalizedPackage(requirement.name);
      if (key === "nim") {
        resolveRequirement(requirement, nimVersion);
        continue;
      }
      const candidate = verified.get(key);
      if (!candidate) throw new Error(`No reviewed GitHub archive declared for Nimble dependency ${requirement.name}`);
      resolveRequirement(requirement, candidate.version);
      dependencies.add(candidate.source.name);
    }
    return [...dependencies];
  }
  const packages = new Map(
    [...verified].map(
      ([key, candidate]) => [key, { ...candidate, dependencies: resolve(candidate.requirements) }] as const,
    ),
  );
  const ordered = orderedNimblePackages(packages, resolve(manifest.requirements).map(normalizedPackage));
  if (ordered.length !== verified.size)
    throw new Error("Remove Nimble source declarations that are outside the resolved graph");
  return ordered;
}
