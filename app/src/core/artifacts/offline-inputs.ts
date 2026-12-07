import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { distributionPathIncluded } from "../distribution/distribution-layout.js";
import { git } from "../distribution/update-git.js";
import { ciCoverage } from "../execution/ci/ci-coverage.js";
import { guixChannelFile } from "../execution/environments/managed/managed-contract.mjs";
import { readConfig, readLanguageRoots } from "../projects/project-configuration.js";
import { distributionRoot } from "../projects/project-context.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { inputManifestDigest } from "./image-input-explanation.js";
import { required } from "../runtime/invariants.js";
import { ownedPath } from "../runtime/paths.js";
import { dependencyInputHash } from "../toolchains/dependency-identity.mjs";
import { toolProfile } from "../toolchains/tool-profiles.js";
import { ImageExecution, imageAcceptanceReceipt, imageProfileReceipt, preparedImageTag } from "./image-contract.js";
import type { DevelopmentProfile, ToolProfile } from "./profile-schema.js";
import { canonicalJson } from "./component-manifests.js";
import { nativeTools, selectedNativeCatalogEntries } from "../toolchains/native/native-assets.js";
import { readPreparedImageReceipt, type PreparedImageReceipt as Receipt } from "./prepared-image-receipt.js";

export const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

export function offlineProfile(
  root: string,
  name: string,
): DevelopmentProfile & { offline: NonNullable<DevelopmentProfile["offline"]> & { verify: string[] } } {
  const profile = readConfig(root).development?.profiles?.find((entry) => entry.name === name);
  if (!profile?.offline) throw new Error(`'${name}' is not an offline development profile`);
  const roots = readLanguageRoots(root).map((entry) => entry.path);
  if (profile.offline.paths?.some((path) => !roots.includes(path)))
    throw new Error("offline.paths must name registered language roots");
  if (profile.offline.managed_profiles?.some((path) => !(profile.offline?.paths ?? roots).includes(path)))
    throw new Error("offline.managed_profiles must name language roots covered by the toolchain image");
  return {
    ...profile,
    offline: {
      ...profile.offline,
      verify: profile.offline.verify ?? [
        "node",
        ...(profile.offline.kind === "toolchain"
          ? ["{workbench}/bin/workbench.mjs", "image-tool-probe", profile.builder]
          : ["{workbench}/scripts/prepare-development.mjs", profile.builder, "--verify"]),
        ...(profile.builder === "native" && profile.toolchain ? ["--toolchain", profile.toolchain] : []),
        ...(profile.offline.paths ?? []).flatMap((path) => ["--path", path]),
      ],
    },
  };
}

function nativeImageToolchains(root: string, explicit: string | undefined, paths: Set<string>, architecture: string) {
  const config = readConfig(root);
  const selected = new Set<ToolProfile>();
  if (explicit) {
    selected.add(required(toolProfile(root, explicit), "Expected the selected image toolchain"));
  } else if (config.ci?.toolchains?.length) {
    for (const entry of ciCoverage(root, config)?.roots ?? []) {
      if (!paths.has(entry.path)) continue;
      const target = entry.platforms.find(
        (platform) => platform.os === "linux" && platform.architecture === architecture,
      );
      for (const toolchain of target?.toolchains ?? []) selected.add(toolchain);
    }
  }
  // Platform restrictions select profiles; only the selected installation inputs describe this image.
  return selected.size
    ? [...selected].map(({ name, paths, tools, compiler }) => ({ name, paths, tools, compiler }))
    : undefined;
}

/** One listing can compare several profiles and architectures. Only share the
 * directory names, never the content hashes used for verification. */
export function imageDirectoryInventory() {
  const directories = new Map<string, string[]>();
  return (path: string) => {
    let children = directories.get(path);
    if (!children) {
      children = [
        ...new Set(
          git(path, ["ls-files", "--cached", "--others", "--exclude-standard", "-z"]).split("\0").filter(Boolean),
        ),
      ].sort();
      directories.set(path, children);
    }
    return children;
  };
}

export function offlineInputManifest(
  root: string,
  profile: DevelopmentProfile,
  architecture: string = process.arch,
  inventory = imageDirectoryInventory(),
) {
  if (!profile.offline || !profile.container_config) throw new Error("offline profile is incomplete");
  const files: [string, string, number][] = [];
  const visited = new Set<string>();
  const gitAware = existsSync(join(root, ".git"));
  const roots = readLanguageRoots(root).filter(
    (entry) => !profile.offline?.paths || profile.offline.paths.includes(entry.path),
  );
  const paths = new Set(roots.map((entry) => entry.path));
  const toolchains =
    profile.builder === "native" ? nativeImageToolchains(root, profile.toolchain, paths, architecture) : undefined;
  const usesNativePreparation =
    profile.builder === "native" && profile.offline.inputs.includes("scripts/prepare-image-tools.mjs");
  let resolvedImageTools: ReturnType<typeof nativeTools> | undefined;
  const imageTools = () => {
    if (resolvedImageTools) return resolvedImageTools;
    const tools = [...paths].flatMap((directory) =>
      [
        undefined,
        ...(toolchains ?? []).filter(({ paths }) => paths.includes(directory)).map(({ name }) => name),
      ].flatMap((toolchain) =>
        nativeTools(join(root, directory), root, { toolchain: toolchain ?? false }, "linux", architecture),
      ),
    );
    if (tools.some(({ name }) => name === "rust")) {
      const bootstrap = JSON.parse(
        readBoundedFile(join(root, "scripts/bootstrap-tools.json"), 65536, "bootstrap tools").toString(),
      ) as Record<string, string>;
      for (const [name, version] of Object.entries(bootstrap)) tools.push({ name, version, source: "bootstrap" });
    }
    if (profile.offline?.kind !== "toolchain")
      for (const directory of paths) {
        const pin = join(root, directory, ".xdebug-version");
        if (existsSync(pin))
          tools.push({
            name: "xdebug",
            version: readBoundedFile(pin, 4096, "Xdebug pin").toString().trim(),
            source: pin,
          });
      }
    resolvedImageTools = tools;
    return tools;
  };
  const visit = (name: string, optional = false) => {
    if (visited.has(name)) return;
    const path = ownedPath(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) {
      if (optional) return;
      throw new Error(`Offline input does not exist: ${name}`);
    }
    if (stat.isSymbolicLink()) throw new Error(`offline input must not be a symbolic link: ${name}`);
    visited.add(name);
    if (stat.isDirectory()) {
      const children = gitAware ? inventory(path) : readdirSync(path).sort();
      for (const child of children) visit(`${name}/${child}`, gitAware);
    } else if (stat.isFile() && stat.size <= 64 * 1024 * 1024)
      // Git preserves the executable flag, not owner/group permission differences.
      files.push([
        name,
        basename(name) === "package.json"
          ? dependencyInputHash(name, readBoundedFile(path, 64 * 1024 * 1024, "offline input"))
          : usesNativePreparation && (name === "scripts/native-assets.json" || name === "scripts/llvm-assets.json")
            ? hash(
                canonicalJson(
                  selectedNativeCatalogEntries(
                    root,
                    name === "scripts/native-assets.json" ? "native-assets" : "llvm-assets",
                    imageTools(),
                    `linux-${architecture}`,
                  ),
                ),
              )
            : hashFile(path, 64 * 1024 * 1024, "offline input"),
        stat.mode & 0o100 ? 0o111 : 0,
      ]);
    else throw new Error(`unsupported offline input: ${name}`);
  };
  // The standard Dev Container builder consumes its build configuration. Custom preparation owns explicit image inputs;
  // its workspace configuration and preparation command only coordinate use of the resulting image.
  const inputs = profile.offline.prepare
    ? profile.offline.inputs
    : [profile.container_config, ...profile.offline.inputs];
  for (const name of [...new Set(inputs)].sort()) visit(name);
  if (profile.builder === "guix")
    for (const entry of roots)
      visit(relative(root, guixChannelFile(root, join(root, entry.path))).replaceAll("\\", "/"), true);
  return {
    // Execution, publication, and verification settings do not change the dependency image.
    profile: {
      builder: profile.builder,
      kind: profile.offline.kind,
      toolchain: profile.toolchain,
      paths: profile.offline.paths ?? [...paths],
    },
    native:
      profile.builder === "native"
        ? {
            roots: roots.map(({ path, language, compiler }) => ({ path, language, compiler })),
            toolchains,
          }
        : undefined,
    platform: `linux-${architecture}`,
    files: files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  };
}

export function offlineInputs(
  root: string,
  profile: DevelopmentProfile,
  architecture: string = process.arch,
  inventory = imageDirectoryInventory(),
): string {
  if (!["x64", "arm64"].includes(architecture)) throw new Error("Image architecture must be x64 or arm64");
  return inputManifestDigest(offlineInputManifest(root, profile, architecture, inventory));
}

export function offlineReceiptPath(root: string, name: string, architecture: string = process.arch): string {
  return imageProfileReceipt(root, name, architecture);
}

export function preparedOfflineProfile(
  root: string,
  profile: DevelopmentProfile,
  architecture: string = process.arch,
  checkout = root,
): Receipt {
  const path = offlineReceiptPath(checkout, profile.name, architecture);
  if (existsSync(imageAcceptanceReceipt(path)))
    throw new Error(
      `Offline profile '${profile.name}' has an unfinished image update; run workbench development prepare ${profile.name}`,
    );
  if (!existsSync(path))
    throw new Error(
      `Offline profile '${profile.name}' is not prepared; run workbench development prepare ${profile.name}`,
    );
  return readPreparedReceipt(path, profile.name, offlineInputs(root, profile, architecture), architecture);
}

export function qualificationPolicy(root: string, profile: ReturnType<typeof offlineProfile>, source = root): string {
  const runtime = distributionRoot(root);
  const inside = relative(root, runtime);
  const frozenRuntime =
    isAbsolute(inside) || inside === ".." || inside.startsWith("../") ? runtime : join(source, inside);
  const collect = (directory: string, name: string, shipped = false): string[] => {
    const path = ownedPath(directory, name);
    const info = lstatSync(path);
    if (info.isDirectory())
      return readdirSync(path)
        .sort()
        .filter((entry) => !shipped || distributionPathIncluded(`${name}/${entry}`))
        .flatMap((entry) => collect(directory, `${name}/${entry}`, shipped));
    if (!info.isFile()) throw new Error(`Invalid offline verification input: ${name}`);
    return [
      JSON.stringify([
        name,
        hashFile(path, 64 * 1024 * 1024, "offline verification input"),
        info.mode & 0o100 ? 0o111 : 0,
      ]),
    ];
  };
  const files = [...new Set(profile.offline.verify_inputs ?? [])].sort().flatMap((name) => collect(source, name));
  // A verifier given the runtime root can dispatch through bundled modules and use shipped tool definitions.
  if (profile.offline.verify.includes("{workbench}"))
    for (const name of ["bin", "bundle", "languages", "scripts/native-assets.json", "scripts/keys"])
      if (existsSync(ownedPath(frozenRuntime, name))) files.push(...collect(frozenRuntime, name, true));
  for (const command of profile.offline.verify) {
    if (command.startsWith("{workbench}/")) {
      const name = command.slice("{workbench}/".length);
      if (existsSync(ownedPath(frozenRuntime, name))) files.push(...collect(frozenRuntime, name));
    } else if (/^(?:\.\/)?[\w@][\w@./-]*$/.test(command)) {
      const name = command.replace(/^\.\//, "");
      if (
        !name.split("/").some((part) => !part || part === ".." || part === ".") &&
        lstatSync(ownedPath(source, name), { throwIfNoEntry: false })?.isFile()
      )
        files.push(...collect(source, name));
    }
  }
  return hash(JSON.stringify([3, profile.offline.verify, files]));
}

export function readPreparedReceipt(path: string, name: string, inputs: string, architecture: string): Receipt {
  const receipt = readPreparedImageReceipt(path, name, `linux-${architecture}`);
  if (
    receipt.inputs !== inputs ||
    (receipt.verificationHost !== undefined && receipt.verificationHost !== `linux-${process.arch}`) ||
    (receipt.verificationMethod !== undefined &&
      receipt.verificationMethod !== executionEvidence(architecture).verificationMethod) ||
    (architecture !== process.arch && (!receipt.verificationHost || !receipt.verificationMethod))
  )
    throw new Error(`Offline profile '${name}' is stale or invalid; prepare it again`);
  return receipt;
}

export function executionEvidence(architecture: string) {
  return {
    verificationHost: `linux-${process.arch}`,
    verificationMethod: architecture === process.arch ? ImageExecution.Native : ImageExecution.Binfmt,
  };
}

/** Architecture and immutable preparation inputs select a project-internal registry tag. */
export function offlineImageReference(
  root: string,
  name: string,
  architecture: string = process.arch,
  checkout = root,
): string {
  const profile = offlineProfile(root, name);
  return imageReferenceForInputs(checkout, profile, offlineInputs(root, profile, architecture), architecture);
}

export function imageReferenceForInputs(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  inputs: string,
  architecture: string = process.arch,
): string {
  return `${profile.offline.registry ?? `workbench-prepared-${hash(root).slice(0, 24)}`}:${preparedImageTag(architecture, inputs)}`;
}

export function offlineCandidateReference(root: string, name: string, inputs: string, architecture: string): string {
  return `workbench-candidate-${hash(JSON.stringify([root, name])).slice(0, 24)}:${preparedImageTag(architecture, inputs)}`;
}

export function imageRootsForProfile(root: string, profile: ReturnType<typeof offlineProfile>): string[] {
  return profile.offline.paths ?? [...new Set(readLanguageRoots(root).map((entry) => entry.path))];
}
