import { required } from "../runtime/invariants.js";
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readText } from "../runtime/files.js";
import { assertBuildOutput } from "../artifacts/builds.js";
import { execute } from "./tool-execution.js";
import { userDirectory } from "../storage/storage.js";
import { type CompilerFamily } from "./compilers.js";
import { acquisitionAttempt, acquireNetworkOperation } from "./acquisition/network-command.mts";
import { settleNetworkCleanup } from "./acquisition/network-retry.mts";
import { ChildDrainUnconfirmed, processCancellation } from "../runtime/owned-child.mjs";
import { removeOwnedTree } from "../runtime/owned-scratch.mjs";
import { withCacheWriter } from "../storage/cache-operations.js";

function cmake(value: string): string {
  if (/[\r\n;]/.test(value) || value.includes("]=]"))
    throw new Error("CMake tool paths cannot contain newlines, semicolons, or ]=]");
  return `[=[${value.replaceAll("\\", "/")}]=]`;
}

/** Keep generated Windows compiler paths below the Win32 path limit. */
export function vcpkgTripletName({
  architecture,
  family,
  system,
  sanitized,
}: {
  architecture: string;
  family: CompilerFamily;
  system: string;
  sanitized: boolean;
}): string {
  return system === "windows"
    ? `${architecture}-${family === "msvc" ? "vc" : family}${sanitized ? "-a" : ""}`
    : `${architecture}-workbench-${family}${sanitized ? "-asan" : ""}-${system}`;
}

export function vcpkgInstallation(directory: string): { revision: string; installation: string } {
  const revision = readText(join(directory, ".vcpkg-version")).trim();
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error(".vcpkg-version must pin a complete Git commit");
  return {
    revision,
    installation: join(userDirectory("cache"), "toolchains", "vcpkg", revision, `${process.platform}-${process.arch}`),
  };
}

async function acquireVcpkg(installation: string, revision: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  mkdirSync(dirname(installation), { recursive: true, mode: 0o700 });
  const staging = await acquireNetworkOperation(
    "Acquire pinned vcpkg checkout",
    async (signal) => {
      const candidate = `${installation}.${randomUUID()}.partial`;
      const options = { signal, attemptTimeoutMs: 75_000 };
      // A blobless checkout may fetch objects, too. Retry from a fresh directory after either step fails.
      const git = ["-c", "http.lowSpeedLimit=1", "-c", "http.lowSpeedTime=30", "-c", "core.longpaths=true"];
      try {
        await acquisitionAttempt(
          "Clone vcpkg",
          "git",
          [...git, "clone", "--filter=blob:none", "--no-checkout", "https://github.com/microsoft/vcpkg.git", candidate],
          options,
        );
        await acquisitionAttempt("Check out pinned vcpkg", "git", [...git, "checkout", "--detach", revision], {
          ...options,
          cwd: candidate,
        });
        return candidate;
      } catch (error) {
        if (error instanceof ChildDrainUnconfirmed) throw error;
        await settleNetworkCleanup(
          [
            () => {
              removeOwnedTree(candidate);
            },
          ],
          error,
        );
        throw error;
      }
    },
    { signal, timeoutMs: 240_000, attempts: 3 },
  );
  let failure: unknown;
  try {
    const options = { signal, cwd: staging, env };
    if (process.platform === "win32")
      await acquisitionAttempt(
        "Bootstrap vcpkg",
        "cmd.exe",
        ["/d", "/c", "bootstrap-vcpkg.bat", "-disableMetrics"],
        options,
      );
    else await acquisitionAttempt("Bootstrap vcpkg", "sh", ["bootstrap-vcpkg.sh", "-disableMetrics"], options);
    signal.throwIfAborted();
    renameSync(staging, installation);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    if (!(failure instanceof ChildDrainUnconfirmed))
      await settleNetworkCleanup(
        [
          () => {
            removeOwnedTree(staging);
          },
        ],
        failure,
      );
  }
}

/** The checkout pins the bootstrap and recipes; manifests independently pin registry resolution. */
export async function prepareVcpkg(
  directory: string,
  build: string,
  family: CompilerFamily = process.env.WORKBENCH_COMPILER === "msvc"
    ? "msvc"
    : process.env.WORKBENCH_COMPILER === "gcc"
      ? "gcc"
      : "clang",
  sanitizers = false,
): Promise<void> {
  directory = resolve(directory);
  build = resolve(build);
  assertBuildOutput(build);
  if (family === "msvc" && (process.platform !== "win32" || !process.env.WORKBENCH_MSVC_IDENTITY))
    throw new Error("msvc dependencies require the selected native Windows SDK environment");
  const { revision, installation } = vcpkgInstallation(directory);
  const manifest = JSON.parse(readText(join(directory, "vcpkg.json"))) as { "builtin-baseline"?: string };
  const configuration = join(directory, "vcpkg-configuration.json");
  const registry = existsSync(configuration)
    ? (JSON.parse(readText(configuration)) as { "default-registry"?: { baseline?: string } })["default-registry"]
    : undefined;
  if (!/^[a-f0-9]{40}$/.test(registry?.baseline ?? manifest["builtin-baseline"] ?? ""))
    throw new Error("vcpkg requires an immutable default-registry baseline or builtin-baseline");
  const executable = join(installation, process.platform === "win32" ? "vcpkg.exe" : "vcpkg");
  const downloads = resolve(process.env.VCPKG_DOWNLOADS ?? join(userDirectory("cache"), "vcpkg", "downloads"));
  mkdirSync(downloads, { recursive: true, mode: 0o700 });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    VCPKG_DISABLE_METRICS: "1",
    VCPKG_FORCE_SYSTEM_BINARIES: "1",
    VCPKG_DOWNLOADS: downloads,
  };
  delete env.VCPKG_FORCE_DOWNLOADED_BINARIES;
  if (!existsSync(installation)) {
    if (process.env.WORKBENCH_OFFLINE === "1")
      throw new Error("The pinned vcpkg installation is missing. Run 'workbench prepare' for this language root.");
    const owner = processCancellation();
    try {
      await withCacheWriter(
        installation,
        async () => {
          if (!existsSync(installation)) await acquireVcpkg(installation, revision, env, owner.signal);
        },
        { signal: owner.signal },
      );
    } finally {
      owner.close();
    }
  }
  const head = execute("git", ["rev-parse", "HEAD"], { cwd: installation, capture: true }).trim();
  const changed = execute("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: installation,
    capture: true,
  }).trim();
  if (head !== revision || changed || !existsSync(executable))
    throw new Error(
      `${installation}: vcpkg must match its pinned checkout; refusing modified or incomplete tools (HEAD ${head}; changes ${changed.slice(0, 4096) || "none"}; executable ${existsSync(executable) ? "present" : "missing"})`,
    );
  // Port extraction invokes Git from sanitized Windows environments. Retain this
  // setting in our checkout so versioned ports do not depend on global config.
  if (process.platform === "win32")
    execute("git", ["config", "--local", "core.longpaths", "true"], { cwd: installation });
  const architecture = ({ x64: "x64", arm64: "arm64" } as Record<string, string>)[process.arch];
  const system = ({ linux: "linux", darwin: "osx", win32: "windows" } as Record<string, string>)[process.platform];
  if (!architecture || !system) throw new Error(`no vcpkg reference target for ${process.platform}/${process.arch}`);
  // MSVC's STL checks require matching ASan annotations across static libraries.
  const sanitizeDependencies = sanitizers && system === "windows";
  mkdirSync(build, { recursive: true });
  const compiler = (name: string) =>
    isAbsolute(name)
      ? realpathSync(name)
      : required(
          execute(
            process.platform === "win32" ? "where.exe" : "sh",
            process.platform === "win32" ? [name] : ["-c", 'command -v "$1"', "compiler", name],
            { capture: true },
          )
            .trim()
            .split(/\r?\n/)[0],
          `Compiler not found: ${name}`,
        );
  const chainload = join(build, "workbench-compiler.cmake");
  const gccSdk =
    family === "clang" && process.env.WORKBENCH_COMPILER === "gcc" && process.env.WORKBENCH_CXX
      ? dirname(dirname(process.env.WORKBENCH_CXX))
      : undefined;
  writeFileSync(
    chainload,
    [
      `set(CMAKE_C_COMPILER ${cmake(compiler(family === process.env.WORKBENCH_COMPILER && process.env.WORKBENCH_CC ? process.env.WORKBENCH_CC : family === "gcc" ? "gcc" : family === "msvc" ? "cl" : "clang"))})`,
      `set(CMAKE_CXX_COMPILER ${cmake(compiler(family === process.env.WORKBENCH_COMPILER && process.env.WORKBENCH_CXX ? process.env.WORKBENCH_CXX : family === "gcc" ? "g++" : family === "msvc" ? "cl" : "clang++"))})`,
      // Each dependency chooses its own standard; the language root sets its target standard.
      ...(gccSdk
        ? [
            `set(CMAKE_C_FLAGS_INIT ${cmake(`"--gcc-toolchain=${gccSdk}"`)})`,
            `set(CMAKE_CXX_FLAGS_INIT ${cmake(`"--gcc-toolchain=${gccSdk}"`)})`,
          ]
        : []),
      // The examples select Clang's GNU driver. vcpkg's Windows chainload file assumes
      // cl/clang-cl flags and requires triplet state before the main project loads it.
      ...(system === "windows"
        ? [
            `set(CMAKE_RC_COMPILER ${cmake(compiler("rc.exe"))})`,
            `set(CMAKE_MT ${cmake(compiler("mt.exe"))})`,
            "set(CMAKE_SYSTEM_NAME Windows)",
            "set(CMAKE_SYSTEM_PROCESSOR AMD64)",
            "set(CMAKE_CROSSCOMPILING OFF)",
            'set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL")',
            ...(family === "msvc" && sanitizeDependencies
              ? [
                  'set(CMAKE_C_FLAGS_DEBUG "/Zi /Ob0 /Od" CACHE STRING "ASan debug flags" FORCE)',
                  'set(CMAKE_CXX_FLAGS_DEBUG "/Zi /Ob0 /Od" CACHE STRING "ASan debug flags" FORCE)',
                  'set(CMAKE_EXE_LINKER_FLAGS_DEBUG "/DEBUG /INCREMENTAL:NO" CACHE STRING "ASan linker flags" FORCE)',
                  'set(CMAKE_SHARED_LINKER_FLAGS_DEBUG "/DEBUG /INCREMENTAL:NO" CACHE STRING "ASan linker flags" FORCE)',
                ]
              : []),
            ...(sanitizeDependencies
              ? [
                  `set(CMAKE_C_FLAGS_INIT "${family === "msvc" ? "/fsanitize=address" : "-fsanitize=address"}")`,
                  `set(CMAKE_CXX_FLAGS_INIT "${family === "msvc" ? "/fsanitize=address" : "-fsanitize=address"}")`,
                ]
              : []),
          ]
        : [`include(${cmake(join(installation, `scripts/toolchains/${system}.cmake`))})`]),
      "",
    ].join("\n"),
  );
  const triplet = vcpkgTripletName({ architecture, family, system, sanitized: sanitizeDependencies });
  const systemName = ({ linux: "Linux", osx: "Darwin", windows: "" } as Record<string, string>)[system];
  writeFileSync(
    join(build, `${triplet}.cmake`),
    [
      `set(VCPKG_TARGET_ARCHITECTURE ${architecture})`,
      `set(VCPKG_CMAKE_SYSTEM_NAME "${String(systemName)}")`,
      "set(VCPKG_LIBRARY_LINKAGE static)",
      "set(VCPKG_CRT_LINKAGE dynamic)",
      // Both MSVC and Windows Clang receive a verified, pinned SDK environment from Workbench.
      ...(family === "msvc" || (system === "windows" && process.env.WORKBENCH_MSVC_IDENTITY)
        ? ["set(VCPKG_LOAD_VCVARS_ENV OFF)"]
        : []),
      `set(VCPKG_CHAINLOAD_TOOLCHAIN_FILE ${cmake(chainload)})`,
      'set(VCPKG_ENV_PASSTHROUGH "CPATH;C_INCLUDE_PATH;CPLUS_INCLUDE_PATH;LIBRARY_PATH;NIX_CFLAGS_COMPILE;NIX_LDFLAGS;SDKROOT;MACOSX_DEPLOYMENT_TARGET;INCLUDE;LIB;LIBPATH;WindowsSdkDir;WindowsSDKVersion;VCToolsInstallDir;VCToolsVersion;WORKBENCH_MSVC_IDENTITY")',
      "",
    ].join("\n"),
  );
  writeFileSync(
    join(build, "workbench-vcpkg.cmake"),
    [
      `set(VCPKG_TARGET_TRIPLET ${triplet} CACHE STRING "")`,
      `set(VCPKG_HOST_TRIPLET ${triplet} CACHE STRING "")`,
      `set(VCPKG_OVERLAY_TRIPLETS ${cmake(build)} CACHE STRING "")`,
      `set(VCPKG_CHAINLOAD_TOOLCHAIN_FILE ${cmake(chainload)} CACHE FILEPATH "")`,
      `set(VCPKG_INSTALLED_DIR ${cmake(join(build, "vcpkg_installed"))} CACHE PATH "")`,
      `set(ENV{VCPKG_DOWNLOADS} ${cmake(downloads)})`,
      // vcpkg cleans Windows port environments; retain the verified CMake/Ninja PATH.
      ...(process.platform === "win32"
        ? [
            'set(_workbench_keep_env "$ENV{VCPKG_KEEP_ENV_VARS};PATH")',
            "list(REMOVE_DUPLICATES _workbench_keep_env)",
            'set(ENV{VCPKG_KEEP_ENV_VARS} "${_workbench_keep_env}")',
            "unset(_workbench_keep_env)",
          ]
        : []),
      ...(process.platform === "win32"
        ? [
            "if(DEFINED ENV{WORKBENCH_VCPKG_SCRATCH})",
            '  file(TO_CMAKE_PATH "$ENV{WORKBENCH_VCPKG_SCRATCH}" _workbench_vcpkg_scratch)',
            '  set(VCPKG_INSTALL_OPTIONS "--x-buildtrees-root=${_workbench_vcpkg_scratch}/bt" "--x-packages-root=${_workbench_vcpkg_scratch}/pkg")',
            "  unset(_workbench_vcpkg_scratch)",
            "else()",
          ]
        : []),
      `set(VCPKG_INSTALL_OPTIONS ${cmake(`--x-buildtrees-root=${join(build, "bt")}`)} ${cmake(`--x-packages-root=${join(build, "vcpkg_packages")}`)})`,
      ...(process.platform === "win32" ? ["endif()"] : []),
      `include(${cmake(join(installation, "scripts/buildsystems/vcpkg.cmake"))})`,
      "",
    ].join("\n"),
  );
}
