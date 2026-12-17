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
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import {
  compilerCatalog,
  isCompilerFamily
} from "../app/src/core/toolchains/compiler-catalog.mjs";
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
  await withEngineeringRun(windowsPorts ? tmpdir() : builds, windowsPorts ? "wbc" : "native-check", async (job) => {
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
    function collectCMakeFailureLogs(directory, buildtrees) {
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
        collectCMakeFailureLogs(directory, join(scratch ?? directory, "bt"));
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
          await run(process.execPath, [join(distribution, "bin/workbench.mjs"), "docs", "README.md"]);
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
      if (existsSync("coverage") && lstatSync("coverage").isSymbolicLink())
        throw new Error("coverage must be a real directory");
      mkdirSync("coverage", { recursive: true });
      for (const name of readdirSync("coverage"))
        if (name !== "coverage-summary.json") rmSync(join("coverage", name), { recursive: true, force: true });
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
        writeFileSync("coverage/report.json", JSON.stringify(report));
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkaXJuYW1lLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgdG1wZGlyIH0gZnJvbSBcIm5vZGU6b3NcIjtcbmltcG9ydCB7IHBhdGhUb0ZpbGVVUkwgfSBmcm9tIFwibm9kZTp1cmxcIjtcblxuaW1wb3J0IHtcbiAgY29tcGlsZXJDYXRhbG9nLFxuICBpc0NvbXBpbGVyRmFtaWx5LFxuICB0eXBlIENvbXBpbGVyRmFtaWx5LFxufSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvY29tcGlsZXItY2F0YWxvZy5tanNcIjtcblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bk5hdGl2ZUNoZWNrcyhsYW5ndWFnZTogXCJjXCIgfCBcImNwcFwiLCBkaXN0cmlidXRpb246IHN0cmluZywgcm9sZTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHJvb3QgPSByZWFscGF0aFN5bmMubmF0aXZlKHByb2Nlc3MuY3dkKCkpO1xuICBjb25zdCB7IGNwdUJ1ZGdldCB9ID0gKGF3YWl0IGltcG9ydChcbiAgICBwYXRoVG9GaWxlVVJMKGpvaW4oZGlzdHJpYnV0aW9uLCBcImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jcHUtYnVkZ2V0Lm1qc1wiKTtcblxuICBjb25zdCB7IGVtaXRDaGVja0RldGFpbCB9ID0gKGF3YWl0IGltcG9ydChcbiAgICBwYXRoVG9GaWxlVVJMKGpvaW4oZGlzdHJpYnV0aW9uLCBcImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NoZWNrLWRldGFpbC1kYXRhLm1qc1wiKSkuaHJlZlxuICApKSBhcyB0eXBlb2YgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpO1xuICBjb25zdCBjb25maWd1cmVkQnVpbGRzID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0JVSUxEX0RJUjtcbiAgaWYgKCFjb25maWd1cmVkQnVpbGRzKSB0aHJvdyBuZXcgRXJyb3IoXCJ1c2UgV29ya2JlbmNoIGNoZWNrcyBvciBhIGNvbmZpZ3VyZWQgV29ya2JlbmNoIHNoZWxsIGZvciBuYXRpdmUgYnVpbGRzXCIpO1xuICBjb25zdCBidWlsZHMgPSBjb25maWd1cmVkQnVpbGRzO1xuICBjb25zdCBkZWJ1ZyA9IGpvaW4oYnVpbGRzLCBcImRlYnVnXCIpO1xuICBjb25zdCBwb2xpY3kgPSBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhcIndvcmtiZW5jaC9xdWFsaXR5Lmpzb25cIiwgXCJ1dGY4XCIpKSBhcyB7XG4gICAgY21ha2U/OiBDTWFrZVRhcmdldFNlbGVjdGlvbjtcbiAgICBzbG93X3Rlc3Rfc2Vjb25kczogbnVtYmVyO1xuICAgIGNvdmVyYWdlOiBSZWNvcmQ8c3RyaW5nLCBudW1iZXI+O1xuICB9O1xuICBmdW5jdGlvbiByZWxlYXNlQmluYXJ5KGJ1aWxkOiBzdHJpbmcpIHtcbiAgICBjb25zdCBbYmluYXJ5XSA9IGNtYWtlVGFyZ2V0T3V0cHV0cyhidWlsZCwgXCJyZWxlYXNlXCIsIHBvbGljeS5jbWFrZSk7XG4gICAgYXNzZXJ0Lm9rKGJpbmFyeSk7XG4gICAgcmV0dXJuIGJpbmFyeTtcbiAgfVxuICBjb25zdCByZXF1ZXN0ZWRDb21waWxlciA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DT01QSUxFUiA/PyBcImNsYW5nXCI7XG4gIGlmICghaXNDb21waWxlckZhbWlseShyZXF1ZXN0ZWRDb21waWxlcikpIHRocm93IG5ldyBFcnJvcihcIlNlbGVjdCBhIGRlY2xhcmVkIG5hdGl2ZSBjb21waWxlclwiKTtcbiAgY29uc3Qgc2VsZWN0ZWRDb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSByZXF1ZXN0ZWRDb21waWxlcjtcbiAgaWYgKFxuICAgIHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiAmJlxuICAgIHNlbGVjdGVkQ29tcGlsZXIgPT09IFwibXN2Y1wiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXRcIiAmJlxuICAgIHJvbGUgIT09IFwiZm9ybWF0LXdyaXRlXCIgJiZcbiAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTkFUSVZFX1VURjhfQ09OU09MRSAhPT0gXCIxXCJcbiAgKSB7XG4gICAgY29uc3QgeyBydW5XaW5kb3dzVXRmOENvbnNvbGUgfSA9IGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3dpbmRvd3MtdXRmOC1jb25zb2xlLm1qc1wiKTtcbiAgICBhd2FpdCBydW5XaW5kb3dzVXRmOENvbnNvbGUocHJvY2Vzcy5hcmd2LnNsaWNlKDEpLCBidWlsZHMpO1xuICAgIHJldHVybjtcbiAgfVxuICBjb25zdCBtYW5hZ2VkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfQ09NUElMRVIgPT09IFwiMVwiO1xuICBjb25zdCB1c2VWY3BrZyA9ICFtYW5hZ2VkICYmIGV4aXN0c1N5bmMoam9pbihyb290LCBcInZjcGtnLmpzb25cIikpO1xuICAvLyBXaW5kb3dzIHBvcnRzIHVucGFjayBuZXN0ZWQgc291cmNlcy4gS2VlcCB0aGVpciBkaXNwb3NhYmxlIGJ1aWxkIHRyZWVzIGluIHRoZSBzaG9ydCwgb3duZWQgd29ya3NwYWNlLlxuICBjb25zdCB3aW5kb3dzUG9ydHMgPSBwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgdXNlVmNwa2c7XG4gIGF3YWl0IHdpdGhFbmdpbmVlcmluZ1J1bih3aW5kb3dzUG9ydHMgPyB0bXBkaXIoKSA6IGJ1aWxkcywgd2luZG93c1BvcnRzID8gXCJ3YmNcIiA6IFwibmF0aXZlLWNoZWNrXCIsIGFzeW5jIChqb2IpID0+IHtcbiAgICBjb25zdCBwYXJhbGxlbGlzbSA9IFN0cmluZyhjcHVCdWRnZXQoKSk7XG4gICAgcHJvY2Vzcy5lbnYuQ1RFU1RfUEFSQUxMRUxfTEVWRUwgPSBwYXJhbGxlbGlzbTtcbiAgICBjb25zdCBwb3J0U2NyYXRjaCA9IChkaXJlY3Rvcnk6IHN0cmluZykgPT4gKHdpbmRvd3NQb3J0cyA/IGpvaW4oam9iLmRpcmVjdG9yeSwgYmFzZW5hbWUoZGlyZWN0b3J5KSkgOiB1bmRlZmluZWQpO1xuICAgIGNvbnN0IHJ1biA9IChcbiAgICAgIGNvbW1hbmQ6IHN0cmluZyxcbiAgICAgIGFyZ3M6IHN0cmluZ1tdID0gW10sXG4gICAgICBvcHRpb25zOiBFbmdpbmVlcmluZ0NvbW1hbmRPcHRpb25zICYgeyBzdGRpbz86IFwicGlwZVwiIH0gPSB7fSxcbiAgICApID0+IHtcbiAgICAgIGNvbnN0IGNvbmZpZ3VyZSA9IGFyZ3MuaW5kZXhPZihcIi1CXCIpO1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gYXJnc1swXSA9PT0gXCItLWJ1aWxkXCIgPyBhcmdzWzFdIDogY29uZmlndXJlIDwgMCA/IHVuZGVmaW5lZCA6IGFyZ3NbY29uZmlndXJlICsgMV07XG4gICAgICBjb25zdCBzY3JhdGNoID0gY29tbWFuZCA9PT0gXCJjbWFrZVwiICYmIGRpcmVjdG9yeSA/IHBvcnRTY3JhdGNoKGRpcmVjdG9yeSkgOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoc2NyYXRjaCkgb3B0aW9ucyA9IHsgLi4ub3B0aW9ucywgZW52OiB7IC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudiksIFdPUktCRU5DSF9WQ1BLR19TQ1JBVENIOiBzY3JhdGNoIH0gfTtcbiAgICAgIGNvbnN0IGF1dGggPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfSk9CU0VSVkVSX0FVVEg7XG4gICAgICBpZiAoYXV0aCAmJiBjb21tYW5kID09PSBcImNtYWtlXCIgJiYgYXJnc1swXSA9PT0gXCItLWJ1aWxkXCIpIHtcbiAgICAgICAgY29uc3QgZW52ID0geyAuLi4ob3B0aW9ucy5lbnYgPz8gcHJvY2Vzcy5lbnYpIH07XG4gICAgICAgIGVudi5NQUtFRkxBR1MgPSBgJHtlbnYuTUFLRUZMQUdTID8/IFwiXCJ9IC1qIC0tam9ic2VydmVyLWF1dGg9JHthdXRofWAudHJpbSgpO1xuICAgICAgICBkZWxldGUgZW52LkNNQUtFX0JVSUxEX1BBUkFMTEVMX0xFVkVMO1xuICAgICAgICBjb25zdCBleHBsaWNpdCA9IGFyZ3MuaW5kZXhPZihcIi0tcGFyYWxsZWxcIik7XG4gICAgICAgIGlmIChleHBsaWNpdCAhPT0gLTEpIGFyZ3MgPSBbLi4uYXJncy5zbGljZSgwLCBleHBsaWNpdCksIC4uLmFyZ3Muc2xpY2UoZXhwbGljaXQgKyAyKV07XG4gICAgICAgIG9wdGlvbnMgPSB7IC4uLm9wdGlvbnMsIGVudiB9O1xuICAgICAgfVxuICAgICAgcmV0dXJuIGpvYi5ydW4oY29tbWFuZCwgYXJncywgeyBjd2Q6IHJvb3QsIC4uLm9wdGlvbnMsIGNhcHR1cmU6IG9wdGlvbnMuc3RkaW8gPT09IFwicGlwZVwiIH0pO1xuICAgIH07XG4gICAgZnVuY3Rpb24gY29sbGVjdENNYWtlRmFpbHVyZUxvZ3MoZGlyZWN0b3J5OiBzdHJpbmcsIGJ1aWxkdHJlZXM6IHN0cmluZykge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3Qgb3V0cHV0ID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIFwiY21ha2VcIiwgcmVsYXRpdmUoYnVpbGRzLCBkaXJlY3RvcnkpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIikpO1xuICAgICAgICBjb25zdCBwb3J0TG9ncyA9IGV4aXN0c1N5bmMoYnVpbGR0cmVlcylcbiAgICAgICAgICA/IGZpbGVzKGJ1aWxkdHJlZXMpLmZpbHRlcigocGF0aCkgPT4gcGF0aC5lbmRzV2l0aChcIi5sb2dcIikgJiYgbHN0YXRTeW5jKHBhdGgpLmlzRmlsZSgpKVxuICAgICAgICAgIDogW107XG4gICAgICAgIGZvciAoY29uc3QgcGF0aCBvZiBwb3J0TG9ncykge1xuICAgICAgICAgIGNvbnN0IGRlc3RpbmF0aW9uID0gam9pbihvdXRwdXQsIFwidmNwa2dfYnVpbGR0cmVlc1wiLCByZWxhdGl2ZShidWlsZHRyZWVzLCBwYXRoKSk7XG4gICAgICAgICAgbWtkaXJTeW5jKGpvaW4oZGVzdGluYXRpb24sIFwiLi5cIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhwYXRoLCBkZXN0aW5hdGlvbik7XG4gICAgICAgICAgaWYgKC8tKG91dHxlcnIpXFwubG9nJC8udGVzdChwYXRoKSlcbiAgICAgICAgICAgIGNvbnNvbGUuZXJyb3IoYCR7cGF0aH1cXG4ke3JlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWApO1xuICAgICAgICB9XG4gICAgICAgIC8vIENvbXBpbGVyIGRldGVjdGlvbiBjYW4gc3VjY2VlZCBiZWZvcmUgYSBkZXBlbmRlbmN5IGZhaWxzLiBQcmVzZXJ2ZSB0aGUgbWFuaWZlc3QncyBhY3R1YWwgZXJyb3IsXG4gICAgICAgIC8vIGFuZCBwcmludCBpdCBsYXN0IHNvIGJvdW5kZWQgdGVybWluYWwgZXhjZXJwdHMgcmV0YWluIHRoZSBjYXVzZSByYXRoZXIgdGhhbiBjb21waWxlciB3YXJuaW5ncy5cbiAgICAgICAgY29uc3QgbWFuaWZlc3QgPSBqb2luKGRpcmVjdG9yeSwgXCJ2Y3BrZy1tYW5pZmVzdC1pbnN0YWxsLmxvZ1wiKTtcbiAgICAgICAgaWYgKGV4aXN0c1N5bmMobWFuaWZlc3QpICYmIGxzdGF0U3luYyhtYW5pZmVzdCkuaXNGaWxlKCkpIHtcbiAgICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgICBjb3B5RmlsZVN5bmMobWFuaWZlc3QsIGpvaW4ob3V0cHV0LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpKTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgLy8gY29kZXFsW2pzL2ZpbGUtc3lzdGVtLXJhY2VdIFRoaXMgaXMgYSByZWFkLW9ubHkgZGlhZ25vc3RpYyBmcm9tIHRoZSBvd25lZCBidWlsZCBkaXJlY3Rvcnk7IHRoZSBjaGVjayBncmFudHMgbm8gcGVybWlzc2lvbiB0byBtb2RpZnkgaXQuXG4gICAgICAgICAgICBgJHttYW5pZmVzdH1cXG4ke3JlYWRGaWxlU3luYyhtYW5pZmVzdCwgXCJ1dGY4XCIpLnNsaWNlKC04MTkyKS5zcGxpdCgvXFxyP1xcbi8pLnNsaWNlKC00MCkuam9pbihcIlxcblwiKX1gLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHBvcnRMb2dzLmxlbmd0aCB8fCBleGlzdHNTeW5jKG1hbmlmZXN0KSkgY29uc29sZS5lcnJvcihgQ01ha2UgZmFpbHVyZSBsb2dzOiAke291dHB1dH1gKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNvbnNvbGUuZXJyb3IoYENvdWxkIG5vdCByZXRhaW4gQ01ha2UgZmFpbHVyZSBsb2dzOiAke1N0cmluZyhlcnJvcil9YCk7XG4gICAgICB9XG4gICAgfVxuICAgIGZ1bmN0aW9uIGZpbGVzKGRpcmVjdG9yeTogc3RyaW5nKTogc3RyaW5nW10ge1xuICAgICAgcmV0dXJuIHJlYWRkaXJTeW5jKGRpcmVjdG9yeSwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgICAgICBlbnRyeS5pc0RpcmVjdG9yeSgpID8gZmlsZXMoam9pbihkaXJlY3RvcnksIGVudHJ5Lm5hbWUpKSA6IFtqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSldLFxuICAgICAgKTtcbiAgICB9XG4gICAgY29uc3Qgc291cmNlcyA9IFtcInNyY1wiLCBcImluY2x1ZGVcIiwgXCJ0ZXN0c1wiXVxuICAgICAgLmZpbHRlcigoZGlyKSA9PiBleGlzdHNTeW5jKGRpcikpXG4gICAgICAuZmxhdE1hcChmaWxlcylcbiAgICAgIC5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcHxofGhwcCkkLy50ZXN0KGZpbGUpKTtcbiAgICBmdW5jdGlvbiBjb21waWxlckFyZ3VtZW50cyhjb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSBzZWxlY3RlZENvbXBpbGVyKSB7XG4gICAgICBjb25zdCBleGVjdXRhYmxlID1cbiAgICAgICAgY29tcGlsZXIgPT09IHNlbGVjdGVkQ29tcGlsZXIgPyBwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DQ1wiIDogXCJXT1JLQkVOQ0hfQ1hYXCJdIDogdW5kZWZpbmVkO1xuICAgICAgcmV0dXJuIFtcbiAgICAgICAgYC1EQ01BS0VfJHtsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCJ9X0NPTVBJTEVSPSR7ZXhlY3V0YWJsZSA/PyBjb21waWxlckNhdGFsb2dbY29tcGlsZXJdLmV4ZWN1dGFibGVzW2xhbmd1YWdlXX1gLFxuICAgICAgXTtcbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gY29uZmlndXJlKFxuICAgICAgZGlyZWN0b3J5OiBzdHJpbmcsXG4gICAgICBvcHRpb25zOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgY29tcGlsZXI6IENvbXBpbGVyRmFtaWx5ID0gc2VsZWN0ZWRDb21waWxlcixcbiAgICAgIHNvdXJjZSA9IHJvb3QsXG4gICAgKSB7XG4gICAgICByZXF1ZXN0Q01ha2VUYXJnZXRzKGRpcmVjdG9yeSk7XG4gICAgICBpZiAodXNlVmNwa2cpIHtcbiAgICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICBcInZjcGtnLXByZXBhcmVcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgICBcIi0tY29tcGlsZXJcIixcbiAgICAgICAgICBjb21waWxlcixcbiAgICAgICAgICAuLi4ob3B0aW9ucy5pbmNsdWRlcyhcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIikgPyBbXCItLXNhbml0aXplcnNcIl0gOiBbXSksXG4gICAgICAgIF0pO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19ESVNBQkxFX01FVFJJQ1MgPSBcIjFcIjtcbiAgICAgICAgcHJvY2Vzcy5lbnYuVkNQS0dfRk9SQ0VfU1lTVEVNX0JJTkFSSUVTID0gXCIxXCI7XG4gICAgICAgIGRlbGV0ZSBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9ET1dOTE9BREVEX0JJTkFSSUVTO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19NQVhfQ09OQ1VSUkVOQ1kgPSBwYXJhbGxlbGlzbTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNjcmF0Y2ggPSBwb3J0U2NyYXRjaChkaXJlY3RvcnkpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICBzb3VyY2UsXG4gICAgICAgICAgXCItQlwiLFxuICAgICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgICBcIi1HXCIsXG4gICAgICAgICAgXCJOaW5qYVwiLFxuICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPURlYnVnXCIsXG4gICAgICAgICAgLi4uKHNvdXJjZSA9PT0gcm9vdFxuICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgXCItRFdPUktCRU5DSF9MVE89b2ZmXCIsXG4gICAgICAgICAgICAgICAgXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PRkZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T0ZGXCIsXG4gICAgICAgICAgICAgICAgXCItRFdPUktCRU5DSF9QT1JUQUJMRV9PTkxZPU9GRlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUEdPPW9mZlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfU1RBVElDX0FOQUxZU0lTPU9GRlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfSEFSREVOSU5HPU9GRlwiLFxuICAgICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9DT01QSUxFUl9GQU1JTFk9JHtjb21waWxlcn1gLFxuICAgICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9DT01QSUxFUl9NSU5JTVVNPSR7Y29tcGlsZXIgPT09IHNlbGVjdGVkQ29tcGlsZXIgPyAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSX01JTklNVU0gPz8gXCJcIikgOiBcIlwifWAsXG4gICAgICAgICAgICAgIF1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLih1c2VWY3BrZ1xuICAgICAgICAgICAgPyBbYC1EQ01BS0VfVE9PTENIQUlOX0ZJTEU9JHtqb2luKGRpcmVjdG9yeSwgXCJ3b3JrYmVuY2gtdmNwa2cuY21ha2VcIil9YF1cbiAgICAgICAgICAgIDogY29tcGlsZXJBcmd1bWVudHMoY29tcGlsZXIpKSxcbiAgICAgICAgICAuLi4oc291cmNlID09PSByb290ICYmXG4gICAgICAgICAgKHByb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NfU1RBTkRBUkRcIiA6IFwiV09SS0JFTkNIX0NYWF9TVEFOREFSRFwiXSA/P1xuICAgICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEKVxuICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEPSR7cHJvY2Vzcy5lbnZbbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJXT1JLQkVOQ0hfQ19TVEFOREFSRFwiIDogXCJXT1JLQkVOQ0hfQ1hYX1NUQU5EQVJEXCJdID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRCA/PyBcIlwifWAsXG4gICAgICAgICAgICAgIF1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLihwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgb3B0aW9ucy5pbmNsdWRlcyhcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIilcbiAgICAgICAgICAgID8gW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbFdpdGhEZWJJbmZvXCJdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICBdKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKGRpcmVjdG9yeSwgam9pbihzY3JhdGNoID8/IGRpcmVjdG9yeSwgXCJidFwiKSk7XG4gICAgICAgIHRocm93IGVycm9yO1xuICAgICAgfVxuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiB0ZXN0KGRpcmVjdG9yeTogc3RyaW5nLCBwcm9maWxlcz86IHN0cmluZykge1xuICAgICAgbWtkaXJTeW5jKFwiY292ZXJhZ2VcIiwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb25zdCByZXN1bHRzID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIGB0ZXN0cy0ke2RpcmVjdG9yeS5zbGljZShidWlsZHMubGVuZ3RoICsgMSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKX0ueG1sYCk7XG4gICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGRpcmVjdG9yeSwgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICBhd2FpdCBydW4oXG4gICAgICAgIFwiY3Rlc3RcIixcbiAgICAgICAgW1wiLS10ZXN0LWRpclwiLCBkaXJlY3RvcnksIFwiLS1vdXRwdXQtb24tZmFpbHVyZVwiLCBcIi0tbm8tdGVzdHM9ZXJyb3JcIiwgXCItLW91dHB1dC1qdW5pdFwiLCByZXN1bHRzXSxcbiAgICAgICAge1xuICAgICAgICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgLi4uKHByb2ZpbGVzID8geyBMTFZNX1BST0ZJTEVfRklMRTogam9pbihwcm9maWxlcywgXCIlcC0lbS5wcm9mcmF3XCIpIH0gOiB7fSkgfSxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCByZXBvcnQgPSByZWFkRmlsZVN5bmMocmVzdWx0cywgXCJ1dGY4XCIpO1xuICAgICAgZm9yIChjb25zdCBtYXRjaCBvZiByZXBvcnQubWF0Y2hBbGwoLzx0ZXN0Y2FzZVxcYihbXj5dKyk+L2cpKSB7XG4gICAgICAgIGFzc2VydC5vayhtYXRjaFsxXSwgXCJNaXNzaW5nIHRlc3RjYXNlIGF0dHJpYnV0ZXNcIik7XG4gICAgICAgIGNvbnN0IG5hbWUgPSAvXFxibmFtZT1cIihbXlwiXSspXCIvLmV4ZWMobWF0Y2hbMV0pPy5bMV07XG4gICAgICAgIGNvbnN0IGVsYXBzZWQgPSBOdW1iZXIoL1xcYnRpbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdKTtcbiAgICAgICAgaWYgKHJvbGUgIT09IFwiY292ZXJhZ2VcIiAmJiBlbGFwc2VkID4gcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKSB7XG4gICAgICAgICAgZW1pdENoZWNrRGV0YWlsKHtcbiAgICAgICAgICAgIHZlcnNpb246IDEsXG4gICAgICAgICAgICBraW5kOiBcInNsb3dcIixcbiAgICAgICAgICAgIHNjb3BlOiBcInRlc3RcIixcbiAgICAgICAgICAgIG5hbWU6IFN0cmluZyhuYW1lKSxcbiAgICAgICAgICAgIGVsYXBzZWRTZWNvbmRzOiBlbGFwc2VkLFxuICAgICAgICAgICAgdGhyZXNob2xkU2Vjb25kczogcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICBgU0xPVyB0ZXN0ICR7U3RyaW5nKG5hbWUpfTogJHtTdHJpbmcoZWxhcHNlZCl9cyAoc29mdCBjYXAgJHtTdHJpbmcocG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKX1zOyBhZHZpc29yeSBvbmx5KWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5OiBzdHJpbmcpIHtcbiAgICAgIGF3YWl0IHRlc3QoZGlyZWN0b3J5KTtcbiAgICAgIGNvbnN0IGJpbmFyeSA9IHJlbGVhc2VCaW5hcnkoZGlyZWN0b3J5KTtcbiAgICAgIGF3YWl0IHZlcmlmeUJpbmFyeURpcmVjdG9yeShkaXJuYW1lKGJpbmFyeSkpO1xuICAgICAgcmV0dXJuIGJpbmFyeTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoZGlyZWN0b3J5OiBzdHJpbmcpIHtcbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgIGpvaW4ocm9vdCwgcG9saWN5LmNtYWtlPy5yZWxlYXNlX3ZlcmlmaWVyID8/IFwic2NyaXB0cy9yZWxlYXNlLXZlcmlmeS5tanNcIiksXG4gICAgICAgIGRpcmVjdG9yeSxcbiAgICAgIF0pO1xuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHJlamVjdEx0byhuYW1lOiBzdHJpbmcsIG9wdGlvbnM6IHN0cmluZ1tdLCBkaWFnbm9zdGljOiBSZWdFeHApIHtcbiAgICAgIC8vIFJldXNlIHRoZSB2ZXJpZmllZCBvZmYtbW9kZSBkZXBlbmRlbmN5IGluc3RhbGxhdGlvbiwgd2l0aG91dCByZWluc3RhbGxpbmcgZGVwZW5kZW5jaWVzLlxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgIFwiY21ha2VcIixcbiAgICAgICAgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICBcIi5cIixcbiAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgam9pbihidWlsZHMsIGBsdG8tcmVqZWN0LSR7bmFtZX1gKSxcbiAgICAgICAgICBcIi1HXCIsXG4gICAgICAgICAgXCJOaW5qYVwiLFxuICAgICAgICAgIC4uLighdXNlVmNwa2dcbiAgICAgICAgICAgID8gY29tcGlsZXJBcmd1bWVudHMoKVxuICAgICAgICAgICAgOiBbXG4gICAgICAgICAgICAgICAgYC1EQ01BS0VfVE9PTENIQUlOX0ZJTEU9JHtqb2luKGJ1aWxkcywgXCJsdG8tb2ZmXCIsIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWAsXG4gICAgICAgICAgICAgICAgXCItRFZDUEtHX01BTklGRVNUX0lOU1RBTEw9T0ZGXCIsXG4gICAgICAgICAgICAgIF0pLFxuICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0xUTz1mdWxsXCIsXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSxcbiAgICAgICAgeyBjYXB0dXJlOiB0cnVlLCBjd2Q6IHJvb3QgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCBvdXRwdXQgPSBgJHtyZXN1bHQuc3Rkb3V0fSR7cmVzdWx0LnN0ZGVycn1gO1xuICAgICAgaWYgKHJlc3VsdC5lcnJvciB8fCByZXN1bHQuc3RhdHVzID09PSBudWxsIHx8IHJlc3VsdC5zdGF0dXMgPT09IDAgfHwgIWRpYWdub3N0aWMudGVzdChvdXRwdXQpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYEV4cGVjdGVkIExUTyByZWplY3Rpb24gZm9yICR7bmFtZX06ICR7cmVzdWx0LmVycm9yID8/IG91dHB1dH1gKTtcbiAgICAgIGNvbnNvbGUubG9nKGBWZXJpZmllZCBMVE8gcmVqZWN0aW9uOiAke25hbWV9YCk7XG4gICAgfVxuXG4gICAgaWYgKHJvbGUgPT09IFwicmVsZWFzZS12ZXJpZnlcIikge1xuICAgICAgYXdhaXQgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSID8/IFwiZGlzdFwiKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImFjcXVpcmUtbWFuaWZlc3RcIiAmJiB1c2VWY3BrZykge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIFwiZGVwZW5kZW5jeS1tYW5pZmVzdFwiKTtcbiAgICAgIGNvbnN0IHNvdXJjZSA9IGpvaW4oZGlyZWN0b3J5LCBcInNvdXJjZVwiKTtcbiAgICAgIG1rZGlyU3luYyhzb3VyY2UsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgd3JpdGVGaWxlU3luYyhcbiAgICAgICAgam9pbihzb3VyY2UsIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgIGBjbWFrZV9taW5pbXVtX3JlcXVpcmVkKFZFUlNJT04gMy4yMilcXG5wcm9qZWN0KHdvcmtiZW5jaF9kZXBlbmRlbmNpZXMgTEFOR1VBR0VTICR7bGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJDXCIgOiBcIkNYWFwifSlcXG5gLFxuICAgICAgKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShkaXJlY3RvcnksIFtgLURWQ1BLR19NQU5JRkVTVF9ESVI9JHtyb290fWBdLCBzZWxlY3RlZENvbXBpbGVyLCBzb3VyY2UpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJhY3F1aXJlXCIgfHwgcm9sZSA9PT0gXCJhY3F1aXJlLW1hbmlmZXN0XCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJkZXBlbmRlbmN5LXByZXBhcmF0aW9uXCIpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiZm9ybWF0XCIgfHwgcm9sZSA9PT0gXCJmb3JtYXQtd3JpdGVcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctZm9ybWF0XCIsIFsuLi4ocm9sZSA9PT0gXCJmb3JtYXRcIiA/IFtcIi0tZHJ5LXJ1blwiLCBcIi0tV2Vycm9yXCJdIDogW1wiLWlcIl0pLCAuLi5zb3VyY2VzXSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImxpbnRcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItLXZlcmlmeS1jb25maWdcIl0pO1xuICAgICAgY29uc3QgYW5hbHlzaXMgPSBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBkZWJ1ZyA6IGpvaW4oYnVpbGRzLCBcImFuYWx5c2lzLWNsYW5nXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGFuYWx5c2lzLCBbXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgYW5hbHlzaXMsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcy5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcCkkLy50ZXN0KGZpbGUpKSlcbiAgICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItcFwiLCBhbmFseXNpcywgc291cmNlXSk7XG4gICAgICBpZiAoKHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiZ2NjXCIgJiYgbGFuZ3VhZ2UgPT09IFwiY1wiKSB8fCBzZWxlY3RlZENvbXBpbGVyID09PSBcIm1zdmNcIikge1xuICAgICAgICBjb25zdCBhZGRpdGlvbmFsID0gam9pbihidWlsZHMsIGBhbmFseXNpcy0ke3NlbGVjdGVkQ29tcGlsZXJ9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShhZGRpdGlvbmFsLCBbXCItRFdPUktCRU5DSF9TVEFUSUNfQU5BTFlTSVM9T05cIl0pO1xuICAgICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFkZGl0aW9uYWwsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJwZ29cIikge1xuICAgICAgY29uc3QgcmVqZWN0aW9uID0gam9pbihqb2IuZGlyZWN0b3J5LCBcIm9wdGltaXphdGlvbi1jb250cmFjdFwiKTtcbiAgICAgIG1rZGlyU3luYyhyZWplY3Rpb24pO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29weUZpbGVTeW5jKGpvaW4ocm9vdCwgXCJjbWFrZS9Xb3JrYmVuY2hPcHRpbWl6YXRpb24uY21ha2VcIiksIGpvaW4ocmVqZWN0aW9uLCBcIm9wdGltaXphdGlvbi5jbWFrZVwiKSk7XG4gICAgICAgIGNvbnN0IGNtYWtlTGFuZ3VhZ2UgPSBsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCI7XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXG4gICAgICAgICAgam9pbihyZWplY3Rpb24sIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgICAgYGNtYWtlX21pbmltdW1fcmVxdWlyZWQoVkVSU0lPTiAzLjI1KVxcbnByb2plY3QoT3B0aW1pemF0aW9uIExBTkdVQUdFUyAke2NtYWtlTGFuZ3VhZ2V9KVxcbmluY2x1ZGUob3B0aW1pemF0aW9uLmNtYWtlKVxcbndvcmtiZW5jaF9vcHRpbWl6YXRpb24oJHtjbWFrZUxhbmd1YWdlfSlcXG5gLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBjYXNlczogW3N0cmluZywgc3RyaW5nW10sIFJlZ0V4cF1bXSA9IFtcbiAgICAgICAgICBbXCJpbnZhbGlkLW1vZGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWludmFsaWRcIl0sIC9tdXN0IHNlbGVjdCBvZmYsIGdlbmVyYXRlLCBvciB1c2UvXSxcbiAgICAgICAgICBbXCJtaXNzaW5nLXByb2ZpbGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPXVzZVwiXSwgL1BHTyBwcm9maWxlcz8gKD86aXN8YXJlKSBtaXNzaW5nL10sXG4gICAgICAgICAgW1wibWl4ZWQtY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWdlbmVyYXRlXCIsIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC93aXRob3V0IGNvdmVyYWdlIG9yIHNhbml0aXplcnMvXSxcbiAgICAgICAgXTtcbiAgICAgICAgZm9yIChjb25zdCBbbmFtZSwgZmxhZ3MsIG1lc3NhZ2VdIG9mIGNhc2VzKSB7XG4gICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICAgICAgcmVqZWN0aW9uLFxuICAgICAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBuYW1lKSxcbiAgICAgICAgICAgICAgXCItR1wiLFxuICAgICAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgICAgIC4uLmNvbXBpbGVyQXJndW1lbnRzKCksXG4gICAgICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX1BHT19ESVJFQ1RPUlk9JHtqb2luKHJlamVjdGlvbiwgXCJwcm9maWxlc1wiKX1gLFxuICAgICAgICAgICAgICAuLi5mbGFncyxcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgICAgICk7XG4gICAgICAgICAgYXNzZXJ0Lm9rKFxuICAgICAgICAgICAgIXJlc3VsdC5lcnJvciAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSBudWxsICYmXG4gICAgICAgICAgICAgIHJlc3VsdC5zdGF0dXMgIT09IDAgJiZcbiAgICAgICAgICAgICAgbWVzc2FnZS50ZXN0KHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKSxcbiAgICAgICAgICAgIGBQR08gJHtuYW1lfSBtdXN0IGZhaWwgd2l0aCBhIHVzZWZ1bCBkaWFnbm9zdGljOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0ZG91dCArIHJlc3VsdC5zdGRlcnIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHJlamVjdGlvbiwgeyBmb3JjZTogdHJ1ZSwgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB7IG5hdGl2ZVBHTyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtcGdvLm1qc1wiKTtcbiAgICAgIGF3YWl0IG5hdGl2ZVBHTyh7XG4gICAgICAgIGJ1aWxkcyxcbiAgICAgICAgbGFuZ3VhZ2UsXG4gICAgICAgIGNvbXBpbGVyOiBzZWxlY3RlZENvbXBpbGVyLFxuICAgICAgICBjb25maWd1cmUsXG4gICAgICAgIHRlc3QsXG4gICAgICAgIHZlcmlmeTogdmVyaWZ5UmVsZWFzZSxcbiAgICAgICAgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5LFxuICAgICAgICByZWxlYXNlQmluYXJ5LFxuICAgICAgICBydW4sXG4gICAgICAgIGpvYixcbiAgICAgIH0pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJoYXJkZW5pbmdcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIFwiaGFyZGVuZWRcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PTlwiXSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCB7IGluc3BlY3RIYXJkZW5pbmcgfSA9IGF3YWl0IGltcG9ydChcIi4vZXhlY3V0YWJsZS1oYXJkZW5pbmcubWpzXCIpO1xuICAgICAgY29uc29sZS5sb2coSlNPTi5zdHJpbmdpZnkoaW5zcGVjdEhhcmRlbmluZyhyZWFkRmlsZVN5bmMoYmluYXJ5KSkpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiYnVpbGRcIiB8fCByb2xlID09PSBcImRvY3NcIiB8fCByb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gcm9sZSA9PT0gXCJyZWxlYXNlXCIgPyBqb2luKGJ1aWxkcywgXCJyZWxlYXNlXCIpIDogZGVidWc7XG4gICAgICBhd2FpdCBjb25maWd1cmUoXG4gICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgcm9sZSA9PT0gXCJyZWxlYXNlXCJcbiAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIGAtRFdPUktCRU5DSF9MVE89JHtwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTFRPID8/IFwib2ZmXCJ9YF1cbiAgICAgICAgICA6IFtdLFxuICAgICAgKTtcbiAgICAgIGlmIChyb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICAgIGNvbnN0IG91dHB1dCA9IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUX0RJUiA/PyBcImRpc3RcIik7XG4gICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICBjb3B5RmlsZVN5bmMoYmluYXJ5LCBqb2luKG91dHB1dCwgYmFzZW5hbWUoYmluYXJ5KSkpO1xuICAgICAgICBjb3B5RmlsZVN5bmMoXCJMSUNFTlNFXCIsIGpvaW4ob3V0cHV0LCBcIkxJQ0VOU0VcIikpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBkaXJlY3RvcnksIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgICBpZiAocm9sZSA9PT0gXCJkb2NzXCIpXG4gICAgICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSwgXCJkb2NzXCIsIFwiUkVBRE1FLm1kXCJdKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwibHRvXCIpIHtcbiAgICAgIGZvciAoY29uc3QgbW9kZSBvZiBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBbXCJvZmZcIiwgXCJ0aGluXCIsIFwiZnVsbFwiXSA6IFtcIm9mZlwiLCBcImZ1bGxcIl0pIHtcbiAgICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIGBsdG8tJHttb2RlfWApO1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBgLURXT1JLQkVOQ0hfTFRPPSR7bW9kZX1gXSk7XG4gICAgICAgIGF3YWl0IHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5KTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImludmFsaWRcIiwgW1wiLURXT1JLQkVOQ0hfTFRPPXVua25vd25cIl0sIC9tdXN0IHNlbGVjdCBvZmYsIHRoaW4sIG9yIGZ1bGwvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImRlYnVnXCIsIFtcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiXSwgL3NlcGFyYXRlIG9wdGltaXplZCBzaW5nbGUtY29uZmlndXJhdGlvbiBidWlsZC8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC9zZXBhcmF0ZSBMVE8gYnVpbGQgZnJvbSBjb3ZlcmFnZSBhbmQgc2FuaXRpemVycy8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwic2FuaXRpemVyc1wiLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCJdLCAvc2VwYXJhdGUgTFRPIGJ1aWxkIGZyb20gY292ZXJhZ2UgYW5kIHNhbml0aXplcnMvKTtcbiAgICAgIGlmIChzZWxlY3RlZENvbXBpbGVyICE9PSBcImNsYW5nXCIpXG4gICAgICAgIGF3YWl0IHJlamVjdEx0byhcInRoaW5cIiwgW1wiLURXT1JLQkVOQ0hfTFRPPXRoaW5cIl0sIC9kb2VzIG5vdCBzdXBwb3J0IHRoZSByZXF1ZXN0ZWQgTFRPIG1vZGUvKTtcbiAgICAgIGVsc2UgYXdhaXQgcmVqZWN0THRvKFwidG9vbC12ZXJzaW9uXCIsIFtgLURsdG9fbGlua2VyPSR7cHJvY2Vzcy5leGVjUGF0aH1gXSwgL211c3RcXHMrbWF0Y2hcXHMrQ2xhbmcvKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwidGVzdFwiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGVidWcpO1xuICAgICAgYXdhaXQgdGVzdChkZWJ1Zyk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImNvdmVyYWdlXCIpIHtcbiAgICAgIGNvbnN0IHsgbmF0aXZlQ292ZXJhZ2VTb3VyY2VzLCBhc3NlcnROYXRpdmVDb3ZlcmFnZVNjb3BlIH0gPSBhd2FpdCBpbXBvcnQoXCIuL25hdGl2ZS1jb3ZlcmFnZS5tanNcIik7XG4gICAgICBpZiAoZXhpc3RzU3luYyhcImNvdmVyYWdlXCIpICYmIGxzdGF0U3luYyhcImNvdmVyYWdlXCIpLmlzU3ltYm9saWNMaW5rKCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIG11c3QgYmUgYSByZWFsIGRpcmVjdG9yeVwiKTtcbiAgICAgIG1rZGlyU3luYyhcImNvdmVyYWdlXCIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHJlYWRkaXJTeW5jKFwiY292ZXJhZ2VcIikpXG4gICAgICAgIGlmIChuYW1lICE9PSBcImNvdmVyYWdlLXN1bW1hcnkuanNvblwiKSBybVN5bmMoam9pbihcImNvdmVyYWdlXCIsIG5hbWUpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gICAgICBpZiAoc2VsZWN0ZWRDb21waWxlciAhPT0gXCJjbGFuZ1wiKSB7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShkZWJ1Zyk7XG4gICAgICAgIGF3YWl0IHRlc3QoZGVidWcpO1xuICAgICAgfVxuICAgICAgY29uc3QgaW5zdHJ1bWVudGVkID0gam9pbihidWlsZHMsIFwiY292ZXJhZ2VcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoaW5zdHJ1bWVudGVkLCBbXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PTlwiXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGNvbnN0IHRlbXBvcmFyeSA9IG1rZHRlbXBTeW5jKGpvaW4oaW5zdHJ1bWVudGVkLCBcInByb2ZpbGVzLVwiKSk7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCB0ZXN0KGluc3RydW1lbnRlZCwgdGVtcG9yYXJ5KTtcbiAgICAgICAgY29uc3QgcHJvZmlsZXMgPSBmaWxlcyh0ZW1wb3JhcnkpLmZpbHRlcigoZmlsZTogc3RyaW5nKSA9PiBmaWxlLmVuZHNXaXRoKFwiLnByb2ZyYXdcIikpO1xuICAgICAgICBpZiAoIXByb2ZpbGVzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiY292ZXJhZ2UgcHJvZHVjZWQgbm8gZXhlY3V0aW9uIHByb2ZpbGVzXCIpO1xuICAgICAgICBjb25zdCBtZXJnZWQgPSBqb2luKHRlbXBvcmFyeSwgXCJtZXJnZWQucHJvZmRhdGFcIik7XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tcHJvZmRhdGFcIiwgW1wibWVyZ2VcIiwgXCItc3BhcnNlXCIsIC4uLnByb2ZpbGVzLCBcIi1vXCIsIG1lcmdlZF0pO1xuICAgICAgICBjb25zdCBzb3VyY2VGaWxlcyA9IG5hdGl2ZUNvdmVyYWdlU291cmNlcyhzb3VyY2VzLmZpbHRlcigoZmlsZSkgPT4gIWZpbGUuc3RhcnRzV2l0aChgdGVzdHMke3NlcH1gKSkpO1xuICAgICAgICBjb25zdCBjb3ZlcmFnZUFyZ3MgPSBbXG4gICAgICAgICAgLi4uY21ha2VUYXJnZXRPdXRwdXRzKGluc3RydW1lbnRlZCwgXCJjb3ZlcmFnZVwiLCBwb2xpY3kuY21ha2UpLmZsYXRNYXAoKHBhdGgsIGluZGV4KSA9PlxuICAgICAgICAgICAgaW5kZXggPyBbXCItb2JqZWN0XCIsIHBhdGhdIDogW3BhdGhdLFxuICAgICAgICAgICksXG4gICAgICAgICAgYC1pbnN0ci1wcm9maWxlPSR7bWVyZ2VkfWAsXG4gICAgICAgICAgLi4uc291cmNlRmlsZXMsXG4gICAgICAgIF07XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tY292XCIsIFtcInJlcG9ydFwiLCAuLi5jb3ZlcmFnZUFyZ3NdKTtcbiAgICAgICAgY29uc3QgcmVwb3J0ID0gSlNPTi5wYXJzZShhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJleHBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSwgeyBzdGRpbzogXCJwaXBlXCIgfSkpIGFzIHtcbiAgICAgICAgICBkYXRhOiB7IGZpbGVzOiB7IGZpbGVuYW1lOiBzdHJpbmcgfVtdOyB0b3RhbHM6IFJlY29yZDxzdHJpbmcsIHsgY291bnQ6IG51bWJlcjsgcGVyY2VudDogbnVtYmVyIH0+IH1bXTtcbiAgICAgICAgfTtcbiAgICAgICAgd3JpdGVGaWxlU3luYyhcImNvdmVyYWdlL3JlcG9ydC5qc29uXCIsIEpTT04uc3RyaW5naWZ5KHJlcG9ydCkpO1xuICAgICAgICBhc3NlcnQub2socmVwb3J0LmRhdGFbMF0sIFwiTExWTSBjb3ZlcmFnZSBkaWQgbm90IHJlcG9ydCB0b3RhbHNcIik7XG4gICAgICAgIGFzc2VydE5hdGl2ZUNvdmVyYWdlU2NvcGUoXG4gICAgICAgICAgcmVwb3J0LmRhdGFbMF0uZmlsZXMubWFwKChmaWxlKSA9PiBmaWxlLmZpbGVuYW1lKSxcbiAgICAgICAgICBzb3VyY2VGaWxlcyxcbiAgICAgICAgKTtcbiAgICAgICAgY29uc3QgdG90YWwgPSByZXBvcnQuZGF0YVswXS50b3RhbHM7XG4gICAgICAgIGZvciAoY29uc3QgW21ldHJpYywgbWluaW11bV0gb2YgT2JqZWN0LmVudHJpZXMocG9saWN5LmNvdmVyYWdlKSkge1xuICAgICAgICAgIGlmICghdG90YWxbbWV0cmljXSB8fCB0b3RhbFttZXRyaWNdLmNvdW50ID09PSAwIHx8IHRvdGFsW21ldHJpY10ucGVyY2VudCA8IG1pbmltdW0pXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgICAgICAgIGAke21ldHJpY30gY292ZXJhZ2UgJHtTdHJpbmcodG90YWxbbWV0cmljXT8ucGVyY2VudCA/PyBcIm1pc3NpbmdcIil9JSBpcyBiZWxvdyAke1N0cmluZyhtaW5pbXVtKX0lYCxcbiAgICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHJtU3luYyh0ZW1wb3JhcnksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwic2FuaXRpemVyc1wiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwiYVwiKSwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSk7XG4gICAgICBhd2FpdCB0ZXN0KGpvaW4oYnVpbGRzLCBcImFcIikpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcInBcIiksIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIiwgXCItRFdPUktCRU5DSF9QT1JUQUJMRV9PTkxZPU9OXCJdKTtcbiAgICAgIGF3YWl0IHRlc3Qoam9pbihidWlsZHMsIFwicFwiKSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcImV4cGVjdGVkIGJ1aWxkLCByZWxlYXNlLCBmb3JtYXQsIGZvcm1hdC13cml0ZSwgbGludCwgdGVzdCwgY292ZXJhZ2UsIHNhbml0aXplcnMsIG9yIGx0b1wiKTtcbiAgICB9XG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsT0FBTyxZQUFZO0FBQ25CLFNBQVMsb0JBQW9CLDJCQUFzRDtBQUNuRixTQUFTLDBCQUEwRDtBQUVuRTtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxVQUFVLFNBQVMsTUFBTSxVQUFVLFNBQVMsV0FBVztBQUNoRSxTQUFTLGNBQWM7QUFDdkIsU0FBUyxxQkFBcUI7QUFFOUI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLE9BRUs7QUFFUCxlQUFzQixnQkFBZ0IsVUFBdUIsY0FBc0IsTUFBNkI7QUFDOUcsUUFBTSxPQUFPLGFBQWEsT0FBTyxRQUFRLElBQUksQ0FBQztBQUM5QyxRQUFNLEVBQUUsVUFBVSxJQUFLLE1BQU0sT0FDM0IsY0FBYyxLQUFLLGNBQWMsOENBQThDLENBQUMsRUFBRTtBQUdwRixRQUFNLEVBQUUsZ0JBQWdCLElBQUssTUFBTSxPQUNqQyxjQUFjLEtBQUssY0FBYyxxREFBcUQsQ0FBQyxFQUFFO0FBRTNGLFFBQU0sbUJBQW1CLFFBQVEsSUFBSTtBQUNyQyxNQUFJLENBQUMsaUJBQWtCLE9BQU0sSUFBSSxNQUFNLHdFQUF3RTtBQUMvRyxRQUFNLFNBQVM7QUFDZixRQUFNLFFBQVEsS0FBSyxRQUFRLE9BQU87QUFDbEMsUUFBTSxTQUFTLEtBQUssTUFBTSxhQUFhLDBCQUEwQixNQUFNLENBQUM7QUFLeEUsV0FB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
