// Generated from native-c-checks.mts; edit the TypeScript source.
import assert from "node:assert/strict";
import { cmakeTargetOutputs, requestCMakeTargets } from "./cmake-targets.mjs";
import { withEngineeringRun } from "../app/src/core/artifacts/engineering-run.mjs";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  copyFileSync
} from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  compilerCatalog,
  isCompilerFamily
} from "../app/src/core/toolchains/compiler-catalog.mjs";
function collectCMakeFailureLogs(root, builds, directory, buildtrees) {
  try {
    const output = join(root, "coverage", "cmake", relative(builds, directory).replaceAll(sep, "-"));
    const portLogs = existsSync(buildtrees) ? files(buildtrees).filter((path) => path.endsWith(".log") && lstatSync(path).isFile()) : [];
    for (const path of portLogs) {
      const destination = join(output, "vcpkg_buildtrees", relative(buildtrees, path));
      mkdirSync(join(destination, ".."), { recursive: true });
      copyFileSync(path, destination);
      if (/-(out|err)\.log$/.test(path))
        console.error(`${path}
${readFileSync(path, "utf8").slice(-8192).split(/\r?\n/).slice(-40).join("\n")}`);
    }
    const manifest = join(directory, "vcpkg-manifest-install.log");
    if (existsSync(manifest) && lstatSync(manifest).isFile()) {
      mkdirSync(output, { recursive: true });
      copyFileSync(manifest, join(output, "vcpkg-manifest-install.log"));
      console.error(
        // codeql[js/file-system-race] This is a read-only diagnostic from the owned build directory; the check grants no permission to modify it.
        `${manifest}
${readFileSync(manifest, "utf8").slice(-8192).split(/\r?\n/).slice(-40).join("\n")}`
      );
    }
    if (portLogs.length || existsSync(manifest)) console.error(`CMake failure logs: ${output}`);
  } catch (error) {
    console.error(`Could not retain CMake failure logs: ${String(error)}`);
  }
}
function files(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap(
    (entry) => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]
  );
}
async function runNativeChecks(language, distribution, role) {
  const root = realpathSync.native(process.cwd());
  const { cpuBudget } = await import(pathToFileURL(join(distribution, "app/src/core/execution/checks/cpu-budget.mjs")).href);
  const { emitCheckDetail } = await import(pathToFileURL(join(distribution, "app/src/core/execution/checks/check-detail-data.mjs")).href);
  const configuredBuilds = process.env.WORKBENCH_BUILD_DIR;
  if (!configuredBuilds) throw new Error("use Workbench checks or a configured Workbench shell for native builds");
  const builds = configuredBuilds;
  const debug = join(builds, "debug");
  const policy = JSON.parse(readFileSync("workbench/quality.json", "utf8"));
  function releaseBinary(build) {
    const [binary] = cmakeTargetOutputs(build, "release", policy.cmake);
    assert.ok(binary);
    return binary;
  }
  const requestedCompiler = process.env.WORKBENCH_COMPILER ?? "clang";
  if (!isCompilerFamily(requestedCompiler)) throw new Error("Select a declared native compiler");
  const selectedCompiler = requestedCompiler;
  if (process.platform === "win32" && selectedCompiler === "msvc" && role !== "format" && role !== "format-write" && process.env.WORKBENCH_NATIVE_UTF8_CONSOLE !== "1") {
    const { runWindowsUtf8Console } = await import("../app/src/core/runtime/windows-utf8-console.mjs");
    await runWindowsUtf8Console(process.argv.slice(1), builds);
    return;
  }
  const managed = process.env.WORKBENCH_MANAGED_COMPILER === "1";
  const useVcpkg = !managed && existsSync(join(root, "vcpkg.json"));
  const windowsPorts = process.platform === "win32" && useVcpkg;
  const scratchParent = windowsPorts ? (await import("../app/src/core/runtime/owned-scratch.mjs")).shortWindowsScratchParent(builds) : builds;
  await withEngineeringRun(scratchParent, windowsPorts ? "wbc" : "native-check", async (job) => {
    const parallelism = String(cpuBudget());
    process.env.CTEST_PARALLEL_LEVEL = parallelism;
    const portScratch = (directory) => windowsPorts ? join(job.directory, basename(directory)) : void 0;
    const run = (command, args = [], options = {}) => {
      const configure2 = args.indexOf("-B");
      const directory = args[0] === "--build" ? args[1] : configure2 < 0 ? void 0 : args[configure2 + 1];
      const scratch = command === "cmake" && directory ? portScratch(directory) : void 0;
      if (scratch) options = { ...options, env: { ...options.env ?? process.env, WORKBENCH_VCPKG_SCRATCH: scratch } };
      const auth = process.env.WORKBENCH_JOBSERVER_AUTH;
      if (auth && command === "cmake" && args[0] === "--build") {
        const env = { ...options.env ?? process.env };
        env.MAKEFLAGS = `${env.MAKEFLAGS ?? ""} -j --jobserver-auth=${auth}`.trim();
        delete env.CMAKE_BUILD_PARALLEL_LEVEL;
        const explicit = args.indexOf("--parallel");
        if (explicit !== -1) args = [...args.slice(0, explicit), ...args.slice(explicit + 2)];
        options = { ...options, env };
      }
      return job.run(command, args, { cwd: root, ...options, capture: options.stdio === "pipe" });
    };
    const sources = ["src", "include", "tests"].filter((dir) => existsSync(dir)).flatMap(files).filter((file) => /\.(?:c|cpp|h|hpp)$/.test(file));
    function compilerArguments(compiler = selectedCompiler) {
      const executable = compiler === selectedCompiler ? process.env[language === "c" ? "WORKBENCH_CC" : "WORKBENCH_CXX"] : void 0;
      return [
        `-DCMAKE_${language === "c" ? "C" : "CXX"}_COMPILER=${executable ?? compilerCatalog[compiler].executables[language]}`
      ];
    }
    async function configure(directory, options = [], compiler = selectedCompiler, source = root) {
      requestCMakeTargets(directory);
      if (useVcpkg) {
        await run(process.execPath, [
          join(distribution, "bin/workbench.mjs"),
          "vcpkg-prepare",
          root,
          directory,
          "--compiler",
          compiler,
          ...options.includes("-DWORKBENCH_SANITIZERS=ON") ? ["--sanitizers"] : []
        ]);
        process.env.VCPKG_DISABLE_METRICS = "1";
        process.env.VCPKG_FORCE_SYSTEM_BINARIES = "1";
        delete process.env.VCPKG_FORCE_DOWNLOADED_BINARIES;
        process.env.VCPKG_MAX_CONCURRENCY = parallelism;
      }
      const scratch = portScratch(directory);
      try {
        await run("cmake", [
          "-S",
          source,
          "-B",
          directory,
          "-G",
          "Ninja",
          "-DCMAKE_BUILD_TYPE=Debug",
          ...source === root ? [
            "-DWORKBENCH_LTO=off",
            "-DWORKBENCH_COVERAGE=OFF",
            "-DWORKBENCH_SANITIZERS=OFF",
            "-DWORKBENCH_PORTABLE_ONLY=OFF",
            "-DWORKBENCH_PGO=off",
            "-DWORKBENCH_STATIC_ANALYSIS=OFF",
            "-DWORKBENCH_HARDENING=OFF",
            `-DWORKBENCH_COMPILER_FAMILY=${compiler}`,
            `-DWORKBENCH_COMPILER_MINIMUM=${compiler === selectedCompiler ? process.env.WORKBENCH_COMPILER_MINIMUM ?? "" : ""}`
          ] : [],
          ...useVcpkg ? [`-DCMAKE_TOOLCHAIN_FILE=${join(directory, "workbench-vcpkg.cmake")}`] : compilerArguments(compiler),
          ...source === root && (process.env[language === "c" ? "WORKBENCH_C_STANDARD" : "WORKBENCH_CXX_STANDARD"] ?? process.env.WORKBENCH_LANGUAGE_STANDARD) ? [
            `-DWORKBENCH_LANGUAGE_STANDARD=${process.env[language === "c" ? "WORKBENCH_C_STANDARD" : "WORKBENCH_CXX_STANDARD"] ?? process.env.WORKBENCH_LANGUAGE_STANDARD ?? ""}`
          ] : [],
          ...process.platform === "win32" && options.includes("-DWORKBENCH_SANITIZERS=ON") ? ["-DCMAKE_BUILD_TYPE=RelWithDebInfo"] : [],
          ...options
        ]);
      } catch (error) {
        collectCMakeFailureLogs(root, builds, directory, join(scratch ?? directory, "bt"));
        throw error;
      }
    }
    async function test(directory, profiles) {
      mkdirSync("coverage", { recursive: true });
      const results = join(root, "coverage", `tests-${directory.slice(builds.length + 1).replaceAll(sep, "-")}.xml`);
      await run("cmake", ["--build", directory, "--parallel", parallelism]);
      await run(
        "ctest",
        ["--test-dir", directory, "--output-on-failure", "--no-tests=error", "--output-junit", results],
        {
          env: { ...process.env, ...profiles ? { LLVM_PROFILE_FILE: join(profiles, "%p-%m.profraw") } : {} }
        }
      );
      const report = readFileSync(results, "utf8");
      for (const match of report.matchAll(/<testcase\b([^>]+)>/g)) {
        assert.ok(match[1], "Missing testcase attributes");
        const name = /\bname="([^"]+)"/.exec(match[1])?.[1];
        const elapsed = Number(/\btime="([^"]+)"/.exec(match[1])?.[1]);
        if (role !== "coverage" && elapsed > policy.slow_test_seconds) {
          emitCheckDetail({
            version: 1,
            kind: "slow",
            scope: "test",
            name: String(name),
            elapsedSeconds: elapsed,
            thresholdSeconds: policy.slow_test_seconds
          });
          console.error(
            `SLOW test ${String(name)}: ${String(elapsed)}s (soft cap ${String(policy.slow_test_seconds)}s; advisory only)`
          );
        }
      }
    }
    async function verifyRelease(directory) {
      await test(directory);
      const binary = releaseBinary(directory);
      await verifyBinaryDirectory(dirname(binary));
      return binary;
    }
    async function verifyBinaryDirectory(directory) {
      await run(process.execPath, [
        join(root, policy.cmake?.release_verifier ?? "scripts/release-verify.mjs"),
        directory
      ]);
    }
    async function rejectLto(name, options, diagnostic) {
      const result = await job.command(
        "cmake",
        [
          "-S",
          ".",
          "-B",
          join(builds, `lto-reject-${name}`),
          "-G",
          "Ninja",
          ...!useVcpkg ? compilerArguments() : [
            `-DCMAKE_TOOLCHAIN_FILE=${join(builds, "lto-off", "workbench-vcpkg.cmake")}`,
            "-DVCPKG_MANIFEST_INSTALL=OFF"
          ],
          "-DCMAKE_BUILD_TYPE=Release",
          "-DWORKBENCH_LTO=full",
          ...options
        ],
        { capture: true, cwd: root }
      );
      const output = `${result.stdout}${result.stderr}`;
      if (result.error || result.status === null || result.status === 0 || !diagnostic.test(output))
        throw new Error(`Expected LTO rejection for ${name}: ${result.error ?? output}`);
      console.log(`Verified LTO rejection: ${name}`);
    }
    if (role === "release-verify") {
      await verifyBinaryDirectory(resolve(process.env.WORKBENCH_DIST_DIR ?? "dist"));
    } else if (role === "acquire-manifest" && useVcpkg) {
      const directory = join(builds, "dependency-manifest");
      const source = join(directory, "source");
      mkdirSync(source, { recursive: true });
      writeFileSync(
        join(source, "CMakeLists.txt"),
        `cmake_minimum_required(VERSION 3.22)
project(workbench_dependencies LANGUAGES ${language === "c" ? "C" : "CXX"})
`
      );
      await configure(directory, [`-DVCPKG_MANIFEST_DIR=${root}`], selectedCompiler, source);
    } else if (role === "acquire" || role === "acquire-manifest") {
      await configure(join(builds, "dependency-preparation"));
    } else if (role === "format" || role === "format-write") {
      await run("clang-format", [...role === "format" ? ["--dry-run", "--Werror"] : ["-i"], ...sources]);
    } else if (role === "lint") {
      await run("clang-tidy", ["--verify-config"]);
      const analysis = selectedCompiler === "clang" ? debug : join(builds, "analysis-clang");
      await configure(analysis, [], "clang");
      await run("cmake", ["--build", analysis, "--parallel", parallelism]);
      for (const source of sources.filter((file) => /\.(?:c|cpp)$/.test(file)))
        await run("clang-tidy", ["-p", analysis, source]);
      if (selectedCompiler === "gcc" && language === "c" || selectedCompiler === "msvc") {
        const additional = join(builds, `analysis-${selectedCompiler}`);
        await configure(additional, ["-DWORKBENCH_STATIC_ANALYSIS=ON"]);
        await run("cmake", ["--build", additional, "--parallel", parallelism]);
      }
    } else if (role === "pgo") {
      const rejection = join(job.directory, "optimization-contract");
      mkdirSync(rejection);
      try {
        copyFileSync(join(root, "cmake/WorkbenchOptimization.cmake"), join(rejection, "optimization.cmake"));
        const cmakeLanguage = language === "c" ? "C" : "CXX";
        writeFileSync(
          join(rejection, "CMakeLists.txt"),
          `cmake_minimum_required(VERSION 3.25)
project(Optimization LANGUAGES ${cmakeLanguage})
include(optimization.cmake)
workbench_optimization(${cmakeLanguage})
`
        );
        const cases = [
          ["invalid-mode", ["-DWORKBENCH_PGO=invalid"], /must select off, generate, or use/],
          ["missing-profile", ["-DWORKBENCH_PGO=use"], /PGO profiles? (?:is|are) missing/],
          ["mixed-coverage", ["-DWORKBENCH_PGO=generate", "-DWORKBENCH_COVERAGE=ON"], /without coverage or sanitizers/]
        ];
        for (const [name, flags, message] of cases) {
          const result = await job.command(
            "cmake",
            [
              "-S",
              rejection,
              "-B",
              join(rejection, name),
              "-G",
              "Ninja",
              ...compilerArguments(),
              "-DCMAKE_BUILD_TYPE=Release",
              `-DWORKBENCH_PGO_DIRECTORY=${join(rejection, "profiles")}`,
              ...flags
            ],
            { capture: true, cwd: root }
          );
          assert.ok(
            !result.error && result.status !== null && result.status !== 0 && message.test(result.stdout + result.stderr),
            `PGO ${name} must fail with a useful diagnostic: ${String(result.error ?? result.stdout + result.stderr)}`
          );
        }
      } finally {
        rmSync(rejection, { force: true, recursive: true });
      }
      const { nativePGO } = await import("./native-pgo.mjs");
      await nativePGO({
        builds,
        language,
        compiler: selectedCompiler,
        configure,
        test,
        verify: verifyRelease,
        verifyBinaryDirectory,
        releaseBinary,
        run,
        job
      });
    } else if (role === "hardening") {
      const directory = join(builds, "hardened");
      await configure(directory, ["-DCMAKE_BUILD_TYPE=Release", "-DWORKBENCH_HARDENING=ON"]);
      const binary = await verifyRelease(directory);
      const { inspectHardening } = await import("./executable-hardening.mjs");
      console.log(JSON.stringify(inspectHardening(readFileSync(binary))));
    } else if (role === "build" || role === "docs" || role === "release") {
      const directory = role === "release" ? join(builds, "release") : debug;
      await configure(
        directory,
        role === "release" ? ["-DCMAKE_BUILD_TYPE=Release", `-DWORKBENCH_LTO=${process.env.WORKBENCH_LTO ?? "off"}`] : []
      );
      if (role === "release") {
        const binary = await verifyRelease(directory);
        const output = resolve(process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
        mkdirSync(output, { recursive: true });
        copyFileSync(binary, join(output, basename(binary)));
        copyFileSync("LICENSE", join(output, "LICENSE"));
      } else {
        await run("cmake", ["--build", directory, "--parallel", parallelism]);
        if (role === "docs")
          await run(process.execPath, [join(distribution, "bin/workbench.mjs"), "docs", "README.md"], {
            // Exercise the same commands as a standalone CMake build, using this check's private binary.
            env: { ...process.env, PATH: [directory, process.env.PATH].filter(Boolean).join(delimiter) }
          });
      }
    } else if (role === "lto") {
      for (const mode of selectedCompiler === "clang" ? ["off", "thin", "full"] : ["off", "full"]) {
        const directory = join(builds, `lto-${mode}`);
        await configure(directory, ["-DCMAKE_BUILD_TYPE=Release", `-DWORKBENCH_LTO=${mode}`]);
        await verifyRelease(directory);
      }
      await rejectLto("invalid", ["-DWORKBENCH_LTO=unknown"], /must select off, thin, or full/);
      await rejectLto("debug", ["-DCMAKE_BUILD_TYPE=Debug"], /separate optimized single-configuration build/);
      await rejectLto("coverage", ["-DWORKBENCH_COVERAGE=ON"], /separate LTO build from coverage and sanitizers/);
      await rejectLto("sanitizers", ["-DWORKBENCH_SANITIZERS=ON"], /separate LTO build from coverage and sanitizers/);
      if (selectedCompiler !== "clang")
        await rejectLto("thin", ["-DWORKBENCH_LTO=thin"], /does not support the requested LTO mode/);
      else await rejectLto("tool-version", [`-Dlto_linker=${process.execPath}`], /must\s+match\s+Clang/);
    } else if (role === "test") {
      await configure(debug);
      await test(debug);
    } else if (role === "coverage") {
      const { nativeCoverageSources, assertNativeCoverageScope } = await import("./native-coverage.mjs");
      const output = process.env.WORKBENCH_COVERAGE_DIR ?? "coverage";
      if (existsSync(output) && lstatSync(output).isSymbolicLink())
        throw new Error("coverage must be a real directory");
      mkdirSync(output, { recursive: true });
      if (selectedCompiler !== "clang") {
        await configure(debug);
        await test(debug);
      }
      const instrumented = join(builds, "coverage");
      await configure(instrumented, ["-DWORKBENCH_COVERAGE=ON"], "clang");
      const temporary = mkdtempSync(join(instrumented, "profiles-"));
      try {
        await test(instrumented, temporary);
        const profiles = files(temporary).filter((file) => file.endsWith(".profraw"));
        if (!profiles.length) throw new Error("coverage produced no execution profiles");
        const merged = join(temporary, "merged.profdata");
        await run("llvm-profdata", ["merge", "-sparse", ...profiles, "-o", merged]);
        const sourceFiles = nativeCoverageSources(sources.filter((file) => !file.startsWith(`tests${sep}`)));
        const coverageArgs = [
          ...cmakeTargetOutputs(instrumented, "coverage", policy.cmake).flatMap(
            (path, index) => index ? ["-object", path] : [path]
          ),
          `-instr-profile=${merged}`,
          ...sourceFiles
        ];
        await run("llvm-cov", ["report", ...coverageArgs]);
        const report = JSON.parse(await run("llvm-cov", ["export", ...coverageArgs], { stdio: "pipe" }));
        writeFileSync(join(output, "report.json"), JSON.stringify(report));
        assert.ok(report.data[0], "LLVM coverage did not report totals");
        assertNativeCoverageScope(
          report.data[0].files.map((file) => file.filename),
          sourceFiles
        );
        const total = report.data[0].totals;
        for (const [metric, minimum] of Object.entries(policy.coverage)) {
          if (!total[metric] || total[metric].count === 0 || total[metric].percent < minimum)
            throw new Error(
              `${metric} coverage ${String(total[metric]?.percent ?? "missing")}% is below ${String(minimum)}%`
            );
        }
      } finally {
        rmSync(temporary, { recursive: true, force: true });
      }
    } else if (role === "sanitizers") {
      await configure(join(builds, "a"), ["-DWORKBENCH_SANITIZERS=ON"]);
      await test(join(builds, "a"));
      await configure(join(builds, "p"), ["-DWORKBENCH_SANITIZERS=ON", "-DWORKBENCH_PORTABLE_ONLY=ON"]);
      await test(join(builds, "p"));
    } else {
      throw new Error("expected build, release, format, format-write, lint, test, coverage, sanitizers, or lto");
    }
  });
}
export {
  runNativeChecks
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkZWxpbWl0ZXIsIGRpcm5hbWUsIGpvaW4sIHJlbGF0aXZlLCByZXNvbHZlLCBzZXAgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBwYXRoVG9GaWxlVVJMIH0gZnJvbSBcIm5vZGU6dXJsXCI7XG5cbmltcG9ydCB7XG4gIGNvbXBpbGVyQ2F0YWxvZyxcbiAgaXNDb21waWxlckZhbWlseSxcbiAgdHlwZSBDb21waWxlckZhbWlseSxcbn0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS90b29sY2hhaW5zL2NvbXBpbGVyLWNhdGFsb2cubWpzXCI7XG5cbmZ1bmN0aW9uIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKHJvb3Q6IHN0cmluZywgYnVpbGRzOiBzdHJpbmcsIGRpcmVjdG9yeTogc3RyaW5nLCBidWlsZHRyZWVzOiBzdHJpbmcpIHtcbiAgdHJ5IHtcbiAgICBjb25zdCBvdXRwdXQgPSBqb2luKHJvb3QsIFwiY292ZXJhZ2VcIiwgXCJjbWFrZVwiLCByZWxhdGl2ZShidWlsZHMsIGRpcmVjdG9yeSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKSk7XG4gICAgY29uc3QgcG9ydExvZ3MgPSBleGlzdHNTeW5jKGJ1aWxkdHJlZXMpXG4gICAgICA/IGZpbGVzKGJ1aWxkdHJlZXMpLmZpbHRlcigocGF0aCkgPT4gcGF0aC5lbmRzV2l0aChcIi5sb2dcIikgJiYgbHN0YXRTeW5jKHBhdGgpLmlzRmlsZSgpKVxuICAgICAgOiBbXTtcbiAgICBmb3IgKGNvbnN0IHBhdGggb2YgcG9ydExvZ3MpIHtcbiAgICAgIGNvbnN0IGRlc3RpbmF0aW9uID0gam9pbihvdXRwdXQsIFwidmNwa2dfYnVpbGR0cmVlc1wiLCByZWxhdGl2ZShidWlsZHRyZWVzLCBwYXRoKSk7XG4gICAgICBta2RpclN5bmMoam9pbihkZXN0aW5hdGlvbiwgXCIuLlwiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb3B5RmlsZVN5bmMocGF0aCwgZGVzdGluYXRpb24pO1xuICAgICAgaWYgKC8tKG91dHxlcnIpXFwubG9nJC8udGVzdChwYXRoKSlcbiAgICAgICAgY29uc29sZS5lcnJvcihgJHtwYXRofVxcbiR7cmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKS5zbGljZSgtODE5Mikuc3BsaXQoL1xccj9cXG4vKS5zbGljZSgtNDApLmpvaW4oXCJcXG5cIil9YCk7XG4gICAgfVxuICAgIC8vIENvbXBpbGVyIGRldGVjdGlvbiBjYW4gc3VjY2VlZCBiZWZvcmUgYSBkZXBlbmRlbmN5IGZhaWxzLiBQcmVzZXJ2ZSB0aGUgbWFuaWZlc3QncyBhY3R1YWwgZXJyb3IsXG4gICAgLy8gYW5kIHByaW50IGl0IGxhc3Qgc28gYm91bmRlZCB0ZXJtaW5hbCBleGNlcnB0cyByZXRhaW4gdGhlIGNhdXNlIHJhdGhlciB0aGFuIGNvbXBpbGVyIHdhcm5pbmdzLlxuICAgIGNvbnN0IG1hbmlmZXN0ID0gam9pbihkaXJlY3RvcnksIFwidmNwa2ctbWFuaWZlc3QtaW5zdGFsbC5sb2dcIik7XG4gICAgaWYgKGV4aXN0c1N5bmMobWFuaWZlc3QpICYmIGxzdGF0U3luYyhtYW5pZmVzdCkuaXNGaWxlKCkpIHtcbiAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29weUZpbGVTeW5jKG1hbmlmZXN0LCBqb2luKG91dHB1dCwgXCJ2Y3BrZy1tYW5pZmVzdC1pbnN0YWxsLmxvZ1wiKSk7XG4gICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAvLyBjb2RlcWxbanMvZmlsZS1zeXN0ZW0tcmFjZV0gVGhpcyBpcyBhIHJlYWQtb25seSBkaWFnbm9zdGljIGZyb20gdGhlIG93bmVkIGJ1aWxkIGRpcmVjdG9yeTsgdGhlIGNoZWNrIGdyYW50cyBubyBwZXJtaXNzaW9uIHRvIG1vZGlmeSBpdC5cbiAgICAgICAgYCR7bWFuaWZlc3R9XFxuJHtyZWFkRmlsZVN5bmMobWFuaWZlc3QsIFwidXRmOFwiKS5zbGljZSgtODE5Mikuc3BsaXQoL1xccj9cXG4vKS5zbGljZSgtNDApLmpvaW4oXCJcXG5cIil9YCxcbiAgICAgICk7XG4gICAgfVxuICAgIGlmIChwb3J0TG9ncy5sZW5ndGggfHwgZXhpc3RzU3luYyhtYW5pZmVzdCkpIGNvbnNvbGUuZXJyb3IoYENNYWtlIGZhaWx1cmUgbG9nczogJHtvdXRwdXR9YCk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgY29uc29sZS5lcnJvcihgQ291bGQgbm90IHJldGFpbiBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7U3RyaW5nKGVycm9yKX1gKTtcbiAgfVxufVxuZnVuY3Rpb24gZmlsZXMoZGlyZWN0b3J5OiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gIHJldHVybiByZWFkZGlyU3luYyhkaXJlY3RvcnksIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KS5mbGF0TWFwKChlbnRyeSkgPT5cbiAgICBlbnRyeS5pc0RpcmVjdG9yeSgpID8gZmlsZXMoam9pbihkaXJlY3RvcnksIGVudHJ5Lm5hbWUpKSA6IFtqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSldLFxuICApO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0aXZlQ2hlY2tzKGxhbmd1YWdlOiBcImNcIiB8IFwiY3BwXCIsIGRpc3RyaWJ1dGlvbjogc3RyaW5nLCByb2xlOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYy5uYXRpdmUocHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IHsgY3B1QnVkZ2V0IH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY3B1LWJ1ZGdldC5tanNcIikpLmhyZWZcbiAgKSkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpO1xuXG4gIGNvbnN0IHsgZW1pdENoZWNrRGV0YWlsIH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jaGVjay1kZXRhaWwtZGF0YS5tanNcIik7XG4gIGNvbnN0IGNvbmZpZ3VyZWRCdWlsZHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQlVJTERfRElSO1xuICBpZiAoIWNvbmZpZ3VyZWRCdWlsZHMpIHRocm93IG5ldyBFcnJvcihcInVzZSBXb3JrYmVuY2ggY2hlY2tzIG9yIGEgY29uZmlndXJlZCBXb3JrYmVuY2ggc2hlbGwgZm9yIG5hdGl2ZSBidWlsZHNcIik7XG4gIGNvbnN0IGJ1aWxkcyA9IGNvbmZpZ3VyZWRCdWlsZHM7XG4gIGNvbnN0IGRlYnVnID0gam9pbihidWlsZHMsIFwiZGVidWdcIik7XG4gIGNvbnN0IHBvbGljeSA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKFwid29ya2JlbmNoL3F1YWxpdHkuanNvblwiLCBcInV0ZjhcIikpIGFzIHtcbiAgICBjbWFrZT86IENNYWtlVGFyZ2V0U2VsZWN0aW9uO1xuICAgIHNsb3dfdGVzdF9zZWNvbmRzOiBudW1iZXI7XG4gICAgY292ZXJhZ2U6IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG4gIH07XG4gIGZ1bmN0aW9uIHJlbGVhc2VCaW5hcnkoYnVpbGQ6IHN0cmluZykge1xuICAgIGNvbnN0IFtiaW5hcnldID0gY21ha2VUYXJnZXRPdXRwdXRzKGJ1aWxkLCBcInJlbGVhc2VcIiwgcG9saWN5LmNtYWtlKTtcbiAgICBhc3NlcnQub2soYmluYXJ5KTtcbiAgICByZXR1cm4gYmluYXJ5O1xuICB9XG4gIGNvbnN0IHJlcXVlc3RlZENvbXBpbGVyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSID8/IFwiY2xhbmdcIjtcbiAgaWYgKCFpc0NvbXBpbGVyRmFtaWx5KHJlcXVlc3RlZENvbXBpbGVyKSkgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IGEgZGVjbGFyZWQgbmF0aXZlIGNvbXBpbGVyXCIpO1xuICBjb25zdCBzZWxlY3RlZENvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHJlcXVlc3RlZENvbXBpbGVyO1xuICBpZiAoXG4gICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmXG4gICAgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIgJiZcbiAgICByb2xlICE9PSBcImZvcm1hdFwiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXQtd3JpdGVcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIlxuICApIHtcbiAgICBjb25zdCB7IHJ1bldpbmRvd3NVdGY4Q29uc29sZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvd2luZG93cy11dGY4LWNvbnNvbGUubWpzXCIpO1xuICAgIGF3YWl0IHJ1bldpbmRvd3NVdGY4Q29uc29sZShwcm9jZXNzLmFyZ3Yuc2xpY2UoMSksIGJ1aWxkcyk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGNvbnN0IG1hbmFnZWQgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTUFOQUdFRF9DT01QSUxFUiA9PT0gXCIxXCI7XG4gIGNvbnN0IHVzZVZjcGtnID0gIW1hbmFnZWQgJiYgZXhpc3RzU3luYyhqb2luKHJvb3QsIFwidmNwa2cuanNvblwiKSk7XG4gIC8vIFdpbmRvd3MgcG9ydHMgdW5wYWNrIG5lc3RlZCBzb3VyY2VzLiBLZWVwIHRoZWlyIGRpc3Bvc2FibGUgYnVpbGQgdHJlZXMgaW4gdGhlIHNob3J0LCBvd25lZCB3b3Jrc3BhY2UuXG4gIGNvbnN0IHdpbmRvd3NQb3J0cyA9IHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiB1c2VWY3BrZztcbiAgY29uc3Qgc2NyYXRjaFBhcmVudCA9IHdpbmRvd3NQb3J0c1xuICAgID8gKGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLXNjcmF0Y2gubWpzXCIpKS5zaG9ydFdpbmRvd3NTY3JhdGNoUGFyZW50KGJ1aWxkcylcbiAgICA6IGJ1aWxkcztcbiAgYXdhaXQgd2l0aEVuZ2luZWVyaW5nUnVuKHNjcmF0Y2hQYXJlbnQsIHdpbmRvd3NQb3J0cyA/IFwid2JjXCIgOiBcIm5hdGl2ZS1jaGVja1wiLCBhc3luYyAoam9iKSA9PiB7XG4gICAgY29uc3QgcGFyYWxsZWxpc20gPSBTdHJpbmcoY3B1QnVkZ2V0KCkpO1xuICAgIHByb2Nlc3MuZW52LkNURVNUX1BBUkFMTEVMX0xFVkVMID0gcGFyYWxsZWxpc207XG4gICAgY29uc3QgcG9ydFNjcmF0Y2ggPSAoZGlyZWN0b3J5OiBzdHJpbmcpID0+ICh3aW5kb3dzUG9ydHMgPyBqb2luKGpvYi5kaXJlY3RvcnksIGJhc2VuYW1lKGRpcmVjdG9yeSkpIDogdW5kZWZpbmVkKTtcbiAgICBjb25zdCBydW4gPSAoXG4gICAgICBjb21tYW5kOiBzdHJpbmcsXG4gICAgICBhcmdzOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgb3B0aW9uczogRW5naW5lZXJpbmdDb21tYW5kT3B0aW9ucyAmIHsgc3RkaW8/OiBcInBpcGVcIiB9ID0ge30sXG4gICAgKSA9PiB7XG4gICAgICBjb25zdCBjb25maWd1cmUgPSBhcmdzLmluZGV4T2YoXCItQlwiKTtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGFyZ3NbMF0gPT09IFwiLS1idWlsZFwiID8gYXJnc1sxXSA6IGNvbmZpZ3VyZSA8IDAgPyB1bmRlZmluZWQgOiBhcmdzW2NvbmZpZ3VyZSArIDFdO1xuICAgICAgY29uc3Qgc2NyYXRjaCA9IGNvbW1hbmQgPT09IFwiY21ha2VcIiAmJiBkaXJlY3RvcnkgPyBwb3J0U2NyYXRjaChkaXJlY3RvcnkpIDogdW5kZWZpbmVkO1xuICAgICAgaWYgKHNjcmF0Y2gpIG9wdGlvbnMgPSB7IC4uLm9wdGlvbnMsIGVudjogeyAuLi4ob3B0aW9ucy5lbnYgPz8gcHJvY2Vzcy5lbnYpLCBXT1JLQkVOQ0hfVkNQS0dfU0NSQVRDSDogc2NyYXRjaCB9IH07XG4gICAgICBjb25zdCBhdXRoID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0pPQlNFUlZFUl9BVVRIO1xuICAgICAgaWYgKGF1dGggJiYgY29tbWFuZCA9PT0gXCJjbWFrZVwiICYmIGFyZ3NbMF0gPT09IFwiLS1idWlsZFwiKSB7XG4gICAgICAgIGNvbnN0IGVudiA9IHsgLi4uKG9wdGlvbnMuZW52ID8/IHByb2Nlc3MuZW52KSB9O1xuICAgICAgICBlbnYuTUFLRUZMQUdTID0gYCR7ZW52Lk1BS0VGTEFHUyA/PyBcIlwifSAtaiAtLWpvYnNlcnZlci1hdXRoPSR7YXV0aH1gLnRyaW0oKTtcbiAgICAgICAgZGVsZXRlIGVudi5DTUFLRV9CVUlMRF9QQVJBTExFTF9MRVZFTDtcbiAgICAgICAgY29uc3QgZXhwbGljaXQgPSBhcmdzLmluZGV4T2YoXCItLXBhcmFsbGVsXCIpO1xuICAgICAgICBpZiAoZXhwbGljaXQgIT09IC0xKSBhcmdzID0gWy4uLmFyZ3Muc2xpY2UoMCwgZXhwbGljaXQpLCAuLi5hcmdzLnNsaWNlKGV4cGxpY2l0ICsgMildO1xuICAgICAgICBvcHRpb25zID0geyAuLi5vcHRpb25zLCBlbnYgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBqb2IucnVuKGNvbW1hbmQsIGFyZ3MsIHsgY3dkOiByb290LCAuLi5vcHRpb25zLCBjYXB0dXJlOiBvcHRpb25zLnN0ZGlvID09PSBcInBpcGVcIiB9KTtcbiAgICB9O1xuICAgIGNvbnN0IHNvdXJjZXMgPSBbXCJzcmNcIiwgXCJpbmNsdWRlXCIsIFwidGVzdHNcIl1cbiAgICAgIC5maWx0ZXIoKGRpcikgPT4gZXhpc3RzU3luYyhkaXIpKVxuICAgICAgLmZsYXRNYXAoZmlsZXMpXG4gICAgICAuZmlsdGVyKChmaWxlKSA9PiAvXFwuKD86Y3xjcHB8aHxocHApJC8udGVzdChmaWxlKSk7XG4gICAgZnVuY3Rpb24gY29tcGlsZXJBcmd1bWVudHMoY29tcGlsZXI6IENvbXBpbGVyRmFtaWx5ID0gc2VsZWN0ZWRDb21waWxlcikge1xuICAgICAgY29uc3QgZXhlY3V0YWJsZSA9XG4gICAgICAgIGNvbXBpbGVyID09PSBzZWxlY3RlZENvbXBpbGVyID8gcHJvY2Vzcy5lbnZbbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJXT1JLQkVOQ0hfQ0NcIiA6IFwiV09SS0JFTkNIX0NYWFwiXSA6IHVuZGVmaW5lZDtcbiAgICAgIHJldHVybiBbXG4gICAgICAgIGAtRENNQUtFXyR7bGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJDXCIgOiBcIkNYWFwifV9DT01QSUxFUj0ke2V4ZWN1dGFibGUgPz8gY29tcGlsZXJDYXRhbG9nW2NvbXBpbGVyXS5leGVjdXRhYmxlc1tsYW5ndWFnZV19YCxcbiAgICAgIF07XG4gICAgfVxuICAgIGFzeW5jIGZ1bmN0aW9uIGNvbmZpZ3VyZShcbiAgICAgIGRpcmVjdG9yeTogc3RyaW5nLFxuICAgICAgb3B0aW9uczogc3RyaW5nW10gPSBbXSxcbiAgICAgIGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIsXG4gICAgICBzb3VyY2UgPSByb290LFxuICAgICkge1xuICAgICAgcmVxdWVzdENNYWtlVGFyZ2V0cyhkaXJlY3RvcnkpO1xuICAgICAgaWYgKHVzZVZjcGtnKSB7XG4gICAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgICAgam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgXCJ2Y3BrZy1wcmVwYXJlXCIsXG4gICAgICAgICAgcm9vdCxcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItLWNvbXBpbGVyXCIsXG4gICAgICAgICAgY29tcGlsZXIsXG4gICAgICAgICAgLi4uKG9wdGlvbnMuaW5jbHVkZXMoXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIpID8gW1wiLS1zYW5pdGl6ZXJzXCJdIDogW10pLFxuICAgICAgICBdKTtcbiAgICAgICAgcHJvY2Vzcy5lbnYuVkNQS0dfRElTQUJMRV9NRVRSSUNTID0gXCIxXCI7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX0ZPUkNFX1NZU1RFTV9CSU5BUklFUyA9IFwiMVwiO1xuICAgICAgICBkZWxldGUgcHJvY2Vzcy5lbnYuVkNQS0dfRk9SQ0VfRE9XTkxPQURFRF9CSU5BUklFUztcbiAgICAgICAgcHJvY2Vzcy5lbnYuVkNQS0dfTUFYX0NPTkNVUlJFTkNZID0gcGFyYWxsZWxpc207XG4gICAgICB9XG4gICAgICBjb25zdCBzY3JhdGNoID0gcG9ydFNjcmF0Y2goZGlyZWN0b3J5KTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgc291cmNlLFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiLFxuICAgICAgICAgIC4uLihzb3VyY2UgPT09IHJvb3RcbiAgICAgICAgICAgID8gW1xuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPW9mZlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T0ZGXCIsXG4gICAgICAgICAgICAgICAgXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9GRlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PRkZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX1BHTz1vZmZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PRkZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PRkZcIixcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfRkFNSUxZPSR7Y29tcGlsZXJ9YCxcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfTUlOSU1VTT0ke2NvbXBpbGVyID09PSBzZWxlY3RlZENvbXBpbGVyID8gKHByb2Nlc3MuZW52LldPUktCRU5DSF9DT01QSUxFUl9NSU5JTVVNID8/IFwiXCIpIDogXCJcIn1gLFxuICAgICAgICAgICAgICBdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4odXNlVmNwa2dcbiAgICAgICAgICAgID8gW2AtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihkaXJlY3RvcnksIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWBdXG4gICAgICAgICAgICA6IGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyKSksXG4gICAgICAgICAgLi4uKHNvdXJjZSA9PT0gcm9vdCAmJlxuICAgICAgICAgIChwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz9cbiAgICAgICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRClcbiAgICAgICAgICAgID8gW1xuICAgICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRD0ke3Byb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NfU1RBTkRBUkRcIiA6IFwiV09SS0JFTkNIX0NYWF9TVEFOREFSRFwiXSA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQgPz8gXCJcIn1gLFxuICAgICAgICAgICAgICBdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4ocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIG9wdGlvbnMuaW5jbHVkZXMoXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIpXG4gICAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxXaXRoRGViSW5mb1wiXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhyb290LCBidWlsZHMsIGRpcmVjdG9yeSwgam9pbihzY3JhdGNoID8/IGRpcmVjdG9yeSwgXCJidFwiKSk7XG4gICAgICAgIHRocm93IGVycm9yO1xuICAgICAgfVxuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiB0ZXN0KGRpcmVjdG9yeTogc3RyaW5nLCBwcm9maWxlcz86IHN0cmluZykge1xuICAgICAgbWtkaXJTeW5jKFwiY292ZXJhZ2VcIiwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb25zdCByZXN1bHRzID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIGB0ZXN0cy0ke2RpcmVjdG9yeS5zbGljZShidWlsZHMubGVuZ3RoICsgMSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKX0ueG1sYCk7XG4gICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGRpcmVjdG9yeSwgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICBhd2FpdCBydW4oXG4gICAgICAgIFwiY3Rlc3RcIixcbiAgICAgICAgW1wiLS10ZXN0LWRpclwiLCBkaXJlY3RvcnksIFwiLS1vdXRwdXQtb24tZmFpbHVyZVwiLCBcIi0tbm8tdGVzdHM9ZXJyb3JcIiwgXCItLW91dHB1dC1qdW5pdFwiLCByZXN1bHRzXSxcbiAgICAgICAge1xuICAgICAgICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgLi4uKHByb2ZpbGVzID8geyBMTFZNX1BST0ZJTEVfRklMRTogam9pbihwcm9maWxlcywgXCIlcC0lbS5wcm9mcmF3XCIpIH0gOiB7fSkgfSxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCByZXBvcnQgPSByZWFkRmlsZVN5bmMocmVzdWx0cywgXCJ1dGY4XCIpO1xuICAgICAgZm9yIChjb25zdCBtYXRjaCBvZiByZXBvcnQubWF0Y2hBbGwoLzx0ZXN0Y2FzZVxcYihbXj5dKyk+L2cpKSB7XG4gICAgICAgIGFzc2VydC5vayhtYXRjaFsxXSwgXCJNaXNzaW5nIHRlc3RjYXNlIGF0dHJpYnV0ZXNcIik7XG4gICAgICAgIGNvbnN0IG5hbWUgPSAvXFxibmFtZT1cIihbXlwiXSspXCIvLmV4ZWMobWF0Y2hbMV0pPy5bMV07XG4gICAgICAgIGNvbnN0IGVsYXBzZWQgPSBOdW1iZXIoL1xcYnRpbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdKTtcbiAgICAgICAgaWYgKHJvbGUgIT09IFwiY292ZXJhZ2VcIiAmJiBlbGFwc2VkID4gcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKSB7XG4gICAgICAgICAgZW1pdENoZWNrRGV0YWlsKHtcbiAgICAgICAgICAgIHZlcnNpb246IDEsXG4gICAgICAgICAgICBraW5kOiBcInNsb3dcIixcbiAgICAgICAgICAgIHNjb3BlOiBcInRlc3RcIixcbiAgICAgICAgICAgIG5hbWU6IFN0cmluZyhuYW1lKSxcbiAgICAgICAgICAgIGVsYXBzZWRTZWNvbmRzOiBlbGFwc2VkLFxuICAgICAgICAgICAgdGhyZXNob2xkU2Vjb25kczogcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICBgU0xPVyB0ZXN0ICR7U3RyaW5nKG5hbWUpfTogJHtTdHJpbmcoZWxhcHNlZCl9cyAoc29mdCBjYXAgJHtTdHJpbmcocG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKX1zOyBhZHZpc29yeSBvbmx5KWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5OiBzdHJpbmcpIHtcbiAgICAgIGF3YWl0IHRlc3QoZGlyZWN0b3J5KTtcbiAgICAgIGNvbnN0IGJpbmFyeSA9IHJlbGVhc2VCaW5hcnkoZGlyZWN0b3J5KTtcbiAgICAgIGF3YWl0IHZlcmlmeUJpbmFyeURpcmVjdG9yeShkaXJuYW1lKGJpbmFyeSkpO1xuICAgICAgcmV0dXJuIGJpbmFyeTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoZGlyZWN0b3J5OiBzdHJpbmcpIHtcbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgIGpvaW4ocm9vdCwgcG9saWN5LmNtYWtlPy5yZWxlYXNlX3ZlcmlmaWVyID8/IFwic2NyaXB0cy9yZWxlYXNlLXZlcmlmeS5tanNcIiksXG4gICAgICAgIGRpcmVjdG9yeSxcbiAgICAgIF0pO1xuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHJlamVjdEx0byhuYW1lOiBzdHJpbmcsIG9wdGlvbnM6IHN0cmluZ1tdLCBkaWFnbm9zdGljOiBSZWdFeHApIHtcbiAgICAgIC8vIFJldXNlIHRoZSB2ZXJpZmllZCBvZmYtbW9kZSBkZXBlbmRlbmN5IGluc3RhbGxhdGlvbiwgd2l0aG91dCByZWluc3RhbGxpbmcgZGVwZW5kZW5jaWVzLlxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgIFwiY21ha2VcIixcbiAgICAgICAgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICBcIi5cIixcbiAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgam9pbihidWlsZHMsIGBsdG8tcmVqZWN0LSR7bmFtZX1gKSxcbiAgICAgICAgICBcIi1HXCIsXG4gICAgICAgICAgXCJOaW5qYVwiLFxuICAgICAgICAgIC4uLighdXNlVmNwa2dcbiAgICAgICAgICAgID8gY29tcGlsZXJBcmd1bWVudHMoKVxuICAgICAgICAgICAgOiBbXG4gICAgICAgICAgICAgICAgYC1EQ01BS0VfVE9PTENIQUlOX0ZJTEU9JHtqb2luKGJ1aWxkcywgXCJsdG8tb2ZmXCIsIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWAsXG4gICAgICAgICAgICAgICAgXCItRFZDUEtHX01BTklGRVNUX0lOU1RBTEw9T0ZGXCIsXG4gICAgICAgICAgICAgIF0pLFxuICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0xUTz1mdWxsXCIsXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSxcbiAgICAgICAgeyBjYXB0dXJlOiB0cnVlLCBjd2Q6IHJvb3QgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCBvdXRwdXQgPSBgJHtyZXN1bHQuc3Rkb3V0fSR7cmVzdWx0LnN0ZGVycn1gO1xuICAgICAgaWYgKHJlc3VsdC5lcnJvciB8fCByZXN1bHQuc3RhdHVzID09PSBudWxsIHx8IHJlc3VsdC5zdGF0dXMgPT09IDAgfHwgIWRpYWdub3N0aWMudGVzdChvdXRwdXQpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYEV4cGVjdGVkIExUTyByZWplY3Rpb24gZm9yICR7bmFtZX06ICR7cmVzdWx0LmVycm9yID8/IG91dHB1dH1gKTtcbiAgICAgIGNvbnNvbGUubG9nKGBWZXJpZmllZCBMVE8gcmVqZWN0aW9uOiAke25hbWV9YCk7XG4gICAgfVxuXG4gICAgaWYgKHJvbGUgPT09IFwicmVsZWFzZS12ZXJpZnlcIikge1xuICAgICAgYXdhaXQgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSID8/IFwiZGlzdFwiKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImFjcXVpcmUtbWFuaWZlc3RcIiAmJiB1c2VWY3BrZykge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIFwiZGVwZW5kZW5jeS1tYW5pZmVzdFwiKTtcbiAgICAgIGNvbnN0IHNvdXJjZSA9IGpvaW4oZGlyZWN0b3J5LCBcInNvdXJjZVwiKTtcbiAgICAgIG1rZGlyU3luYyhzb3VyY2UsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgd3JpdGVGaWxlU3luYyhcbiAgICAgICAgam9pbihzb3VyY2UsIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgIGBjbWFrZV9taW5pbXVtX3JlcXVpcmVkKFZFUlNJT04gMy4yMilcXG5wcm9qZWN0KHdvcmtiZW5jaF9kZXBlbmRlbmNpZXMgTEFOR1VBR0VTICR7bGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJDXCIgOiBcIkNYWFwifSlcXG5gLFxuICAgICAgKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShkaXJlY3RvcnksIFtgLURWQ1BLR19NQU5JRkVTVF9ESVI9JHtyb290fWBdLCBzZWxlY3RlZENvbXBpbGVyLCBzb3VyY2UpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJhY3F1aXJlXCIgfHwgcm9sZSA9PT0gXCJhY3F1aXJlLW1hbmlmZXN0XCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJkZXBlbmRlbmN5LXByZXBhcmF0aW9uXCIpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiZm9ybWF0XCIgfHwgcm9sZSA9PT0gXCJmb3JtYXQtd3JpdGVcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctZm9ybWF0XCIsIFsuLi4ocm9sZSA9PT0gXCJmb3JtYXRcIiA/IFtcIi0tZHJ5LXJ1blwiLCBcIi0tV2Vycm9yXCJdIDogW1wiLWlcIl0pLCAuLi5zb3VyY2VzXSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImxpbnRcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItLXZlcmlmeS1jb25maWdcIl0pO1xuICAgICAgY29uc3QgYW5hbHlzaXMgPSBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBkZWJ1ZyA6IGpvaW4oYnVpbGRzLCBcImFuYWx5c2lzLWNsYW5nXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGFuYWx5c2lzLCBbXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgYW5hbHlzaXMsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcy5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcCkkLy50ZXN0KGZpbGUpKSlcbiAgICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItcFwiLCBhbmFseXNpcywgc291cmNlXSk7XG4gICAgICBpZiAoKHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiZ2NjXCIgJiYgbGFuZ3VhZ2UgPT09IFwiY1wiKSB8fCBzZWxlY3RlZENvbXBpbGVyID09PSBcIm1zdmNcIikge1xuICAgICAgICBjb25zdCBhZGRpdGlvbmFsID0gam9pbihidWlsZHMsIGBhbmFseXNpcy0ke3NlbGVjdGVkQ29tcGlsZXJ9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShhZGRpdGlvbmFsLCBbXCItRFdPUktCRU5DSF9TVEFUSUNfQU5BTFlTSVM9T05cIl0pO1xuICAgICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFkZGl0aW9uYWwsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJwZ29cIikge1xuICAgICAgY29uc3QgcmVqZWN0aW9uID0gam9pbihqb2IuZGlyZWN0b3J5LCBcIm9wdGltaXphdGlvbi1jb250cmFjdFwiKTtcbiAgICAgIG1rZGlyU3luYyhyZWplY3Rpb24pO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29weUZpbGVTeW5jKGpvaW4ocm9vdCwgXCJjbWFrZS9Xb3JrYmVuY2hPcHRpbWl6YXRpb24uY21ha2VcIiksIGpvaW4ocmVqZWN0aW9uLCBcIm9wdGltaXphdGlvbi5jbWFrZVwiKSk7XG4gICAgICAgIGNvbnN0IGNtYWtlTGFuZ3VhZ2UgPSBsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCI7XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXG4gICAgICAgICAgam9pbihyZWplY3Rpb24sIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgICAgYGNtYWtlX21pbmltdW1fcmVxdWlyZWQoVkVSU0lPTiAzLjI1KVxcbnByb2plY3QoT3B0aW1pemF0aW9uIExBTkdVQUdFUyAke2NtYWtlTGFuZ3VhZ2V9KVxcbmluY2x1ZGUob3B0aW1pemF0aW9uLmNtYWtlKVxcbndvcmtiZW5jaF9vcHRpbWl6YXRpb24oJHtjbWFrZUxhbmd1YWdlfSlcXG5gLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBjYXNlczogW3N0cmluZywgc3RyaW5nW10sIFJlZ0V4cF1bXSA9IFtcbiAgICAgICAgICBbXCJpbnZhbGlkLW1vZGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWludmFsaWRcIl0sIC9tdXN0IHNlbGVjdCBvZmYsIGdlbmVyYXRlLCBvciB1c2UvXSxcbiAgICAgICAgICBbXCJtaXNzaW5nLXByb2ZpbGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPXVzZVwiXSwgL1BHTyBwcm9maWxlcz8gKD86aXN8YXJlKSBtaXNzaW5nL10sXG4gICAgICAgICAgW1wibWl4ZWQtY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWdlbmVyYXRlXCIsIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC93aXRob3V0IGNvdmVyYWdlIG9yIHNhbml0aXplcnMvXSxcbiAgICAgICAgXTtcbiAgICAgICAgZm9yIChjb25zdCBbbmFtZSwgZmxhZ3MsIG1lc3NhZ2VdIG9mIGNhc2VzKSB7XG4gICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICAgICAgcmVqZWN0aW9uLFxuICAgICAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBuYW1lKSxcbiAgICAgICAgICAgICAgXCItR1wiLFxuICAgICAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgICAgIC4uLmNvbXBpbGVyQXJndW1lbnRzKCksXG4gICAgICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX1BHT19ESVJFQ1RPUlk9JHtqb2luKHJlamVjdGlvbiwgXCJwcm9maWxlc1wiKX1gLFxuICAgICAgICAgICAgICAuLi5mbGFncyxcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgICAgICk7XG4gICAgICAgICAgYXNzZXJ0Lm9rKFxuICAgICAgICAgICAgIXJlc3VsdC5lcnJvciAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSBudWxsICYmXG4gICAgICAgICAgICAgIHJlc3VsdC5zdGF0dXMgIT09IDAgJiZcbiAgICAgICAgICAgICAgbWVzc2FnZS50ZXN0KHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKSxcbiAgICAgICAgICAgIGBQR08gJHtuYW1lfSBtdXN0IGZhaWwgd2l0aCBhIHVzZWZ1bCBkaWFnbm9zdGljOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0ZG91dCArIHJlc3VsdC5zdGRlcnIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHJlamVjdGlvbiwgeyBmb3JjZTogdHJ1ZSwgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB7IG5hdGl2ZVBHTyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtcGdvLm1qc1wiKTtcbiAgICAgIGF3YWl0IG5hdGl2ZVBHTyh7XG4gICAgICAgIGJ1aWxkcyxcbiAgICAgICAgbGFuZ3VhZ2UsXG4gICAgICAgIGNvbXBpbGVyOiBzZWxlY3RlZENvbXBpbGVyLFxuICAgICAgICBjb25maWd1cmUsXG4gICAgICAgIHRlc3QsXG4gICAgICAgIHZlcmlmeTogdmVyaWZ5UmVsZWFzZSxcbiAgICAgICAgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5LFxuICAgICAgICByZWxlYXNlQmluYXJ5LFxuICAgICAgICBydW4sXG4gICAgICAgIGpvYixcbiAgICAgIH0pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJoYXJkZW5pbmdcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIFwiaGFyZGVuZWRcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PTlwiXSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCB7IGluc3BlY3RIYXJkZW5pbmcgfSA9IGF3YWl0IGltcG9ydChcIi4vZXhlY3V0YWJsZS1oYXJkZW5pbmcubWpzXCIpO1xuICAgICAgY29uc29sZS5sb2coSlNPTi5zdHJpbmdpZnkoaW5zcGVjdEhhcmRlbmluZyhyZWFkRmlsZVN5bmMoYmluYXJ5KSkpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiYnVpbGRcIiB8fCByb2xlID09PSBcImRvY3NcIiB8fCByb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gcm9sZSA9PT0gXCJyZWxlYXNlXCIgPyBqb2luKGJ1aWxkcywgXCJyZWxlYXNlXCIpIDogZGVidWc7XG4gICAgICBhd2FpdCBjb25maWd1cmUoXG4gICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgcm9sZSA9PT0gXCJyZWxlYXNlXCJcbiAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIGAtRFdPUktCRU5DSF9MVE89JHtwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTFRPID8/IFwib2ZmXCJ9YF1cbiAgICAgICAgICA6IFtdLFxuICAgICAgKTtcbiAgICAgIGlmIChyb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICAgIGNvbnN0IG91dHB1dCA9IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUX0RJUiA/PyBcImRpc3RcIik7XG4gICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICBjb3B5RmlsZVN5bmMoYmluYXJ5LCBqb2luKG91dHB1dCwgYmFzZW5hbWUoYmluYXJ5KSkpO1xuICAgICAgICBjb3B5RmlsZVN5bmMoXCJMSUNFTlNFXCIsIGpvaW4ob3V0cHV0LCBcIkxJQ0VOU0VcIikpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBkaXJlY3RvcnksIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgICBpZiAocm9sZSA9PT0gXCJkb2NzXCIpXG4gICAgICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJkb2NzXCIsIFwiUkVBRE1FLm1kXCJdLCB7XG4gICAgICAgICAgICAvLyBFeGVyY2lzZSB0aGUgc2FtZSBjb21tYW5kcyBhcyBhIHN0YW5kYWxvbmUgQ01ha2UgYnVpbGQsIHVzaW5nIHRoaXMgY2hlY2sncyBwcml2YXRlIGJpbmFyeS5cbiAgICAgICAgICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgUEFUSDogW2RpcmVjdG9yeSwgcHJvY2Vzcy5lbnYuUEFUSF0uZmlsdGVyKEJvb2xlYW4pLmpvaW4oZGVsaW1pdGVyKSB9LFxuICAgICAgICAgIH0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJsdG9cIikge1xuICAgICAgZm9yIChjb25zdCBtb2RlIG9mIHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiY2xhbmdcIiA/IFtcIm9mZlwiLCBcInRoaW5cIiwgXCJmdWxsXCJdIDogW1wib2ZmXCIsIFwiZnVsbFwiXSkge1xuICAgICAgICBjb25zdCBkaXJlY3RvcnkgPSBqb2luKGJ1aWxkcywgYGx0by0ke21vZGV9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShkaXJlY3RvcnksIFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIGAtRFdPUktCRU5DSF9MVE89JHttb2RlfWBdKTtcbiAgICAgICAgYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgfVxuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiaW52YWxpZFwiLCBbXCItRFdPUktCRU5DSF9MVE89dW5rbm93blwiXSwgL211c3Qgc2VsZWN0IG9mZiwgdGhpbiwgb3IgZnVsbC8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiZGVidWdcIiwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPURlYnVnXCJdLCAvc2VwYXJhdGUgb3B0aW1pemVkIHNpbmdsZS1jb25maWd1cmF0aW9uIGJ1aWxkLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJjb3ZlcmFnZVwiLCBbXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PTlwiXSwgL3NlcGFyYXRlIExUTyBidWlsZCBmcm9tIGNvdmVyYWdlIGFuZCBzYW5pdGl6ZXJzLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJzYW5pdGl6ZXJzXCIsIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIl0sIC9zZXBhcmF0ZSBMVE8gYnVpbGQgZnJvbSBjb3ZlcmFnZSBhbmQgc2FuaXRpemVycy8pO1xuICAgICAgaWYgKHNlbGVjdGVkQ29tcGlsZXIgIT09IFwiY2xhbmdcIilcbiAgICAgICAgYXdhaXQgcmVqZWN0THRvKFwidGhpblwiLCBbXCItRFdPUktCRU5DSF9MVE89dGhpblwiXSwgL2RvZXMgbm90IHN1cHBvcnQgdGhlIHJlcXVlc3RlZCBMVE8gbW9kZS8pO1xuICAgICAgZWxzZSBhd2FpdCByZWplY3RMdG8oXCJ0b29sLXZlcnNpb25cIiwgW2AtRGx0b19saW5rZXI9JHtwcm9jZXNzLmV4ZWNQYXRofWBdLCAvbXVzdFxccyttYXRjaFxccytDbGFuZy8pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJ0ZXN0XCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShkZWJ1Zyk7XG4gICAgICBhd2FpdCB0ZXN0KGRlYnVnKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiY292ZXJhZ2VcIikge1xuICAgICAgY29uc3QgeyBuYXRpdmVDb3ZlcmFnZVNvdXJjZXMsIGFzc2VydE5hdGl2ZUNvdmVyYWdlU2NvcGUgfSA9IGF3YWl0IGltcG9ydChcIi4vbmF0aXZlLWNvdmVyYWdlLm1qc1wiKTtcbiAgICAgIGNvbnN0IG91dHB1dCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DT1ZFUkFHRV9ESVIgPz8gXCJjb3ZlcmFnZVwiO1xuICAgICAgaWYgKGV4aXN0c1N5bmMob3V0cHV0KSAmJiBsc3RhdFN5bmMob3V0cHV0KS5pc1N5bWJvbGljTGluaygpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJjb3ZlcmFnZSBtdXN0IGJlIGEgcmVhbCBkaXJlY3RvcnlcIik7XG4gICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGlmIChzZWxlY3RlZENvbXBpbGVyICE9PSBcImNsYW5nXCIpIHtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGRlYnVnKTtcbiAgICAgICAgYXdhaXQgdGVzdChkZWJ1Zyk7XG4gICAgICB9XG4gICAgICBjb25zdCBpbnN0cnVtZW50ZWQgPSBqb2luKGJ1aWxkcywgXCJjb3ZlcmFnZVwiKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShpbnN0cnVtZW50ZWQsIFtcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCBcImNsYW5nXCIpO1xuICAgICAgY29uc3QgdGVtcG9yYXJ5ID0gbWtkdGVtcFN5bmMoam9pbihpbnN0cnVtZW50ZWQsIFwicHJvZmlsZXMtXCIpKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHRlc3QoaW5zdHJ1bWVudGVkLCB0ZW1wb3JhcnkpO1xuICAgICAgICBjb25zdCBwcm9maWxlcyA9IGZpbGVzKHRlbXBvcmFyeSkuZmlsdGVyKChmaWxlKSA9PiBmaWxlLmVuZHNXaXRoKFwiLnByb2ZyYXdcIikpO1xuICAgICAgICBpZiAoIXByb2ZpbGVzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiY292ZXJhZ2UgcHJvZHVjZWQgbm8gZXhlY3V0aW9uIHByb2ZpbGVzXCIpO1xuICAgICAgICBjb25zdCBtZXJnZWQgPSBqb2luKHRlbXBvcmFyeSwgXCJtZXJnZWQucHJvZmRhdGFcIik7XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tcHJvZmRhdGFcIiwgW1wibWVyZ2VcIiwgXCItc3BhcnNlXCIsIC4uLnByb2ZpbGVzLCBcIi1vXCIsIG1lcmdlZF0pO1xuICAgICAgICBjb25zdCBzb3VyY2VGaWxlcyA9IG5hdGl2ZUNvdmVyYWdlU291cmNlcyhzb3VyY2VzLmZpbHRlcigoZmlsZSkgPT4gIWZpbGUuc3RhcnRzV2l0aChgdGVzdHMke3NlcH1gKSkpO1xuICAgICAgICBjb25zdCBjb3ZlcmFnZUFyZ3MgPSBbXG4gICAgICAgICAgLi4uY21ha2VUYXJnZXRPdXRwdXRzKGluc3RydW1lbnRlZCwgXCJjb3ZlcmFnZVwiLCBwb2xpY3kuY21ha2UpLmZsYXRNYXAoKHBhdGgsIGluZGV4KSA9PlxuICAgICAgICAgICAgaW5kZXggPyBbXCItb2JqZWN0XCIsIHBhdGhdIDogW3BhdGhdLFxuICAgICAgICAgICksXG4gICAgICAgICAgYC1pbnN0ci1wcm9maWxlPSR7bWVyZ2VkfWAsXG4gICAgICAgICAgLi4uc291cmNlRmlsZXMsXG4gICAgICAgIF07XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tY292XCIsIFtcInJlcG9ydFwiLCAuLi5jb3ZlcmFnZUFyZ3NdKTtcbiAgICAgICAgY29uc3QgcmVwb3J0ID0gSlNPTi5wYXJzZShhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJleHBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSwgeyBzdGRpbzogXCJwaXBlXCIgfSkpIGFzIHtcbiAgICAgICAgICBkYXRhOiB7IGZpbGVzOiB7IGZpbGVuYW1lOiBzdHJpbmcgfVtdOyB0b3RhbHM6IFJlY29yZDxzdHJpbmcsIHsgY291bnQ6IG51bWJlcjsgcGVyY2VudDogbnVtYmVyIH0+IH1bXTtcbiAgICAgICAgfTtcbiAgICAgICAgd3JpdGVGaWxlU3luYyhqb2luKG91dHB1dCwgXCJyZXBvcnQuanNvblwiKSwgSlNPTi5zdHJpbmdpZnkocmVwb3J0KSk7XG4gICAgICAgIGFzc2VydC5vayhyZXBvcnQuZGF0YVswXSwgXCJMTFZNIGNvdmVyYWdlIGRpZCBub3QgcmVwb3J0IHRvdGFsc1wiKTtcbiAgICAgICAgYXNzZXJ0TmF0aXZlQ292ZXJhZ2VTY29wZShcbiAgICAgICAgICByZXBvcnQuZGF0YVswXS5maWxlcy5tYXAoKGZpbGUpID0+IGZpbGUuZmlsZW5hbWUpLFxuICAgICAgICAgIHNvdXJjZUZpbGVzLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCB0b3RhbCA9IHJlcG9ydC5kYXRhWzBdLnRvdGFscztcbiAgICAgICAgZm9yIChjb25zdCBbbWV0cmljLCBtaW5pbXVtXSBvZiBPYmplY3QuZW50cmllcyhwb2xpY3kuY292ZXJhZ2UpKSB7XG4gICAgICAgICAgaWYgKCF0b3RhbFttZXRyaWNdIHx8IHRvdGFsW21ldHJpY10uY291bnQgPT09IDAgfHwgdG90YWxbbWV0cmljXS5wZXJjZW50IDwgbWluaW11bSlcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICAgICAgYCR7bWV0cmljfSBjb3ZlcmFnZSAke1N0cmluZyh0b3RhbFttZXRyaWNdPy5wZXJjZW50ID8/IFwibWlzc2luZ1wiKX0lIGlzIGJlbG93ICR7U3RyaW5nKG1pbmltdW0pfSVgLFxuICAgICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHRlbXBvcmFyeSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJzYW5pdGl6ZXJzXCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJhXCIpLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCJdKTtcbiAgICAgIGF3YWl0IHRlc3Qoam9pbihidWlsZHMsIFwiYVwiKSk7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwicFwiKSwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiLCBcIi1EV09SS0JFTkNIX1BPUlRBQkxFX09OTFk9T05cIl0pO1xuICAgICAgYXdhaXQgdGVzdChqb2luKGJ1aWxkcywgXCJwXCIpKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiZXhwZWN0ZWQgYnVpbGQsIHJlbGVhc2UsIGZvcm1hdCwgZm9ybWF0LXdyaXRlLCBsaW50LCB0ZXN0LCBjb3ZlcmFnZSwgc2FuaXRpemVycywgb3IgbHRvXCIpO1xuICAgIH1cbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxPQUFPLFlBQVk7QUFDbkIsU0FBUyxvQkFBb0IsMkJBQXNEO0FBQ25GLFNBQVMsMEJBQTBEO0FBRW5FO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLFVBQVUsV0FBVyxTQUFTLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFDM0UsU0FBUyxxQkFBcUI7QUFFOUI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLE9BRUs7QUFFUCxTQUFTLHdCQUF3QixNQUFjLFFBQWdCLFdBQW1CLFlBQW9CO0FBQ3BHLE1BQUk7QUFDRixVQUFNLFNBQVMsS0FBSyxNQUFNLFlBQVksU0FBUyxTQUFTLFFBQVEsU0FBUyxFQUFFLFdBQVcsS0FBSyxHQUFHLENBQUM7QUFDL0YsVUFBTSxXQUFXLFdBQVcsVUFBVSxJQUNsQyxNQUFNLFVBQVUsRUFBRSxPQUFPLENBQUMsU0FBUyxLQUFLLFNBQVMsTUFBTSxLQUFLLFVBQVUsSUFBSSxFQUFFLE9BQU8sQ0FBQyxJQUNwRixDQUFDO0FBQ0wsZUFBVyxRQUFRLFVBQVU7QUFDM0Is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
