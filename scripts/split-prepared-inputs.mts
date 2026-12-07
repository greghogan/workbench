import { isMainScript } from "./script-entry.mjs";
import {
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { strings } from "../app/src/core/runtime/values.mjs";

const toolLocations = ["cache/uv-python", "cache/container-tools", "cache/ci/rustup", "cache/ci/cargo/bin"];

function toolEntries(source: string): string[] {
  const path = "cache/toolchains";
  // These are installed while acquiring a C/C++ or PHP project's locked dependencies.
  const preparedProjectTools = new Set(["vcpkg", "xdebug"]);
  return [
    ...toolLocations,
    ...(existsSync(join(source, path))
      ? readdirSync(join(source, path))
          .filter((name) => !preparedProjectTools.has(name))
          .map((name) => `${path}/${name}`)
      : []),
  ];
}

export function copyPreparedTools(source: string, output: string, installations: readonly string[]) {
  [source, output] = layerPaths(source, output);
  const selected = new Set<string>();
  for (const installation of installations) {
    const path = relative(source, installation).split(sep).join("/");
    if (
      !/^(?:cache\/toolchains\/[^/]+\/[^/]+(?:\/[^/]+)*|cache\/uv-python\/[^/]+(?:\/[^/]+)*|cache\/ci\/rustup\/toolchains\/[^/]+)$/.test(
        path,
      )
    )
      throw new Error(`Prepared installation is outside the tool layer: ${installation}`);
    if (/^cache\/toolchains\/(?:vcpkg|xdebug)\//.test(path)) continue;
    if (
      !lstatSync(installation).isDirectory() ||
      relative(realpathSync(source), realpathSync(installation)).split(sep).join("/") !== path
    )
      throw new Error(`Invalid prepared installation: ${installation}`);
    selected.add(path);
    if (path.startsWith("cache/ci/rustup/toolchains/")) {
      for (const support of ["cache/ci/rustup/settings.toml", "cache/ci/cargo/bin"])
        if (existsSync(join(source, support))) selected.add(support);
    }
  }
  mkdirSync(output, { recursive: true });
  copyPreparedPaths([...selected].map((location) => [join(source, location), join(output, location)]));
}

function copyPreparedPaths(paths: [string, string][], omitted: ReadonlySet<string> = new Set()) {
  const links = new Map<string, string>();
  const duplicates: [string, string][] = [];
  for (const [source, destination] of paths) {
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path, target) => {
        if (omitted.has(path)) return false;
        const stat = lstatSync(path, { bigint: true });
        if (stat.isFile() && stat.nlink > 1n && stat.ino > 0n) {
          const key = `${String(stat.dev)}:${String(stat.ino)}`;
          const first = links.get(key);
          if (first) duplicates.push([first, target]);
          else links.set(key, target);
        }
        return true;
      },
    });
  }
  // Compiler installation receipts depend on hard links surviving the layer copy.
  for (const [first, duplicate] of duplicates) {
    rmSync(duplicate);
    linkSync(first, duplicate);
  }
}

function layerPaths(source: string, output: string): [string, string] {
  source = resolve(source);
  output = resolve(output);
  const within = (root: string, path: string) => {
    const name = relative(root, path);
    return !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`);
  };
  if (within(source, output) || within(output, source))
    throw new Error("Prepared layer directories must be distinct and must not contain one another");
  if (existsSync(output)) throw new Error("Prepared layer output already exists");
  if (!lstatSync(source).isDirectory()) throw new Error("Prepared inputs must be a directory, not a file or link");
  return [source, output];
}

export function copyPreparedDependencies(source: string, output: string) {
  [source, output] = layerPaths(source, output);
  const omitted = new Set(
    ["cache/builds", "cache/dependencies", ...toolEntries(source)].map((path) => join(source, path)),
  );
  copyPreparedPaths([[source, output]], omitted);
}
if (isMainScript(import.meta.url)) {
  const [mode, source, output, receipt] = process.argv.slice(2);
  if (mode === "--tools-only" && source && output && receipt) {
    const selected = strings(JSON.parse(readFileSync(receipt, "utf8")), "Invalid prepared installation list");
    copyPreparedTools(source, output, selected);
  } else if (mode === "--dependencies-only" && source && output && !receipt) copyPreparedDependencies(source, output);
  else throw new Error("Supply --tools-only SOURCE OUTPUT RECEIPT or --dependencies-only SOURCE OUTPUT");
}
