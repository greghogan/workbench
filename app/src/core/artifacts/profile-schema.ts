import {
  compilerCatalog,
  compilerFamilies,
  isCompilerFamily,
  type CompilerFamily,
} from "../toolchains/compiler-catalog.mjs";
import { InvalidInput } from "../runtime/input-errors.js";
import { relativePath } from "../runtime/paths.js";
import { imageRepository } from "./container-references.js";

export type Builder = "native" | "nix" | "guix";
export type Workspace = "host" | "devcontainer";
export interface ToolProfile {
  name: string;
  paths: string[];
  tools?: Partial<Record<"node" | "python" | "go" | "rust" | "java" | "ruby" | "php" | "nim" | CompilerFamily, string>>;
  compiler?: CompilerFamily;
  platforms?: string[];
}
export function layerCompression(setting: unknown = "zstd:3") {
  if (typeof setting === "string") {
    const [codec = "", value] = setting.split(":");
    const level = Number(value);
    if (setting === codec + ":" + String(level) && Number.isInteger(level)) {
      if (codec === "zstd" && level >= -131072 && level <= 22) return { codec, level: level || 3 } as const;
      if (codec === "gzip" && level >= 1 && level <= 9) return { codec, level } as const;
    }
  }
  throw new InvalidInput("offline.layer_compression requires zstd:-131072 through zstd:22 or gzip:1 through gzip:9");
}

export interface DevelopmentProfile {
  name: string;
  builder: Builder;
  workspace: Workspace;
  container_config?: string;
  toolchain?: string;
  dependency_cache?: "read-only" | "read-write";
  offline?: {
    kind?: "toolchain";
    paths?: string[];
    managed_profiles?: string[];
    inputs: string[];
    verify?: string[];
    verify_inputs?: string[];
    prepare?: string[];
    registry?: string;
    layer_compression?: string;
  };
}

export function validateOfflineRoots(profile: DevelopmentProfile, registered: readonly string[]): void {
  const { offline } = profile;
  if (!offline) return;
  const missing = offline.paths?.find((path) => !registered.includes(path));
  if (missing !== undefined)
    throw new InvalidInput(
      `${profile.name}: offline.paths must name registered language roots; '${missing}' is unregistered`,
    );
  const uncovered = offline.managed_profiles?.find((path) => !(offline.paths ?? registered).includes(path));
  if (uncovered !== undefined)
    throw new InvalidInput(
      `${profile.name}: offline.managed_profiles includes '${uncovered}' outside the toolchain image roots`,
    );
}

export function validateToolProfiles(value: unknown, context: string): void {
  if (!Array.isArray(value)) throw new InvalidInput(`${context}: expected an array of tool profiles`);
  const names = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new InvalidInput(`${context}: expected a profile table`);
    const profile = raw as Record<string, unknown>;
    fields(profile, ["name", "paths", "tools", "compiler", "platforms"], context);
    if (typeof profile.name !== "string" || !/^[a-z][a-z0-9_-]*$/.test(profile.name) || names.has(profile.name))
      throw new InvalidInput(`${context}: tool profiles need unique lowercase names`);
    names.add(profile.name);
    if (!Array.isArray(profile.paths) || !profile.paths.length || new Set(profile.paths).size !== profile.paths.length)
      throw new InvalidInput(`${context}: paths must select distinct registered roots`);
    for (const path of profile.paths) {
      if (typeof path !== "string") throw new InvalidInput(`${context}: paths must contain strings`);
      relativePath(path, context, true);
    }
    if (profile.compiler !== undefined && !isCompilerFamily(profile.compiler))
      throw new InvalidInput(`${context}: compiler must be clang, gcc, or msvc`);
    if (profile.tools !== undefined) {
      if (!profile.tools || typeof profile.tools !== "object" || Array.isArray(profile.tools))
        throw new InvalidInput(`${context}: tools must be a table of exact versions`);
      for (const [tool, version] of Object.entries(profile.tools)) {
        if (
          !["node", "python", "go", "rust", "java", "ruby", "php", "nim", ...compilerFamilies].includes(tool) ||
          typeof version !== "string" ||
          !(tool === "java" ? /^\d+(?:\.\d+)*\+\d+$/ : /^\d+\.\d+\.\d+$/).test(version)
        )
          throw new InvalidInput(`${context}: invalid exact tool version for '${tool}'`);
        if (isCompilerFamily(tool) && profile.compiler !== tool)
          throw new InvalidInput(`${context}: ${tool} version requires compiler = '${tool}'`);
      }
    }
    if (!profile.compiler && !Object.keys(profile.tools ?? {}).length)
      throw new InvalidInput(`${context}: select tools or a compiler`);
    if (
      profile.platforms !== undefined &&
      (!Array.isArray(profile.platforms) ||
        !profile.platforms.length ||
        profile.platforms.some(
          (platform) => !["linux-x64", "linux-arm64", "macos-arm64", "windows-x64"].includes(String(platform)),
        ))
    )
      throw new InvalidInput(`${context}: platforms must select supported native platforms`);
    if (
      isCompilerFamily(profile.compiler) &&
      !compilerCatalog[profile.compiler].managed &&
      (!Array.isArray(profile.platforms) || profile.platforms.length !== 1 || profile.platforms[0] !== "windows-x64")
    )
      throw new InvalidInput(`${context}: ${profile.compiler} profiles require platforms = ["windows-x64"]`);
  }
}
export interface ReleaseProfile {
  name: string;
  path: string;
  builder: Builder;
  format: string;
  platform: string;
  prepare: string[];
  verify: string[];
}

const formats: Record<Builder, readonly string[]> = {
  native: ["directory", "tarball", "docker", "apptainer"],
  nix: ["closure", "portable", "docker", "apptainer"],
  guix: ["tarball", "relocatable", "portable", "docker", "squashfs", "apptainer"],
};

function profiles(value: unknown, context: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new InvalidInput(`${context}: expected an array of profile tables`);
  const names = new Set<string>();
  return value.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry))
      throw new InvalidInput(`${context}: expected a profile table`);
    const profile = entry as Record<string, unknown>;
    if (typeof profile.name !== "string" || !/^[a-z][a-z0-9_-]*$/.test(profile.name) || names.has(profile.name))
      throw new InvalidInput(`${context}: profiles need unique lowercase names`);
    names.add(profile.name);
    if (profile.builder !== "native" && profile.builder !== "nix" && profile.builder !== "guix")
      throw new InvalidInput(`${context}: ${profile.name}: builder must be native, nix, or guix`);
    return profile;
  });
}

function fields(profile: Record<string, unknown>, allowed: string[], context: string): void {
  for (const key of Object.keys(profile))
    if (!allowed.includes(key)) throw new InvalidInput(`${context}: unknown profile field '${key}'`);
}

export function validateDevelopmentProfiles(value: unknown, context: string): void {
  for (const profile of profiles(value, context)) {
    fields(
      profile,
      ["name", "builder", "workspace", "container_config", "offline", "toolchain", "dependency_cache"],
      context,
    );
    if (
      profile.dependency_cache !== undefined &&
      profile.dependency_cache !== "read-only" &&
      profile.dependency_cache !== "read-write"
    )
      throw new InvalidInput(`${context}: dependency_cache must be read-only or read-write`);
    if (profile.toolchain !== undefined && (profile.builder !== "native" || typeof profile.toolchain !== "string"))
      throw new InvalidInput(`${context}: toolchain selects a named profile under the native builder`);
    if (profile.workspace !== "host" && profile.workspace !== "devcontainer")
      throw new InvalidInput(`${context}: ${String(profile.name)}: workspace must be host or devcontainer`);
    if (profile.workspace === "devcontainer" && profile.container_config === undefined)
      throw new InvalidInput(`${context}: container_config is required for a Dev Container workspace`);
    if (profile.container_config !== undefined) {
      if (typeof profile.container_config !== "string")
        throw new InvalidInput(`${context}: container_config must be a relative JSON path`);
      relativePath(profile.container_config, context);
      if (!profile.container_config.endsWith(".json"))
        throw new InvalidInput(`${context}: container_config must be JSON`);
    }
    if (profile.offline !== undefined) {
      if (!profile.container_config) throw new InvalidInput(`${context}: prepared images require container_config`);
      if (!profile.offline || typeof profile.offline !== "object" || Array.isArray(profile.offline))
        throw new InvalidInput(`${context}: offline must be a table`);
      const offline = profile.offline as Record<string, unknown>;
      fields(
        offline,
        [
          "kind",
          "paths",
          "managed_profiles",
          "inputs",
          "verify",
          "verify_inputs",
          "prepare",
          "registry",
          "layer_compression",
        ],
        context,
      );
      layerCompression(offline.layer_compression);
      if (offline.kind !== undefined && offline.kind !== "toolchain")
        throw new InvalidInput(`${context}: offline.kind must be toolchain when specified`);
      if (profile.dependency_cache !== undefined && offline.kind !== "toolchain")
        throw new InvalidInput(`${context}: dependency_cache requires a prepared toolchain image`);
      if (offline.managed_profiles !== undefined && (profile.builder === "native" || offline.kind !== "toolchain"))
        throw new InvalidInput(`${context}: offline.managed_profiles requires a Nix or Guix toolchain image`);
      for (const key of ["paths", "managed_profiles"] as const) {
        const paths = offline[key];
        if (paths === undefined) continue;
        if (!Array.isArray(paths) || !paths.length || new Set(paths).size !== paths.length)
          throw new InvalidInput(`${context}: offline.${key} must select distinct roots`);
        for (const path of paths) {
          if (typeof path !== "string") throw new InvalidInput(`${context}: offline.${key} must contain strings`);
          relativePath(path, context, true);
        }
      }
      if (
        offline.registry !== undefined &&
        (typeof offline.registry !== "string" || !imageRepository(offline.registry))
      )
        throw new InvalidInput(`${context}: offline.registry must name an explicit registry/repository without a tag`);
      for (const key of [
        "inputs",
        ...["verify", "verify_inputs", "prepare"].filter((key) => offline[key] !== undefined),
      ])
        if (
          !Array.isArray(offline[key]) ||
          !(offline[key] as unknown[]).length ||
          (offline[key] as unknown[]).some((part) => typeof part !== "string" || !part.trim() || part.includes("\0"))
        )
          throw new InvalidInput(`${context}: offline.${key} needs a nonempty string array`);
      for (const path of [...(offline.inputs as string[]), ...((offline.verify_inputs as string[] | undefined) ?? [])])
        relativePath(path, context);
    } else if (profile.dependency_cache !== undefined)
      throw new InvalidInput(`${context}: dependency_cache requires a prepared toolchain image`);
  }
}

export function validateReleaseProfiles(value: unknown, context: string): void {
  for (const profile of profiles(value, context)) {
    fields(profile, ["name", "path", "builder", "format", "platform", "prepare", "verify"], context);
    if (typeof profile.path !== "string") throw new InvalidInput(`${context}: path is required`);
    relativePath(profile.path, context, true);
    const builder = profile.builder as Builder;
    if (typeof profile.format !== "string" || !formats[builder].includes(profile.format))
      throw new InvalidInput(`${context}: unsupported ${builder} format '${String(profile.format)}'`);
    if (!["linux-x64", "linux-arm64", "macos-arm64", "windows-x64"].includes(String(profile.platform)))
      throw new InvalidInput(`${context}: platform must name a supported OS and architecture`);
    if (builder !== "native" && !String(profile.platform).startsWith("linux-") && builder === "guix")
      throw new InvalidInput(`${context}: Guix releases require Linux`);
    if (
      ["docker", "squashfs", "apptainer", "relocatable", "portable"].includes(profile.format) &&
      !String(profile.platform).startsWith("linux-")
    )
      throw new InvalidInput(`${context}: ${profile.format} releases require Linux`);
    for (const key of ["prepare", "verify"])
      if (
        !Array.isArray(profile[key]) ||
        !(profile[key] as unknown[]).length ||
        (profile[key] as unknown[]).some((part) => typeof part !== "string" || !part || part.includes("\0"))
      )
        throw new InvalidInput(`${context}: ${key} needs a nonempty command array`);
  }
}

export function validateProfileDefaults(config: {
  development?: { default?: string; profiles?: DevelopmentProfile[] };
  toolchains?: { profiles?: ToolProfile[] };
}): void {
  const development = config.development;
  if (development?.default && !development.profiles?.some((profile) => profile.name === development.default))
    throw new InvalidInput(`development.default: unknown profile '${development.default}'`);
  for (const profile of development?.profiles ?? [])
    if (profile.toolchain && !config.toolchains?.profiles?.some((tools) => tools.name === profile.toolchain))
      throw new InvalidInput(`development profile '${profile.name}': unknown tool profile '${profile.toolchain}'`);
}
