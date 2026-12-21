import { compareOrdinal } from "../../runtime/invariants.js";
import { isRecord, isStringArray } from "../../runtime/values.mjs";
import { closeSync, constants, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { execute } from "../tool-execution.js";

/** Read the dynamic contract without running the inspected program or its loader. */
export function readElfAbi(output: string) {
  const needed = [...output.matchAll(/\(NEEDED\)\s+Shared library: \[([^\]]+)\]/g)]
    .map((match) => match[1] ?? "")
    .sort();
  const soname = /\(SONAME\)\s+Library soname: \[([^\]]+)\]/.exec(output)?.[1];
  const rpath = /\(RPATH\)\s+Library rpath: \[([^\]]*)\]/.exec(output)?.[1];
  const runpath = /\(RUNPATH\)\s+Library runpath: \[([^\]]*)\]/.exec(output)?.[1];
  const versions = new Map<string, Set<string>>();
  let library: Set<string> | undefined;
  for (const line of output.split("\n")) {
    // Definition and symbol tables also contain Name and Flags. Only dependency entries belong to a provider.
    if (/^\s*Version (?:definition|needs|symbols) section/.test(line)) library = undefined;
    const file = /\bVersion:\s+\d+\s+File:\s+(.+?)\s+Cnt:\s+\d+/.exec(line)?.[1];
    if (file) {
      library = versions.get(file) ?? new Set();
      versions.set(file, library);
    }
    const version = /\bName:\s+(\S+)\s+Flags:.*\bVersion:\s+\d+/.exec(line)?.[1];
    if (version) library?.add(version);
  }
  return {
    needed,
    ...(soname ? { soname } : {}),
    ...(rpath === undefined ? {} : { rpath }),
    ...(runpath === undefined ? {} : { runpath }),
    ...(versions.size
      ? {
          versions: Object.fromEntries(
            [...versions].sort(([a], [b]) => compareOrdinal(a, b)).map(([file, names]) => [file, [...names].sort()]),
          ),
        }
      : {}),
  };
}

/** Ignore static archives, relocatable objects and symlinks. The latter are represented by their retained targets. */
function loadableElf(path: string): boolean {
  const header = Buffer.alloc(18);
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    if (readSync(file, header) !== header.length || header.readUInt32BE(0) !== 0x7f454c46) return false;
    if ((header[4] !== 1 && header[4] !== 2) || (header[5] !== 1 && header[5] !== 2))
      throw new Error("Invalid ELF class or encoding: " + path);
    const type = header[5] === 2 ? header.readUInt16BE(16) : header.readUInt16LE(16);
    return type === 2 || type === 3; // ET_EXEC or ET_DYN
  } finally {
    closeSync(file);
  }
}

export function inspectNativeElfAbi(directory: string, readelf: string) {
  const files = readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .flatMap((entry) => {
      const file = join(entry.parentPath, entry.name);
      // Libraries need no execute bit. Avoid opening documents, sources, and other inert data.
      return /(?:\.so(?:\..*)?|\.node)$/.test(entry.name) || (statSync(file).mode & 0o111) !== 0 ? [file] : [];
    })
    .sort();
  return files.filter(loadableElf).map((file) => ({
    path: relative(directory, file),
    ...readElfAbi(
      execute(readelf, ["--wide", "--dynamic", "--version-info", file], {
        capture: true,
        env: { ...process.env, LC_ALL: "C" },
      }),
    ),
  }));
}

type ELFRequirement = ReturnType<typeof inspectNativeElfAbi>[number];
const loaderFields = ["soname", "rpath", "runpath"] as const;
function loader(file: Record<string, unknown>) {
  const values: Partial<Record<(typeof loaderFields)[number], string>> = {};
  for (const key of loaderFields) {
    const value = file[key];
    if (value === undefined) continue;
    if (typeof value !== "string") throw new Error("Invalid ABI loader metadata");
    values[key] = value;
  }
  return values;
}
export const abiPrefix = "Native ELF ABI ";

/** Compare evidence for one platform at a time. Match the component and its
 * provider together: moving an existing requirement to another binary matters. */
export function nativeAbiBaseline(log: string, platform: string) {
  const tools = new Map<
    string,
    { tool: string; version: string; sha256: string; files: Map<string, ELFRequirement> }
  >();
  for (const line of log.split(/\r?\n/)) {
    if (!line.startsWith(abiPrefix)) continue;
    const entry: unknown = JSON.parse(line.slice(abiPrefix.length));
    if (!isRecord(entry) || typeof entry.platform !== "string") throw new Error("Invalid native ABI evidence");
    if (entry.platform !== platform) continue;
    const { tool, version, sha256, components } = entry;
    if (
      typeof tool !== "string" ||
      typeof version !== "string" ||
      typeof sha256 !== "string" ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !Array.isArray(components) ||
      !components.length
    )
      throw new Error("Expected a pinned native ABI report for " + platform);
    const installation = entry.installation;
    if (installation !== undefined && (typeof installation !== "string" || !installation))
      throw new Error("Invalid ABI installation");
    const key = installation === undefined ? tool : JSON.stringify([tool, installation]);
    const previous = tools.get(key);
    if (previous && (previous.version !== version || previous.sha256 !== sha256))
      throw new Error(`Select a single ${tool} pin for ${platform}`);
    const files = new Map<string, ELFRequirement>();
    for (const file of components) {
      if (!isRecord(file) || typeof file.path !== "string" || !isStringArray(file.needed) || files.has(file.path))
        throw new Error("Invalid ABI component inventory");
      const versions = file.versions ?? {};
      if (!isRecord(versions) || !Object.values(versions).every(isStringArray))
        throw new Error("Invalid ABI symbol versions");
      files.set(file.path, {
        path: file.path,
        needed: [...file.needed].sort(),
        versions: Object.fromEntries(
          Object.entries(versions as Record<string, string[]>)
            .sort(([a], [b]) => compareOrdinal(a, b))
            .map(([lib, names]) => [lib, [...names].sort()]),
        ),
        ...loader(file),
      });
    }
    if (
      previous &&
      (files.size !== previous.files.size ||
        [...files].some(([path, file]) => JSON.stringify(previous.files.get(path)) !== JSON.stringify(file)))
    )
      throw new Error("Conflicting ABI inventories for " + tool + " on " + platform);
    tools.set(key, { tool, version, sha256, files });
  }
  if (!tools.size) throw new Error("No native ABI evidence for " + platform);
  return tools;
}

export function nativeAbiChanges(
  previous: ReturnType<typeof nativeAbiBaseline>,
  tool: string,
  components: readonly ELFRequirement[],
  installation?: string,
) {
  const candidates = [...previous.values()].filter((entry) => entry.tool === tool);
  const exact = installation ? previous.get(JSON.stringify([tool, installation])) : undefined;
  if (!exact && candidates.length > 1) throw new Error("Select a single installation to compare " + tool);
  const baseline = exact ?? candidates[0];
  if (!baseline) return { status: "new tool" };
  const current = new Map(components.map((component) => [component.path, component]));
  const additions = components.flatMap(({ path, needed, versions }) => {
    const old = baseline.files.get(path);
    const libraries = needed.filter((library) => !old?.needed.includes(library));
    const symbols = Object.entries(versions ?? {}).flatMap(([library, names]) => {
      const added = names.filter((name) => !old?.versions?.[library]?.includes(name));
      return added.length ? [{ library, versions: added }] : [];
    });
    return libraries.length || symbols.length ? [{ path, libraries, symbols }] : [];
  });
  const loaderChanges = [...new Set([...baseline.files.keys(), ...components.map((file) => file.path)])]
    .sort()
    .flatMap((path) => {
      const before = loader(baseline.files.get(path) ?? {});
      const after = loader(current.get(path) ?? {});
      return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ path, before, after }];
    });
  return {
    version: baseline.version,
    sha256: baseline.sha256,
    additions,
    ...(loaderChanges.length ? { loaderChanges } : {}),
  };
}
