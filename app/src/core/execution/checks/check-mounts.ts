import { constants, cpSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { type CheckSourceEntry } from "./check-inputs.js";
import { distributionRoot } from "../../projects/project-context.js";
import { registrationRoot } from "../../projects/project-registration.js";
import { parseAllDocuments } from "../../configuration/runtime-parsers.mjs";
import { isRecord } from "../../runtime/values.mjs";
import { packageManagerInstallationPlan } from "../../artifacts/package-manager.js";
import { vcpkgInstallation } from "../../toolchains/vcpkg.js";
import { bundlerInstallation, rubyCheckInstallation, stageBundlerArchives } from "../../toolchains/ruby-manager.js";
import { rakuLockFile } from "../../toolchains/raku-lock.mjs";
import { scopedLuaTree, type LuaTreeRole } from "../../toolchains/lua-check.js";
import { scopedKotlinNative } from "../../toolchains/kotlin-native.js";
import { scopedHaskellInstallation } from "../../toolchains/haskell-cabal.js";
import { scopedNimInstallation } from "../../toolchains/nim-nimble.js";
import { scopedOcamlInstallation } from "../../toolchains/ocaml-opam.js";
import { scopedZigInstallation } from "../../toolchains/zig-packages.js";
import { scopedRacketInstallation } from "../../toolchains/racket-packages.js";
import type { PreparedCheckInput } from "./check-plan.js";
import { scopedMixInstallation } from "../../toolchains/elixir-mix.js";
import { rakuCheckInstallation, verifyRakuInstallation } from "../../toolchains/raku-manager.js";
import { cpanLockFile } from "../../toolchains/cpan-lock.mjs";
import { verifyCpanInstallation, perlCheckInstallation } from "../../toolchains/perl-manager.js";
import {
  gemAttestationUrl,
  publicGemArchives,
  rubyLockChecksums,
} from "../environments/managed/managed-check-inputs.mjs";
import { composerArchive } from "../../toolchains/php-manager.js";
import { phpCoverageInstallation } from "../../toolchains/php-coverage.js";
import { toolDownloadPath } from "../../toolchains/tool-downloads.js";
import { artifactProofPath } from "../../toolchains/acquisition/artifact-proofs.js";
import { required } from "../../runtime/invariants.js";

export interface CheckPathMount {
  source: string;
  destination: string;
  link?: boolean;
  overlay?: boolean;
}

export interface CheckIsolation {
  project: string;
  directory: string;
  source: string;
  offline?: boolean;
  runtime: readonly string[];
  outputs: readonly CheckPathMount[];
  temporary?: string;
  sourceMounts?: string;
  tools?: readonly CheckPathMount[];
  environment?: Readonly<Record<string, string>>;
}

export interface CheckIsolationBackend {
  kind: "linux" | "macos";
  executable: string;
  identity: string;
}

export interface CheckIsolationGroup {
  checks: string[];
  outputs: string[];
  source: readonly CheckSourceEntry[];
  backend: CheckIsolationBackend;
  coverage?: { contents: string | null };
  instrumented?: boolean;
  luaTrees?: LuaTreeRole[];
  preparedInputs?: PreparedCheckInput[];
  setup: { directory: string; command: string[] }[];
  preparedSetup?: "ruby-gems";
  build?: { name: string; outputs: string[]; key: string; reuse: boolean };
  requiresBuild?: string[];
}

export const linuxRuntime = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib32",
  "/lib64",
  "/etc/ld.so.cache",
  "/etc/hosts",
  "/etc/resolv.conf",
  "/etc/localtime",
  "/etc/nsswitch.conf",
  "/etc/passwd",
  "/etc/group",
  "/etc/os-release",
  "/etc/alternatives",
  "/etc/ssl/certs",
  "/etc/pki",
];

export function within(parent: string, path: string): boolean {
  const child = relative(parent, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

export function overlaps(left: string, right: string): boolean {
  return within(left, right) || within(right, left);
}

function preparedVirtualStore(modules: string): string {
  const path = join(modules, ".modules.yaml");
  const documents = parseAllDocuments(readFileSync(path, "utf8"));
  const metadata: unknown = documents.at(-1)?.toJSON();
  if (
    documents.some((document) => document.errors.length) ||
    !isRecord(metadata) ||
    typeof metadata.virtualStoreDir !== "string"
  )
    throw new Error("Invalid prepared Workbench dependencies");
  return realpathSync(resolve(dirname(realpathSync(path)), metadata.virtualStoreDir));
}

function preparedModules(project: string, source: string): CheckPathMount[] {
  const modules = join(project, "node_modules");
  const store = preparedVirtualStore(modules);
  const checkoutModules = realpathSync(modules);
  if (within(store, project) || (within(project, store) && !within(checkoutModules, store)))
    throw new Error("Prepared dependency storage overlaps check source");
  mkdirSync(join(source, "node_modules"));
  const mounts: CheckPathMount[] = [
    { source: modules, destination: modules, link: true },
    ...(!within(checkoutModules, store) ? [{ source: store, destination: store }] : []),
  ];
  return mounts;
}

function checkTrustFiles(project: string, env: NodeJS.ProcessEnv, scoped: Record<string, string>): CheckPathMount[] {
  const owner = registrationRoot(project);
  const names = ["SSL_CERT_FILE", "CURL_CA_BUNDLE", "GIT_SSL_CAINFO", "NODE_EXTRA_CA_CERTS", "CARGO_HTTP_CAINFO"];
  return names.flatMap((name) => {
    const path = env[name];
    if (!path || !isAbsolute(path) || !existsSync(path)) return [];
    const source = realpathSync(path);
    if (
      within(project, path) ||
      within(owner, path) ||
      within(project, source) ||
      within(owner, source) ||
      !statSync(source).isFile()
    )
      return [];
    const destination = `/run/workbench/trust/${name}`;
    scoped[name] = destination;
    return [{ source, destination }];
  });
}

export function usesPreparedCheckModules(project: string, setup: CheckIsolationGroup["setup"]): boolean {
  return (
    distributionRoot(project) === project &&
    setup.some(
      ({ command }) => command.includes("scripts/setup-development.mts") && command.includes("--reuse-prepared"),
    )
  );
}

/** Plan each group's private writes and read-only dependencies before launching any commands. */
export function prepareCheckMounts(options: {
  project: string;
  directory: string;
  owner: string;
  toolRoot: string;
  bundledTools: string;
  group: CheckIsolationGroup;
  source: string;
  scope: string;
  temporary: string;
  runtime: ReadonlySet<string>;
  env: NodeJS.ProcessEnv;
  overlayAvailable?: (path: string) => boolean;
  signal?: AbortSignal | undefined;
}) {
  const { project, directory, owner, toolRoot, group, source, scope, temporary, runtime, env, signal, bundledTools } =
    options;
  signal?.throwIfAborted();
  if (!within(project, directory)) throw new Error("Check working directory is outside the scoped project");
  const environment: Record<string, string> = { WORKBENCH_CHECK_SCOPED: "1" };
  const home = env.HOME ?? homedir();
  const managerCache = env.XDG_CACHE_HOME ?? join(home, process.platform === "darwin" ? "Library/Caches" : ".cache");
  const tools = checkTrustFiles(project, env, environment);
  const checkoutRoots = [...new Set([project, owner])].flatMap((path) => [path, realpathSync(path)]);
  const cacheSource = (path: string) => {
    const source = realpathSync(path);
    if (checkoutRoots.some((root) => overlaps(source, root) || overlaps(path, root)))
      throw new Error(`Prepared dependency storage overlaps captured check source: ${path}`);
    return source;
  };
  // Offline commands may consume verified fixtures, never the entire checkout cache.
  const fixtures = env.WORKBENCH_FIXTURES_DIR;
  if (fixtures && existsSync(fixtures)) tools.push({ source: cacheSource(fixtures), destination: fixtures });
  const mavenRepository = env.WORKBENCH_MAVEN_REPOSITORY;
  if (
    mavenRepository &&
    existsSync(mavenRepository) &&
    (existsSync(join(directory, "pom.xml")) || existsSync(join(directory, ".mvn/checksums/checksums.sha256")))
  ) {
    tools.push({ source: cacheSource(mavenRepository), destination: mavenRepository });
  }
  if (existsSync(join(directory, "go.mod"))) {
    const goPath = env.GOPATH?.split(delimiter)[0] ?? join(env.HOME ?? homedir(), "go");
    const cache = env.GOMODCACHE ?? join(goPath, "pkg", "mod");
    if (isAbsolute(cache) && existsSync(cache)) {
      const source = cacheSource(cache);
      const destination = "/run/workbench/go-mod";
      tools.push({ source, destination });
      environment.GOMODCACHE = destination;
    }
    environment.GOCACHE = group.backend.kind === "linux" ? "/tmp/go-build" : join(temporary, "go-build");
    environment.GOTELEMETRY = "off";
  }
  if (env.RUSTUP_TOOLCHAIN) {
    const home = env.HOME ?? homedir();
    const rustup = cacheSource(env.RUSTUP_HOME ?? join(home, ".rustup"));
    const rustupPath = "/run/workbench/rustup";
    tools.push({ source: rustup, destination: rustupPath });
    environment.RUSTUP_HOME = rustupPath;
    const cargo = join(temporary, "cargo");
    mkdirSync(cargo);
    const cargoHome = env.CARGO_HOME ?? join(home, ".cargo");
    const privateCargo = group.backend.kind === "linux" ? "/tmp/cargo" : cargo;
    for (const name of ["registry", "git"]) {
      const path = join(cargoHome, name);
      if (!existsSync(path)) continue;
      tools.push({ source: cacheSource(path), destination: join(privateCargo, name) });
    }
    for (const name of ["config", "config.toml"]) {
      const path = join(cargoHome, name);
      if (!existsSync(path)) continue;
      const source = realpathSync(path);
      if (![project, owner].some((root) => within(root, source)) && statSync(source).isFile())
        cpSync(source, join(cargo, name));
    }
    environment.CARGO_HOME = privateCargo;
  }
  const privateBundle = toolRoot === project && group.outputs.includes("bundle");
  if (
    !privateBundle &&
    existsSync(bundledTools) &&
    !group.source.some(([path]) => path === "bundle" || path.startsWith("bundle/"))
  ) {
    mkdirSync(join(source, "bundle"));
    tools.push({ source: bundledTools, destination: join(project, "bundle"), link: true });
  }
  const preparedSource = usesPreparedCheckModules(project, group.setup);
  if (preparedSource) tools.push(...preparedModules(project, source));
  const intersectsSource = (destination: string) =>
    group.source.some(([path, kind]) => {
      const input = join(project, path);
      return within(destination, input) || (kind !== "directory" && within(input, destination));
    });
  const appendOutput = (destination: string, outputs: CheckPathMount[], published?: string) => {
    signal?.throwIfAborted();
    if (!isAbsolute(destination) || destination === project)
      throw new Error("Expected a distinct, absolute check output");
    if (outputs.some((output) => within(output.destination, destination))) return;
    if (outputs.some((output) => within(destination, output.destination)))
      throw new Error(`Check output would hide a previously mounted output: ${destination}`);
    if (within(project, destination)) {
      const entry = relative(project, destination).split(sep).join("/");
      if (intersectsSource(destination)) throw new Error(`Check output overlaps captured source: ${entry}`);
      mkdirSync(join(source, entry), { recursive: true });
    } else if (
      within(destination, project) ||
      [...linuxRuntime, ...runtime].some((path) => overlaps(destination, path))
    ) {
      throw new Error(`Check output overlaps a read-only workspace: ${destination}`);
    }
    const output =
      published ??
      (group.backend.kind === "macos" && within(project, destination)
        ? join(source, relative(project, destination))
        : join(scope, "outputs", String(outputs.length)));
    mkdirSync(output, { recursive: true });
    outputs.push({ source: output, destination });
    return output;
  };
  const outputs: CheckPathMount[] = [];
  const seedCache = (path: string) => {
    signal?.throwIfAborted();
    const lower = cacheSource(path);
    const overlay = group.backend.kind === "linux" && !!options.overlayAvailable?.(lower);
    if (overlay) tools.push({ source: lower, destination: path, overlay });
    else {
      const output = appendOutput(path, outputs);
      if (!output) throw new Error(`Prepared dependency storage overlaps another output: ${path}`);
      cpSync(lower, output, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    }
  };
  function mountDependencies(dependencies: PreparedMount[]) {
    signal?.throwIfAborted();
    if (group.setup.some(({ command }) => command[0] === "{packageManager}" && command[1] === "install")) {
      appendOutput(join(directory, "node_modules"), outputs);
      const store = env.PNPM_CONFIG_STORE_DIR;
      const virtual = env.PNPM_CONFIG_VIRTUAL_STORE_DIR;
      if (store && virtual) {
        const bootstrap = packageManagerInstallationPlan(directory, toolRoot).directory;
        if (!existsSync(bootstrap) || !existsSync(store))
          throw new Error("Scoped pnpm dependencies are missing; run workbench prepare for this root");
        tools.push({ source: cacheSource(bootstrap), destination: bootstrap });
        appendOutput(virtual, outputs);
        seedCache(store);
        const metadata = join(managerCache, "pnpm");
        if (existsSync(metadata)) {
          tools.push({ source: cacheSource(metadata), destination: metadata });
          environment.XDG_CACHE_HOME = dirname(metadata);
        }
        const privateRuntime = join(temporary, "run");
        mkdirSync(privateRuntime, { mode: 0o700 });
        environment.XDG_RUNTIME_DIR = group.backend.kind === "linux" ? "/tmp/run" : privateRuntime;
      }
    }
    if (existsSync(join(directory, "uv.lock"))) {
      const cache = env.UV_CACHE_DIR ?? join(managerCache, "uv");
      if (!existsSync(cache))
        throw new Error("Scoped uv dependencies are missing; run workbench prepare for this root");
      seedCache(cache);
      environment.UV_CACHE_DIR = cache;
      environment.UV_LINK_MODE = "copy";
      if (!env.UV_PROJECT_ENVIRONMENT) appendOutput(join(directory, ".venv"), outputs);
    }
    if (existsSync(join(directory, "Gemfile.lock"))) {
      const { destination, downloads, key } = bundlerInstallation(directory, toolRoot, env);
      if (!existsSync(destination))
        throw new Error("Scoped Ruby dependencies are missing; run workbench prepare for this root");
      tools.push({ source: cacheSource(destination), destination });
      const privateHome = group.backend.kind === "linux" ? "/tmp" : temporary;
      environment.BUNDLE_USER_CACHE = join(privateHome, "bundler");
      if (group.preparedSetup === "ruby-gems") {
        // The required session setup populates this location before the first scoped command starts.
        const { path } = rubyCheckInstallation(directory, key, env);
        mkdirSync(path, { recursive: true, mode: 0o700 });
        const source = cacheSource(path);
        const mounted = group.backend.kind === "linux" ? "/run/workbench/ruby-gems" : source;
        tools.push({ source, destination: mounted });
        environment.WORKBENCH_CHECK_PREPARED_GEMS = mounted;
      } else {
        const archives = join(temporary, "gems");
        if (existsSync(downloads)) stageBundlerArchives(directory, cacheSource(downloads), archives);
        else mkdirSync(archives);
        const publicGems = publicGemArchives(directory);
        for (const { archive, checksum } of rubyLockChecksums(directory)) {
          if (!publicGems.has(archive)) continue;
          const proof = artifactProofPath(gemAttestationUrl(archive));
          const gem = toolDownloadPath({ sha256: checksum, url: `https://rubygems.org/downloads/${archive}` });
          if (!existsSync(proof) || !existsSync(gem))
            throw new Error(`Missing prepared RubyGems inputs for ${archive}; run workbench prepare for this root`);
          tools.push({ source: cacheSource(proof), destination: proof });
          copyFileSync(cacheSource(gem), join(archives, archive), constants.COPYFILE_FICLONE);
        }
        environment.BUNDLE_CACHE_PATH = join(privateHome, "gems");
      }
    }
    for (const dependency of dependencies) {
      const source = cacheSource(dependency.path);
      const mounted = dependency.preservePath
        ? dependency.path
        : group.backend.kind === "linux"
          ? "/run/workbench/" + dependency.name
          : source;
      tools.push({ source, destination: mounted });
      Object.assign(environment, dependency.environment, { [dependency.variable]: mounted });
    }
    const composerCache = env.WORKBENCH_COMPOSER_CACHE;
    if (composerCache && existsSync(join(directory, ".composer-version"))) {
      const { artifact } = composerArchive(directory, toolRoot);
      const files = [
        toolDownloadPath(artifact),
        ...(artifact.signature ? [artifactProofPath(artifact.signature.url)] : []),
      ];
      if (!existsSync(composerCache) || files.some((file) => !existsSync(file)))
        throw new Error("Scoped Composer dependencies are missing; run workbench prepare for this root");
      for (const file of files) tools.push({ source: cacheSource(file), destination: file });
      seedCache(composerCache);
      if (group.backend.kind === "linux" && group.coverage && existsSync(join(directory, ".xdebug-version"))) {
        const { destination } = phpCoverageInstallation(directory, toolRoot, env);
        if (!existsSync(destination)) throw new Error("Scoped Xdebug installation is missing; run workbench prepare");
        tools.push({ source: cacheSource(destination), destination });
      }
    }
    if (existsSync(join(directory, "vcpkg.json")) && existsSync(join(directory, ".vcpkg-version"))) {
      const { installation } = vcpkgInstallation(directory);
      const downloads = env.VCPKG_DOWNLOADS ?? join(env.WORKBENCH_CACHE_HOME ?? managerCache, "vcpkg/downloads");
      if (!existsSync(installation) || !existsSync(downloads))
        throw new Error("Scoped vcpkg dependencies are missing; run workbench prepare for this root");
      seedCache(installation);
      seedCache(downloads);
      const cache = join(managerCache, "vcpkg");
      if (existsSync(cache)) {
        seedCache(cache);
        environment.XDG_CACHE_HOME = managerCache;
      }
    }
  }
  // Resolve only declared project paths. A parent traversal could otherwise turn
  // an output into an unrelated writable location in the isolated view.
  function productPath(name: string) {
    const path = join(project, name);
    if (!name || isAbsolute(name) || relative(project, path).split(sep).join("/") !== name || !within(project, path))
      throw new Error(`Invalid check product path: ${name}`);
    return path;
  }
  function prepareProducts(buildOutputs: ReadonlyMap<string, readonly CheckPathMount[]>) {
    signal?.throwIfAborted();
    const prerequisites = (group.requiresBuild ?? []).flatMap((name) =>
      required(buildOutputs.get(name), `Missing outputs from prerequisite build '${name}'`),
    );
    for (const name of group.outputs) {
      const path = productPath(name);
      if (prerequisites.some(({ destination }) => within(destination, path))) continue;
      if (prerequisites.some(({ destination }) => within(path, destination)))
        throw new Error("Writable output would hide a prerequisite build");
      appendOutput(path, outputs);
    }
    if (privateBundle) {
      const bundle = required(
        outputs.find(({ destination }) => destination === join(project, "bundle")),
        "Missing private bundle directory",
      );
      if (existsSync(bundledTools))
        cpSync(bundledTools, bundle.source, { recursive: true, mode: constants.COPYFILE_FICLONE });
      if (group.instrumented) environment.WORKBENCH_CHECK_PRIVATE_BUNDLE = "1";
    }
    for (const output of prerequisites) {
      if (intersectsSource(output.destination))
        throw new Error(`Prerequisite build output overlaps captured source: ${output.destination}`);
      mkdirSync(join(source, relative(project, output.destination)), { recursive: true });
      tools.push({ ...output, link: true });
    }
    if (!group.build) return [];
    return group.build.outputs.map((path) => {
      const destination = productPath(path);
      const parent = required(
        outputs.find((output) => within(output.destination, destination)),
        `Missing declared build output: ${path}`,
      );
      const physical = join(parent.source, relative(parent.destination, destination));
      mkdirSync(physical, { recursive: true });
      return { source: physical, destination };
    });
  }
  return { environment, tools, outputs, appendOutput, preparedSource, mountDependencies, prepareProducts };
}

interface PreparedMount {
  name: string;
  variable: string;
  path: string;
  environment: Record<string, string>;
  luaTree?: LuaTreeRole;
  preservePath?: boolean;
  binding?: PreparedCheckInput;
}

const preparedInputResolvers = {
  haskell: scopedHaskellInstallation,
  mix: scopedMixInstallation,
  nim: scopedNimInstallation,
  ocaml: scopedOcamlInstallation,
  racket: scopedRacketInstallation,
  zig: scopedZigInstallation,
} satisfies Record<PreparedCheckInput, typeof scopedRacketInstallation>;

// Validate each tree once at the mount boundary. The producer verified its bytes
// during publication. Commands in the read-only view only need the bound receipt.
export async function preparedMounts(
  project: string,
  directory: string,
  env: NodeJS.ProcessEnv,
  groups: readonly CheckIsolationGroup[],
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const mounts: PreparedMount[] = [];
  const konan = env.WORKBENCH_PREPARE_HOST_CACHE ? undefined : scopedKotlinNative(directory);
  if (konan) mounts.push({ name: "konan", path: konan, variable: "WORKBENCH_CHECK_KONAN", environment: {} });
  const luaTrees = [...new Set(groups.flatMap(({ luaTrees }) => luaTrees ?? []))];
  for (const { role, series, path } of await scopedLuaTree(project, directory, env, luaTrees, signal)) {
    mounts.push({
      name: "lua-" + role,
      path,
      variable: role === "test" ? "WORKBENCH_CHECK_LUA_TEST" : "WORKBENCH_CHECK_LUA_RUNTIME",
      environment: { WORKBENCH_CHECK_LUA_SERIES: series },
      luaTree: role,
    });
  }
  if (
    env.WORKBENCH_PERL_ABI &&
    env.WORKBENCH_PERL_COVERAGE !== undefined &&
    existsSync(join(directory, cpanLockFile))
  ) {
    const { directory: path, identity } = perlCheckInstallation(directory, env, env.WORKBENCH_PERL_ABI);
    if (!(await verifyCpanInstallation(path, identity, "content", signal)))
      throw new Error("Scoped Perl dependencies are missing; run workbench prepare for this root");
    mounts.push({
      name: "cpan",
      path,
      variable: "WORKBENCH_CHECK_PREPARED_CPAN",
      environment: { WORKBENCH_PERL_ABI: env.WORKBENCH_PERL_ABI, WORKBENCH_PERL_COVERAGE: env.WORKBENCH_PERL_COVERAGE },
    });
  }
  if (env.WORKBENCH_RAKU_RUNTIME && existsSync(join(directory, rakuLockFile))) {
    const { directory: path, identity, runtime } = rakuCheckInstallation(directory, env, env.WORKBENCH_RAKU_RUNTIME);
    if (!(await verifyRakuInstallation(path, identity, "content", signal)))
      throw new Error("Scoped Raku dependencies are missing; run workbench prepare for this root");
    mounts.push({
      name: "raku",
      path,
      variable: "WORKBENCH_CHECK_PREPARED_RAKU",
      environment: { WORKBENCH_RAKU_RUNTIME: runtime },
    });
  }
  for (const binding of new Set(groups.flatMap(({ preparedInputs }) => preparedInputs ?? []))) {
    mounts.push({
      name: binding,
      binding,
      path: await preparedInputResolvers[binding](directory, env, signal),
      variable: "WORKBENCH_CHECK_PREPARED_" + binding.toUpperCase(),
      environment: {},
      preservePath: binding === "ocaml",
    });
  }
  return mounts;
}
