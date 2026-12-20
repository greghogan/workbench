import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, records, string } from "../runtime/values.mjs";

export const luaArchiveFile = "luarocks-archives.json";
export const luaLockFile = "luarocks.lock";
export const luaInputFiles = [luaLockFile, luaArchiveFile] as const;

const rockName = /^[a-z0-9_][a-z0-9_.-]*(?:\/[a-z0-9_][a-z0-9_.-]*)?$/;
const rockVersion = /^[A-Za-z0-9][A-Za-z0-9._+-]*-\d+$/;
export const luaDependencyGroups = ["dependencies", "build_dependencies", "test_dependencies"] as const;
export type LuaDependencyGroup = (typeof luaDependencyGroups)[number];
const lockGroups: ReadonlySet<string> = new Set(luaDependencyGroups);
const rockspecName = /^[A-Za-z0-9][A-Za-z0-9_.+-]*\.rockspec$/;

export function luaRockspecs(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && rockspecName.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export function selectLuaRockspec(directory: string, selected?: string): string {
  if (selected !== undefined) {
    if (!rockspecName.test(selected) || !lstatSync(join(directory, selected), { throwIfNoEntry: false })?.isFile())
      throw new Error("Select a regular .rockspec file in the Lua root");
    return selected;
  }
  const files = luaRockspecs(directory);
  if (files.length !== 1 || !files[0])
    throw new Error("The Lua root needs one rockspec or an explicit --rockspec selection");
  return files[0];
}
const interpreterRocks = new Set(["lua", "utf8"]);

/** Read the literal table emitted by LuaRocks without executing the lock as a program. */
export interface LuaDependencyLock {
  versions: ReadonlyMap<string, string>;
  groups: ReadonlyMap<LuaDependencyGroup, ReadonlySet<string>>;
}

export function parseLuaRocksLock(contents: string): LuaDependencyLock {
  const trivia = /[\t\n\v\f\r ]+|--\[(=*)\[|--[^\r\n]*/y;
  const token = /"([^"\\\r\n]*)"|'([^'\\\r\n]*)'|([A-Za-z_][A-Za-z0-9_]*)|([{}[\]=,;])/y;
  let offset = 0;
  let next: { value: string; quoted: boolean } | undefined;
  const advance = () => {
    for (;;) {
      trivia.lastIndex = offset;
      const match = trivia.exec(contents);
      if (!match) break;
      offset = trivia.lastIndex;
      const delimiter = match[1];
      if (delimiter === undefined) continue;
      const closing = `]${delimiter}]`;
      const end = contents.indexOf(closing, offset);
      if (end < 0) throw new Error("luarocks.lock: unterminated block comment");
      offset = end + closing.length;
    }
    token.lastIndex = offset;
    const match = token.exec(contents);
    next =
      match === null
        ? undefined
        : {
            value: match[1] ?? match[2] ?? match[3] ?? match[4] ?? "",
            quoted: match[1] !== undefined || match[2] !== undefined,
          };
    if (match) offset = token.lastIndex;
  };
  const invalid = () =>
    new Error(`luarocks.lock: expected a literal LuaRocks dependency table at offset ${String(offset)}`);
  const take = (value: string) => {
    if (next?.quoted || next?.value !== value) return false;
    advance();
    return true;
  };
  const expect = (value: string) => {
    if (!take(value)) throw invalid();
  };
  const table = (entry: (key: string) => void) => {
    expect("{");
    while (!take("}")) {
      const indexed = take("[");
      if (next?.quoted !== indexed || (!indexed && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(next.value))) throw invalid();
      const key = next.value;
      advance();
      if (indexed) expect("]");
      expect("=");
      entry(key);
      if (!take(",") && !take(";")) {
        expect("}");
        return;
      }
    }
  };

  advance();
  expect("return");
  const versions = new Map<string, string>();
  const groups = new Map<LuaDependencyGroup, ReadonlySet<string>>();
  table((key) => {
    const group = key as LuaDependencyGroup;
    if (!lockGroups.has(key) || groups.has(group)) throw new Error(`luarocks.lock: invalid dependency group ${group}`);
    const names = new Set<string>();
    groups.set(group, names);
    table((name) => {
      const version = next?.quoted ? next.value : "";
      if (!rockName.test(name) || !rockVersion.test(version) || names.has(name))
        throw new Error(`luarocks.lock: invalid or duplicate dependency ${name}`);
      const previous = versions.get(name);
      if (previous !== undefined && previous !== version)
        throw new Error(`luarocks.lock: ${name} has conflicting versions for the same installation tree`);
      names.add(name);
      versions.set(name, version);
      advance();
    });
  });
  take(";");
  if (next || offset !== contents.length) throw invalid();
  return { versions, groups };
}

export interface LuaArchive {
  name: string;
  version: string;
  url: string;
  sha256: string;
  /** A source publisher's detached signature and the identities reviewed with the archive. */
  signature?: { url: string; sha256: string; keys: string; signers: string[] };
  /** Some registry releases publish a rockspec and source tarball separately. */
  rockspec?: { url: string; sha256: string; sourceFile: string };
}

export const luaArchiveName = ({ name, version }: LuaArchive) =>
  `${name.slice(name.lastIndexOf("/") + 1)}-${version}.src.rock`;

export const luaRockspecDestination = (archive: LuaArchive) =>
  `luarocks/${archive.name}-${archive.version}/${luaArchiveName(archive).replace(/\.src\.rock$/, ".rockspec")}`;

export const luaArchiveDestination = (archive: LuaArchive) =>
  archive.rockspec
    ? `luarocks/${archive.name}-${archive.version}/${archive.rockspec.sourceFile}`
    : `luarocks/${archive.name}-${archive.version}.src.rock`;

export function luaArchiveInputs(archive: LuaArchive) {
  return [archive, ...(archive.rockspec ? [archive.rockspec] : [])];
}

function pinnedURL(value: unknown, label: string): URL {
  const url = new URL(string(value, `${luaArchiveFile}: missing ${label} URL`));
  if (url.protocol !== "https:" || url.username || url.password || url.hash)
    throw new Error(`${luaArchiveFile}: invalid ${label} URL`);
  return url;
}
function sha256Pin(value: unknown, label: string): string {
  const digest = string(value, `${luaArchiveFile}: missing SHA-256 for ${label}`);
  if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error(`${luaArchiveFile}: invalid SHA-256 for ${label}`);
  return digest;
}
function readPublisherProof(value: unknown): NonNullable<LuaArchive["signature"]> {
  const proof = record(value, "Invalid LuaRocks publisher proof");
  const keys = string(proof.keys, "LuaRocks publisher proof requires its reviewed OpenPGP certificate");
  const signers = proof.signers;
  if (
    !Array.isArray(signers) ||
    !signers.length ||
    signers.some((id: unknown) => typeof id !== "string" || !/^[A-F0-9]{40}(?:[A-F0-9]{24})?$/.test(id))
  )
    throw new Error("LuaRocks publisher proof requires pinned full signer fingerprints");
  return {
    url: pinnedURL(proof.url, "publisher proof").href,
    sha256: sha256Pin(proof.sha256, "publisher proof"),
    keys,
    signers: signers as string[],
  };
}

export function readLuaInputs(directory: string) {
  const read = (file: (typeof luaInputFiles)[number]) =>
    readBoundedFile(join(directory, file), 1024 * 1024, file).toString("utf8");
  const { versions, groups } = parseLuaRocksLock(read(luaLockFile));
  const data = record(JSON.parse(read(luaArchiveFile)), "Invalid LuaRocks archive inventory");
  if (data.schema_version !== 1) throw new Error(`${luaArchiveFile}: expected schema version 1`);
  const entries = records(data.rocks, `${luaArchiveFile}: expected a rocks array`);
  const archives = new Map<string, LuaArchive>();
  const installedNames = new Set<string>();
  for (const entry of entries) {
    const name = string(entry.name, `${luaArchiveFile}: missing rock name`);
    const version = string(entry.version, `${luaArchiveFile}: missing rock version`);
    const sha256 = sha256Pin(entry.sha256, name);
    const url = pinnedURL(entry.url, "source rock");
    const bareName = name.slice(name.lastIndexOf("/") + 1);
    // LuaRocks 3.13 writes bare lock keys even when the dependency specifies a namespace.
    // The reviewed inventory can supply it, but a tree may contain only one rock for that key.
    const key = versions.has(name) ? name : bareName;
    const archive = { name, version, sha256, url: url.href };
    const signature = entry.signature === undefined ? undefined : readPublisherProof(entry.signature);
    const rockspec = entry.rockspec === undefined ? undefined : record(entry.rockspec, "Invalid LuaRocks rockspec");
    const recipe = rockspec && {
      url: pinnedURL(rockspec.url, "rockspec").href,
      sha256: sha256Pin(rockspec.sha256, `${name} rockspec`),
      sourceFile: string(rockspec.source_file, "LuaRocks source archive requires its filename"),
    };
    const namespace = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : undefined;
    if (
      namespace &&
      !signature &&
      ((recipe ? new URL(recipe.url) : url).hostname !== "luarocks.org" ||
        !(recipe ? new URL(recipe.url) : url).pathname.startsWith(`/manifests/${namespace}/`))
    )
      throw new Error(
        `${luaArchiveFile}: provide a verified publisher signature or the LuaRocks namespace URL for ${name}`,
      );
    if (
      !rockName.test(name) ||
      interpreterRocks.has(key) ||
      versions.get(key) !== version ||
      archives.has(key) ||
      installedNames.has(bareName) ||
      (recipe
        ? !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(?:tar\.gz|tgz|zip)$/.test(recipe.sourceFile) ||
          new URL(recipe.url).pathname.split("/").at(-1) !==
            luaArchiveName(archive).replace(/\.src\.rock$/, ".rockspec")
        : url.pathname.split("/").at(-1) !== luaArchiveName(archive))
    )
      throw new Error(`${luaArchiveFile}: invalid or mismatched source archive for ${name}`);
    installedNames.add(bareName);
    archives.set(key, { ...archive, ...(signature ? { signature } : {}), ...(recipe ? { rockspec: recipe } : {}) });
  }
  for (const [name, version] of versions) {
    if (!interpreterRocks.has(name) && !archives.has(name))
      throw new Error(`${luaArchiveFile}: missing locked rock ${name} ${version}`);
  }
  return { versions, groups, archives };
}

export function assertLuaInterpreter(versions: ReadonlyMap<string, string>, series: string): void {
  // The interpreter and UTF-8 library appear in the lock as virtual rocks.
  for (const name of interpreterRocks) {
    const version = versions.get(name);
    if (version !== undefined && version !== `${series}-1`)
      throw new Error(`luarocks.lock: ${name} requires ${version}; the selected interpreter uses Lua ${series}`);
  }
}

export function readLuaArchives(directory: string): LuaArchive[] {
  return [...readLuaInputs(directory).archives.values()];
}
