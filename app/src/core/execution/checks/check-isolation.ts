import { spawnSync } from "node:child_process";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../diagnostics/diagnostics.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import {
  accessSync,
  constants,
  cpSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { fileDigest, inputDigest, type CheckSourceEntry } from "./check-inputs.js";
import { materializeCheckSource, stagedCheckMounts, stagedCheckSource } from "./check-source-view.js";
import { distributionRoot } from "../../projects/project-context.js";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { cacheScratchRoot } from "../../storage/storage.js";
import { quote, resolveCheckCommand } from "../../toolchains/toolchains.js";
import { coverageEvidenceStep } from "./check-protocol.js";
import { ciCoverageOutput } from "../ci/support/ci-reports.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { ownedPath } from "../../runtime/paths.js";
import { writeNew } from "../../runtime/file-publication.mjs";
import { registrationRoot } from "../../projects/project-registration.js";
import { macosCheckTools, macosDeveloperTools, signCheckShell } from "./check-macos-isolation.js";
import { parseAllDocuments } from "../../configuration/runtime-parsers.mjs";
import { isRecord } from "../../runtime/values.mjs";
import { copyBuildOutputReceipt } from "../../artifacts/builds.js";
import { packageManagerInstallationPlan } from "../../artifacts/package-manager.js";
import { vcpkgInstallation } from "../../toolchains/vcpkg.js";
import { bundlerInstallation, rubyCheckInstallation, stageBundlerArchives } from "../../toolchains/ruby-manager.js";
import { rakuLockFile } from "../../toolchains/raku-lock.mjs";
import { rakuCheckInstallation, rakuInstallationReady } from "../../toolchains/raku-manager.js";
import { cpanLockFile } from "../../toolchains/cpan-lock.mjs";
import { cpanInstallationReady, perlCheckInstallation } from "../../toolchains/perl-manager.js";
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
import { checkBuildProducts } from "./check-build-products.js";
import { checkTestTimings, copyCheckTestTimings } from "./check-test-timings.js";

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
  setup: { directory: string; command: string[] }[];
  preparedSetup?: "ruby-gems";
  build?: { name: string; outputs: string[]; key: string; reuse: boolean };
  requiresBuild?: string[];
}

const linuxRuntime = [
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

function within(parent: string, path: string): boolean {
  const child = relative(parent, path);
  return child === "" || (!isAbsolute(child) && child !== ".." && !child.startsWith(`..${sep}`));
}

function overlaps(left: string, right: string): boolean {
  return within(left, right) || within(right, left);
}

const linuxOfflineNamespace = ["--unshare-user", "--unshare-net", "--die-with-parent", "--dev-bind", "/", "/"];

function probeLinuxBackend(env: NodeJS.ProcessEnv, namespace: string[]): CheckIsolationBackend | string {
  let reason = "bwrap was not found on PATH";
  const tried = new Set<string>();
  for (const path of (env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    const candidate = join(path, "bwrap");
    try {
      accessSync(candidate, constants.X_OK);
      const executable = realpathSync(candidate);
      if (tried.has(executable)) continue;
      tried.add(executable);
      const probe = spawnSync(executable, [...namespace, "--", "/usr/bin/true"], {
        timeout: 5000,
        encoding: "utf8",
        stdio: ["ignore", "ignore", "pipe"],
        maxBuffer: 8192,
      });
      if (probe.status === 0)
        return { kind: "linux", executable, identity: inputDigest(["bubblewrap", 1, fileDigest(executable)]) };
      const detail = probe.error?.message ?? probe.stderr.trim().slice(0, 512);
      const termination = probe.signal ?? `exit ${String(probe.status)}`;
      reason = `${executable}: ${detail || termination}`;
    } catch {
      /* Try the next native launcher. The complete gate can run without scoped evidence. */
    }
  }
  return reason;
}

export function linuxCheckBackend(env: NodeJS.ProcessEnv = process.env): CheckIsolationBackend | undefined {
  if (process.platform !== "linux") return undefined;
  const backend = probeLinuxBackend(env, [
    "--unshare-user",
    "--unshare-pid",
    "--disable-userns",
    "--die-with-parent",
    ...linuxRuntime.flatMap((entry) => ["--ro-bind-try", entry, entry]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
  ]);
  return typeof backend === "string" ? undefined : backend;
}

/** Verify an existing offline container or give the command a private network with only loopback. */
export function linuxOfflineCommand(command: string[], env: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "linux") return command;
  const interfaces = Object.values(networkInterfaces()).flat();
  if (interfaces.length && interfaces.every((address) => address?.internal)) return command;
  const backend = probeLinuxBackend(env, linuxOfflineNamespace);
  if (typeof backend === "string")
    throw new Error(`Offline Linux execution needs Bubblewrap with working user and network namespaces: ${backend}`);
  return [backend.executable, ...linuxOfflineNamespace, "--", ...command];
}

export function nativeCheckBackend(project?: string): CheckIsolationBackend | undefined {
  if (project && (process.platform === "linux" || process.platform === "darwin")) {
    const owner = registrationRoot(project);
    const runtime = distributionRoot(project);
    if (runtime !== project && [project, owner].some((root) => overlaps(runtime, root))) {
      diagnostic(
        LogLevel.Info,
        DiagnosticOperation.CheckCache,
        DiagnosticOutcome.Unavailable,
        { backend: process.platform, project, owner, runtime },
        undefined,
        "The runtime overlaps the scoped checkout",
      );
      return undefined;
    }
    if (process.platform === "linux" && linuxRuntime.some((path) => within(path, project) || within(path, owner)))
      return undefined;
  }
  if (process.platform !== "darwin") {
    return linuxCheckBackend();
  }
  try {
    return qualifyMacosCheckIsolation();
  } catch (error) {
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.CheckCache,
      DiagnosticOutcome.Unavailable,
      {
        backend: "macOS App Sandbox",
      },
      error,
    );
    return undefined;
  }
}

/** Exercise the same launcher with filesystem, child-process and generated executable checks. */
export function qualifyMacosCheckIsolation(): CheckIsolationBackend {
  if (process.platform !== "darwin") throw new Error("App Sandbox qualification requires macOS");
  const scratch = createOwnedScratch(join(realpathSync(tmpdir()), "workbench-checks"), "launcher");
  let launcher: ReturnType<typeof signCheckShell> | undefined;
  try {
    const visible = join(scratch.directory, "visible");
    const hidden = join(scratch.directory, "hidden");
    const output = join(scratch.directory, "output");
    const source = join(scratch.directory, "probe.c");
    const { clang, runtime, environment } = macosDeveloperTools(process.env);
    if (!clang) throw new Error("The macOS scope probe requires the selected Apple C compiler");
    mkdirSync(output);
    writeFileSync(visible, "expected\n");
    writeFileSync(hidden, "omitted\n");
    writeFileSync(source, "int main(void) { return 0; }\n");
    launcher = signCheckShell(
      scratch.directory,
      [visible, source, ...runtime.map((path) => path + sep)],
      [output + sep],
    );
    const result = spawnSync(
      launcher.executable,
      [
        "-eu",
        "-c",
        [
          'value=$(/bin/cat "$1") || { echo "Cannot read declared input" >&2; exit 1; }',
          'test "$value" = expected || { echo "Declared input had unexpected contents" >&2; exit 1; }',
          `if /bin/sh -c 'exec /bin/cat "$1"' child "$2" >/dev/null 2>&1; then echo "Child could read omitted input" >&2; exit 1; fi`,
          '"$3" "$4" -o "$5/probe" || { echo "Cannot compile a scoped executable" >&2; exit 1; }',
          'cd "$5" && ./probe || { echo "Cannot run a scoped build output" >&2; exit 1; }',
        ].join("\n"),
        "workbench",
        visible,
        hidden,
        clang,
        source,
        output,
      ],
      { cwd: "/", env: { ...process.env, ...environment }, encoding: "utf8", timeout: 5000, maxBuffer: 8192 },
    );
    const failure = processFailure("Qualify macOS scoped check execution", result, {
      stderr: result.stderr,
      limit: 2048,
    });
    if (failure) throw failure;
    return {
      kind: "macos",
      executable: macosCheckTools[0],
      identity: inputDigest(["macos-app-sandbox", 3, ...macosCheckTools.map(fileDigest)]),
    };
  } finally {
    try {
      launcher?.release();
    } finally {
      scratch.release();
    }
  }
}

export function checkBackendName(backend: CheckIsolationBackend) {
  return backend.kind === "linux" ? "Linux mount namespace" : "macOS App Sandbox";
}

/** Mount the same logical checkout path for relative and absolute inputs inside an empty root. */
export function linuxCheckInvocation(
  bubblewrap: string,
  isolation: CheckIsolation,
  invocation: readonly string[],
  workerPipe = false,
): string[] {
  const { project, source, directory, runtime, outputs } = isolation;
  const owner = registrationRoot(project);
  const system = [...new Set([...linuxRuntime, ...runtime])];
  for (const path of system) {
    const actual = existsSync(path) ? realpathSync(path) : path;
    if (!isAbsolute(path) || [project, owner].some((root) => overlaps(path, root) || overlaps(actual, root)))
      throw new Error(`Check runtime overlaps the scoped project: ${path}`);
  }
  if (!within(project, directory)) throw new Error("Check working directory is outside the scoped project");
  const projected = isolation.sourceMounts;
  const arguments_ = [
    "--unshare-user",
    ...(isolation.offline ? ["--unshare-net"] : []),
    "--unshare-pid",
    "--disable-userns",
    "--die-with-parent",
    ...linuxRuntime.flatMap((path) => ["--ro-bind-try", path, path]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    ...(isolation.temporary ? ["--bind", isolation.temporary, "/tmp"] : ["--tmpfs", "/tmp"]),
    ...runtime.filter((path) => !linuxRuntime.includes(path)).flatMap((path) => ["--ro-bind", path, path]),
    "--setenv",
    "HOME",
    "/tmp",
    "--setenv",
    "TMPDIR",
    "/tmp",
    ...Object.entries(isolation.environment ?? {}).flatMap(([name, value]) => ["--setenv", name, value]),
    ...(projected ? ["--tmpfs", project, "--args", "3", "--dir", directory] : ["--ro-bind", source, project]),
    ...outputs.flatMap(({ source, destination }) => ["--bind", source, destination]),
    ...(isolation.tools ?? []).flatMap(({ source, destination, overlay }) =>
      overlay ? ["--overlay-src", source, "--tmp-overlay", destination] : ["--ro-bind", source, destination],
    ),
    ...(projected ? ["--remount-ro", project, "--unsetenv", "WORKBENCH_STAGED_SOURCE"] : []),
  ];
  const command = ["--chdir", directory, "--", ...invocation];
  if (workerPipe)
    return [
      "/bin/sh",
      "-ec",
      [
        'if [ -n "$1" ]; then exec 3<"$1"; fi',
        "launcher=$2; shift 2",
        "fifo=${WORKBENCH_JOBSERVER_FIFO:-}",
        'if [ -n "$fifo" ]; then set -- --ro-bind "$fifo" "$fifo" "$@"; fi',
        // Bind the FIFO after the other mounts so a private /tmp cannot hide it.
        `exec "$launcher" ${arguments_.map(quote).join(" ")} "$@"`,
      ].join("\n"),
      "workbench",
      projected ?? "",
      bubblewrap,
      ...command,
    ];
  return [
    ...(projected ? ["/bin/sh", "-ec", 'exec 3<"$1"; shift; exec "$@"', "workbench", projected] : []),
    bubblewrap,
    ...arguments_,
    ...command,
  ];
}

function macosCheckInvocation(
  scope: string,
  isolation: CheckIsolation,
  inherited: NodeJS.ProcessEnv,
  developer: ReturnType<typeof macosDeveloperTools>,
  releaseLaunchers: (() => void)[],
) {
  const { project, directory, source, temporary, runtime, outputs, tools } = isolation;
  const owner = registrationRoot(project);
  const associations = new Map<string, string>();
  const translate = (path: string) => {
    for (const [original, replacement] of associations)
      if (path === original || path.startsWith(original + sep)) return join(replacement, relative(original, path));
    return within(project, path) ? join(source, relative(project, path)) : path;
  };
  const writable: string[] = [];
  for (const output of outputs) {
    const destination = within(project, output.destination) ? translate(output.destination) : output.source;
    associations.set(output.destination, destination);
    writable.push(destination + sep);
  }
  const readOnly = [source + sep];
  for (const tool of tools ?? []) {
    if (within(project, tool.destination)) {
      const destination = translate(tool.destination);
      if (tool.link) {
        rmdirSync(destination);
        symlinkSync(tool.source, destination, "dir");
        readOnly.push(realpathSync(tool.source) + sep);
      } else cpSync(tool.source, destination, { recursive: true });
    } else {
      readOnly.push(tool.source + (statSync(tool.source).isDirectory() ? sep : ""));
      associations.set(tool.destination, tool.source);
    }
  }
  for (const path of [...runtime, ...developer.runtime]) {
    const actual = realpathSync(path);
    if (overlaps(actual, project) || overlaps(actual, owner))
      throw new Error(`Check runtime overlaps the scoped project: ${path}`);
    readOnly.push(actual + sep);
  }
  if (temporary) writable.push(temporary + sep);
  let shell: ReturnType<typeof signCheckShell> | undefined;
  let workerLaunchers = 0;
  const sign = (directory: string, paths: string[]) => {
    const launcher = signCheckShell(directory, readOnly, paths);
    releaseLaunchers.push(launcher.release);
    return launcher;
  };
  const variables: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(inherited).flatMap(([name, value]) => {
        if (!value) return [];
        const mapped =
          name === "PATH"
            ? value
                .split(delimiter)
                .flatMap((path) => (path === "/usr/bin" ? [...developer.binaries, path] : [path]))
                .map((path) => (isAbsolute(path) ? translate(path) : path))
                .join(delimiter)
            : isAbsolute(value)
              ? translate(value)
              : value;
        return mapped === value ? [] : [[name, mapped]];
      }),
    ),
    ...developer.environment,
    ...(temporary
      ? {
          HOME: temporary,
          TMPDIR: temporary,
          TMP: temporary,
          TEMP: temporary,
          WORKBENCH_STATE_HOME: join(temporary, "state"),
        }
      : {}),
    ...Object.fromEntries(
      Object.entries(isolation.environment ?? {}).map(([name, value]) => [
        name,
        isAbsolute(value) ? translate(value) : value,
      ]),
    ),
  };
  return {
    translate,
    launch: (command: string[], workerPipe?: true | string) => {
      const launcher =
        typeof workerPipe === "string"
          ? sign(join(scope, `worker-${String(workerLaunchers++)}`), [...writable, workerPipe])
          : (shell ??= sign(scope, writable));
      return [
        "/usr/bin/env",
        ...Object.entries(variables).map(([name, value]) => `${name}=${value}`),
        launcher.executable,
        "-eu",
        "-c",
        'cd "$1"; shift; exec "$@"',
        "workbench",
        translate(directory),
        ...command,
      ];
    },
  };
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

export async function prepareIsolatedChecks(
  project: string,
  directory: string,
  groups: readonly CheckIsolationGroup[],
  env: NodeJS.ProcessEnv,
  buildDirectory?: string,
  logRun?: string,
  offline = false,
) {
  const storage = env.WORKBENCH_STORAGE_ROOT;
  const parent = join(storage && !within(project, storage) ? storage : cacheScratchRoot(), "workbench-checks");
  const scratch = createOwnedScratch(parent, "scope");
  const releaseLaunchers: (() => void)[] = [];
  const release = () => {
    const errors: unknown[] = [];
    for (const cleanup of [...releaseLaunchers, scratch.release]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw new AggregateError(errors, "Cannot release scoped check workspace");
  };
  try {
    const overlayProbes = new Map<string, boolean>();
    const toolRoot = distributionRoot(project);
    const owner = registrationRoot(project);
    const runtime = new Set<string>(toolRoot === project ? [] : [toolRoot]);
    const developer = groups.some(({ backend }) => backend.kind === "macos") ? macosDeveloperTools(env) : undefined;
    for (const path of (env.PATH ?? "").split(delimiter)) {
      if (!isAbsolute(path) || !existsSync(path) || linuxRuntime.some((base) => within(base, path))) continue;
      const install = dirname(path);
      if (![project, owner].some((root) => overlaps(install, root) || overlaps(realpathSync(install), root)))
        runtime.add(install);
    }
    const node = dirname(dirname(process.execPath));
    if (!linuxRuntime.some((base) => within(base, node))) runtime.add(node);
    const commands = new Map<
      string,
      {
        group: CheckIsolationGroup;
        launch: (command: string[], workerPipe?: true | string) => string[];
        translate: (path: string) => string;
      }
    >();
    const initialized = new Set<CheckIsolationGroup>();
    const buildOutputs = new Map<string, CheckPathMount[]>();
    const restoredBuilds = new Set<CheckIsolationGroup>();
    const productIdentities = new Map<string, string>();
    const retainBuildOutputs: (() => void | Promise<void>)[] = [];
    const retainCheckEvidence: (() => void)[] = [];
    // All views are prepared before execution. The first copy verifies the captured bytes and mode.
    const capturedFiles = new Map<string, string>();
    const staged =
      process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1"
        ? stagedCheckSource(project, process.env.WORKBENCH_STAGED_SOURCE)
        : undefined;
    const distributionBundle = join(project, "bundle");
    const stagedBundle = staged && toolRoot === project ? join(staged, "bundle") : undefined;
    const receipt = ".workbench-build.json";
    const sameBundles =
      stagedBundle &&
      existsSync(join(stagedBundle, receipt)) &&
      existsSync(join(distributionBundle, receipt)) &&
      readFileSync(join(stagedBundle, receipt)).equals(readFileSync(join(distributionBundle, receipt)));
    const bundledTools = sameBundles ? stagedBundle : join(scratch.directory, "bundle");
    if (!sameBundles && toolRoot === project && existsSync(distributionBundle))
      cpSync(distributionBundle, bundledTools, { recursive: true, mode: constants.COPYFILE_FICLONE });
    for (const [index, group] of groups.entries()) {
      const scope = join(scratch.directory, String(index));
      const source = join(scope, "source");
      const temporary = join(scope, "tmp");
      mkdirSync(source, { recursive: true });
      mkdirSync(temporary);
      const environment: Record<string, string> = { WORKBENCH_CHECK_SCOPED: "1" };
      const home = env.HOME ?? homedir();
      const managerCache =
        env.XDG_CACHE_HOME ?? join(home, process.platform === "darwin" ? "Library/Caches" : ".cache");
      const tools = checkTrustFiles(project, env, environment);
      const cacheSource = (path: string) => {
        const source = realpathSync(path);
        if ([project, owner].some((root) => overlaps(source, root) || overlaps(path, root)))
          throw new Error(`Prepared dependency storage overlaps captured check source: ${path}`);
        return source;
      };
      const mavenRepository = env.WORKBENCH_MAVEN_REPOSITORY;
      if (existsSync(join(directory, "pom.xml")) && mavenRepository && existsSync(mavenRepository)) {
        tools.push({ source: cacheSource(mavenRepository), destination: mavenRepository });
      }
      if (existsSync(join(directory, "go.mod"))) {
        const goPath = env.GOPATH?.split(delimiter)[0] ?? join(env.HOME ?? homedir(), "go");
        const cache = env.GOMODCACHE ?? join(goPath, "pkg", "mod");
        if (isAbsolute(cache) && existsSync(cache)) {
          const source = realpathSync(cache);
          if ([project, owner].some((root) => overlaps(source, root)))
            throw new Error("Go module storage overlaps captured check source");
          const destination = "/run/workbench/go-mod";
          tools.push({ source, destination });
          environment.GOMODCACHE = destination;
        }
        environment.GOCACHE = group.backend.kind === "linux" ? "/tmp/go-build" : join(temporary, "go-build");
        environment.GOTELEMETRY = "off";
      }
      if (env.RUSTUP_TOOLCHAIN) {
        const home = env.HOME ?? homedir();
        const rustup = realpathSync(env.RUSTUP_HOME ?? join(home, ".rustup"));
        if ([project, owner].some((root) => overlaps(rustup, root)))
          throw new Error("Rustup toolchain storage overlaps captured source");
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
          const source = realpathSync(path);
          if ([project, owner].some((root) => overlaps(source, root)))
            throw new Error("Cargo dependency storage overlaps captured check source");
          tools.push({ source, destination: join(privateCargo, name) });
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
        tools.push({ source: bundledTools, destination: distributionBundle, link: true });
      }
      const preparedSource = usesPreparedCheckModules(project, group.setup);
      if (preparedSource) tools.push(...preparedModules(project, source));
      const appendOutput = (destination: string, outputs: CheckPathMount[], published?: string) => {
        if (outputs.some((output) => within(output.destination, destination))) return;
        if (within(project, destination)) {
          const entry = relative(project, destination).split(sep).join("/");
          if (group.source.some(([path]) => path === entry || path.startsWith(entry + "/")))
            throw new Error(`Check output overlaps captured source: ${entry}`);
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
        const lower = cacheSource(path);
        let overlay = false;
        if (group.backend.kind === "linux") {
          const info = statSync(lower);
          const key = JSON.stringify([group.backend.identity, lower, info.dev, info.ino]);
          const tested = overlayProbes.get(key);
          overlay =
            tested ??
            spawnSync(
              group.backend.executable,
              [
                "--unshare-user",
                "--overlay-src",
                lower,
                "--tmp-overlay",
                "/prepared",
                ...linuxRuntime.flatMap((path) => ["--ro-bind-try", path, path]),
                "--",
                "/usr/bin/true",
              ],
              { timeout: 5000, stdio: "ignore" },
            ).status === 0;
          if (tested === undefined) overlayProbes.set(key, overlay);
        }
        if (overlay) tools.push({ source: lower, destination: path, overlay });
        else {
          const output = appendOutput(path, outputs);
          if (!output) throw new Error(`Prepared dependency storage overlaps another output: ${path}`);
          cpSync(lower, output, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        }
      };
      for (const name of ["WORKBENCH_BUILD_DIR", "WORKBENCH_DEPENDENCIES_DIR", "WORKBENCH_DIST_DIR"]) {
        const value = env[name];
        if (!value || !isAbsolute(value)) continue;
        const output = appendOutput(value, outputs);
        if (name === "WORKBENCH_BUILD_DIR" && output) {
          copyBuildOutputReceipt(value, output);
          if (group.coverage && logRun) {
            const source = join(output, "check-logs", logRun);
            const destination = join(value, "check-logs", logRun);
            retainCheckEvidence.push(() => {
              if (!existsSync(source)) return;
              for (const file of readdirSync(ownedPath(output, `check-logs/${logRun}`))) {
                if (coverageEvidenceStep(file) === undefined) continue;
                mkdirSync(destination, { recursive: true, mode: 0o700 });
                writeNew(
                  ownedPath(destination, file),
                  readBoundedFile(ownedPath(source, file), 64 * 1024 ** 2, "isolated coverage report"),
                  0o600,
                );
              }
            });
          }
          if (preparedSource && group.coverage) {
            const retained = () => checkTestTimings(value, group.instrumented === true);
            const current = () => checkTestTimings(output, group.instrumented === true);
            copyCheckTestTimings(retained, current);
            retainBuildOutputs.push(() => {
              copyCheckTestTimings(current, retained);
            });
          }
        }
      }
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
      if (
        env.WORKBENCH_PERL_ABI &&
        env.WORKBENCH_PERL_COVERAGE !== undefined &&
        existsSync(join(directory, cpanLockFile))
      ) {
        const { directory: prepared, identity } = perlCheckInstallation(directory, env);
        if (!cpanInstallationReady(prepared, identity))
          throw new Error("Scoped Perl dependencies are missing; run workbench prepare for this root");
        const mounted = group.backend.kind === "linux" ? "/run/workbench/cpan" : cacheSource(prepared);
        tools.push({ source: cacheSource(prepared), destination: mounted });
        environment.WORKBENCH_CHECK_PREPARED_CPAN = mounted;
        environment.WORKBENCH_PERL_ABI = env.WORKBENCH_PERL_ABI;
        environment.WORKBENCH_PERL_COVERAGE = env.WORKBENCH_PERL_COVERAGE;
      }
      if (env.WORKBENCH_RAKU_RUNTIME && existsSync(join(directory, rakuLockFile))) {
        const { directory: prepared, identity, runtime } = rakuCheckInstallation(directory, env);
        if (!rakuInstallationReady(prepared, identity))
          throw new Error("Scoped Raku dependencies are missing; run workbench prepare for this root");
        const source = cacheSource(prepared);
        const mounted = group.backend.kind === "linux" ? "/run/workbench/raku" : source;
        tools.push({ source, destination: mounted });
        environment.WORKBENCH_CHECK_PREPARED_RAKU = mounted;
        environment.WORKBENCH_RAKU_RUNTIME = runtime;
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
      if (group.coverage) {
        appendOutput(
          join(directory, "coverage"),
          outputs,
          group.backend.kind === "linux" ? ciCoverageOutput(directory) : undefined,
        );
        const { contents } = group.coverage;
        const baseline = join(scope, "baseline.json");
        writeFileSync(baseline, contents ?? "", { mode: 0o600 });
        const destination = "/run/workbench/coverage-baseline.json";
        tools.push({ source: baseline, destination });
        environment.WORKBENCH_CHECK_BASELINE = destination;
      }
      const prerequisites = (group.requiresBuild ?? []).flatMap((name) =>
        required(buildOutputs.get(name), `Missing outputs from prerequisite build '${name}'`),
      );
      for (const name of group.outputs) {
        const path = join(project, name);
        if (prerequisites.every(({ destination }) => !within(destination, path))) appendOutput(path, outputs);
      }
      if (privateBundle) {
        const bundle = required(
          outputs.find(({ destination }) => destination === distributionBundle),
          "Missing private bundle directory",
        );
        if (existsSync(bundledTools))
          cpSync(bundledTools, bundle.source, { recursive: true, mode: constants.COPYFILE_FICLONE });
        if (group.instrumented) environment.WORKBENCH_CHECK_PRIVATE_BUNDLE = "1";
      }
      for (const output of prerequisites) {
        if (group.source.some(([path]) => within(output.destination, join(project, path))))
          throw new Error(`Prerequisite build output overlaps captured source: ${output.destination}`);
        mkdirSync(join(source, relative(project, output.destination)), { recursive: true });
        tools.push({ ...output, link: true });
      }
      if (group.build) {
        const { name, key, reuse } = group.build;
        const products = group.build.outputs.map((path) => {
          const destination = join(project, path);
          const parent = required(
            outputs.find((output) => within(output.destination, destination)),
            `Missing declared build output: ${path}`,
          );
          const physical = join(parent.source, relative(parent.destination, destination));
          mkdirSync(physical, { recursive: true });
          return { source: physical, destination };
        });
        buildOutputs.set(name, products);
        if (buildDirectory && reuse) {
          const retained = checkBuildProducts(
            buildDirectory,
            key,
            products.map(({ source }) => source),
          );
          const digest = retained.restore();
          if (digest) {
            restoredBuilds.add(group);
            productIdentities.set(key, digest);
          } else
            retainBuildOutputs.push(async () => {
              productIdentities.set(key, await retained.retain());
            });
        }
      }
      const mounts =
        staged && group.backend.kind === "linux"
          ? await stagedCheckMounts(
              staged,
              project,
              source,
              group.source,
              [...outputs, ...tools].map(({ destination }) => destination),
              capturedFiles,
            )
          : undefined;
      let sourceMounts: string | undefined;
      if (mounts) {
        sourceMounts = join(scope, "source-mounts");
        writeFileSync(sourceMounts, mounts.join("\0") + "\0", { mode: 0o600 });
      } else
        await materializeCheckSource(
          project,
          source,
          group.source,
          group.backend.kind === "linux" ? capturedFiles : undefined,
        );
      const isolation: CheckIsolation = {
        project,
        directory,
        source,
        temporary,
        offline,
        runtime: [...runtime],
        outputs,
        tools,
        environment,
        ...(sourceMounts ? { sourceMounts } : {}),
      };
      const execution =
        group.backend.kind === "macos"
          ? macosCheckInvocation(scope, isolation, env, required(developer, "Missing macOS runtime"), releaseLaunchers)
          : {
              translate: (path: string) => path,
              launch: (command: string[], workerPipe?: true | string) =>
                linuxCheckInvocation(group.backend.executable, isolation, command, workerPipe === true),
            };
      for (const name of group.checks) commands.set(name, { group, ...execution });
    }
    return {
      wrap: (name: string, command: string[], workerPipe?: true | string) => {
        const options = commands.get(name);
        if (!options) return command;
        const { group, launch, translate } = options;
        if (restoredBuilds.has(group))
          return ["/bin/sh", "-c", 'printf "%s\\n" "$1"', "workbench", `Reused verified outputs from ${name}.`];
        const translated = (arguments_: string[]) =>
          arguments_.map((value) => (isAbsolute(value) ? translate(value) : value));
        command = translated(command);
        if (!initialized.has(group) && group.setup.length) {
          initialized.add(group);
          const setup = group.setup.map(
            ({ directory, command }) =>
              `(cd ${quote(translate(directory))} && ${translated(
                resolveCheckCommand(directory, command, toolRoot, group.backend.kind === "macos"),
              )
                .map(quote)
                .join(" ")})`,
          );
          command = ["/bin/sh", "-eu", "-c", [...setup, 'exec "$@"'].join("\n"), "workbench", ...command];
        }
        return launch(command, workerPipe);
      },
      retainBuildOutputs,
      retainCheckEvidence,
      productIdentities,
      release,
    };
  } catch (error) {
    try {
      release();
    } catch (cleanup) {
      throw new AggregateError([error, cleanup], "Cannot prepare a scoped check", { cause: cleanup });
    }
    throw error;
  }
}
