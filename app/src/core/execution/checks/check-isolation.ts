import { projectPaths } from "../../projects/project-paths.js";
import { readLanguageRoots } from "../../projects/project-configuration.js";
import { coverageReportLimit } from "./coverage-contract.mjs";
import { spawnSync } from "node:child_process";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../diagnostics/diagnostics.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import {
  accessSync,
  constants,
  cpSync,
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
import { networkInterfaces, tmpdir } from "node:os";
import { fileDigest, inputDigest } from "./check-inputs.js";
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
import { copyBuildOutputReceipt } from "../../artifacts/builds.js";
import { required } from "../../runtime/invariants.js";
import { checkBuildProducts } from "./check-build-products.js";
import { checkTestTimings, copyCheckTestTimings } from "./check-test-timings.js";
import {
  within,
  overlaps,
  linuxRuntime,
  preparedMounts,
  prepareCheckMounts,
  type CheckPathMount,
  type CheckIsolationBackend,
  type CheckIsolation,
  type CheckIsolationGroup,
} from "./check-mounts.js";
export {
  preparedMounts,
  prepareCheckMounts,
  usesPreparedCheckModules,
  type CheckPathMount,
  type CheckIsolationBackend,
  type CheckIsolation,
  type CheckIsolationGroup,
} from "./check-mounts.js";
function hasPrivateOverlay(lower: string, backend: CheckIsolationBackend, overlayProbes: Map<string, boolean>) {
  let overlay = false;
  if (backend.kind === "linux") {
    const info = statSync(lower);
    const key = JSON.stringify([backend.identity, lower, info.dev, info.ino]);
    const tested = overlayProbes.get(key);
    overlay =
      tested ??
      spawnSync(
        backend.executable,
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
  return overlay;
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

export async function prepareIsolatedChecks(
  project: string,
  directory: string,
  groups: readonly CheckIsolationGroup[],
  env: NodeJS.ProcessEnv,
  buildDirectory?: string,
  logRun?: string,
  offline = false,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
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
    const gradleRoot =
      existsSync(join(project, projectPaths.projects)) &&
      readLanguageRoots(project).some(
        ({ path, language, build_system }) =>
          language === "kotlin" && build_system === "gradle" && resolve(project, path) === directory,
      );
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
    const dependencies = await preparedMounts(project, directory, env, groups, signal);
    for (const [index, group] of groups.entries()) {
      signal?.throwIfAborted();
      const scope = join(scratch.directory, String(index));
      const source = join(scope, "source");
      const temporary = join(scope, "tmp");
      mkdirSync(source, { recursive: true });
      mkdirSync(temporary);
      const { environment, tools, outputs, appendOutput, prepareProducts, preparedSource, mountDependencies } =
        prepareCheckMounts({
          project,
          directory,
          owner,
          toolRoot,
          group,
          source,
          scope,
          temporary,
          runtime,
          env,
          signal,
          overlayAvailable: (lower) => hasPrivateOverlay(lower, group.backend, overlayProbes),
          bundledTools,
        });
      for (const name of ["WORKBENCH_BUILD_DIR", "WORKBENCH_DEPENDENCIES_DIR", "WORKBENCH_DIST_DIR"]) {
        const value = env[name];
        if (!value || !isAbsolute(value)) continue;
        const output = appendOutput(value, outputs);
        if (name === "WORKBENCH_BUILD_DIR" && output) {
          // The group owns this disposable output mount and its read-only source view.
          if (gradleRoot && group.backend.kind === "linux") {
            environment.WORKBENCH_CHECK_GRADLE_VIEW = join(value, "gradle-source-view");
            if (staged) environment.WORKBENCH_CHECK_GRADLE_FROZEN = "1";
          }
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
                  readBoundedFile(ownedPath(source, file), coverageReportLimit, "isolated coverage report"),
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
      mountDependencies(
        dependencies.filter(
          ({ luaTree, binding }) =>
            (!luaTree || group.luaTrees?.includes(luaTree)) && (!binding || group.preparedInputs?.includes(binding)),
        ),
      );
      if (
        group.setup.some(
          ({ directory: root, command }) =>
            root === directory && command.includes("{workbench}/scripts/python-checks.mjs"),
        )
      ) {
        // These groups use the same captured project and interpreter. Keep the venv
        // at one absolute path so its launchers work in each read-only source view.
        const python = join(scratch.directory, "python-venv");
        appendOutput(python, outputs, python);
        environment.UV_PROJECT_ENVIRONMENT = python;
        environment.WORKBENCH_SCOPED_PYTHON_ENV = python;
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
      const products = prepareProducts(buildOutputs);
      if (group.build) {
        const { name, key, reuse } = group.build;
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

      signal?.throwIfAborted();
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
      signal?.throwIfAborted();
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
