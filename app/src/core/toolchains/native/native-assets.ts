import { projectPaths } from "../../projects/project-paths.js";
import { configurationValue } from "../../configuration/configuration-snapshot.js";
import { currentExecutionEnvironment } from "../../execution/environments/execution-context.js";
import { isCompilerFamily } from "../compiler-catalog.mjs";
import { microsoftToolset } from "../msvc.js";
import { required } from "../../runtime/invariants.js";
import { existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { readText, readToml } from "../../runtime/files.js";
import { exactVersion, standaloneTools, quote } from "../toolchains.js";
import type { ToolAsset } from "../tool-downloads.js";
import { userDirectory } from "../../storage/storage.js";
import { miriToolchain, miriToolchainFile } from "../miri.js";
import { compilerPolicy, selectedCompiler, usesLLVMAnalysis, type CompilerSelection } from "../compilers.js";
import { catalog, languageBuildDefinition } from "../../configuration/language-config.js";
import { ownedPath } from "../../runtime/paths.js";
import { acquisitionIdentity, filterIdentity, type ArchiveFilter } from "../acquisition/artifact-policy.js";
import { cpanCatalogTrust } from "../acquisition/artifact-signatures.js";
import { exactJavaVersion } from "../java-config.js";
import { createHash } from "node:crypto";
import { release } from "node:os";
import { selectedToolProfile } from "../tool-profiles.js";
import { readLanguageRoots } from "../../projects/project-configuration.js";
import { distributionRoot } from "../../projects/project-context.js";
import { NativeToolUnavailable } from "../tool-probes.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { haskellCheckToolBootstrap, haskellCheckToolRecipe } from "./haskell-check-tool-recipes.js";

export interface Tool {
  name: string;
  version: string;
  source: string;
}

const files = {
  node: ".node-version",
  python: ".python-version",
  go: ".go-version",
  llvm: ".llvm-version",
  java: ".java-version",
  ruby: ".ruby-version",
  php: ".php-version",
  perl: ".perl-version",
};
const llvmRuntimePins = {
  "llvm-runtime": "70.1-2",
  "llvm-xml-runtime": "2.9.13+dfsg-1ubuntu0.14",
} as const;
type LlvmRuntime = keyof typeof llvmRuntimePins;
export const nativeToolVersionFiles = [
  ...Object.values(files),
  ".tool-versions",
  ".gcc-version",
  ".msvc-version",
  "rust-toolchain.toml",
  miriToolchainFile,
];

/** Language contracts require effective native selections, independently of selector-file spelling. */
export function assertNativeToolSelection(root: string, directory: string, selection: CompilerSelection = {}): void {
  const registered = readLanguageRoots(root).filter((entry) => resolve(root, entry.path) === resolve(directory));
  if (!registered.length) return;
  const definitions = catalog(root);
  const requiredTools = [
    ...new Set(
      registered.flatMap((entry) => {
        const definition = definitions.find(({ id }) => id === entry.language);
        return definition ? (languageBuildDefinition(definition, entry.build_system).native_tools ?? []) : [];
      }),
    ),
  ];
  if (!requiredTools.length) return;
  const selected = new Set(nativeTools(directory, distributionRoot(root), selection).map((tool) => tool.name));
  const missing = requiredTools.filter((name) => !selected.has(name));
  if (!missing.length) return;
  const path = relative(root, directory).replaceAll("\\", "/") || ".";
  const authorities = new Map(Object.entries(files));
  const declarations = missing.map((name) => `${name} (${authorities.get(name) ?? ".tool-versions"})`).join(", ");
  throw new NativeToolUnavailable(
    `Language root '${path}' has no native tool selection for ${declarations}. Declare the missing exact versions, then run workbench tools install --path ${quote(path)}.`,
  );
}

export function nativeTools(
  directory: string,
  distribution?: string,
  selection: CompilerSelection = {},
  platform: NodeJS.Platform = process.platform,
  architecture: string = process.arch,
): Tool[] {
  const environment = currentExecutionEnvironment();
  return configurationValue(
    JSON.stringify([
      "native-tools",
      directory,
      distribution,
      selection,
      platform,
      architecture,
      environment.WORKBENCH_TOOLCHAIN_ROOT,
      environment.WORKBENCH_TOOLCHAIN,
    ]),
    () => {
      const tools: Tool[] = [];
      const compiler = selectedCompiler(directory, selection, platform, architecture);
      for (const [name, file] of Object.entries(files)) {
        const path = join(directory, file);
        if (
          name === "llvm" &&
          (selection.compilerUse === "none" ||
            (compiler && compiler.family !== "clang" && !usesLLVMAnalysis(directory, selection)))
        )
          continue;
        if (existsSync(path))
          tools.push({
            name,
            version: (name === "java" ? exactJavaVersion : exactVersion)(readText(path).trim(), path),
            source: file,
          });
      }
      const llvm = tools.find((tool) => tool.name === "llvm");
      const clangVersion = compiler?.family === "clang" ? compiler.version : undefined;
      if (platform === "linux" && (llvm || clangVersion)) {
        const assets = llvmAssetCatalog(distribution ?? distributionRoot(directory));
        const target = `linux-${architecture}`;
        const runtimes = new Set(
          [llvm?.version, clangVersion].flatMap((version) =>
            version ? (assets[version]?.[target]?.runtimeLibraries ?? []) : [],
          ),
        );
        for (const name of runtimes)
          tools.push({ name, version: llvmRuntimePins[name], source: "LLVM Linux runtime dependency" });
      }
      if (
        compiler &&
        (compiler.family !== "clang" || compiler.version !== tools.find((tool) => tool.name === "llvm")?.version)
      )
        tools.push({
          name: compiler.family,
          version: compiler.version,
          source: compiler.family === "gcc" ? ".gcc-version / compiler selection" : "compiler selection",
        });
      const microsoft = microsoftToolset(directory, compiler, platform);
      if (microsoft && !tools.some((tool) => tool.name === "msvc"))
        tools.push({ name: "msvc", version: microsoft, source: ".msvc-version / Windows Clang SDK" });
      const rust = join(directory, "rust-toolchain.toml");
      if (existsSync(rust))
        tools.push({
          name: "rust",
          version: exactVersion((readToml(rust) as { toolchain?: { channel?: unknown } }).toolchain?.channel, rust),
          source: "rust-toolchain.toml",
        });
      const miri = miriToolchain(directory);
      if (miri) tools.push({ name: "miri", version: miri.channel, source: miriToolchainFile });
      for (const [name, version] of standaloneTools(directory)) {
        if (tools.some((tool) => tool.name === name))
          throw new Error(`${directory}: duplicate native authority for ${name}`);
        tools.push({ name, version, source: ".tool-versions" });
      }
      if (distribution && !tools.some((tool) => tool.name === "node")) {
        const path = join(distribution, ".node-version");
        tools.push({
          name: "node",
          version: exactVersion(readText(path).trim(), path),
          source: "Workbench .node-version",
        });
      }
      const profile = selectedToolProfile(directory, selection.toolchain, platform, architecture);
      if (!profile) return tools;
      for (const name of Object.keys(profile.tools ?? {}))
        if (
          !isCompilerFamily(name) &&
          !tools.some((tool) => tool.name === name) &&
          !(name === "llvm" && existsSync(join(directory, files.llvm)))
        )
          throw new Error(`tool profile '${profile.name}': ${name} is not declared in ${directory}`);
      return tools.map((tool) => {
        const version = (profile.tools as Record<string, string> | undefined)?.[tool.name];
        return version ? { ...tool, version, source: `tool profile '${profile.name}'` } : tool;
      });
    },
  );
}

type AssetCatalogName = "native-assets" | "llvm-assets";
const llvmTools = new Set(["llvm", "clang"]);

function assetCatalog(distribution: string, name: AssetCatalogName): unknown {
  const path = join(distribution, `scripts/${name}.json`);
  return configurationValue(
    `asset-catalog:${path}`,
    () => JSON.parse(readBoundedFile(path, 64 * 1024 * 1024, "native catalog").toString()) as unknown,
  );
}

function nativeAssetCatalog(distribution: string) {
  return assetCatalog(distribution, "native-assets") as Record<string, Record<string, Record<string, ToolAsset>>>;
}

function llvmAssetCatalog(distribution: string) {
  return assetCatalog(distribution, "llvm-assets") as Record<
    string,
    Record<
      string,
      {
        name: string;
        sha256: string;
        signers?: string[];
        attestation?: string;
        zstdWindowLogMax?: number;
        runtimeLibraries?: LlvmRuntime[];
      }
    >
  >;
}

function pinnedAsset(
  catalog: ReturnType<typeof nativeAssetCatalog>,
  tool: Pick<Tool, "name" | "version">,
  platform: string,
) {
  const platforms = catalog[tool.name]?.[tool.version];
  return platforms?.[platform] ?? platforms?.any;
}

/** Image identities bind the selected catalog metadata before hydration with local key and filter files. */
export function selectedNativeCatalogEntries(
  distribution: string,
  catalog: AssetCatalogName,
  tools: readonly Pick<Tool, "name" | "version">[],
  platform: string,
) {
  const native = catalog === "native-assets" ? nativeAssetCatalog(distribution) : undefined;
  const llvm = catalog === "llvm-assets" ? llvmAssetCatalog(distribution) : undefined;
  const bootstrap = native
    ? tools.flatMap((tool) => {
        const recipe = haskellCheckToolRecipe(tool, platform);
        return recipe && !pinnedAsset(native, tool, platform) ? haskellCheckToolBootstrap(recipe) : [];
      })
    : [];
  return Object.fromEntries(
    [...tools, ...bootstrap].flatMap((tool) => {
      const asset = native
        ? pinnedAsset(native, tool, platform)
        : llvmTools.has(tool.name)
          ? llvm?.[tool.version]?.[platform]
          : undefined;
      return asset === undefined ? [] : [[`${tool.name}/${tool.version}`, asset] as const];
    }),
  );
}

export function availableNativeAssetVersions(distribution: string, name: string): string[] {
  const platform = `${process.platform}-${process.arch}`;
  return Object.entries(nativeAssetCatalog(distribution)[name] ?? {})
    .filter(([, platforms]) => Object.hasOwn(platforms, platform) || Object.hasOwn(platforms, "any"))
    .map(([version]) => version);
}

export function validateArtifactAuthentication(tool: Tool, asset: Partial<ToolAsset>) {
  if (tool.name === "zig" && !asset.minisign) throw new Error("Zig requires a publisher signature");
  if (
    !asset.minisign &&
    !asset.signature &&
    !asset.checksums &&
    !asset.attestation &&
    !asset.repository &&
    !asset.authenticationUnavailable
  )
    throw new Error(
      `${tool.name} ${tool.version}: artifact metadata must declare upstream authentication or its absence`,
    );
  if (
    asset.authenticationUnavailable &&
    (asset.minisign || asset.signature || asset.checksums || asset.attestation || asset.repository)
  )
    throw new Error(`${tool.name} ${tool.version}: contradictory artifact authentication metadata`);
}

export function assetFor(
  distribution: string,
  tool: Tool,
  directory?: string,
  platform = `${process.platform}-${process.arch}`,
): ToolAsset | undefined {
  return configurationValue(
    JSON.stringify(["native-asset", distribution, tool.name, tool.version, directory, platform]),
    () => {
      if (llvmTools.has(tool.name)) {
        const asset = llvmAssetCatalog(distribution)[tool.version]?.[platform];
        if (!asset) return undefined;
        const policy = directory ? compilerPolicy(directory) : undefined;
        const language = policy && Object.hasOwn(policy.standards, "cpp") ? "cpp" : "c";
        let projectRoot = directory ? resolve(directory) : distribution;
        while (!existsSync(join(projectRoot, projectPaths.projects)) && dirname(projectRoot) !== projectRoot)
          projectRoot = dirname(projectRoot);
        if (!existsSync(join(projectRoot, projectPaths.projects))) projectRoot = distribution;
        const definition = required(
          catalog(projectRoot).find((entry) => entry.id === language),
          `missing ${language} definition`,
        );
        const filterPath = ownedPath(definition.directory, "llvm-filter.json");
        const filter = JSON.parse(readText(filterPath)) as ArchiveFilter;
        if (platform.startsWith("win32-")) filter.required = filter.required.map((path) => `${path}.exe`);
        return {
          url: `https://github.com/llvm/llvm-project/releases/download/llvmorg-${tool.version}/${asset.name}`,
          sha256: asset.sha256,
          format: "tar",
          strip: 1,
          bin: "bin",
          filter,
          ...(asset.runtimeLibraries === undefined ? {} : { runtimeLibraries: asset.runtimeLibraries }),
          ...(asset.zstdWindowLogMax === undefined ? {} : { zstdWindowLogMax: asset.zstdWindowLogMax }),
          ...(asset.signers
            ? {
                signature: {
                  url: `https://github.com/llvm/llvm-project/releases/download/llvmorg-${tool.version}/${asset.name}.sig`,
                  keys: readText(join(distribution, "scripts/keys/llvm.asc")),
                  signers: asset.signers,
                },
              }
            : {}),
          ...(asset.attestation
            ? {
                attestation: {
                  url: `https://github.com/llvm/llvm-project/releases/download/llvmorg-${tool.version}/${asset.name}.jsonl`,
                  signer: asset.attestation,
                  subject: asset.name,
                  roots: readText(join(distribution, "scripts/keys/sigstore-trusted-root.jsonl")),
                },
              }
            : {}),
        };
      }
      const selected = pinnedAsset(nativeAssetCatalog(distribution), tool, platform);
      const asset = selected ? structuredClone(selected) : undefined;
      if (!asset) return undefined;
      validateArtifactAuthentication(tool, asset);
      if (asset.format === "tar" && (tool.name === "node" || tool.name === "go")) asset.tarReader = "stream";
      const key = (path: string) => readText(ownedPath(distribution, path));
      if (asset.signature) asset.signature.keys = key(asset.signature.keys);
      if (asset.checksums?.format === "cpan")
        asset.checksums.signature = { url: asset.checksums.url, ...cpanCatalogTrust(distribution) };
      else if (asset.checksums) asset.checksums.signature.keys = key(asset.checksums.signature.keys);
      if (asset.attestation) asset.attestation.roots = key(asset.attestation.roots);
      if (asset.repository) asset.repository.signature.keys = key(asset.repository.signature.keys);
      return asset;
    },
  );
}

export function sourceBuildHost(): string {
  if (process.platform !== "linux") return release();
  const osRelease = readText("/etc/os-release");
  // Prepared images look up the installation prefixes recorded when the image was built.
  if (process.env.WORKBENCH_DEVCONTAINER === "1") return osRelease;

  const fields = new Map(
    Array.from(osRelease.matchAll(/^(ID|VERSION_ID|VARIANT_ID)=(["']?)([a-z0-9._-]+)\2\r?$/gm), ([, key, , value]) => [
      key,
      value,
    ]),
  );
  const distribution = fields.get("ID");
  const version = fields.get("VERSION_ID");
  return distribution && version ? JSON.stringify([distribution, version, fields.get("VARIANT_ID")]) : osRelease;
}

export function toolDirectory(tool: Tool, asset: ToolAsset, platform = `${process.platform}-${process.arch}`): string {
  const sourceBuild = asset.build !== undefined;
  const policy = sourceBuild || asset.filter || asset.minisign ? acquisitionIdentity(asset).slice(0, 16) : undefined;
  const host = sourceBuild ? createHash("sha256").update(sourceBuildHost()).digest("hex").slice(0, 12) : undefined;
  return join(
    userDirectory("cache"),
    "toolchains",
    tool.name,
    tool.version,
    platform,
    [asset.sha256.slice(0, 16), asset.filter && filterIdentity(asset.filter).slice(0, 16), policy, host]
      .filter(Boolean)
      .join("-"),
  );
}
