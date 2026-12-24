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
            [...versions].sort(([a], [b]) => a.localeCompare(b)).map(([file, names]) => [file, [...names].sort()]),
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
