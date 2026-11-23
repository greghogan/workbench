import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface CMakeTargetSelection {
  release_target?: string;
  release_verifier?: string;
  coverage_targets?: string[];
}

/** Ask CMake for the configured targets, including output names and installation rules. */
export function requestCMakeTargets(build: string): void {
  const query = join(build, ".cmake/api/v1/query");
  mkdirSync(query, { recursive: true });
  writeFileSync(join(query, "codemodel-v2"), "");
}

interface Configuration {
  projects: { parentIndex?: number; targetIndexes?: number[] }[];
  targets: { jsonFile: string }[];
}
interface Target {
  name: string;
  type: string;
  nameOnDisk?: string;
  artifacts?: { path: string }[];
  install?: { destinations: { path: string }[] };
}

export function cmakeTargetOutputs(
  build: string,
  role: "release" | "coverage",
  selection?: CMakeTargetSelection,
): string[] {
  const reply = join(build, ".cmake/api/v1/reply");
  function read(file: string): unknown {
    if (!file || basename(file) !== file || !file.endsWith(".json")) throw new Error("Invalid CMake reply filename");
    return JSON.parse(readFileSync(join(reply, file), "utf8")) as unknown;
  }
  const index = readdirSync(reply)
    .filter((name) => name.startsWith("index-") && name.endsWith(".json"))
    .sort()
    .at(-1);
  if (!index) throw new Error("CMake did not return a target index");
  const { reply: models } = read(index) as { reply: { "codemodel-v2": { jsonFile: string } } };
  const { configurations } = read(models["codemodel-v2"].jsonFile) as { configurations: Configuration[] };
  const [config] = configurations;
  if (!config || configurations.length !== 1) throw new Error("Expected one configuration in the CMake build");
  const own = new Set(config.projects.filter((p) => p.parentIndex === undefined).flatMap((p) => p.targetIndexes ?? []));
  const targets = config.targets
    .map((ref, i) => ({ ...(read(ref.jsonFile) as Target), own: own.has(i) }))
    .filter(
      (t) => t.type === "EXECUTABLE" || (role === "coverage" && ["SHARED_LIBRARY", "MODULE_LIBRARY"].includes(t.type)),
    );
  const names =
    role === "coverage"
      ? selection?.coverage_targets
      : selection?.release_target === undefined
        ? undefined
        : [selection.release_target];
  let selected = targets.filter((t) => t.own);
  if (names !== undefined) {
    if (
      !Array.isArray(names) ||
      !names.length ||
      !names.every((name) => typeof name === "string") ||
      new Set(names).size !== names.length
    )
      throw new Error(`Invalid CMake ${role} target selection`);
    selected = names.map((name) => {
      const target = targets.find((t) => t.name === name);
      if (!target)
        throw new Error(`Unknown CMake ${role} target '${name}'. Available: ${targets.map((t) => t.name).join(", ")}`);
      return target;
    });
  } else if (role === "release") {
    const installed = selected.filter((t) => t.install?.destinations.length);
    if (installed.length) selected = installed;
  }
  if (role === "release" && selected.length !== 1)
    throw new Error(
      `Select cmake.release_target in workbench/quality.json. Candidates: ${selected.map((t) => t.name).join(", ") || "none"}`,
    );
  if (!selected.length) throw new Error("No CMake coverage targets found");
  return selected.map((target) => {
    const output = target.artifacts?.find((entry) => basename(entry.path) === target.nameOnDisk)?.path;
    if (!output) throw new Error(`CMake target '${target.name}' has no runtime output`);
    const path = resolve(build, output);
    const inside = relative(build, path);
    if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))
      throw new Error(`CMake target output is outside the build: ${output}`);
    return path;
  });
}
