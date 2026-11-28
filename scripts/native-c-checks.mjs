// Generated from native-c-checks.mts; edit the TypeScript source.
import assert from "node:assert/strict";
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
import { join, relative, resolve, sep } from "node:path";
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
  const suffix = process.platform === "win32" ? ".exe" : "";
  const requestedCompiler = process.env.WORKBENCH_COMPILER ?? "clang";
  if (!isCompilerFamily(requestedCompiler)) throw new Error("Select a declared native compiler");
  const selectedCompiler = requestedCompiler;
  if (process.platform === "win32" && selectedCompiler === "mvsc" && role !== "format" && role !== "format-write" && process.env.WORKBENCH_NATIVE_UTF8_CONSOLE !== "1") {
    const { runWindowsUtf8Console } = await import("../app/src/core/runtime/windows-utf8-console.mjs");
    await runWindowsUtf8Console(process.argv.slice(1), builds);
    return;
  }
  await withEngineeringRun(builds, "native-check", async (job) => {
    const managed = process.env.WORKBENCH_MANAGED_COMPILER === "1";
    const parallelism = String(cpuBudget());
    process.env.CTEST_PARALLEL_LEVEL = parallelism;
    const run = (command, args = [], options = {}) => {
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
    function collectCMakeFailureLogs(directory) {
      const buildtrees = join(directory, "bt");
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
    const sources = ["src", "include", "tests"].flatMap(files).filter((file) => /\.(?:c|cpp|h|hpp)$/.test(file));
    function compilerArguments(compiler = selectedCompiler) {
      const executable = compiler === selectedCompiler ? process.env[language === "c" ? "WORKBENCH_CC" : "WORKBENCH_CXX"] : void 0;
      return [
        `-DCMAKE_${language === "c" ? "C" : "CXX"}_COMPILER=${executable ?? compilerCatalog[compiler].executables[language]}`
      ];
    }
    async function configure(directory, options = [], compiler = selectedCompiler) {
      if (!managed) {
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
      try {
        await run("cmake", [
          "-S",
          root,
          "-B",
          directory,
          "-G",
          "Ninja",
          "-DCMAKE_BUILD_TYPE=Debug",
          "-DWORKBENCH_LTO=off",
          "-DWORKBENCH_COVERAGE=OFF",
          "-DWORKBENCH_SANITIZERS=OFF",
          "-DWORKBENCH_PORTABLE_ONLY=OFF",
          "-DWORKBENCH_PGO=off",
          "-DWORKBENCH_STATIC_ANALYSIS=OFF",
          "-DWORKBENCH_HARDENING=OFF",
          ...managed ? compilerArguments(compiler) : [`-DCMAKE_TOOLCHAIN_FILE=${join(directory, "workbench-vcpkg.cmake")}`],
          ...process.env[language === "c" ? "WORKBENCH_C_STANDARD" : "WORKBENCH_CXX_STANDARD"] ?? process.env.WORKBENCH_LANGUAGE_STANDARD ? [
            `-DWORKBENCH_LANGUAGE_STANDARD=${process.env[language === "c" ? "WORKBENCH_C_STANDARD" : "WORKBENCH_CXX_STANDARD"] ?? process.env.WORKBENCH_LANGUAGE_STANDARD ?? ""}`
          ] : [],
          `-DWORKBENCH_COMPILER_FAMILY=${compiler}`,
          `-DWORKBENCH_COMPILER_MINIMUM=${compiler === selectedCompiler ? process.env.WORKBENCH_COMPILER_MINIMUM ?? "" : ""}`,
          ...process.platform === "win32" && options.includes("-DWORKBENCH_SANITIZERS=ON") ? ["-DCMAKE_BUILD_TYPE=RelWithDebInfo"] : [],
          ...options
        ]);
      } catch (error) {
        collectCMakeFailureLogs(directory);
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
      await run(process.execPath, [join(root, "scripts/release-verify.mjs"), directory]);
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
          ...managed ? compilerArguments() : [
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
    if (role === "acquire") {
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
      if (selectedCompiler === "gcc" && language === "c" || selectedCompiler === "mvsc") {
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
        run,
        job
      });
    } else if (role === "hardening") {
      const directory = join(builds, "hardened");
      await configure(directory, ["-DCMAKE_BUILD_TYPE=Release", "-DWORKBENCH_HARDENING=ON"]);
      await verifyRelease(directory);
      const { inspectHardening } = await import("./executable-hardening.mjs");
      console.log(JSON.stringify(inspectHardening(readFileSync(join(directory, `count${suffix}`)))));
    } else if (role === "build" || role === "docs" || role === "release") {
      const directory = role === "release" ? join(builds, "release") : debug;
      await configure(
        directory,
        role === "release" ? ["-DCMAKE_BUILD_TYPE=Release", `-DWORKBENCH_LTO=${process.env.WORKBENCH_LTO ?? "off"}`] : []
      );
      if (role === "release") {
        await verifyRelease(directory);
        const output = resolve(process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
        mkdirSync(output, { recursive: true });
        copyFileSync(join(directory, `count${suffix}`), join(output, `count${suffix}`));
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
      else await rejectLto("tool-version", [`-Dlto_linker=${process.execPath}`], /must match Clang/);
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
          join(instrumented, `count_test${suffix}`),
          "-object",
          join(instrumented, `count${suffix}`),
          "-object",
          join(instrumented, `cpu_test${suffix}`),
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyB3aXRoRW5naW5lZXJpbmdSdW4sIHR5cGUgRW5naW5lZXJpbmdDb21tYW5kT3B0aW9ucyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvYXJ0aWZhY3RzL2VuZ2luZWVyaW5nLXJ1bi5tanNcIjtcblxuaW1wb3J0IHtcbiAgZXhpc3RzU3luYyxcbiAgbHN0YXRTeW5jLFxuICByZWFkZGlyU3luYyxcbiAgcmVhZEZpbGVTeW5jLFxuICByZWFscGF0aFN5bmMsXG4gIG1rZGlyU3luYyxcbiAgbWtkdGVtcFN5bmMsXG4gIHJtU3luYyxcbiAgd3JpdGVGaWxlU3luYyxcbiAgY29weUZpbGVTeW5jLFxufSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUsIHNlcCB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhdGhUb0ZpbGVVUkwgfSBmcm9tIFwibm9kZTp1cmxcIjtcblxuaW1wb3J0IHtcbiAgY29tcGlsZXJDYXRhbG9nLFxuICBpc0NvbXBpbGVyRmFtaWx5LFxuICB0eXBlIENvbXBpbGVyRmFtaWx5LFxufSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvY29tcGlsZXItY2F0YWxvZy5tanNcIjtcblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bk5hdGl2ZUNoZWNrcyhsYW5ndWFnZTogXCJjXCIgfCBcImNwcFwiLCBkaXN0cmlidXRpb246IHN0cmluZywgcm9sZTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHJvb3QgPSByZWFscGF0aFN5bmMubmF0aXZlKHByb2Nlc3MuY3dkKCkpO1xuICBjb25zdCB7IGNwdUJ1ZGdldCB9ID0gKGF3YWl0IGltcG9ydChcbiAgICBwYXRoVG9GaWxlVVJMKGpvaW4oZGlzdHJpYnV0aW9uLCBcImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jcHUtYnVkZ2V0Lm1qc1wiKTtcblxuICBjb25zdCB7IGVtaXRDaGVja0RldGFpbCB9ID0gKGF3YWl0IGltcG9ydChcbiAgICBwYXRoVG9GaWxlVVJMKGpvaW4oZGlzdHJpYnV0aW9uLCBcImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NoZWNrLWRldGFpbC1kYXRhLm1qc1wiKSkuaHJlZlxuICApKSBhcyB0eXBlb2YgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpO1xuICBjb25zdCBjb25maWd1cmVkQnVpbGRzID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0JVSUxEX0RJUjtcbiAgaWYgKCFjb25maWd1cmVkQnVpbGRzKSB0aHJvdyBuZXcgRXJyb3IoXCJ1c2UgV29ya2JlbmNoIGNoZWNrcyBvciBhIGNvbmZpZ3VyZWQgV29ya2JlbmNoIHNoZWxsIGZvciBuYXRpdmUgYnVpbGRzXCIpO1xuICBjb25zdCBidWlsZHMgPSBjb25maWd1cmVkQnVpbGRzO1xuICBjb25zdCBkZWJ1ZyA9IGpvaW4oYnVpbGRzLCBcImRlYnVnXCIpO1xuICBjb25zdCBwb2xpY3kgPSBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhcIndvcmtiZW5jaC9xdWFsaXR5Lmpzb25cIiwgXCJ1dGY4XCIpKSBhcyB7XG4gICAgc2xvd190ZXN0X3NlY29uZHM6IG51bWJlcjtcbiAgICBjb3ZlcmFnZTogUmVjb3JkPHN0cmluZywgbnVtYmVyPjtcbiAgfTtcbiAgY29uc3Qgc3VmZml4ID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiID8gXCIuZXhlXCIgOiBcIlwiO1xuICBjb25zdCByZXF1ZXN0ZWRDb21waWxlciA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DT01QSUxFUiA/PyBcImNsYW5nXCI7XG4gIGlmICghaXNDb21waWxlckZhbWlseShyZXF1ZXN0ZWRDb21waWxlcikpIHRocm93IG5ldyBFcnJvcihcIlNlbGVjdCBhIGRlY2xhcmVkIG5hdGl2ZSBjb21waWxlclwiKTtcbiAgY29uc3Qgc2VsZWN0ZWRDb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSByZXF1ZXN0ZWRDb21waWxlcjtcbiAgaWYgKFxuICAgIHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiAmJlxuICAgIHNlbGVjdGVkQ29tcGlsZXIgPT09IFwibXZzY1wiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXRcIiAmJlxuICAgIHJvbGUgIT09IFwiZm9ybWF0LXdyaXRlXCIgJiZcbiAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTkFUSVZFX1VURjhfQ09OU09MRSAhPT0gXCIxXCJcbiAgKSB7XG4gICAgY29uc3QgeyBydW5XaW5kb3dzVXRmOENvbnNvbGUgfSA9IGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3dpbmRvd3MtdXRmOC1jb25zb2xlLm1qc1wiKTtcbiAgICBhd2FpdCBydW5XaW5kb3dzVXRmOENvbnNvbGUocHJvY2Vzcy5hcmd2LnNsaWNlKDEpLCBidWlsZHMpO1xuICAgIHJldHVybjtcbiAgfVxuICBhd2FpdCB3aXRoRW5naW5lZXJpbmdSdW4oYnVpbGRzLCBcIm5hdGl2ZS1jaGVja1wiLCBhc3luYyAoam9iKSA9PiB7XG4gICAgY29uc3QgbWFuYWdlZCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9NQU5BR0VEX0NPTVBJTEVSID09PSBcIjFcIjtcbiAgICBjb25zdCBwYXJhbGxlbGlzbSA9IFN0cmluZyhjcHVCdWRnZXQoKSk7XG4gICAgcHJvY2Vzcy5lbnYuQ1RFU1RfUEFSQUxMRUxfTEVWRUwgPSBwYXJhbGxlbGlzbTtcbiAgICBjb25zdCBydW4gPSAoXG4gICAgICBjb21tYW5kOiBzdHJpbmcsXG4gICAgICBhcmdzOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgb3B0aW9uczogRW5naW5lZXJpbmdDb21tYW5kT3B0aW9ucyAmIHsgc3RkaW8/OiBcInBpcGVcIiB9ID0ge30sXG4gICAgKSA9PiB7XG4gICAgICBjb25zdCBhdXRoID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0pPQlNFUlZFUl9BVVRIO1xuICAgICAgaWYgKGF1dGggJiYgY29tbWFuZCA9PT0gXCJjbWFrZVwiICYmIGFyZ3NbMF0gPT09IFwiLS1idWlsZFwiKSB7XG4gICAgICAgIGNvbnN0IGVudiA9IHsgLi4uKG9wdGlvbnMuZW52ID8/IHByb2Nlc3MuZW52KSB9O1xuICAgICAgICBlbnYuTUFLRUZMQUdTID0gYCR7ZW52Lk1BS0VGTEFHUyA/PyBcIlwifSAtaiAtLWpvYnNlcnZlci1hdXRoPSR7YXV0aH1gLnRyaW0oKTtcbiAgICAgICAgZGVsZXRlIGVudi5DTUFLRV9CVUlMRF9QQVJBTExFTF9MRVZFTDtcbiAgICAgICAgY29uc3QgZXhwbGljaXQgPSBhcmdzLmluZGV4T2YoXCItLXBhcmFsbGVsXCIpO1xuICAgICAgICBpZiAoZXhwbGljaXQgIT09IC0xKSBhcmdzID0gWy4uLmFyZ3Muc2xpY2UoMCwgZXhwbGljaXQpLCAuLi5hcmdzLnNsaWNlKGV4cGxpY2l0ICsgMildO1xuICAgICAgICBvcHRpb25zID0geyAuLi5vcHRpb25zLCBlbnYgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBqb2IucnVuKGNvbW1hbmQsIGFyZ3MsIHsgY3dkOiByb290LCAuLi5vcHRpb25zLCBjYXB0dXJlOiBvcHRpb25zLnN0ZGlvID09PSBcInBpcGVcIiB9KTtcbiAgICB9O1xuICAgIGZ1bmN0aW9uIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBjb25zdCBidWlsZHRyZWVzID0gam9pbihkaXJlY3RvcnksIFwiYnRcIik7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBvdXRwdXQgPSBqb2luKHJvb3QsIFwiY292ZXJhZ2VcIiwgXCJjbWFrZVwiLCByZWxhdGl2ZShidWlsZHMsIGRpcmVjdG9yeSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKSk7XG4gICAgICAgIGNvbnN0IHBvcnRMb2dzID0gZXhpc3RzU3luYyhidWlsZHRyZWVzKVxuICAgICAgICAgID8gZmlsZXMoYnVpbGR0cmVlcykuZmlsdGVyKChwYXRoKSA9PiBwYXRoLmVuZHNXaXRoKFwiLmxvZ1wiKSAmJiBsc3RhdFN5bmMocGF0aCkuaXNGaWxlKCkpXG4gICAgICAgICAgOiBbXTtcbiAgICAgICAgZm9yIChjb25zdCBwYXRoIG9mIHBvcnRMb2dzKSB7XG4gICAgICAgICAgY29uc3QgZGVzdGluYXRpb24gPSBqb2luKG91dHB1dCwgXCJ2Y3BrZ19idWlsZHRyZWVzXCIsIHJlbGF0aXZlKGJ1aWxkdHJlZXMsIHBhdGgpKTtcbiAgICAgICAgICBta2RpclN5bmMoam9pbihkZXN0aW5hdGlvbiwgXCIuLlwiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICAgICAgY29weUZpbGVTeW5jKHBhdGgsIGRlc3RpbmF0aW9uKTtcbiAgICAgICAgICBpZiAoLy0ob3V0fGVycilcXC5sb2ckLy50ZXN0KHBhdGgpKVxuICAgICAgICAgICAgY29uc29sZS5lcnJvcihgJHtwYXRofVxcbiR7cmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKS5zbGljZSgtODE5Mikuc3BsaXQoL1xccj9cXG4vKS5zbGljZSgtNDApLmpvaW4oXCJcXG5cIil9YCk7XG4gICAgICAgIH1cbiAgICAgICAgLy8gQ29tcGlsZXIgZGV0ZWN0aW9uIGNhbiBzdWNjZWVkIGJlZm9yZSBhIGRlcGVuZGVuY3kgZmFpbHMuIFByZXNlcnZlIHRoZSBtYW5pZmVzdCdzIGFjdHVhbCBlcnJvcixcbiAgICAgICAgLy8gYW5kIHByaW50IGl0IGxhc3Qgc28gYm91bmRlZCB0ZXJtaW5hbCBleGNlcnB0cyByZXRhaW4gdGhlIGNhdXNlIHJhdGhlciB0aGFuIGNvbXBpbGVyIHdhcm5pbmdzLlxuICAgICAgICBjb25zdCBtYW5pZmVzdCA9IGpvaW4oZGlyZWN0b3J5LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpO1xuICAgICAgICBpZiAoZXhpc3RzU3luYyhtYW5pZmVzdCkgJiYgbHN0YXRTeW5jKG1hbmlmZXN0KS5pc0ZpbGUoKSkge1xuICAgICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhtYW5pZmVzdCwgam9pbihvdXRwdXQsIFwidmNwa2ctbWFuaWZlc3QtaW5zdGFsbC5sb2dcIikpO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICAvLyBjb2RlcWxbanMvZmlsZS1zeXN0ZW0tcmFjZV0gVGhpcyBpcyBhIHJlYWQtb25seSBkaWFnbm9zdGljIGZyb20gdGhlIG93bmVkIGJ1aWxkIGRpcmVjdG9yeTsgdGhlIGNoZWNrIGdyYW50cyBubyBwZXJtaXNzaW9uIHRvIG1vZGlmeSBpdC5cbiAgICAgICAgICAgIGAke21hbmlmZXN0fVxcbiR7cmVhZEZpbGVTeW5jKG1hbmlmZXN0LCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAocG9ydExvZ3MubGVuZ3RoIHx8IGV4aXN0c1N5bmMobWFuaWZlc3QpKSBjb25zb2xlLmVycm9yKGBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7b3V0cHV0fWApO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgY29uc29sZS5lcnJvcihgQ291bGQgbm90IHJldGFpbiBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7U3RyaW5nKGVycm9yKX1gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgZnVuY3Rpb24gZmlsZXMoZGlyZWN0b3J5OiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZGlyZWN0b3J5LCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgICAgIGVudHJ5LmlzRGlyZWN0b3J5KCkgPyBmaWxlcyhqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSkpIDogW2pvaW4oZGlyZWN0b3J5LCBlbnRyeS5uYW1lKV0sXG4gICAgICApO1xuICAgIH1cbiAgICBjb25zdCBzb3VyY2VzID0gW1wic3JjXCIsIFwiaW5jbHVkZVwiLCBcInRlc3RzXCJdLmZsYXRNYXAoZmlsZXMpLmZpbHRlcigoZmlsZSkgPT4gL1xcLig/OmN8Y3BwfGh8aHBwKSQvLnRlc3QoZmlsZSkpO1xuICAgIGZ1bmN0aW9uIGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIGNvbnN0IGV4ZWN1dGFibGUgPVxuICAgICAgICBjb21waWxlciA9PT0gc2VsZWN0ZWRDb21waWxlciA/IHByb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NDXCIgOiBcIldPUktCRU5DSF9DWFhcIl0gOiB1bmRlZmluZWQ7XG4gICAgICByZXR1cm4gW1xuICAgICAgICBgLURDTUFLRV8ke2xhbmd1YWdlID09PSBcImNcIiA/IFwiQ1wiIDogXCJDWFhcIn1fQ09NUElMRVI9JHtleGVjdXRhYmxlID8/IGNvbXBpbGVyQ2F0YWxvZ1tjb21waWxlcl0uZXhlY3V0YWJsZXNbbGFuZ3VhZ2VdfWAsXG4gICAgICBdO1xuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiBjb25maWd1cmUoZGlyZWN0b3J5OiBzdHJpbmcsIG9wdGlvbnM6IHN0cmluZ1tdID0gW10sIGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIGlmICghbWFuYWdlZCkge1xuICAgICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwidmNwa2ctcHJlcGFyZVwiLFxuICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIFwiLS1jb21waWxlclwiLFxuICAgICAgICAgIGNvbXBpbGVyLFxuICAgICAgICAgIC4uLihvcHRpb25zLmluY2x1ZGVzKFwiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiKSA/IFtcIi0tc2FuaXRpemVyc1wiXSA6IFtdKSxcbiAgICAgICAgXSk7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX0RJU0FCTEVfTUVUUklDUyA9IFwiMVwiO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9TWVNURU1fQklOQVJJRVMgPSBcIjFcIjtcbiAgICAgICAgZGVsZXRlIHByb2Nlc3MuZW52LlZDUEtHX0ZPUkNFX0RPV05MT0FERURfQklOQVJJRVM7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX01BWF9DT05DVVJSRU5DWSA9IHBhcmFsbGVsaXNtO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPW9mZlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T0ZGXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9GRlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1BHTz1vZmZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PRkZcIixcbiAgICAgICAgICAuLi4obWFuYWdlZFxuICAgICAgICAgICAgPyBjb21waWxlckFyZ3VtZW50cyhjb21waWxlcilcbiAgICAgICAgICAgIDogW2AtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihkaXJlY3RvcnksIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWBdKSxcbiAgICAgICAgICAuLi4oKHByb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NfU1RBTkRBUkRcIiA6IFwiV09SS0JFTkNIX0NYWF9TVEFOREFSRFwiXSA/P1xuICAgICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRClcbiAgICAgICAgICAgID8gW1xuICAgICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRD0ke3Byb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NfU1RBTkRBUkRcIiA6IFwiV09SS0JFTkNIX0NYWF9TVEFOREFSRFwiXSA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQgPz8gXCJcIn1gLFxuICAgICAgICAgICAgICBdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfRkFNSUxZPSR7Y29tcGlsZXJ9YCxcbiAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfTUlOSU1VTT0ke2NvbXBpbGVyID09PSBzZWxlY3RlZENvbXBpbGVyID8gKHByb2Nlc3MuZW52LldPUktCRU5DSF9DT01QSUxFUl9NSU5JTVVNID8/IFwiXCIpIDogXCJcIn1gLFxuICAgICAgICAgIC4uLihwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgb3B0aW9ucy5pbmNsdWRlcyhcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIilcbiAgICAgICAgICAgID8gW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbFdpdGhEZWJJbmZvXCJdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICBdKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKGRpcmVjdG9yeSk7XG4gICAgICAgIHRocm93IGVycm9yO1xuICAgICAgfVxuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiB0ZXN0KGRpcmVjdG9yeTogc3RyaW5nLCBwcm9maWxlcz86IHN0cmluZykge1xuICAgICAgbWtkaXJTeW5jKFwiY292ZXJhZ2VcIiwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb25zdCByZXN1bHRzID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIGB0ZXN0cy0ke2RpcmVjdG9yeS5zbGljZShidWlsZHMubGVuZ3RoICsgMSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKX0ueG1sYCk7XG4gICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGRpcmVjdG9yeSwgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICBhd2FpdCBydW4oXG4gICAgICAgIFwiY3Rlc3RcIixcbiAgICAgICAgW1wiLS10ZXN0LWRpclwiLCBkaXJlY3RvcnksIFwiLS1vdXRwdXQtb24tZmFpbHVyZVwiLCBcIi0tbm8tdGVzdHM9ZXJyb3JcIiwgXCItLW91dHB1dC1qdW5pdFwiLCByZXN1bHRzXSxcbiAgICAgICAge1xuICAgICAgICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgLi4uKHByb2ZpbGVzID8geyBMTFZNX1BST0ZJTEVfRklMRTogam9pbihwcm9maWxlcywgXCIlcC0lbS5wcm9mcmF3XCIpIH0gOiB7fSkgfSxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCByZXBvcnQgPSByZWFkRmlsZVN5bmMocmVzdWx0cywgXCJ1dGY4XCIpO1xuICAgICAgZm9yIChjb25zdCBtYXRjaCBvZiByZXBvcnQubWF0Y2hBbGwoLzx0ZXN0Y2FzZVxcYihbXj5dKyk+L2cpKSB7XG4gICAgICAgIGFzc2VydC5vayhtYXRjaFsxXSwgXCJNaXNzaW5nIHRlc3RjYXNlIGF0dHJpYnV0ZXNcIik7XG4gICAgICAgIGNvbnN0IG5hbWUgPSAvXFxibmFtZT1cIihbXlwiXSspXCIvLmV4ZWMobWF0Y2hbMV0pPy5bMV07XG4gICAgICAgIGNvbnN0IGVsYXBzZWQgPSBOdW1iZXIoL1xcYnRpbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdKTtcbiAgICAgICAgaWYgKHJvbGUgIT09IFwiY292ZXJhZ2VcIiAmJiBlbGFwc2VkID4gcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKSB7XG4gICAgICAgICAgZW1pdENoZWNrRGV0YWlsKHtcbiAgICAgICAgICAgIHZlcnNpb246IDEsXG4gICAgICAgICAgICBraW5kOiBcInNsb3dcIixcbiAgICAgICAgICAgIHNjb3BlOiBcInRlc3RcIixcbiAgICAgICAgICAgIG5hbWU6IFN0cmluZyhuYW1lKSxcbiAgICAgICAgICAgIGVsYXBzZWRTZWNvbmRzOiBlbGFwc2VkLFxuICAgICAgICAgICAgdGhyZXNob2xkU2Vjb25kczogcG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICBgU0xPVyB0ZXN0ICR7U3RyaW5nKG5hbWUpfTogJHtTdHJpbmcoZWxhcHNlZCl9cyAoc29mdCBjYXAgJHtTdHJpbmcocG9saWN5LnNsb3dfdGVzdF9zZWNvbmRzKX1zOyBhZHZpc29yeSBvbmx5KWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5OiBzdHJpbmcpIHtcbiAgICAgIGF3YWl0IHRlc3QoZGlyZWN0b3J5KTtcbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihyb290LCBcInNjcmlwdHMvcmVsZWFzZS12ZXJpZnkubWpzXCIpLCBkaXJlY3RvcnldKTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiByZWplY3RMdG8obmFtZTogc3RyaW5nLCBvcHRpb25zOiBzdHJpbmdbXSwgZGlhZ25vc3RpYzogUmVnRXhwKSB7XG4gICAgICAvLyBSZXVzZSB0aGUgdmVyaWZpZWQgb2ZmLW1vZGUgZGVwZW5kZW5jeSBpbnN0YWxsYXRpb24sIHdpdGhvdXQgcmVpbnN0YWxsaW5nIGRlcGVuZGVuY2llcy5cbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgXCIuXCIsXG4gICAgICAgICAgXCItQlwiLFxuICAgICAgICAgIGpvaW4oYnVpbGRzLCBgbHRvLXJlamVjdC0ke25hbWV9YCksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICAuLi4obWFuYWdlZFxuICAgICAgICAgICAgPyBjb21waWxlckFyZ3VtZW50cygpXG4gICAgICAgICAgICA6IFtcbiAgICAgICAgICAgICAgICBgLURDTUFLRV9UT09MQ0hBSU5fRklMRT0ke2pvaW4oYnVpbGRzLCBcImx0by1vZmZcIiwgXCJ3b3JrYmVuY2gtdmNwa2cuY21ha2VcIil9YCxcbiAgICAgICAgICAgICAgICBcIi1EVkNQS0dfTUFOSUZFU1RfSU5TVEFMTD1PRkZcIixcbiAgICAgICAgICAgICAgXSksXG4gICAgICAgICAgXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPWZ1bGxcIixcbiAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICBdLFxuICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgKTtcbiAgICAgIGNvbnN0IG91dHB1dCA9IGAke3Jlc3VsdC5zdGRvdXR9JHtyZXN1bHQuc3RkZXJyfWA7XG4gICAgICBpZiAocmVzdWx0LmVycm9yIHx8IHJlc3VsdC5zdGF0dXMgPT09IG51bGwgfHwgcmVzdWx0LnN0YXR1cyA9PT0gMCB8fCAhZGlhZ25vc3RpYy50ZXN0KG91dHB1dCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgRXhwZWN0ZWQgTFRPIHJlamVjdGlvbiBmb3IgJHtuYW1lfTogJHtyZXN1bHQuZXJyb3IgPz8gb3V0cHV0fWApO1xuICAgICAgY29uc29sZS5sb2coYFZlcmlmaWVkIExUTyByZWplY3Rpb246ICR7bmFtZX1gKTtcbiAgICB9XG5cbiAgICBpZiAocm9sZSA9PT0gXCJhY3F1aXJlXCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJkZXBlbmRlbmN5LXByZXBhcmF0aW9uXCIpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiZm9ybWF0XCIgfHwgcm9sZSA9PT0gXCJmb3JtYXQtd3JpdGVcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctZm9ybWF0XCIsIFsuLi4ocm9sZSA9PT0gXCJmb3JtYXRcIiA/IFtcIi0tZHJ5LXJ1blwiLCBcIi0tV2Vycm9yXCJdIDogW1wiLWlcIl0pLCAuLi5zb3VyY2VzXSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImxpbnRcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItLXZlcmlmeS1jb25maWdcIl0pO1xuICAgICAgY29uc3QgYW5hbHlzaXMgPSBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBkZWJ1ZyA6IGpvaW4oYnVpbGRzLCBcImFuYWx5c2lzLWNsYW5nXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGFuYWx5c2lzLCBbXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgYW5hbHlzaXMsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcy5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcCkkLy50ZXN0KGZpbGUpKSlcbiAgICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItcFwiLCBhbmFseXNpcywgc291cmNlXSk7XG4gICAgICBpZiAoKHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiZ2NjXCIgJiYgbGFuZ3VhZ2UgPT09IFwiY1wiKSB8fCBzZWxlY3RlZENvbXBpbGVyID09PSBcIm12c2NcIikge1xuICAgICAgICBjb25zdCBhZGRpdGlvbmFsID0gam9pbihidWlsZHMsIGBhbmFseXNpcy0ke3NlbGVjdGVkQ29tcGlsZXJ9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShhZGRpdGlvbmFsLCBbXCItRFdPUktCRU5DSF9TVEFUSUNfQU5BTFlTSVM9T05cIl0pO1xuICAgICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFkZGl0aW9uYWwsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJwZ29cIikge1xuICAgICAgY29uc3QgcmVqZWN0aW9uID0gam9pbihqb2IuZGlyZWN0b3J5LCBcIm9wdGltaXphdGlvbi1jb250cmFjdFwiKTtcbiAgICAgIG1rZGlyU3luYyhyZWplY3Rpb24pO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29weUZpbGVTeW5jKGpvaW4ocm9vdCwgXCJjbWFrZS9Xb3JrYmVuY2hPcHRpbWl6YXRpb24uY21ha2VcIiksIGpvaW4ocmVqZWN0aW9uLCBcIm9wdGltaXphdGlvbi5jbWFrZVwiKSk7XG4gICAgICAgIGNvbnN0IGNtYWtlTGFuZ3VhZ2UgPSBsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCI7XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXG4gICAgICAgICAgam9pbihyZWplY3Rpb24sIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgICAgYGNtYWtlX21pbmltdW1fcmVxdWlyZWQoVkVSU0lPTiAzLjI1KVxcbnByb2plY3QoT3B0aW1pemF0aW9uIExBTkdVQUdFUyAke2NtYWtlTGFuZ3VhZ2V9KVxcbmluY2x1ZGUob3B0aW1pemF0aW9uLmNtYWtlKVxcbndvcmtiZW5jaF9vcHRpbWl6YXRpb24oJHtjbWFrZUxhbmd1YWdlfSlcXG5gLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBjYXNlczogW3N0cmluZywgc3RyaW5nW10sIFJlZ0V4cF1bXSA9IFtcbiAgICAgICAgICBbXCJpbnZhbGlkLW1vZGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWludmFsaWRcIl0sIC9tdXN0IHNlbGVjdCBvZmYsIGdlbmVyYXRlLCBvciB1c2UvXSxcbiAgICAgICAgICBbXCJtaXNzaW5nLXByb2ZpbGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPXVzZVwiXSwgL1BHTyBwcm9maWxlcz8gKD86aXN8YXJlKSBtaXNzaW5nL10sXG4gICAgICAgICAgW1wibWl4ZWQtY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWdlbmVyYXRlXCIsIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC93aXRob3V0IGNvdmVyYWdlIG9yIHNhbml0aXplcnMvXSxcbiAgICAgICAgXTtcbiAgICAgICAgZm9yIChjb25zdCBbbmFtZSwgZmxhZ3MsIG1lc3NhZ2VdIG9mIGNhc2VzKSB7XG4gICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICAgICAgcmVqZWN0aW9uLFxuICAgICAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBuYW1lKSxcbiAgICAgICAgICAgICAgXCItR1wiLFxuICAgICAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgICAgIC4uLmNvbXBpbGVyQXJndW1lbnRzKCksXG4gICAgICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX1BHT19ESVJFQ1RPUlk9JHtqb2luKHJlamVjdGlvbiwgXCJwcm9maWxlc1wiKX1gLFxuICAgICAgICAgICAgICAuLi5mbGFncyxcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgICAgICk7XG4gICAgICAgICAgYXNzZXJ0Lm9rKFxuICAgICAgICAgICAgIXJlc3VsdC5lcnJvciAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSBudWxsICYmXG4gICAgICAgICAgICAgIHJlc3VsdC5zdGF0dXMgIT09IDAgJiZcbiAgICAgICAgICAgICAgbWVzc2FnZS50ZXN0KHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKSxcbiAgICAgICAgICAgIGBQR08gJHtuYW1lfSBtdXN0IGZhaWwgd2l0aCBhIHVzZWZ1bCBkaWFnbm9zdGljOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0ZG91dCArIHJlc3VsdC5zdGRlcnIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHJlamVjdGlvbiwgeyBmb3JjZTogdHJ1ZSwgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB7IG5hdGl2ZVBHTyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtcGdvLm1qc1wiKTtcbiAgICAgIGF3YWl0IG5hdGl2ZVBHTyh7XG4gICAgICAgIGJ1aWxkcyxcbiAgICAgICAgbGFuZ3VhZ2UsXG4gICAgICAgIGNvbXBpbGVyOiBzZWxlY3RlZENvbXBpbGVyLFxuICAgICAgICBjb25maWd1cmUsXG4gICAgICAgIHRlc3QsXG4gICAgICAgIHZlcmlmeTogdmVyaWZ5UmVsZWFzZSxcbiAgICAgICAgcnVuLFxuICAgICAgICBqb2IsXG4gICAgICB9KTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiaGFyZGVuaW5nXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBcImhhcmRlbmVkXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgXCItRFdPUktCRU5DSF9IQVJERU5JTkc9T05cIl0pO1xuICAgICAgYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgY29uc3QgeyBpbnNwZWN0SGFyZGVuaW5nIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2V4ZWN1dGFibGUtaGFyZGVuaW5nLm1qc1wiKTtcbiAgICAgIGNvbnNvbGUubG9nKEpTT04uc3RyaW5naWZ5KGluc3BlY3RIYXJkZW5pbmcocmVhZEZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBgY291bnQke3N1ZmZpeH1gKSkpKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImJ1aWxkXCIgfHwgcm9sZSA9PT0gXCJkb2NzXCIgfHwgcm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IHJvbGUgPT09IFwicmVsZWFzZVwiID8gam9pbihidWlsZHMsIFwicmVsZWFzZVwiKSA6IGRlYnVnO1xuICAgICAgYXdhaXQgY29uZmlndXJlKFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgIHJvbGUgPT09IFwicmVsZWFzZVwiXG4gICAgICAgICAgPyBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBgLURXT1JLQkVOQ0hfTFRPPSR7cHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xUTyA/PyBcIm9mZlwifWBdXG4gICAgICAgICAgOiBbXSxcbiAgICAgICk7XG4gICAgICBpZiAocm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgICAgYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgICBjb25zdCBvdXRwdXQgPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX09VVFBVVCA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVF9ESVIgPz8gXCJkaXN0XCIpO1xuICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgY29weUZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBgY291bnQke3N1ZmZpeH1gKSwgam9pbihvdXRwdXQsIGBjb3VudCR7c3VmZml4fWApKTtcbiAgICAgICAgY29weUZpbGVTeW5jKFwiTElDRU5TRVwiLCBqb2luKG91dHB1dCwgXCJMSUNFTlNFXCIpKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgZGlyZWN0b3J5LCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgICAgaWYgKHJvbGUgPT09IFwiZG9jc1wiKVxuICAgICAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwiZG9jc1wiLCBcIlJFQURNRS5tZFwiXSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImx0b1wiKSB7XG4gICAgICBmb3IgKGNvbnN0IG1vZGUgb2Ygc2VsZWN0ZWRDb21waWxlciA9PT0gXCJjbGFuZ1wiID8gW1wib2ZmXCIsIFwidGhpblwiLCBcImZ1bGxcIl0gOiBbXCJvZmZcIiwgXCJmdWxsXCJdKSB7XG4gICAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBgbHRvLSR7bW9kZX1gKTtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgYC1EV09SS0JFTkNIX0xUTz0ke21vZGV9YF0pO1xuICAgICAgICBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICB9XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJpbnZhbGlkXCIsIFtcIi1EV09SS0JFTkNIX0xUTz11bmtub3duXCJdLCAvbXVzdCBzZWxlY3Qgb2ZmLCB0aGluLCBvciBmdWxsLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJkZWJ1Z1wiLCBbXCItRENNQUtFX0JVSUxEX1RZUEU9RGVidWdcIl0sIC9zZXBhcmF0ZSBvcHRpbWl6ZWQgc2luZ2xlLWNvbmZpZ3VyYXRpb24gYnVpbGQvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImNvdmVyYWdlXCIsIFtcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCAvc2VwYXJhdGUgTFRPIGJ1aWxkIGZyb20gY292ZXJhZ2UgYW5kIHNhbml0aXplcnMvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcInNhbml0aXplcnNcIiwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSwgL3NlcGFyYXRlIExUTyBidWlsZCBmcm9tIGNvdmVyYWdlIGFuZCBzYW5pdGl6ZXJzLyk7XG4gICAgICBpZiAoc2VsZWN0ZWRDb21waWxlciAhPT0gXCJjbGFuZ1wiKVxuICAgICAgICBhd2FpdCByZWplY3RMdG8oXCJ0aGluXCIsIFtcIi1EV09SS0JFTkNIX0xUTz10aGluXCJdLCAvZG9lcyBub3Qgc3VwcG9ydCB0aGUgcmVxdWVzdGVkIExUTyBtb2RlLyk7XG4gICAgICBlbHNlIGF3YWl0IHJlamVjdEx0byhcInRvb2wtdmVyc2lvblwiLCBbYC1EbHRvX2xpbmtlcj0ke3Byb2Nlc3MuZXhlY1BhdGh9YF0sIC9tdXN0IG1hdGNoIENsYW5nLyk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInRlc3RcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRlYnVnKTtcbiAgICAgIGF3YWl0IHRlc3QoZGVidWcpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJjb3ZlcmFnZVwiKSB7XG4gICAgICBjb25zdCB7IG5hdGl2ZUNvdmVyYWdlU291cmNlcywgYXNzZXJ0TmF0aXZlQ292ZXJhZ2VTY29wZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtY292ZXJhZ2UubWpzXCIpO1xuICAgICAgaWYgKGV4aXN0c1N5bmMoXCJjb3ZlcmFnZVwiKSAmJiBsc3RhdFN5bmMoXCJjb3ZlcmFnZVwiKS5pc1N5bWJvbGljTGluaygpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJjb3ZlcmFnZSBtdXN0IGJlIGEgcmVhbCBkaXJlY3RvcnlcIik7XG4gICAgICBta2RpclN5bmMoXCJjb3ZlcmFnZVwiLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhcImNvdmVyYWdlXCIpKVxuICAgICAgICBpZiAobmFtZSAhPT0gXCJjb3ZlcmFnZS1zdW1tYXJ5Lmpzb25cIikgcm1TeW5jKGpvaW4oXCJjb3ZlcmFnZVwiLCBuYW1lKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgICAgaWYgKHNlbGVjdGVkQ29tcGlsZXIgIT09IFwiY2xhbmdcIikge1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoZGVidWcpO1xuICAgICAgICBhd2FpdCB0ZXN0KGRlYnVnKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGluc3RydW1lbnRlZCA9IGpvaW4oYnVpbGRzLCBcImNvdmVyYWdlXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGluc3RydW1lbnRlZCwgW1wiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIFwiY2xhbmdcIik7XG4gICAgICBjb25zdCB0ZW1wb3JhcnkgPSBta2R0ZW1wU3luYyhqb2luKGluc3RydW1lbnRlZCwgXCJwcm9maWxlcy1cIikpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGVzdChpbnN0cnVtZW50ZWQsIHRlbXBvcmFyeSk7XG4gICAgICAgIGNvbnN0IHByb2ZpbGVzID0gZmlsZXModGVtcG9yYXJ5KS5maWx0ZXIoKGZpbGU6IHN0cmluZykgPT4gZmlsZS5lbmRzV2l0aChcIi5wcm9mcmF3XCIpKTtcbiAgICAgICAgaWYgKCFwcm9maWxlcy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIHByb2R1Y2VkIG5vIGV4ZWN1dGlvbiBwcm9maWxlc1wiKTtcbiAgICAgICAgY29uc3QgbWVyZ2VkID0gam9pbih0ZW1wb3JhcnksIFwibWVyZ2VkLnByb2ZkYXRhXCIpO1xuICAgICAgICBhd2FpdCBydW4oXCJsbHZtLXByb2ZkYXRhXCIsIFtcIm1lcmdlXCIsIFwiLXNwYXJzZVwiLCAuLi5wcm9maWxlcywgXCItb1wiLCBtZXJnZWRdKTtcbiAgICAgICAgY29uc3Qgc291cmNlRmlsZXMgPSBuYXRpdmVDb3ZlcmFnZVNvdXJjZXMoc291cmNlcy5maWx0ZXIoKGZpbGUpID0+ICFmaWxlLnN0YXJ0c1dpdGgoYHRlc3RzJHtzZXB9YCkpKTtcbiAgICAgICAgY29uc3QgY292ZXJhZ2VBcmdzID0gW1xuICAgICAgICAgIGpvaW4oaW5zdHJ1bWVudGVkLCBgY291bnRfdGVzdCR7c3VmZml4fWApLFxuICAgICAgICAgIFwiLW9iamVjdFwiLFxuICAgICAgICAgIGpvaW4oaW5zdHJ1bWVudGVkLCBgY291bnQke3N1ZmZpeH1gKSxcbiAgICAgICAgICBcIi1vYmplY3RcIixcbiAgICAgICAgICBqb2luKGluc3RydW1lbnRlZCwgYGNwdV90ZXN0JHtzdWZmaXh9YCksXG4gICAgICAgICAgYC1pbnN0ci1wcm9maWxlPSR7bWVyZ2VkfWAsXG4gICAgICAgICAgLi4uc291cmNlRmlsZXMsXG4gICAgICAgIF07XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tY292XCIsIFtcInJlcG9ydFwiLCAuLi5jb3ZlcmFnZUFyZ3NdKTtcbiAgICAgICAgY29uc3QgcmVwb3J0ID0gSlNPTi5wYXJzZShhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJleHBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSwgeyBzdGRpbzogXCJwaXBlXCIgfSkpIGFzIHtcbiAgICAgICAgICBkYXRhOiB7IGZpbGVzOiB7IGZpbGVuYW1lOiBzdHJpbmcgfVtdOyB0b3RhbHM6IFJlY29yZDxzdHJpbmcsIHsgY291bnQ6IG51bWJlcjsgcGVyY2VudDogbnVtYmVyIH0+IH1bXTtcbiAgICAgICAgfTtcbiAgICAgICAgd3JpdGVGaWxlU3luYyhcImNvdmVyYWdlL3JlcG9ydC5qc29uXCIsIEpTT04uc3RyaW5naWZ5KHJlcG9ydCkpO1xuICAgICAgICBhc3NlcnQub2socmVwb3J0LmRhdGFbMF0sIFwiTExWTSBjb3ZlcmFnZSBkaWQgbm90IHJlcG9ydCB0b3RhbHNcIik7XG4gICAgICAgIGFzc2VydE5hdGl2ZUNvdmVyYWdlU2NvcGUoXG4gICAgICAgICAgcmVwb3J0LmRhdGFbMF0uZmlsZXMubWFwKChmaWxlKSA9PiBmaWxlLmZpbGVuYW1lKSxcbiAgICAgICAgICBzb3VyY2VGaWxlcyxcbiAgICAgICAgKTtcbiAgICAgICAgY29uc3QgdG90YWwgPSByZXBvcnQuZGF0YVswXS50b3RhbHM7XG4gICAgICAgIGZvciAoY29uc3QgW21ldHJpYywgbWluaW11bV0gb2YgT2JqZWN0LmVudHJpZXMocG9saWN5LmNvdmVyYWdlKSkge1xuICAgICAgICAgIGlmICghdG90YWxbbWV0cmljXSB8fCB0b3RhbFttZXRyaWNdLmNvdW50ID09PSAwIHx8IHRvdGFsW21ldHJpY10ucGVyY2VudCA8IG1pbmltdW0pXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgICAgICAgIGAke21ldHJpY30gY292ZXJhZ2UgJHtTdHJpbmcodG90YWxbbWV0cmljXT8ucGVyY2VudCA/PyBcIm1pc3NpbmdcIil9JSBpcyBiZWxvdyAke1N0cmluZyhtaW5pbXVtKX0lYCxcbiAgICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHJtU3luYyh0ZW1wb3JhcnksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwic2FuaXRpemVyc1wiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwiYVwiKSwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSk7XG4gICAgICBhd2FpdCB0ZXN0KGpvaW4oYnVpbGRzLCBcImFcIikpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcInBcIiksIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIiwgXCItRFdPUktCRU5DSF9QT1JUQUJMRV9PTkxZPU9OXCJdKTtcbiAgICAgIGF3YWl0IHRlc3Qoam9pbihidWlsZHMsIFwicFwiKSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcImV4cGVjdGVkIGJ1aWxkLCByZWxlYXNlLCBmb3JtYXQsIGZvcm1hdC13cml0ZSwgbGludCwgdGVzdCwgY292ZXJhZ2UsIHNhbml0aXplcnMsIG9yIGx0b1wiKTtcbiAgICB9XG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsT0FBTyxZQUFZO0FBQ25CLFNBQVMsMEJBQTBEO0FBRW5FO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFDN0MsU0FBUyxxQkFBcUI7QUFFOUI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLE9BRUs7QUFFUCxlQUFzQixnQkFBZ0IsVUFBdUIsY0FBc0IsTUFBNkI7QUFDOUcsUUFBTSxPQUFPLGFBQWEsT0FBTyxRQUFRLElBQUksQ0FBQztBQUM5QyxRQUFNLEVBQUUsVUFBVSxJQUFLLE1BQU0sT0FDM0IsY0FBYyxLQUFLLGNBQWMsOENBQThDLENBQUMsRUFBRTtBQUdwRixRQUFNLEVBQUUsZ0JBQWdCLElBQUssTUFBTSxPQUNqQyxjQUFjLEtBQUssY0FBYyxxREFBcUQsQ0FBQyxFQUFFO0FBRTNGLFFBQU0sbUJBQW1CLFFBQVEsSUFBSTtBQUNyQyxNQUFJLENBQUMsaUJBQWtCLE9BQU0sSUFBSSxNQUFNLHdFQUF3RTtBQUMvRyxRQUFNLFNBQVM7QUFDZixRQUFNLFFBQVEsS0FBSyxRQUFRLE9BQU87QUFDbEMsUUFBTSxTQUFTLEtBQUssTUFBTSxhQUFhLDBCQUEwQixNQUFNLENBQUM7QUFJeEUsUUFBTSxTQUFTLFFBQVEsYUFBYSxVQUFVLFNBQVM7QUFDdkQsUUFBTSxvQkFBb0IsUUFBUSxJQUFJLHNCQUFzQjtBQUM1RCxNQUFJLENBQUMsaUJBQWlCLGlCQUFpQixFQUFHLE9BQU0sSUFBSSxNQUFNLG1DQUFtQztBQUM3RixRQUFNLG1CQUFtQztBQUN6QyxNQUNFLFFBQVEsYUFBYSxXQUNyQixxQkFBcUIsVUFDckIsU0FBUyxZQUNULFNBQVMsa0JBQ1QsUUFBUSxJQUFJLGtDQUFrQyxLQUM5QztBQUNBLFVBQU0sRUFBRSxzQkFBc0IsSUFBSSxNQUFNLE9BQU8sa0RBQWtEO0FBQ2pHLFVBQU0sc0JBQXNCLFFBQVEsS0FBSyxNQUFNLENBQUMsR0FBRyxNQUFNO0FBQ3pEO0FBQUEsRUFDRjtBQUNBLFFBQU0sbUJBQW1CLFFBQVEsZ0JBQWdCLE9BQU8sUUFBUTtBQUM5RCxVQUFNLFVBQVUsUUFBUSxJQUFJLCtCQUErQjtBQUMzRCxVQUFNLGNBQWMsT0FBTyxVQUFVLENBQUM7QUFDdEMsWUFBUSxJQUFJLHVCQUF1QjtBQUNuQyxVQUFNLE1BQU0sQ0FDVixTQUNBLE9BQWlCLENBQUMsR0FDbEIsVUFBMEQsQ0FBQyxNQUN4RDtBQUNILFlBQU0sT0FBTyxRQUFRLElBQUk7QUFDekIsVUFBSSxRQUFRLFlBQVksV0FBVyxLQUFLLENBQUMsTUFBTSxXQUFXO0FBQ3hELGNBQU0sTUFBTSxFQUFFLEdBQUksUUFBUSxPQUFPLFFBQVEsSUFBSztBQUM5QyxZQUFJLFlBQVksR0FBRyxJQUFJLGFBQWEsRUFBRSx3QkFBd0IsSUFBSSxHQUFHLEtBQUs7QUFDMUUsZUFBTyxJQUFJO0FBQ1gsY0FBTSxXQUFXLEtBQUssUUFBUSxZQUFZO0FBQzFDLFlBQUksYUFBYSxHQUFJLFFBQU8sQ0FBQyxHQUFHLEtBQUssTUFBTSxHQUFHLFFBQVEsR0FBRyxHQUFHLEtBQUssTUFBTSxXQUFXLENBQUMsQ0FBQztBQUNwRixrQkFBVSxFQUFFLEdBQUcsU0FBUyxJQUFJO0FBQUEsTUFDOUI7QUFDQSxhQUFPLElBQUksSUFBSSxTQUFTLE1BQU0sRUFBRSxLQUFLLE1BQU0sR0FBRyxTQUFTLFNBQVMsUUFBUSxVQUFVLE9BQU8sQ0FBQztBQUFBLElBQzVGO0FBQ0EsYUFBUyx3QkFBd0IsV0FBbUI7QUFDbEQsWUFBTSxhQUFhLEtBQUssV0FBVyxJQUFJO0FBQ3ZDLFVBQUk7QUFDRixjQUFNLFNBQVMsS0FBSyxNQUFNLFlBQVksU0FBUyxTQUFTLFFBQVEsU0FBUyxFQUFFLFdBQVcsS0FBSyxHQUFHLENBQUM7QUFDL0YsY0FBTSxXQUFXLFdBQVcsVUFBVSxJQUNsQyxNQUFNLFVBQVUsRUFBRSxPQUFPLENBQUMsU0FBUyxLQUFLLFNBQVMsTUFBTSxLQUFLLFVBQVUsSUFBSSxFQUFFLE9BQU8sQ0FBQyxJQUNwRixDQUFDO0FBQ0wsbUJBQVcsUUFBUSxVQUFVO0FBQzNCLGdCQUFNLGNBQWMsS0FBSyxRQUFRLG9CQUFvQixTQUFTLFlBQVksSUFBSSxDQUFDO0FBQy9FLG9CQUFVLEtBQUssYUFBYSxJQUFJLEdBQUcsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUN0RCx1QkFBYSxNQUFNLFdBQVc7QUFDOUIsY0FBSSxtQkFBbUIsS0FBSyxJQUFJO0FBQzlCLG9CQUFRLE1BQU0sR0FBRyxJQUFJO0FBQUEsRUFBSyxhQUFhLE1BQU0sTUFBTSxFQUFFLE1BQU0sS0FBSyxFQUFFLE1BQU0sT0FBTyxFQUFFLE1BQU0sR0FBRyxFQUFFLEtBQUssSUFBSSxDQUFDLEVBQUU7QUFBQSxRQUM1RztBQUdBLGNBQU0sV0FBVyxLQUFLLFdBQVcsNEJBQTRCO0FBQzdELFlBQUksV0FBVyxRQUFRLEtBQUssVUFBVSxRQUFRLEVBQUUsT0FBTyxHQUFHO0FBQ3hELG9CQUFVLFFBQVEsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUNyQyx1QkFBYSxVQUFVLEtBQUssUUFBUSw0QkFBNEIsQ0FBQztBQUNqRSxrQkFBUTtBQUFBO0FBQUEsWUFFTixHQUFHLFFBQVE7QUFBQSxFQUFLLGFBQWEsVUFBVSxNQUFNLEVBQUUsTUFBTSxLQUFLLEVBQUUsTUFBTSxPQUFPLEVBQUUsTUFBTSxHQUFHLEVBQUUsS0FBSyxJQUFJLENBQUM7QUFBQSxVQUNsRztBQUFBLFFBQ0Y7QUFDQSxZQUFJLFNBQVMsVUFBVSxXQUFXLFFBQVEsRUFBRyxTQUFRLE1BQU0sdUJBQXVCLE1BQU0sRUFBRTtBQUFBLE1BQzVGLFNBQVMsT0FBTztBQUNkLGdCQUFRLE1BQU0sd0NBQXdDLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFBQSxNQUN2RTtBQUFBLElBQ0Y7QUFDQSxhQUFTLE1BQU0sV0FBNkI7QUFDMUMsYUFBTyxZQUFZLFdBQVcsRUFBRSxlQUFlLEtBQUssQ0FBQyxFQUFFO0FBQUEsUUFBUSxDQUFDLFVBQzlELE1BQU0sWUFBWSxJQUFJLE1BQU0sS0FBSyxXQUFXLE1BQU0sSUFBSSxDQUFDLElBQUksQ0FBQyxLQUFLLFdBQVcsTUFBTSxJQUFJLENBQUM7QUFBQSxNQUN6RjtBQUFBLElBQ0Y7QUFDQSxVQUFNLFVBQVUsQ0FBQyxPQUFPLFdBQVcsT0FBTyxFQUFFLFFBQVEsS0FBSyxFQUFFLE9BQU8sQ0FBQyxTQUFTLHFCQUFxQixLQUFLLElBQUksQ0FBQztBQUMzRyxhQUFTLGtCQUFrQixXQUEyQixrQkFBa0I7QUFDdEUsWUFBTSxhQUNKLGFBQWEsbUJBQW1CLFFBQVEsSUFBSSxhQUFhLE1BQU0saUJBQWlCLGVBQWUsSUFBSTtBQUNyRyxhQUFPO0FBQUEsUUFDTCxXQUFXLGFBQWEsTUFBTSxNQUFNLEtBQUssYUFBYSxjQUFjLGdCQUFnQixRQUFRLEVBQUUsWUFBWSxRQUFRLENBQUM7QUFBQSxNQUNySDtBQUFBLElBQ0Y7QUFDQSxtQkFBZSxVQUFVLFdBQW1CLFVBQW9CLENBQUMsR0FBRyxXQUEyQixrQkFBa0I7QUFDL0csVUFBSSxDQUFDLFNBQVM7QUFDWixjQUFNLElBQUksUUFBUSxVQUFVO0FBQUEsVUFDMUIsS0FBSyxjQUFjLG1CQUFtQjtBQUFBLFVBQ3RDO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0EsR0FBSSxRQUFRLFNBQVMsMkJBQTJCLElBQUksQ0FBQyxjQUFjLElBQUksQ0FBQztBQUFBLFFBQzFFLENBQUM7QUFDRCxnQkFBUSxJQUFJLHdCQUF3QjtBQUNwQyxnQkFBUSxJQUFJLDhCQUE4QjtBQUMxQyxlQUFPLFFBQVEsSUFBSTtBQUNuQixnQkFBUSxJQUFJLHdCQUF3QjtBQUFBLE1BQ3RDO0FBQ0EsVUFBSTtBQUNGLGNBQU0sSUFBSSxTQUFTO0FBQUEsVUFDakI7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQSxHQUFJLFVBQ0Esa0JBQWtCLFFBQVEsSUFDMUIsQ0FBQywwQkFBMEIsS0FBSyxXQUFXLHVCQUF1QixDQUFDLEVBQUU7QUFBQSxVQUN6RSxHQUFLLFFBQVEsSUFBSSxhQUFhLE1BQU0seUJBQXlCLHdCQUF3QixLQUNyRixRQUFRLElBQUksOEJBQ1I7QUFBQSxZQUNFLGlDQUFpQyxRQUFRLElBQUksYUFBYSxNQUFNLHlCQUF5Qix3QkFBd0IsS0FBSyxRQUFRLElBQUksK0JBQStCLEVBQUU7QUFBQSxVQUNySyxJQUNBLENBQUM7QUFBQSxVQUNMLCtCQUErQixRQUFRO0FBQUEsVUFDdkMsZ0NBQWdDLGFBQWEsbUJBQW9CLFFBQVEsSUFBSSw4QkFBOEIsS0FBTSxFQUFFO0FBQUEsVUFDbkgsR0FBSSxRQUFRLGFBQWEsV0FBVyxRQUFRLFNBQVMsMkJBQTJCLElBQzVFLENBQUMsbUNBQW1DLElBQ3BDLENBQUM7QUFBQSxVQUNMLEdBQUc7QUFBQSxRQUNMLENBQUM7QUFBQSxNQUNILFNBQVMsT0FBTztBQUNkLGdDQUF3QixTQUFTO0FBQ2pDLGNBQU07QUFBQSxNQUNSO0FBQUEsSUFDRjtBQUNBLG1CQUFlLEtBQUssV0FBbUIsVUFBbUI7QUFDeEQsZ0JBQVUsWUFBWSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ3pDLFlBQU0sVUFBVSxLQUFLLE1BQU0sWUFBWSxTQUFTLFVBQVUsTUFBTSxPQUFPLFNBQVMsQ0FBQyxFQUFFLFdBQVcsS0FBSyxHQUFHLENBQUMsTUFBTTtBQUM3RyxZQUFNLElBQUksU0FBUyxDQUFDLFdBQVcsV0FBVyxjQUFjLFdBQVcsQ0FBQztBQUNwRSxZQUFNO0FBQUEsUUFDSjtBQUFBLFFBQ0EsQ0FBQyxjQUFjLFdBQVcsdUJBQXVCLG9CQUFvQixrQkFBa0IsT0FBTztBQUFBLFFBQzlGO0FBQUEsVUFDRSxLQUFLLEVBQUUsR0FBRyxRQUFRLEtBQUssR0FBSSxXQUFXLEVBQUUsbUJBQW1CLEtBQUssVUFBVSxlQUFlLEVBQUUsSUFBSSxDQUFDLEVBQUc7QUFBQSxRQUNyRztBQUFBLE1BQ0Y7QUFDQSxZQUFNLFNBQVMsYUFBYSxTQUFTLE1BQU07QUFDM0MsaUJBQVcsU0FBUyxPQUFPLFNBQVMsc0JBQXNCLEdBQUc7QUFDM0QsZUFBTyxHQUFHLE1BQU0sQ0FBQyxHQUFHLDZCQUE2QjtBQUNqRCxjQUFNLE9BQU8sbUJBQW1CLEtBQUssTUFBTSxDQUFDLENBQUMsSUFBSSxDQUFDO0FBQ2xELGNBQU0sVUFBVSxPQUFPLG1CQUFtQixLQUFLLE1BQU0sQ0FBQyxDQUFDLElBQUksQ0FBQyxDQUFDO0FBQzdELFlBQUksU0FBUyxjQUFjLFVBQVUsT0FBTyxtQkFBbUI7QUFDN0QsMEJBQWdCO0FBQUEsWUFDZCxTQUFTO0FBQUEsWUFDVCxNQUFNO0FBQUEsWUFDTixPQUFPO0FBQUEsWUFDUCxNQUFNLE9BQU8sSUFBSTtBQUFBLFlBQ2pCLGdCQUFnQjtBQUFBLFlBQ2hCLGtCQUFrQixPQUFPO0FBQUEsVUFDM0IsQ0FBQztBQUNELGtCQUFRO0FBQUEsWUFDTixhQUFhLE9BQU8sSUFBSSxDQUFDLEtBQUssT0FBTyxPQUFPLENBQUMsZUFBZSxPQUFPLE9BQU8saUJBQWlCLENBQUM7QUFBQSxVQUM5RjtBQUFBLFFBQ0Y7QUFBQSxNQUNGO0FBQUEsSUFDRjtBQUVBLG1CQUFlLGNBQWMsV0FBbUI7QUFDOUMsWUFBTSxLQUFLLFNBQVM7QUFDcEIsWUFBTSxJQUFJLFFBQVEsVUFBVSxDQUFDLEtBQUssTUFBTSw0QkFBNEIsR0FBRyxTQUFTLENBQUM7QUFBQSxJQUNuRjtBQUVBLG1CQUFlLFVBQVUsTUFBYyxTQUFtQixZQUFvQjtBQUU1RSxZQUFNLFNBQVMsTUFBTSxJQUFJO0FBQUEsUUFDdkI7QUFBQSxRQUNBO0FBQUEsVUFDRTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQSxLQUFLLFFBQVEsY0FBYyxJQUFJLEVBQUU7QUFBQSxVQUNqQztBQUFBLFVBQ0E7QUFBQSxVQUNBLEdBQUksVUFDQSxrQkFBa0IsSUFDbEI7QUFBQSxZQUNFLDBCQUEwQixLQUFLLFFBQVEsV0FBVyx1QkFBdUIsQ0FBQztBQUFBLFlBQzFFO0FBQUEsVUFDRjtBQUFBLFVBQ0o7QUFBQSxVQUNBO0FBQUEsVUFDQSxHQUFHO0FBQUEsUUFDTDtBQUFBLFFBQ0EsRUFBRSxTQUFTLE1BQU0sS0FBSyxLQUFLO0FBQUEsTUFDN0I7QUFDQSxZQUFNLFNBQVMsR0FBRyxPQUFPLE1BQU0sR0FBRyxPQUFPLE1BQU07QUFDL0MsVUFBSSxPQUFPLFNBQVMsT0FBTyxXQUFXLFFBQVEsT0FBTyxXQUFXLEtBQUssQ0FBQyxXQUFXLEtBQUssTUFBTTtBQUMxRixjQUFNLElBQUksTUFBTSw4QkFBOEIsSUFBSSxLQUFLLE9BQU8sU0FBUyxNQUFNLEVBQUU7QUFDakYsY0FBUSxJQUFJLDJCQUEyQixJQUFJLEVBQUU7QUFBQSxJQUMvQztBQUVBLFFBQUksU0FBUyxXQUFXO0FBQ3RCLFlBQU0sVUFBVSxLQUFLLFFBQVEsd0JBQXdCLENBQUM7QUFBQSxJQUN4RCxXQUFXLFNBQVMsWUFBWSxTQUFTLGdCQUFnQjtBQUN2RCxZQUFNLElBQUksZ0JBQWdCLENBQUMsR0FBSSxTQUFTLFdBQVcsQ0FBQyxhQUFhLFVBQVUsSUFBSSxDQUFDLElBQUksR0FBSSxHQUFHLE9BQU8sQ0FBQztBQUFBLElBQ3JHLFdBQVcsU0FBUyxRQUFRO0FBQzFCLFlBQU0sSUFBSSxjQUFjLENBQUMsaUJBQWlCLENBQUM7QUFDM0MsWUFBTSxXQUFXLHFCQUFxQixVQUFVLFFBQVEsS0FBSyxRQUFRLGdCQUFnQjtBQUNyRixZQUFNLFVBQVUsVUFBVSxDQUFDLEdBQUcsT0FBTztBQUNyQyxZQUFNLElBQUksU0FBUyxDQUFDLFdBQVcsVUFBVSxjQUFjLFdBQVcsQ0FBQztBQUNuRSxpQkFBVyxVQUFVLFFBQVEsT0FBTyxDQUFDLFNBQVMsZUFBZSxLQUFLLElBQUksQ0FBQztBQUNyRSxjQUFNLElBQUksY0FBYyxDQUFDLE1BQU0sVUFBVSxNQUFNLENBQUM7QUFDbEQsVUFBSyxxQkFBcUIsU0FBUyxhQUFhLE9BQVEscUJBQXFCLFFBQVE7QUFDbkYsY0FBTSxhQUFhLEtBQUssUUFBUSxZQUFZLGdCQUFnQixFQUFFO0FBQzlELGNBQU0sVUFBVSxZQUFZLENBQUMsZ0NBQWdDLENBQUM7QUFDOUQsY0FBTSxJQUFJLFNBQVMsQ0FBQyxXQUFXLFlBQVksY0FBYyxXQUFXLENBQUM7QUFBQSxNQUN2RTtBQUFBLElBQ0YsV0FBVyxTQUFTLE9BQU87QUFDekIsWUFBTSxZQUFZLEtBQUssSUFBSSxXQUFXLHVCQUF1QjtBQUM3RCxnQkFBVSxTQUFTO0FBQ25CLFVBQUk7QUFDRixxQkFBYSxLQUFLLE1BQU0sbUNBQW1DLEdBQUcsS0FBSyxXQUFXLG9CQUFvQixDQUFDO0FBQ25HLGNBQU0sZ0JBQWdCLGFBQWEsTUFBTSxNQUFNO0FBQy9DO0FBQUEsVUFDRSxLQUFLLFdBQVcsZ0JBQWdCO0FBQUEsVUFDaEM7QUFBQSxpQ0FBd0UsYUFBYTtBQUFBO0FBQUEseUJBQTBELGFBQWE7QUFBQTtBQUFBLFFBQzlKO0FBQ0EsY0FBTSxRQUFzQztBQUFBLFVBQzFDLENBQUMsZ0JBQWdCLENBQUMseUJBQXlCLEdBQUcsbUNBQW1DO0FBQUEsVUFDakYsQ0FBQyxtQkFBbUIsQ0FBQyxxQkFBcUIsR0FBRyxrQ0FBa0M7QUFBQSxVQUMvRSxDQUFDLGtCQUFrQixDQUFDLDRCQUE0Qix5QkFBeUIsR0FBRyxnQ0FBZ0M7QUFBQSxRQUM5RztBQUNBLG1CQUFXLENBQUMsTUFBTSxPQUFPLE9BQU8sS0FBSyxPQUFPO0FBQzFDLGdCQUFNLFNBQVMsTUFBTSxJQUFJO0FBQUEsWUFDdkI7QUFBQSxZQUNBO0FBQUEsY0FDRTtBQUFBLGNBQ0E7QUFBQSxjQUNBO0FBQUEsY0FDQSxLQUFLLFdBQVcsSUFBSTtBQUFBLGNBQ3BCO0FBQUEsY0FDQTtBQUFBLGNBQ0EsR0FBRyxrQkFBa0I7QUFBQSxjQUNyQjtBQUFBLGNBQ0EsNkJBQTZCLEtBQUssV0FBVyxVQUFVLENBQUM7QUFBQSxjQUN4RCxHQUFHO0FBQUEsWUFDTDtBQUFBLFlBQ0EsRUFBRSxTQUFTLE1BQU0sS0FBSyxLQUFLO0FBQUEsVUFDN0I7QUFDQSxpQkFBTztBQUFBLFlBQ0wsQ0FBQyxPQUFPLFNBQ04sT0FBTyxXQUFXLFFBQ2xCLE9BQU8sV0FBVyxLQUNsQixRQUFRLEtBQUssT0FBTyxTQUFTLE9BQU8sTUFBTTtBQUFBLFlBQzVDLE9BQU8sSUFBSSx3Q0FBd0MsT0FBTyxPQUFPLFNBQVMsT0FBTyxTQUFTLE9BQU8sTUFBTSxDQUFDO0FBQUEsVUFDMUc7QUFBQSxRQUNGO0FBQUEsTUFDRixVQUFFO0FBQ0EsZUFBTyxXQUFXLEVBQUUsT0FBTyxNQUFNLFdBQVcsS0FBSyxDQUFDO0FBQUEsTUFDcEQ7QUFFQSxZQUFNLEVBQUUsVUFBVSxJQUFJLE1BQU0sT0FBTyxrQkFBa0I7QUFDckQsWUFBTSxVQUFVO0FBQUEsUUFDZDtBQUFBLFFBQ0E7QUFBQSxRQUNBLFVBQVU7QUFBQSxRQUNWO0FBQUEsUUFDQTtBQUFBLFFBQ0EsUUFBUTtBQUFBLFFBQ1I7QUFBQSxRQUNBO0FBQUEsTUFDRixDQUFDO0FBQUEsSUFDSCxXQUFXLFNBQVMsYUFBYTtBQUMvQixZQUFNLFlBQVksS0FBSyxRQUFRLFVBQVU7QUFDekMsWUFBTSxVQUFVLFdBQVcsQ0FBQyw4QkFBOEIsMEJBQTBCLENBQUM7QUFDckYsWUFBTSxjQUFjLFNBQVM7QUFDN0IsWUFBTSxFQUFFLGlCQUFpQixJQUFJLE1BQU0sT0FBTyw0QkFBNEI7QUFDdEUsY0FBUSxJQUFJLEtBQUssVUFBVSxpQkFBaUIsYUFBYSxLQUFLLFdBQVcsUUFBUSxNQUFNLEVBQUUsQ0FBQyxDQUFDLENBQUMsQ0FBQztBQUFBLElBQy9GLFdBQVcsU0FBUyxXQUFXLFNBQVMsVUFBVSxTQUFTLFdBQVc7QUFDcEUsWUFBTSxZQUFZLFNBQVMsWUFBWSxLQUFLLFFBQVEsU0FBUyxJQUFJO0FBQ2pFLFlBQU07QUFBQSxRQUNKO0FBQUEsUUFDQSxTQUFTLFlBQ0wsQ0FBQyw4QkFBOEIsbUJBQW1CLFFBQVEsSUFBSSxpQkFBaUIsS0FBSyxFQUFFLElBQ3RGLENBQUM7QUFBQSxNQUNQO0FBQ0EsVUFBSSxTQUFTLFdBQVc7QUFDdEIsY0FBTSxjQUFjLFNBQVM7QUFDN0IsY0FBTSxTQUFTLFFBQVEsUUFBUSxJQUFJLDRCQUE0QixRQUFRLElBQUksc0JBQXNCLE1BQU07QUFDdkcsa0JBQVUsUUFBUSxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQ3JDLHFCQUFhLEtBQUssV0FBVyxRQUFRLE1BQU0sRUFBRSxHQUFHLEtBQUssUUFBUSxRQUFRLE1BQU0sRUFBRSxDQUFDO0FBQzlFLHFCQUFhLFdBQVcsS0FBSyxRQUFRLFNBQVMsQ0FBQztBQUFBLE1BQ2pELE9BQU87QUFDTCxjQUFNLElBQUksU0FBUyxDQUFDLFdBQVcsV0FBVyxjQUFjLFdBQVcsQ0FBQztBQUNwRSxZQUFJLFNBQVM7QUFDWCxnQkFBTSxJQUFJLFFBQVEsVUFBVSxDQUFDLEtBQUssY0FBYyxtQkFBbUIsR0FBRyxRQUFRLFdBQVcsQ0FBQztBQUFBLE1BQzlGO0FBQUEsSUFDRixXQUFXLFNBQVMsT0FBTztBQUN6QixpQkFBVyxRQUFRLHFCQUFxQixVQUFVLENBQUMsT0FBTyxRQUFRLE1BQU0sSUFBSSxDQUFDLE9BQU8sTUFBTSxHQUFHO0FBQzNGLGNBQU0sWUFBWSxLQUFLLFFBQVEsT0FBTyxJQUFJLEVBQUU7QUFDNUMsY0FBTSxVQUFVLFdBQVcsQ0FBQyw4QkFBOEIsbUJBQW1CLElBQUksRUFBRSxDQUFDO0FBQ3BGLGNBQU0sY0FBYyxTQUFTO0FBQUEsTUFDL0I7QUFDQSxZQUFNLFVBQVUsV0FBVyxDQUFDLHlCQUF5QixHQUFHLGdDQUFnQztBQUN4RixZQUFNLFVBQVUsU0FBUyxDQUFDLDBCQUEwQixHQUFHLCtDQUErQztBQUN0RyxZQUFNLFVBQVUsWUFBWSxDQUFDLHlCQUF5QixHQUFHLGlEQUFpRDtBQUMxRyxZQUFNLFVBQVUsY0FBYyxDQUFDLDJCQUEyQixHQUFHLGlEQUFpRDtBQUM5RyxVQUFJLHFCQUFxQjtBQUN2QixjQUFNLFVBQVUsUUFBUSxDQUFDLHNCQUFzQixHQUFHLHlDQUF5QztBQUFBLFVBQ3hGLE9BQU0sVUFBVSxnQkFBZ0IsQ0FBQyxnQkFBZ0IsUUFBUSxRQUFRLEVBQUUsR0FBRyxrQkFBa0I7QUFBQSxJQUMvRixXQUFXLFNBQVMsUUFBUTtBQUMxQixZQUFNLFVBQVUsS0FBSztBQUNyQixZQUFNLEtBQUssS0FBSztBQUFBLElBQ2xCLFdBQVcsU0FBUyxZQUFZO0FBQzlCLFlBQU0sRUFBRSx1QkFBdUIsMEJBQTBCLElBQUksTUFBTSxPQUFPLHVCQUF1QjtBQUNqRyxVQUFJLFdBQVcsVUFBVSxLQUFLLFVBQVUsVUFBVSxFQUFFLGVBQWU7QUFDakUsY0FBTSxJQUFJLE1BQU0sbUNBQW1DO0FBQ3JELGdCQUFVLFlBQVksRUFBRSxXQUFXLEtBQUssQ0FBQztBQUN6QyxpQkFBVyxRQUFRLFlBQVksVUFBVTtBQUN2QyxZQUFJLFNBQVMsd0JBQXlCLFFBQU8sS0FBSyxZQUFZLElBQUksR0FBRyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUN2RyxVQUFJLHFCQUFxQixTQUFTO0FBQ2hDLGNBQU0sVUFBVSxLQUFLO0FBQ3JCLGNBQU0sS0FBSyxLQUFLO0FBQUEsTUFDbEI7QUFDQSxZQUFNLGVBQWUsS0FBSyxRQUFRLFVBQVU7QUFDNUMsWUFBTSxVQUFVLGNBQWMsQ0FBQyx5QkFBeUIsR0FBRyxPQUFPO0FBQ2xFLFlBQU0sWUFBWSxZQUFZLEtBQUssY0FBYyxXQUFXLENBQUM7QUFDN0QsVUFBSTtBQUNGLGNBQU0sS0FBSyxjQUFjLFNBQVM7QUFDbEMsY0FBTSxXQUFXLE1BQU0sU0FBUyxFQUFFLE9BQU8sQ0FBQyxTQUFpQixLQUFLLFNBQVMsVUFBVSxDQUFDO0FBQ3BGLFlBQUksQ0FBQyxTQUFTLE9BQVEsT0FBTSxJQUFJLE1BQU0seUNBQXlDO0FBQy9FLGNBQU0sU0FBUyxLQUFLLFdBQVcsaUJBQWlCO0FBQ2hELGNBQU0sSUFBSSxpQkFBaUIsQ0FBQyxTQUFTLFdBQVcsR0FBRyxVQUFVLE1BQU0sTUFBTSxDQUFDO0FBQzFFLGNBQU0sY0FBYyxzQkFBc0IsUUFBUSxPQUFPLENBQUMsU0FBUyxDQUFDLEtBQUssV0FBVyxRQUFRLEdBQUcsRUFBRSxDQUFDLENBQUM7QUFDbkcsY0FBTSxlQUFlO0FBQUEsVUFDbkIsS0FBSyxjQUFjLGFBQWEsTUFBTSxFQUFFO0FBQUEsVUFDeEM7QUFBQSxVQUNBLEtBQUssY0FBYyxRQUFRLE1BQU0sRUFBRTtBQUFBLFVBQ25DO0FBQUEsVUFDQSxLQUFLLGNBQWMsV0FBVyxNQUFNLEVBQUU7QUFBQSxVQUN0QyxrQkFBa0IsTUFBTTtBQUFBLFVBQ3hCLEdBQUc7QUFBQSxRQUNMO0FBQ0EsY0FBTSxJQUFJLFlBQVksQ0FBQyxVQUFVLEdBQUcsWUFBWSxDQUFDO0FBQ2pELGNBQU0sU0FBUyxLQUFLLE1BQU0sTUFBTSxJQUFJLFlBQVksQ0FBQyxVQUFVLEdBQUcsWUFBWSxHQUFHLEVBQUUsT0FBTyxPQUFPLENBQUMsQ0FBQztBQUcvRixzQkFBYyx3QkFBd0IsS0FBSyxVQUFVLE1BQU0sQ0FBQztBQUM1RCxlQUFPLEdBQUcsT0FBTyxLQUFLLENBQUMsR0FBRyxxQ0FBcUM7QUFDL0Q7QUFBQSxVQUNFLE9BQU8sS0FBSyxDQUFDLEVBQUUsTUFBTSxJQUFJLENBQUMsU0FBUyxLQUFLLFFBQVE7QUFBQSxVQUNoRDtBQUFBLFFBQ0Y7QUFDQSxjQUFNLFFBQVEsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUM3QixtQkFBVyxDQUFDLFFBQVEsT0FBTyxLQUFLLE9BQU8sUUFBUSxPQUFPLFFBQVEsR0FBRztBQUMvRCxjQUFJLENBQUMsTUFBTSxNQUFNLEtBQUssTUFBTSxNQUFNLEVBQUUsVUFBVSxLQUFLLE1BQU0sTUFBTSxFQUFFLFVBQVU7QUFDekUsa0JBQU0sSUFBSTtBQUFBLGNBQ1IsR0FBRyxNQUFNLGFBQWEsT0FBTyxNQUFNLE1BQU0sR0FBRyxXQUFXLFNBQVMsQ0FBQyxjQUFjLE9BQU8sT0FBTyxDQUFDO0FBQUEsWUFDaEc7QUFBQSxRQUNKO0FBQUEsTUFDRixVQUFFO0FBQ0EsZUFBTyxXQUFXLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsTUFDcEQ7QUFBQSxJQUNGLFdBQVcsU0FBUyxjQUFjO0FBQ2hDLFlBQU0sVUFBVSxLQUFLLFFBQVEsR0FBRyxHQUFHLENBQUMsMkJBQTJCLENBQUM7QUFDaEUsWUFBTSxLQUFLLEtBQUssUUFBUSxHQUFHLENBQUM7QUFDNUIsWUFBTSxVQUFVLEtBQUssUUFBUSxHQUFHLEdBQUcsQ0FBQyw2QkFBNkIsOEJBQThCLENBQUM7QUFDaEcsWUFBTSxLQUFLLEtBQUssUUFBUSxHQUFHLENBQUM7QUFBQSxJQUM5QixPQUFPO0FBQ0wsWUFBTSxJQUFJLE1BQU0seUZBQXlGO0FBQUEsSUFDM0c7QUFBQSxFQUNGLENBQUM7QUFDSDsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL25hdGl2ZS1jLWNoZWNrcy5tanMifQ==
