import { registeredSwitches } from "../storage/short-opam.js";
import { luaInputFiles } from "../toolchains/lua-lock.mjs";
import { opamBuildInputs } from "../toolchains/ocaml-opam-metadata.js";
import { kotlinGradleInputs, usesMaven } from "../toolchains/jvm-build-system.js";
import { inputStamp } from "../runtime/file-identity.js";
import { rakuInputFiles } from "../toolchains/raku-lock.mjs";
import { racketInputs } from "../toolchains/racket-lock.mjs";
import { lockFile as nimbleLockFile, sourcesFile as nimbleSourcesFile } from "../toolchains/nimble-inputs.mts";
import { cpanInputFiles } from "../toolchains/cpan-lock.mjs";
import { projectPaths } from "../projects/project-paths.js";
import { currentExecutionEnvironment } from "../execution/environments/execution-context.js";
import { microsoftToolset, resolveMicrosoftSDK, type ResolvedMicrosoftSDK } from "../toolchains/msvc.js";
import { guixChannelFile } from "../execution/environments/managed/managed-contract.mjs";
import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { distributionRoot } from "../projects/project-context.js";
import { readConfig, readLanguageRoots } from "../projects/project-configuration.js";
import { readText } from "../runtime/files.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import {
  type CheckEnvironment,
  executionPreference,
  localConfiguration,
  selectedDevelopmentProfile,
} from "../execution/environments/environments.js";
import { ownedPath, relativePath } from "../runtime/paths.js";
import { storageSettings } from "../configuration/user-config.js";
import { userDirectory } from "../storage/storage.js";
import { selectedCompiler, type CompilerSelection } from "../toolchains/compilers.js";
import { nativeTools, assetFor, toolDirectory } from "../toolchains/native/native-assets.js";
import { acquisitionIdentity } from "../toolchains/acquisition/artifact-policy.js";
import { withToolCacheAdmission } from "../toolchains/tool-cache-lock.js";
import { guixProfileRegistrations, releaseGuixProfiles } from "./managed-profiles.js";
import { CacheBusy, withCacheLocksSync, releaseAfterFailure } from "../storage/cache-lock.js";
import { acquireProcessLock, inspectProcessLock, processGone, type ProcessLock } from "../storage/process-lock.js";
import { declaredCheckEnvironment } from "../configuration/language-config.js";
import { invalidateCacheSize, withCacheMeasurementLocks } from "../storage/cache-size.js";
import { recoverCacheDestinationSync, removeOwnedCacheSync } from "../storage/cache-operations.js";
import { compactDigest } from "../runtime/compact-digest.js";

const marker = ".workbench-build.json";
const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 24);
const nodeInputs = [".node-version", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml"];
const compilerInputs = [
  ".llvm-version",
  ".gcc-version",
  ".msvc-version",
  ".windows-sdk-version",
  ".vcpkg-version",
  "CMakeLists.txt",
  "cmake/WorkbenchCompiler.cmake",
  "cmake/WorkbenchOptimization.cmake",
  "vcpkg.json",
  "vcpkg-configuration.json",
];
const mavenInputs = [
  ".java-version",
  "pom.xml",
  ".mvn/checksums/checksums.sha256",
  ".mvn/settings.xml",
  ".mvn/maven.config",
  ".mvn/jvm.config",
];
const languageInputs: Record<string, string[]> = {
  typescript: nodeInputs,
  javascript: nodeInputs,
  c: compilerInputs,
  cpp: compilerInputs,
  python: [".python-version", "pyproject.toml", "uv.lock"],
  rust: ["rust-toolchain.toml", "rust-toolchain-miri.toml", "Cargo.toml", "Cargo.lock"],
  go: [".go-version", "go.mod", "go.sum"],
  ruby: [".ruby-version", "Gemfile", "Gemfile.lock"],
  raku: [".tool-versions", ...rakuInputFiles],
  racket: racketInputs,
  nim: [nimbleLockFile, nimbleSourcesFile],
  perl: [".perl-version", ...cpanInputFiles],
  lua: [".tool-versions", ...luaInputFiles],
  php: [
    ".php-version",
    ".composer-version",
    "composer.json",
    "composer.lock",
    ".composer/checksums.json",
    ".composer/verify/composer.json",
    ".composer/verify/src/VerifyPlugin.php",
    ".xdebug-version",
    "tools/composer.json",
    "tools/composer.lock",
    "tools/.composer/checksums.json",
    "tools/compat/composer.json",
    "tools/compat/composer.lock",
    "tools/compat/.composer/checksums.json",
  ],
};

export interface BuildIdentity {
  checkout: string;
  root: string;
  environment: CheckEnvironment;
  fingerprint: string;
  localCI?: { image: string; target: string };
}

export type BuildCacheKind = "builds" | "dependencies" | "checks" | "logs";
export const latestCheckResult = "latest-result";
const markers: Record<BuildCacheKind, string> = {
  builds: marker,
  dependencies: ".workbench-dependencies.json",
  checks: ".workbench-check-result.json",
  logs: ".workbench-check-logs.json",
};
const ownerScope = (identity: BuildIdentity) =>
  [identity.root, identity.localCI?.image ?? null, identity.localCI?.target ?? null] as const;

/** All environments and generations of one owner use the same build lock. */
export const buildOwnerKey = (identity: BuildIdentity): string =>
  JSON.stringify([identity.checkout, ...ownerScope(identity)]);

export interface BuildPaths {
  microsoftSDK?: ResolvedMicrosoftSDK;
  external: boolean;
  projectDirectory: string;
  languages: string[];
  maven: boolean;
  storageRoot: string;
  base: string;
  roots: string;
  directory: string;
  dependencyRoots: string;
  dependencies: string;
  packageDependencies?: { identity: BuildIdentity; directory: string };
  pnpmStore: string;
  inputs: string[];
  identity: BuildIdentity;
}

/** Resolve existing ancestors (including macOS's /var alias) without creating cache directories. */
function canonical(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  if (parent === path) throw new Error(`cannot resolve build root: ${path}`);
  return join(canonical(parent), relative(parent, path));
}

export function buildStorageSettings(root?: string): { external: boolean; root: string } {
  const settings = storageSettings(root ? localConfiguration(root).storage : undefined);
  return { ...settings, root: canonical(resolve(settings.root)) };
}

/** Container mounts and local CI retain their host checkout's cache/lock identity. */
export function buildCheckout(root: string): string {
  return currentExecutionEnvironment().WORKBENCH_CONTAINER_CHECKOUT ?? root;
}

export function buildStorageRoots(storageRoot: string, identity: Pick<BuildIdentity, "checkout" | "root">) {
  const suffix = `${compactDigest(identity.checkout)}/${compactDigest(identity.root)}`;
  return {
    roots: ownedPath(join(storageRoot, "builds"), suffix),
    dependencyRoots: ownedPath(join(storageRoot, "dependencies"), suffix),
    checkRoots: ownedPath(join(storageRoot, "check-results"), suffix),
  };
}

/** Remove only empty grouping directories; concurrent writers and unknown contents remain intact. */
export function pruneEmptyBuildGroups(storageRoot: string, checkout?: string): void {
  const pattern = /^[0-9a-z]{19}$/;
  function groups(directory: string): string[] {
    try {
      return readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && pattern.test(entry.name))
        .map((entry) => entry.name);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }
  function removeEmpty(directory: string): void {
    try {
      rmdirSync(directory);
    } catch (error) {
      if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    }
  }
  for (const kind of ["builds", "dependencies", "check-results"]) {
    const base = ownedPath(storageRoot, kind);
    for (const name of checkout === undefined ? groups(base) : [compactDigest(checkout)]) {
      const namespace = ownedPath(base, name);
      for (const child of groups(namespace)) removeEmpty(ownedPath(namespace, child));
      removeEmpty(namespace);
    }
  }
}

function checkLogNamespace(checkout: string, root: string): string {
  const project = basename(checkout).replace(/[^a-zA-Z0-9._-]/g, "-") || "project";
  const owner = createHash("sha256")
    .update(JSON.stringify([checkout, root]))
    .digest("hex")
    .slice(0, 16);
  return `check-logs/${project}-${owner}`;
}

export function checkLogDirectory(storageRoot: string, checkout: string, root: string, run: string): string {
  return ownedPath(storageRoot, `${checkLogNamespace(checkout, root)}/${run}`);
}

export function readCheckLogOwner(storageRoot: string, namespace: string): BuildIdentity | undefined {
  if (!existsSync(join(namespace, markers.logs))) return undefined;
  const owner = readBuildIdentity(namespace, markers.logs);
  if (ownedPath(storageRoot, checkLogNamespace(owner.checkout, owner.root)) !== namespace)
    throw new Error(`${namespace}: build ownership does not match its cache location`);
  return owner;
}

export function checkLogRunIdentity(owner: BuildIdentity, run: string): BuildIdentity {
  return { ...owner, fingerprint: digest(run) };
}

/** A namespace receipt also identifies earlier logs from the same checkout and root. */
export function prepareCheckLogs(storageRoot: string, checkout: string, root: string, run: string): string {
  const directory = checkLogDirectory(storageRoot, checkout, root, run);
  const namespace = dirname(directory);
  const receipt = join(namespace, markers.logs);
  const identity: BuildIdentity = { checkout, root, environment: "native", fingerprint: "0".repeat(24) };
  if (existsSync(receipt)) {
    if (!isDeepStrictEqual(readBuildIdentity(namespace, markers.logs), identity))
      throw new Error(`${namespace}: check-log ownership changed`);
  } else writeAtomic(receipt, JSON.stringify(identity), 0o600);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

/** Receipts are untrusted cache input; validate before using them to select cleanup paths or locks. */
export function readBuildIdentity(directory: string, filename: string): BuildIdentity {
  const receipt = ownedPath(directory, filename);
  if (!existsSync(receipt) || !lstatSync(receipt).isFile()) throw new Error(`${directory}: unowned build directory`);
  const value = JSON.parse(readText(receipt)) as BuildIdentity | null;
  if (
    !value ||
    typeof value.checkout !== "string" ||
    !(isAbsolute(value.checkout) || win32.isAbsolute(value.checkout)) ||
    typeof value.root !== "string" ||
    !["native", "guix", "nix", "nix-docker", "devcontainer"].includes(value.environment) ||
    typeof value.fingerprint !== "string" ||
    !/^[a-f0-9]{24}$/.test(value.fingerprint)
  )
    throw new Error(`${receipt}: invalid build ownership`);
  relativePath(value.root.split(sep).join("/"), receipt, true);
  const localCI: unknown = value.localCI;
  if (
    localCI !== undefined &&
    (typeof localCI !== "object" ||
      localCI === null ||
      !("image" in localCI) ||
      typeof localCI.image !== "string" ||
      !localCI.image.length ||
      !("target" in localCI) ||
      typeof localCI.target !== "string" ||
      !localCI.target.length)
  )
    throw new Error(`${receipt}: invalid local CI ownership`);
  return value;
}

/** Shared inspection and deletion preflight for an externally stored, owned generation. */
export function readBuildGeneration(
  storageRoot: string,
  directory: string,
  kind: BuildCacheKind,
  expected?: BuildIdentity,
): BuildIdentity {
  ownedPath(storageRoot, relative(storageRoot, directory).split(sep).join("/"));
  const run = basename(directory);
  const identity =
    kind === "logs"
      ? checkLogRunIdentity(readBuildIdentity(dirname(directory), markers.logs), run)
      : readBuildIdentity(directory, markers[kind]);
  if (expected && !isDeepStrictEqual(identity, expected))
    throw new Error(`${directory}: cache ownership changed; inspect again`);
  let expectedPath: string;
  if (kind === "logs") expectedPath = checkLogDirectory(storageRoot, identity.checkout, identity.root, run);
  else {
    const roots = buildStorageRoots(storageRoot, identity);
    expectedPath = join(
      kind === "builds" ? roots.roots : kind === "checks" ? roots.checkRoots : roots.dependencyRoots,
      `${identity.environment}-${identity.fingerprint}`,
    );
  }
  if (expectedPath !== directory || (kind === "logs" && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(run)))
    throw new Error(`${directory}: build ownership does not match its cache location`);
  return identity;
}

export function buildPaths(
  root: string,
  directory: string,
  selected?: CheckEnvironment,
  selection: CompilerSelection & { architecture?: string } = {},
  inspectTools = true,
  runtime?: { name: string; version: string },
): BuildPaths {
  const { architecture = process.arch, ...compilerSelection } = selection;
  root = realpathSync(root);
  directory = realpathSync(directory);
  const subdirectory = relative(root, directory);
  if (isAbsolute(subdirectory) || subdirectory === ".." || subdirectory.startsWith(`..${sep}`))
    throw new Error("build root must belong to the project checkout");
  const languageRoots = existsSync(join(root, projectPaths.projects))
    ? readLanguageRoots(root).filter((entry) => resolve(root, entry.path) === directory)
    : [];
  const languages = languageRoots.map((entry) => entry.language);
  const environment = selected ?? executionPreference(root) ?? readConfig(root).checks?.environment ?? "native";
  if (!["native", "guix", "nix", "nix-docker", "devcontainer"].includes(environment))
    throw new Error(`invalid build environment: ${environment}`);
  const storage = buildStorageSettings(root);
  const profile = environment === "devcontainer" ? selectedDevelopmentProfile(root) : undefined;
  const storageRoot = storage.root;
  const base = join(storageRoot, "builds");
  const inside = relative(root, base);
  if (storage.external && (!inside || (!isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`))))
    throw new Error("build storage must be outside the project checkout");
  const checkout = buildCheckout(root);
  const execution = currentExecutionEnvironment();
  const image = execution.WORKBENCH_LOCAL_CI_IMAGE;
  const target = execution.WORKBENCH_CI_TARGET;
  if (image !== undefined && (!image || !target)) throw new Error("local CI requires an image and target");
  const localCI = image && target ? { image, target } : undefined;
  const compiler = inspectTools ? selectedCompiler(directory, { ...compilerSelection, environment }) : undefined;
  const distribution = compiler && environment === "native" ? distributionRoot(root) : undefined;
  const microsoft = microsoftToolset(directory, compiler);
  const microsoftSDK = microsoft ? resolveMicrosoftSDK(directory, microsoft) : undefined;
  const nativeArtifacts = distribution
    ? nativeTools(directory, distribution, compilerSelection).flatMap((tool) => {
        if (["rust", "miri", "python"].includes(tool.name)) return [];
        const asset = assetFor(distribution, tool, directory);
        return asset ? [[tool.name, toolDirectory(tool, asset), acquisitionIdentity(asset)]] : [];
      })
    : undefined;
  const inputs = [
    ...new Set([
      ".tool-versions",
      ...languages.flatMap((language) => languageInputs[language] ?? []),
      ...(languages.includes("ocaml") ? opamBuildInputs(directory) : []),
      ...languageRoots.flatMap((entry) => [
        ...(usesMaven(entry) ? mavenInputs : []),
        ...(entry.build_system === "gradle" ? [...kotlinGradleInputs(directory), ...mavenInputs] : []),
        ...(entry.rockspec ? [entry.rockspec] : []),
      ]),
      ...(environment === "guix" || profile?.builder === "guix" ? ["manifest.scm"] : []),
      ...(environment === "nix" || environment === "nix-docker" || profile?.builder === "nix"
        ? ["flake.nix", "flake.lock"]
        : []),
      ...(["guix", "nix", "nix-docker"].includes(environment) ? ["managed-check-inputs.json"] : []),
      ...readdirSync(directory).filter(
        (file) =>
          (languages.includes("nim") && file.endsWith(".nimble")) ||
          (environment === "guix" && file !== "channels.scm" && file.endsWith(".scm")) ||
          ((environment === "nix" || environment === "nix-docker") && file.endsWith(".nix")),
      ),
    ]),
  ].sort();
  const containerInputs =
    environment === "devcontainer"
      ? [
          profile?.container_config ?? ".devcontainer/devcontainer.json",
          `${dirname(profile?.container_config ?? ".devcontainer/devcontainer.json")}/Dockerfile`,
        ]
      : [];
  const declared =
    environment === "native"
      ? existsSync(join(root, projectPaths.config))
        ? declaredCheckEnvironment(root, languageRoots)
        : []
      : undefined;
  const fingerprint = digest(
    JSON.stringify({
      platform: environment === "nix-docker" || environment === "devcontainer" ? "linux" : process.platform,
      architecture,
      compiler,
      runtime,
      ...(environment === "native" && languages.includes("ocaml")
        ? { ocamlCompiler: currentExecutionEnvironment().WORKBENCH_OCAML_COMPILER }
        : {}),
      localCI,
      nativeArtifacts,
      microsoftSDK: microsoftSDK?.identity,
      files: inputs.map((file) => [file, existsSync(join(directory, file)) ? readText(join(directory, file)) : null]),
      guixChannels:
        environment === "guix" || profile?.builder === "guix"
          ? existsSync(guixChannelFile(root, directory))
            ? readText(guixChannelFile(root, directory))
            : null
          : undefined,
      container: environment === "nix-docker" ? readConfig(root).checks?.nix_docker_image : null,
      devcontainer:
        environment === "devcontainer"
          ? containerInputs.map((file) => [file, existsSync(join(root, file)) ? readText(join(root, file)) : null])
          : null,
      profile: profile && { ...profile, dependency_cache: undefined },
      flags: Object.fromEntries(
        [
          "CC",
          "CXX",
          "CFLAGS",
          "CXXFLAGS",
          "CPPFLAGS",
          "LDFLAGS",
          "CPATH",
          "C_INCLUDE_PATH",
          "CPLUS_INCLUDE_PATH",
          "LIBRARY_PATH",
          "CMAKE_PREFIX_PATH",
          "PKG_CONFIG_PATH",
          "SDKROOT",
          "DEVELOPER_DIR",
          "MACOSX_DEPLOYMENT_TARGET",
          "RUSTFLAGS",
          "CARGO_ENCODED_RUSTFLAGS",
          "RUSTDOCFLAGS",
          "GOFLAGS",
          "WORKBENCH_LTO",
          "WORKBENCH_CI_TARGET",
        ]
          .filter((name) => {
            if (declared && !declared.includes(name)) return false;
            if (["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "RUSTDOCFLAGS"].includes(name))
              return languages.includes("rust");
            if (name === "GOFLAGS") return languages.includes("go");
            if (name === "WORKBENCH_CI_TARGET") return true;
            return languages.some((language) => ["c", "cpp", "rust", "go", "ruby", "php", "perl"].includes(language));
          })
          .map((name) => {
            const value =
              name === "GOFLAGS"
                ? currentExecutionEnvironment()
                    [name]?.replace(/(?:^|\s)-p=\S+/g, "")
                    .trim()
                : currentExecutionEnvironment()[name];
            return [name, value === "" ? null : (value ?? null)];
          }),
      ),
    }),
  );
  const identity = {
    checkout,
    root: subdirectory || ".",
    environment: environment as CheckEnvironment,
    fingerprint,
    ...(localCI ? { localCI } : {}),
  };
  const { roots, dependencyRoots } = buildStorageRoots(storageRoot, identity);
  const dependencies = ownedPath(dependencyRoots, `${environment}-${fingerprint}`);
  // Verified packages and project fixtures belong to the checkout. Keep generated
  // outputs in the snapshot, even when the language has no built-in package store.
  let packageDependencies: BuildPaths["packageDependencies"];
  if (
    storage.external &&
    environment === "native" &&
    compilerSelection.compilerUse !== "none" &&
    execution.WORKBENCH_PREPARED !== "1" &&
    execution.WORKBENCH_DEVCONTAINER !== "1"
  ) {
    const owner = execution.WORKBENCH_LOCAL_CONFIG_ROOT;
    const packageCheckout = !execution.WORKBENCH_CONTAINER_CHECKOUT && owner ? realpathSync(owner) : checkout;
    const packageIdentity = { ...identity, checkout: packageCheckout };
    packageDependencies = {
      identity: packageIdentity,
      directory:
        packageCheckout === checkout
          ? dependencies
          : ownedPath(buildStorageRoots(storageRoot, packageIdentity).dependencyRoots, `${environment}-${fingerprint}`),
    };
  }
  return {
    ...(microsoftSDK ? { microsoftSDK } : {}),
    external: storage.external,
    projectDirectory: directory,
    languages,
    maven: languageRoots.some((entry) => usesMaven(entry) || entry.build_system === "gradle"),
    storageRoot,
    base,
    roots,
    directory: storage.external
      ? ownedPath(roots, `${environment}-${fingerprint}`)
      : compiler || runtime
        ? join(directory, "build", `${environment}-${fingerprint}`)
        : join(directory, "build"),
    dependencyRoots,
    dependencies,
    ...(packageDependencies ? { packageDependencies } : {}),
    pnpmStore: ownedPath(storageRoot, "downloads/pnpm"),
    inputs: [...inputs.map((file) => join(directory, file)), ...containerInputs.map((file) => join(root, file))],
    identity,
  };
}

export interface CheckBuildGeneration {
  directory: string;
  kind: "builds" | "dependencies";
  identity: BuildIdentity;
  storageRoot: string;
}

export function prepareBuild(paths: BuildPaths, created?: (generation: CheckBuildGeneration) => void): void {
  if (!paths.external) {
    ownedPath(paths.projectDirectory, "build");
    if (paths.directory !== join(paths.projectDirectory, "build"))
      prepareOwnedDirectory(join(paths.projectDirectory, "build"), paths.directory, marker, paths.identity);
    return;
  }
  const { identity, storageRoot, directory, dependencies, packageDependencies } = paths;
  if (prepareOwnedDirectory(paths.base, directory, marker, identity))
    created?.({ directory, kind: "builds", identity, storageRoot });
  if (prepareBuildDependencies(paths))
    created?.({ directory: dependencies, kind: "dependencies", identity, storageRoot });
  if (packageDependencies && packageDependencies.directory !== dependencies) {
    const { identity, directory } = packageDependencies;
    if (prepareBuildDependencies({ storageRoot, identity, dependencies: directory }))
      created?.({ directory, kind: "dependencies", identity, storageRoot });
  }
  ownedPath(paths.storageRoot, "downloads/pnpm");
  mkdirSync(paths.pnpmStore, { recursive: true, mode: 0o700 });
}

/** Managed GC roots are dependencies even when project outputs stay in the checkout. */
export function prepareBuildDependencies(
  paths: Pick<BuildPaths, "storageRoot" | "dependencies" | "identity">,
  options: { recovered?: true } = {},
): boolean {
  return prepareOwnedDirectory(
    paths.storageRoot,
    paths.dependencies,
    ".workbench-dependencies.json",
    paths.identity,
    options,
  );
}

export function prepareCheckResultDirectory(storageRoot: string, directory: string, identity: BuildIdentity): void {
  prepareOwnedDirectory(storageRoot, directory, markers.checks, identity);
}

function prepareOwnedDirectory(
  base: string,
  directory: string,
  filename: string,
  identity: BuildIdentity,
  { recovered }: { recovered?: true } = {},
): boolean {
  ownedPath(base, relative(base, directory).split(sep).join("/"));
  if (!recovered) recoverCacheDestinationSync(directory);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const receipt = ownedPath(directory, filename);
  const body = JSON.stringify(identity) + "\n";
  if (!existsSync(receipt) && readdirSync(directory).length)
    throw new Error(`${directory}: refusing to adopt unowned build files`);
  try {
    // codeql[js/file-system-race] Exclusive creation (wx) fails on concurrent publication; the catch verifies the existing identity.
    writeFileSync(receipt, body, { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
    if (!isDeepStrictEqual(readBuildIdentity(directory, filename), identity))
      throw new Error(`${receipt}: build ownership does not match`, { cause: error });
    return false;
  }
}

/** Prepared artifacts follow the same ownership and cleanup boundary as other generated products. */
export function distributionDirectory(paths: Pick<BuildPaths, "external" | "directory" | "projectDirectory">): string {
  return ownedPath(paths.external ? paths.directory : paths.projectDirectory, "dist");
}

export function buildEnvironment(
  paths: BuildPaths,
  source: NodeJS.ProcessEnv = currentExecutionEnvironment(),
): Record<string, string> {
  return {
    WORKBENCH_BUILD_DIR: paths.directory,
    WORKBENCH_DIST_DIR: distributionDirectory(paths),
    WORKBENCH_STORAGE_EXTERNAL: String(paths.external),
    WORKBENCH_STORAGE_ROOT: paths.storageRoot,
    WORKBENCH_STORAGE_PROJECT: paths.projectDirectory,
    ...(paths.packageDependencies
      ? {
          WORKBENCH_PACKAGE_DEPENDENCIES_DIR: paths.packageDependencies.directory,
          WORKBENCH_FIXTURES_DIR: join(paths.packageDependencies.directory, "fixtures"),
        }
      : {}),
    ...(paths.maven ? { WORKBENCH_MAVEN_REPOSITORY: ownedPath(paths.storageRoot, "downloads/maven") } : {}),
    ...(paths.languages.includes("php")
      ? { WORKBENCH_COMPOSER_CACHE: ownedPath(paths.storageRoot, "downloads/composer") }
      : {}),
    ...(paths.external
      ? {
          WORKBENCH_DEPENDENCIES_DIR: paths.dependencies,
          ...(paths.languages.some((language) => language === "typescript" || language === "javascript")
            ? {
                PNPM_CONFIG_STORE_DIR: paths.pnpmStore,
                PNPM_CONFIG_VIRTUAL_STORE_DIR: join(paths.dependencies, "pnpm"),
                PNPM_CONFIG_VIRTUAL_STORE_TYPE: "project",
              }
            : {}),
          ...(paths.languages.includes("rust")
            ? {
                CARGO_TARGET_DIR:
                  paths.identity.environment === "native" && source.CARGO_TARGET_DIR
                    ? source.CARGO_TARGET_DIR
                    : join(paths.directory, "cargo"),
              }
            : {}),
          ...(paths.languages.includes("python")
            ? {
                UV_PROJECT_ENVIRONMENT: join(paths.dependencies, "venv"),
                PYTHONPYCACHEPREFIX: join(paths.directory, "pycache"),
                MYPY_CACHE_DIR: join(paths.directory, "mypy"),
                RUFF_CACHE_DIR: join(paths.directory, "ruff"),
                PYTEST_ADDOPTS:
                  `${source.PYTEST_ADDOPTS ?? ""} -o cache_dir=${JSON.stringify(join(paths.directory, "pytest"))}`.trim(),
                COVERAGE_FILE: join(paths.directory, ".coverage"),
                UV_BUILD_OUT_DIR: join(paths.directory, "python-dist"),
              }
            : {}),
        }
      : {}),
  };
}

/** During abandoned gate recovery, wait for a dead worker's surviving or uncertain build descendants. */
export function interruptedBuildLock(checkout: string): { path: string; requiresRecovery: boolean } | undefined {
  const directory = join(userDirectory("cache"), "locks", digest(checkout));
  let entries: string[];
  try {
    entries = readdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  for (const entry of entries) {
    const path = join(directory, entry),
      owner = inspectProcessLock(path);
    if (!owner.abandoned && (owner.pid === undefined || processGone(owner.pid)))
      return { path, requiresRecovery: owner.requiresRecovery === true };
  }
  return undefined;
}

/** Refuse overlapping Workbench builds/cleanup; never guess that an unfamiliar lock is stale. */
export function buildLockDirectory(identity: BuildIdentity): string {
  const locks = join(userDirectory("cache"), "locks");
  return ownedPath(ownedPath(locks, digest(identity.checkout)), digest(JSON.stringify(ownerScope(identity))));
}

function buildUsers(identity: BuildIdentity): string {
  const lock = buildLockDirectory(identity);
  return ownedPath(userDirectory("cache"), `build-users/${basename(dirname(lock))}/${basename(lock)}`);
}

/** Shared sessions permit nested checks; cleanup preserves active and uncertain users of every generation. */
export function buildUseBlocker(identity: BuildIdentity): string | undefined {
  const directory = buildUsers(identity);
  const metadata = lstatSync(directory, { throwIfNoEntry: false });
  if (!metadata) return undefined;
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) return directory;
  return readdirSync(directory)
    .map((name) => ownedPath(directory, name))
    .find((path) => !inspectProcessLock(path).abandoned);
}

export function assertBuildUnused(identity: BuildIdentity): void {
  const blocker = buildUseBlocker(identity);
  if (blocker) throw new CacheBusy(`${blocker}: a development session or unresolved build user is active`);
}

/** Register ongoing use under the cleanup lock. */
export function acquireBuildUse(paths: Pick<BuildPaths, "identity">): ProcessLock {
  return withBuildLock(paths, () => {
    const directory = buildUsers(paths.identity);
    if (existsSync(directory))
      for (const name of readdirSync(directory)) {
        const path = ownedPath(directory, name);
        if (inspectProcessLock(path).abandoned) rmSync(path, { recursive: true });
      }
    const path = ownedPath(directory, randomUUID());
    const owner = acquireProcessLock(path, true);
    if (!owner) throw new CacheBusy(`${path}: build use registration is unavailable`);
    return owner;
  });
}

/** Wait for a live build or cleanup, while preserving locks with uncertain ownership. */
export async function waitForBuildUse(
  paths: Pick<BuildPaths, "identity">,
  wait?: { signal: AbortSignal; notice: (lock: string) => void },
): Promise<ProcessLock> {
  const deadline = performance.now() + 30_000;
  let reported = false;
  for (;;) {
    wait?.signal.throwIfAborted();
    try {
      return acquireBuildUse(paths);
    } catch (error) {
      if (!(error instanceof CacheBusy)) throw error;
      const lock = buildLockDirectory(paths.identity);
      const { pid } = inspectProcessLock(lock);
      if (pid === undefined || processGone(pid)) throw error;
      if (!wait) throw new CacheBusy(`Build or cleanup is active (PID ${String(pid)}): ${lock}`);
      if (!reported) {
        wait.notice(lock);
        reported = true;
      }
      if (performance.now() >= deadline) throw new CacheBusy(`Build or cleanup is still active: ${lock}`);
      await delay(100, undefined, { signal: wait.signal });
    }
  }
}

/** Register before launch. The caller records and drains children before releasing use. */
export async function withBuildUse<T>(
  paths: BuildOwnership,
  action: (owner: ProcessLock) => Promise<T>,
  wait?: Parameters<typeof waitForBuildUse>[1],
): Promise<T> {
  const packageOwner = packageDependencyOwner(paths);
  if (packageOwner)
    return withBuildUse(packageOwner, () => withBuildUse({ identity: paths.identity }, action, wait), wait);
  const owner = await waitForBuildUse(paths, wait);
  let result: T;
  try {
    result = await action(owner);
  } catch (error) {
    releaseAfterFailure(
      () => {
        owner.release();
      },
      error,
      "Development command and build use release both failed",
    );
  }
  owner.release();
  return result;
}

type BuildOwnership = Pick<BuildPaths, "identity"> &
  Partial<Pick<BuildPaths, "directory" | "dependencies" | "packageDependencies">>;

function packageDependencyOwner({ identity, packageDependencies }: BuildOwnership): BuildOwnership | undefined {
  if (packageDependencies && packageDependencies.identity.checkout !== identity.checkout)
    return { identity: packageDependencies.identity, dependencies: packageDependencies.directory };
  return undefined;
}

export function withBuildLock<T>(paths: BuildOwnership, action: (owner: ProcessLock) => T, admissionHeld = false): T {
  const packageOwner = packageDependencyOwner(paths);
  const lock = () => lockBuild(paths, action, admissionHeld);
  return packageOwner ? lockBuild(packageOwner, lock, admissionHeld) : lock();
}

function lockBuild<T>(paths: BuildOwnership, action: (owner: ProcessLock) => T, admissionHeld: boolean): T {
  // One lock spans local/external selections and storage-root changes without requiring the external disk in local mode.
  const lock = buildLockDirectory(paths.identity);
  const acquire = () => acquireProcessLock(lock);
  const owner = admissionHeld ? acquire() : withToolCacheAdmission(acquire);
  if (!owner)
    throw new CacheBusy(`${lock}: another build or cleanup may be active; inspect before removing a stale lock`);
  const invalidate = () => {
    for (const directory of [paths.directory, paths.dependencies]) if (directory) invalidateCacheSize(directory);
  };
  const release = () => {
    try {
      invalidate();
    } finally {
      owner.release();
    }
  };
  let result: T;
  try {
    invalidate();
    result = action(owner);
  } catch (failure) {
    releaseAfterFailure(
      () => {
        release();
      },
      failure,
      "Build and ownership release both failed",
    );
  }
  if (result instanceof Promise)
    return result.then(
      (value: unknown) => {
        release();
        return value;
      },
      (failure: unknown) =>
        releaseAfterFailure(
          () => {
            release();
          },
          failure,
          "Build and ownership release both failed",
        ),
    ) as T;
  release();
  return result;
}

export function buildReceiptStamp({ directory, kind }: CheckBuildGeneration) {
  return inputStamp(ownedPath(directory, markers[kind]));
}

/** Release generations created in a disposable checkout without inspecting neighboring cache entries. */
export function cleanCheckBuild(generation: CheckBuildGeneration, stillOwned: () => boolean = () => true): boolean {
  const { directory, identity, kind, storageRoot } = generation;
  return withBuildLock({ identity }, () => {
    if (!existsSync(directory)) return true;
    if (buildUseBlocker(identity)) return false;
    withCacheLocksSync(
      kind === "dependencies" ? [directory, ...registeredSwitches(storageRoot, directory)].sort() : [],
      () => {
        withCacheMeasurementLocks([directory], () => {
          if (!stillOwned()) return;
          readBuildGeneration(storageRoot, directory, kind, identity);
          if (kind === "dependencies") {
            guixProfileRegistrations(directory);
            releaseGuixProfiles(directory);
            for (const prefix of registeredSwitches(storageRoot, directory)) removeOwnedCacheSync(prefix);
          }
          removeOwnedCacheSync(directory);
        });
      },
      { mutable: false },
    );
    return true;
  });
}

/** Only this root's marked products are disposable; dependency downloads and tool installations are separate. */
export function cleanBuilds(paths: BuildPaths, dependencies = false): void {
  if (!existsSync(paths.roots) && !existsSync(paths.dependencyRoots)) {
    pruneEmptyBuildGroups(paths.storageRoot, paths.identity.checkout);
    return;
  }
  withBuildLock(paths, () => {
    assertBuildUnused(paths.identity);
    const directories: string[] = [];
    const registrations = new Set<string>();
    for (const kind of dependencies ? (["builds", "dependencies"] as const) : (["builds"] as const)) {
      const root = kind === "builds" ? paths.roots : paths.dependencyRoots;
      if (!existsSync(root)) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (entry.name === ".workbench-lock" || entry.name.endsWith(".lock")) continue;
        const directory = ownedPath(root, entry.name);
        if (!entry.isDirectory()) throw new Error(`${directory}: unexpected file in build storage`);
        const owner = readBuildGeneration(paths.storageRoot, directory, kind);
        if (buildOwnerKey(owner) === buildOwnerKey(paths.identity)) {
          directories.push(directory);
          if (kind === "dependencies")
            for (const prefix of registeredSwitches(paths.storageRoot, directory)) registrations.add(prefix);
          if (owner.environment === "guix" || owner.environment === "nix")
            registrations.add(join(paths.dependencyRoots, `${owner.environment}-${owner.fingerprint}`));
        }
      }
    }
    withCacheLocksSync([...registrations].sort(), () => {
      withCacheMeasurementLocks(directories, () => {
        if (dependencies) for (const directory of directories) guixProfileRegistrations(directory);
        for (const directory of directories) {
          if (dependencies) {
            releaseGuixProfiles(directory);
            for (const prefix of registeredSwitches(paths.storageRoot, directory)) removeOwnedCacheSync(prefix);
          }
          removeOwnedCacheSync(directory);
        }
      });
    });
  });
  pruneEmptyBuildGroups(paths.storageRoot, paths.identity.checkout);
}

export function assertBuildOutput(directory: string): void {
  const output = currentExecutionEnvironment().WORKBENCH_BUILD_DIR;
  if (!output || !isAbsolute(output)) throw new Error("build output requires a configured Workbench environment");
  const within = relative(output, resolve(directory));
  if (!within || isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
    throw new Error("build output must be a child of WORKBENCH_BUILD_DIR");
  if (existsSync(output) && lstatSync(output).isSymbolicLink())
    throw new Error(`${output}: build directory must not be a symlink`);
  const receipt = ownedPath(output, marker);
  if (!existsSync(receipt) && resolve(output) !== join(realpathSync(process.cwd()), "build"))
    throw new Error(`${output}: missing build ownership receipt`);
  ownedPath(output, within.split(sep).join("/"));
}

export function copyBuildOutputReceipt(output: string, privateOutput: string): void {
  const receipt = ownedPath(output, marker);
  if (existsSync(receipt)) copyFileSync(receipt, ownedPath(privateOutput, marker));
}
