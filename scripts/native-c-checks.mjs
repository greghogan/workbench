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
  await withEngineeringRun(builds, "native-check", async (job) => {
    const managed = process.env.WORKBENCH_MANAGED_COMPILER === "1";
    const useVcpkg = !managed && existsSync(join(root, "vcpkg.json"));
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkaXJuYW1lLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGF0aFRvRmlsZVVSTCB9IGZyb20gXCJub2RlOnVybFwiO1xuXG5pbXBvcnQge1xuICBjb21waWxlckNhdGFsb2csXG4gIGlzQ29tcGlsZXJGYW1pbHksXG4gIHR5cGUgQ29tcGlsZXJGYW1pbHksXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jb21waWxlci1jYXRhbG9nLm1qc1wiO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0aXZlQ2hlY2tzKGxhbmd1YWdlOiBcImNcIiB8IFwiY3BwXCIsIGRpc3RyaWJ1dGlvbjogc3RyaW5nLCByb2xlOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYy5uYXRpdmUocHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IHsgY3B1QnVkZ2V0IH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY3B1LWJ1ZGdldC5tanNcIikpLmhyZWZcbiAgKSkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpO1xuXG4gIGNvbnN0IHsgZW1pdENoZWNrRGV0YWlsIH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jaGVjay1kZXRhaWwtZGF0YS5tanNcIik7XG4gIGNvbnN0IGNvbmZpZ3VyZWRCdWlsZHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQlVJTERfRElSO1xuICBpZiAoIWNvbmZpZ3VyZWRCdWlsZHMpIHRocm93IG5ldyBFcnJvcihcInVzZSBXb3JrYmVuY2ggY2hlY2tzIG9yIGEgY29uZmlndXJlZCBXb3JrYmVuY2ggc2hlbGwgZm9yIG5hdGl2ZSBidWlsZHNcIik7XG4gIGNvbnN0IGJ1aWxkcyA9IGNvbmZpZ3VyZWRCdWlsZHM7XG4gIGNvbnN0IGRlYnVnID0gam9pbihidWlsZHMsIFwiZGVidWdcIik7XG4gIGNvbnN0IHBvbGljeSA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKFwid29ya2JlbmNoL3F1YWxpdHkuanNvblwiLCBcInV0ZjhcIikpIGFzIHtcbiAgICBjbWFrZT86IENNYWtlVGFyZ2V0U2VsZWN0aW9uO1xuICAgIHNsb3dfdGVzdF9zZWNvbmRzOiBudW1iZXI7XG4gICAgY292ZXJhZ2U6IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG4gIH07XG4gIGZ1bmN0aW9uIHJlbGVhc2VCaW5hcnkoYnVpbGQ6IHN0cmluZykge1xuICAgIGNvbnN0IFtiaW5hcnldID0gY21ha2VUYXJnZXRPdXRwdXRzKGJ1aWxkLCBcInJlbGVhc2VcIiwgcG9saWN5LmNtYWtlKTtcbiAgICBhc3NlcnQub2soYmluYXJ5KTtcbiAgICByZXR1cm4gYmluYXJ5O1xuICB9XG4gIGNvbnN0IHJlcXVlc3RlZENvbXBpbGVyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSID8/IFwiY2xhbmdcIjtcbiAgaWYgKCFpc0NvbXBpbGVyRmFtaWx5KHJlcXVlc3RlZENvbXBpbGVyKSkgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IGEgZGVjbGFyZWQgbmF0aXZlIGNvbXBpbGVyXCIpO1xuICBjb25zdCBzZWxlY3RlZENvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHJlcXVlc3RlZENvbXBpbGVyO1xuICBpZiAoXG4gICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmXG4gICAgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIgJiZcbiAgICByb2xlICE9PSBcImZvcm1hdFwiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXQtd3JpdGVcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIlxuICApIHtcbiAgICBjb25zdCB7IHJ1bldpbmRvd3NVdGY4Q29uc29sZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvd2luZG93cy11dGY4LWNvbnNvbGUubWpzXCIpO1xuICAgIGF3YWl0IHJ1bldpbmRvd3NVdGY4Q29uc29sZShwcm9jZXNzLmFyZ3Yuc2xpY2UoMSksIGJ1aWxkcyk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGF3YWl0IHdpdGhFbmdpbmVlcmluZ1J1bihidWlsZHMsIFwibmF0aXZlLWNoZWNrXCIsIGFzeW5jIChqb2IpID0+IHtcbiAgICBjb25zdCBtYW5hZ2VkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfQ09NUElMRVIgPT09IFwiMVwiO1xuICAgIGNvbnN0IHVzZVZjcGtnID0gIW1hbmFnZWQgJiYgZXhpc3RzU3luYyhqb2luKHJvb3QsIFwidmNwa2cuanNvblwiKSk7XG4gICAgY29uc3QgcGFyYWxsZWxpc20gPSBTdHJpbmcoY3B1QnVkZ2V0KCkpO1xuICAgIHByb2Nlc3MuZW52LkNURVNUX1BBUkFMTEVMX0xFVkVMID0gcGFyYWxsZWxpc207XG4gICAgY29uc3QgcnVuID0gKFxuICAgICAgY29tbWFuZDogc3RyaW5nLFxuICAgICAgYXJnczogc3RyaW5nW10gPSBbXSxcbiAgICAgIG9wdGlvbnM6IEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgJiB7IHN0ZGlvPzogXCJwaXBlXCIgfSA9IHt9LFxuICAgICkgPT4ge1xuICAgICAgY29uc3QgYXV0aCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9KT0JTRVJWRVJfQVVUSDtcbiAgICAgIGlmIChhdXRoICYmIGNvbW1hbmQgPT09IFwiY21ha2VcIiAmJiBhcmdzWzBdID09PSBcIi0tYnVpbGRcIikge1xuICAgICAgICBjb25zdCBlbnYgPSB7IC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudikgfTtcbiAgICAgICAgZW52Lk1BS0VGTEFHUyA9IGAke2Vudi5NQUtFRkxBR1MgPz8gXCJcIn0gLWogLS1qb2JzZXJ2ZXItYXV0aD0ke2F1dGh9YC50cmltKCk7XG4gICAgICAgIGRlbGV0ZSBlbnYuQ01BS0VfQlVJTERfUEFSQUxMRUxfTEVWRUw7XG4gICAgICAgIGNvbnN0IGV4cGxpY2l0ID0gYXJncy5pbmRleE9mKFwiLS1wYXJhbGxlbFwiKTtcbiAgICAgICAgaWYgKGV4cGxpY2l0ICE9PSAtMSkgYXJncyA9IFsuLi5hcmdzLnNsaWNlKDAsIGV4cGxpY2l0KSwgLi4uYXJncy5zbGljZShleHBsaWNpdCArIDIpXTtcbiAgICAgICAgb3B0aW9ucyA9IHsgLi4ub3B0aW9ucywgZW52IH07XG4gICAgICB9XG4gICAgICByZXR1cm4gam9iLnJ1bihjb21tYW5kLCBhcmdzLCB7IGN3ZDogcm9vdCwgLi4ub3B0aW9ucywgY2FwdHVyZTogb3B0aW9ucy5zdGRpbyA9PT0gXCJwaXBlXCIgfSk7XG4gICAgfTtcbiAgICBmdW5jdGlvbiBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhkaXJlY3Rvcnk6IHN0cmluZykge1xuICAgICAgY29uc3QgYnVpbGR0cmVlcyA9IGpvaW4oZGlyZWN0b3J5LCBcImJ0XCIpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3Qgb3V0cHV0ID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIFwiY21ha2VcIiwgcmVsYXRpdmUoYnVpbGRzLCBkaXJlY3RvcnkpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIikpO1xuICAgICAgICBjb25zdCBwb3J0TG9ncyA9IGV4aXN0c1N5bmMoYnVpbGR0cmVlcylcbiAgICAgICAgICA/IGZpbGVzKGJ1aWxkdHJlZXMpLmZpbHRlcigocGF0aCkgPT4gcGF0aC5lbmRzV2l0aChcIi5sb2dcIikgJiYgbHN0YXRTeW5jKHBhdGgpLmlzRmlsZSgpKVxuICAgICAgICAgIDogW107XG4gICAgICAgIGZvciAoY29uc3QgcGF0aCBvZiBwb3J0TG9ncykge1xuICAgICAgICAgIGNvbnN0IGRlc3RpbmF0aW9uID0gam9pbihvdXRwdXQsIFwidmNwa2dfYnVpbGR0cmVlc1wiLCByZWxhdGl2ZShidWlsZHRyZWVzLCBwYXRoKSk7XG4gICAgICAgICAgbWtkaXJTeW5jKGpvaW4oZGVzdGluYXRpb24sIFwiLi5cIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhwYXRoLCBkZXN0aW5hdGlvbik7XG4gICAgICAgICAgaWYgKC8tKG91dHxlcnIpXFwubG9nJC8udGVzdChwYXRoKSlcbiAgICAgICAgICAgIGNvbnNvbGUuZXJyb3IoYCR7cGF0aH1cXG4ke3JlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWApO1xuICAgICAgICB9XG4gICAgICAgIC8vIENvbXBpbGVyIGRldGVjdGlvbiBjYW4gc3VjY2VlZCBiZWZvcmUgYSBkZXBlbmRlbmN5IGZhaWxzLiBQcmVzZXJ2ZSB0aGUgbWFuaWZlc3QncyBhY3R1YWwgZXJyb3IsXG4gICAgICAgIC8vIGFuZCBwcmludCBpdCBsYXN0IHNvIGJvdW5kZWQgdGVybWluYWwgZXhjZXJwdHMgcmV0YWluIHRoZSBjYXVzZSByYXRoZXIgdGhhbiBjb21waWxlciB3YXJuaW5ncy5cbiAgICAgICAgY29uc3QgbWFuaWZlc3QgPSBqb2luKGRpcmVjdG9yeSwgXCJ2Y3BrZy1tYW5pZmVzdC1pbnN0YWxsLmxvZ1wiKTtcbiAgICAgICAgaWYgKGV4aXN0c1N5bmMobWFuaWZlc3QpICYmIGxzdGF0U3luYyhtYW5pZmVzdCkuaXNGaWxlKCkpIHtcbiAgICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgICBjb3B5RmlsZVN5bmMobWFuaWZlc3QsIGpvaW4ob3V0cHV0LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpKTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgLy8gY29kZXFsW2pzL2ZpbGUtc3lzdGVtLXJhY2VdIFRoaXMgaXMgYSByZWFkLW9ubHkgZGlhZ25vc3RpYyBmcm9tIHRoZSBvd25lZCBidWlsZCBkaXJlY3Rvcnk7IHRoZSBjaGVjayBncmFudHMgbm8gcGVybWlzc2lvbiB0byBtb2RpZnkgaXQuXG4gICAgICAgICAgICBgJHttYW5pZmVzdH1cXG4ke3JlYWRGaWxlU3luYyhtYW5pZmVzdCwgXCJ1dGY4XCIpLnNsaWNlKC04MTkyKS5zcGxpdCgvXFxyP1xcbi8pLnNsaWNlKC00MCkuam9pbihcIlxcblwiKX1gLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHBvcnRMb2dzLmxlbmd0aCB8fCBleGlzdHNTeW5jKG1hbmlmZXN0KSkgY29uc29sZS5lcnJvcihgQ01ha2UgZmFpbHVyZSBsb2dzOiAke291dHB1dH1gKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNvbnNvbGUuZXJyb3IoYENvdWxkIG5vdCByZXRhaW4gQ01ha2UgZmFpbHVyZSBsb2dzOiAke1N0cmluZyhlcnJvcil9YCk7XG4gICAgICB9XG4gICAgfVxuICAgIGZ1bmN0aW9uIGZpbGVzKGRpcmVjdG9yeTogc3RyaW5nKTogc3RyaW5nW10ge1xuICAgICAgcmV0dXJuIHJlYWRkaXJTeW5jKGRpcmVjdG9yeSwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgICAgICBlbnRyeS5pc0RpcmVjdG9yeSgpID8gZmlsZXMoam9pbihkaXJlY3RvcnksIGVudHJ5Lm5hbWUpKSA6IFtqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSldLFxuICAgICAgKTtcbiAgICB9XG4gICAgY29uc3Qgc291cmNlcyA9IFtcInNyY1wiLCBcImluY2x1ZGVcIiwgXCJ0ZXN0c1wiXVxuICAgICAgLmZpbHRlcigoZGlyKSA9PiBleGlzdHNTeW5jKGRpcikpXG4gICAgICAuZmxhdE1hcChmaWxlcylcbiAgICAgIC5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcHxofGhwcCkkLy50ZXN0KGZpbGUpKTtcbiAgICBmdW5jdGlvbiBjb21waWxlckFyZ3VtZW50cyhjb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSBzZWxlY3RlZENvbXBpbGVyKSB7XG4gICAgICBjb25zdCBleGVjdXRhYmxlID1cbiAgICAgICAgY29tcGlsZXIgPT09IHNlbGVjdGVkQ29tcGlsZXIgPyBwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DQ1wiIDogXCJXT1JLQkVOQ0hfQ1hYXCJdIDogdW5kZWZpbmVkO1xuICAgICAgcmV0dXJuIFtcbiAgICAgICAgYC1EQ01BS0VfJHtsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCJ9X0NPTVBJTEVSPSR7ZXhlY3V0YWJsZSA/PyBjb21waWxlckNhdGFsb2dbY29tcGlsZXJdLmV4ZWN1dGFibGVzW2xhbmd1YWdlXX1gLFxuICAgICAgXTtcbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gY29uZmlndXJlKFxuICAgICAgZGlyZWN0b3J5OiBzdHJpbmcsXG4gICAgICBvcHRpb25zOiBzdHJpbmdbXSA9IFtdLFxuICAgICAgY29tcGlsZXI6IENvbXBpbGVyRmFtaWx5ID0gc2VsZWN0ZWRDb21waWxlcixcbiAgICAgIHNvdXJjZSA9IHJvb3QsXG4gICAgKSB7XG4gICAgICByZXF1ZXN0Q01ha2VUYXJnZXRzKGRpcmVjdG9yeSk7XG4gICAgICBpZiAodXNlVmNwa2cpIHtcbiAgICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICBcInZjcGtnLXByZXBhcmVcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgICBcIi0tY29tcGlsZXJcIixcbiAgICAgICAgICBjb21waWxlcixcbiAgICAgICAgICAuLi4ob3B0aW9ucy5pbmNsdWRlcyhcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIikgPyBbXCItLXNhbml0aXplcnNcIl0gOiBbXSksXG4gICAgICAgIF0pO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19ESVNBQkxFX01FVFJJQ1MgPSBcIjFcIjtcbiAgICAgICAgcHJvY2Vzcy5lbnYuVkNQS0dfRk9SQ0VfU1lTVEVNX0JJTkFSSUVTID0gXCIxXCI7XG4gICAgICAgIGRlbGV0ZSBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9ET1dOTE9BREVEX0JJTkFSSUVTO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19NQVhfQ09OQ1VSUkVOQ1kgPSBwYXJhbGxlbGlzbTtcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgc291cmNlLFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiLFxuICAgICAgICAgIC4uLihzb3VyY2UgPT09IHJvb3RcbiAgICAgICAgICAgID8gW1xuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPW9mZlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T0ZGXCIsXG4gICAgICAgICAgICAgICAgXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9GRlwiLFxuICAgICAgICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PRkZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX1BHTz1vZmZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PRkZcIixcbiAgICAgICAgICAgICAgICBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PRkZcIixcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfRkFNSUxZPSR7Y29tcGlsZXJ9YCxcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfQ09NUElMRVJfTUlOSU1VTT0ke2NvbXBpbGVyID09PSBzZWxlY3RlZENvbXBpbGVyID8gKHByb2Nlc3MuZW52LldPUktCRU5DSF9DT01QSUxFUl9NSU5JTVVNID8/IFwiXCIpIDogXCJcIn1gLFxuICAgICAgICAgICAgICBdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4odXNlVmNwa2dcbiAgICAgICAgICAgID8gW2AtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihkaXJlY3RvcnksIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWBdXG4gICAgICAgICAgICA6IGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyKSksXG4gICAgICAgICAgLi4uKHNvdXJjZSA9PT0gcm9vdCAmJlxuICAgICAgICAgIChwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz9cbiAgICAgICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRClcbiAgICAgICAgICAgID8gW1xuICAgICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRD0ke3Byb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NfU1RBTkRBUkRcIiA6IFwiV09SS0JFTkNIX0NYWF9TVEFOREFSRFwiXSA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQgPz8gXCJcIn1gLFxuICAgICAgICAgICAgICBdXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4ocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIG9wdGlvbnMuaW5jbHVkZXMoXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIpXG4gICAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxXaXRoRGViSW5mb1wiXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhkaXJlY3RvcnkpO1xuICAgICAgICB0aHJvdyBlcnJvcjtcbiAgICAgIH1cbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gdGVzdChkaXJlY3Rvcnk6IHN0cmluZywgcHJvZmlsZXM/OiBzdHJpbmcpIHtcbiAgICAgIG1rZGlyU3luYyhcImNvdmVyYWdlXCIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29uc3QgcmVzdWx0cyA9IGpvaW4ocm9vdCwgXCJjb3ZlcmFnZVwiLCBgdGVzdHMtJHtkaXJlY3Rvcnkuc2xpY2UoYnVpbGRzLmxlbmd0aCArIDEpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIil9LnhtbGApO1xuICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBkaXJlY3RvcnksIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgYXdhaXQgcnVuKFxuICAgICAgICBcImN0ZXN0XCIsXG4gICAgICAgIFtcIi0tdGVzdC1kaXJcIiwgZGlyZWN0b3J5LCBcIi0tb3V0cHV0LW9uLWZhaWx1cmVcIiwgXCItLW5vLXRlc3RzPWVycm9yXCIsIFwiLS1vdXRwdXQtanVuaXRcIiwgcmVzdWx0c10sXG4gICAgICAgIHtcbiAgICAgICAgICBlbnY6IHsgLi4ucHJvY2Vzcy5lbnYsIC4uLihwcm9maWxlcyA/IHsgTExWTV9QUk9GSUxFX0ZJTEU6IGpvaW4ocHJvZmlsZXMsIFwiJXAtJW0ucHJvZnJhd1wiKSB9IDoge30pIH0sXG4gICAgICAgIH0sXG4gICAgICApO1xuICAgICAgY29uc3QgcmVwb3J0ID0gcmVhZEZpbGVTeW5jKHJlc3VsdHMsIFwidXRmOFwiKTtcbiAgICAgIGZvciAoY29uc3QgbWF0Y2ggb2YgcmVwb3J0Lm1hdGNoQWxsKC88dGVzdGNhc2VcXGIoW14+XSspPi9nKSkge1xuICAgICAgICBhc3NlcnQub2sobWF0Y2hbMV0sIFwiTWlzc2luZyB0ZXN0Y2FzZSBhdHRyaWJ1dGVzXCIpO1xuICAgICAgICBjb25zdCBuYW1lID0gL1xcYm5hbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdO1xuICAgICAgICBjb25zdCBlbGFwc2VkID0gTnVtYmVyKC9cXGJ0aW1lPVwiKFteXCJdKylcIi8uZXhlYyhtYXRjaFsxXSk/LlsxXSk7XG4gICAgICAgIGlmIChyb2xlICE9PSBcImNvdmVyYWdlXCIgJiYgZWxhcHNlZCA+IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcykge1xuICAgICAgICAgIGVtaXRDaGVja0RldGFpbCh7XG4gICAgICAgICAgICB2ZXJzaW9uOiAxLFxuICAgICAgICAgICAga2luZDogXCJzbG93XCIsXG4gICAgICAgICAgICBzY29wZTogXCJ0ZXN0XCIsXG4gICAgICAgICAgICBuYW1lOiBTdHJpbmcobmFtZSksXG4gICAgICAgICAgICBlbGFwc2VkU2Vjb25kczogZWxhcHNlZCxcbiAgICAgICAgICAgIHRocmVzaG9sZFNlY29uZHM6IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgYFNMT1cgdGVzdCAke1N0cmluZyhuYW1lKX06ICR7U3RyaW5nKGVsYXBzZWQpfXMgKHNvZnQgY2FwICR7U3RyaW5nKHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyl9czsgYWR2aXNvcnkgb25seSlgLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCB0ZXN0KGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSByZWxlYXNlQmluYXJ5KGRpcmVjdG9yeSk7XG4gICAgICBhd2FpdCB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoZGlybmFtZShiaW5hcnkpKTtcbiAgICAgIHJldHVybiBiaW5hcnk7XG4gICAgfVxuXG4gICAgYXN5bmMgZnVuY3Rpb24gdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICBqb2luKHJvb3QsIHBvbGljeS5jbWFrZT8ucmVsZWFzZV92ZXJpZmllciA/PyBcInNjcmlwdHMvcmVsZWFzZS12ZXJpZnkubWpzXCIpLFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICBdKTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiByZWplY3RMdG8obmFtZTogc3RyaW5nLCBvcHRpb25zOiBzdHJpbmdbXSwgZGlhZ25vc3RpYzogUmVnRXhwKSB7XG4gICAgICAvLyBSZXVzZSB0aGUgdmVyaWZpZWQgb2ZmLW1vZGUgZGVwZW5kZW5jeSBpbnN0YWxsYXRpb24sIHdpdGhvdXQgcmVpbnN0YWxsaW5nIGRlcGVuZGVuY2llcy5cbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgXCIuXCIsXG4gICAgICAgICAgXCItQlwiLFxuICAgICAgICAgIGpvaW4oYnVpbGRzLCBgbHRvLXJlamVjdC0ke25hbWV9YCksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICAuLi4oIXVzZVZjcGtnXG4gICAgICAgICAgICA/IGNvbXBpbGVyQXJndW1lbnRzKClcbiAgICAgICAgICAgIDogW1xuICAgICAgICAgICAgICAgIGAtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihidWlsZHMsIFwibHRvLW9mZlwiLCBcIndvcmtiZW5jaC12Y3BrZy5jbWFrZVwiKX1gLFxuICAgICAgICAgICAgICAgIFwiLURWQ1BLR19NQU5JRkVTVF9JTlNUQUxMPU9GRlwiLFxuICAgICAgICAgICAgICBdKSxcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9MVE89ZnVsbFwiLFxuICAgICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIF0sXG4gICAgICAgIHsgY2FwdHVyZTogdHJ1ZSwgY3dkOiByb290IH0sXG4gICAgICApO1xuICAgICAgY29uc3Qgb3V0cHV0ID0gYCR7cmVzdWx0LnN0ZG91dH0ke3Jlc3VsdC5zdGRlcnJ9YDtcbiAgICAgIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyA9PT0gbnVsbCB8fCByZXN1bHQuc3RhdHVzID09PSAwIHx8ICFkaWFnbm9zdGljLnRlc3Qob3V0cHV0KSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBFeHBlY3RlZCBMVE8gcmVqZWN0aW9uIGZvciAke25hbWV9OiAke3Jlc3VsdC5lcnJvciA/PyBvdXRwdXR9YCk7XG4gICAgICBjb25zb2xlLmxvZyhgVmVyaWZpZWQgTFRPIHJlamVjdGlvbjogJHtuYW1lfWApO1xuICAgIH1cblxuICAgIGlmIChyb2xlID09PSBcInJlbGVhc2UtdmVyaWZ5XCIpIHtcbiAgICAgIGF3YWl0IHZlcmlmeUJpbmFyeURpcmVjdG9yeShyZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUX0RJUiA/PyBcImRpc3RcIikpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJhY3F1aXJlLW1hbmlmZXN0XCIgJiYgdXNlVmNwa2cpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBcImRlcGVuZGVuY3ktbWFuaWZlc3RcIik7XG4gICAgICBjb25zdCBzb3VyY2UgPSBqb2luKGRpcmVjdG9yeSwgXCJzb3VyY2VcIik7XG4gICAgICBta2RpclN5bmMoc291cmNlLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIHdyaXRlRmlsZVN5bmMoXG4gICAgICAgIGpvaW4oc291cmNlLCBcIkNNYWtlTGlzdHMudHh0XCIpLFxuICAgICAgICBgY21ha2VfbWluaW11bV9yZXF1aXJlZChWRVJTSU9OIDMuMjIpXFxucHJvamVjdCh3b3JrYmVuY2hfZGVwZW5kZW5jaWVzIExBTkdVQUdFUyAke2xhbmd1YWdlID09PSBcImNcIiA/IFwiQ1wiIDogXCJDWFhcIn0pXFxuYCxcbiAgICAgICk7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbYC1EVkNQS0dfTUFOSUZFU1RfRElSPSR7cm9vdH1gXSwgc2VsZWN0ZWRDb21waWxlciwgc291cmNlKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiYWNxdWlyZVwiIHx8IHJvbGUgPT09IFwiYWNxdWlyZS1tYW5pZmVzdFwiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwiZGVwZW5kZW5jeS1wcmVwYXJhdGlvblwiKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImZvcm1hdFwiIHx8IHJvbGUgPT09IFwiZm9ybWF0LXdyaXRlXCIpIHtcbiAgICAgIGF3YWl0IHJ1bihcImNsYW5nLWZvcm1hdFwiLCBbLi4uKHJvbGUgPT09IFwiZm9ybWF0XCIgPyBbXCItLWRyeS1ydW5cIiwgXCItLVdlcnJvclwiXSA6IFtcIi1pXCJdKSwgLi4uc291cmNlc10pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJsaW50XCIpIHtcbiAgICAgIGF3YWl0IHJ1bihcImNsYW5nLXRpZHlcIiwgW1wiLS12ZXJpZnktY29uZmlnXCJdKTtcbiAgICAgIGNvbnN0IGFuYWx5c2lzID0gc2VsZWN0ZWRDb21waWxlciA9PT0gXCJjbGFuZ1wiID8gZGVidWcgOiBqb2luKGJ1aWxkcywgXCJhbmFseXNpcy1jbGFuZ1wiKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShhbmFseXNpcywgW10sIFwiY2xhbmdcIik7XG4gICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFuYWx5c2lzLCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMuZmlsdGVyKChmaWxlKSA9PiAvXFwuKD86Y3xjcHApJC8udGVzdChmaWxlKSkpXG4gICAgICAgIGF3YWl0IHJ1bihcImNsYW5nLXRpZHlcIiwgW1wiLXBcIiwgYW5hbHlzaXMsIHNvdXJjZV0pO1xuICAgICAgaWYgKChzZWxlY3RlZENvbXBpbGVyID09PSBcImdjY1wiICYmIGxhbmd1YWdlID09PSBcImNcIikgfHwgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIpIHtcbiAgICAgICAgY29uc3QgYWRkaXRpb25hbCA9IGpvaW4oYnVpbGRzLCBgYW5hbHlzaXMtJHtzZWxlY3RlZENvbXBpbGVyfWApO1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoYWRkaXRpb25hbCwgW1wiLURXT1JLQkVOQ0hfU1RBVElDX0FOQUxZU0lTPU9OXCJdKTtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBhZGRpdGlvbmFsLCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwicGdvXCIpIHtcbiAgICAgIGNvbnN0IHJlamVjdGlvbiA9IGpvaW4oam9iLmRpcmVjdG9yeSwgXCJvcHRpbWl6YXRpb24tY29udHJhY3RcIik7XG4gICAgICBta2RpclN5bmMocmVqZWN0aW9uKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvcHlGaWxlU3luYyhqb2luKHJvb3QsIFwiY21ha2UvV29ya2JlbmNoT3B0aW1pemF0aW9uLmNtYWtlXCIpLCBqb2luKHJlamVjdGlvbiwgXCJvcHRpbWl6YXRpb24uY21ha2VcIikpO1xuICAgICAgICBjb25zdCBjbWFrZUxhbmd1YWdlID0gbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJDXCIgOiBcIkNYWFwiO1xuICAgICAgICB3cml0ZUZpbGVTeW5jKFxuICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBcIkNNYWtlTGlzdHMudHh0XCIpLFxuICAgICAgICAgIGBjbWFrZV9taW5pbXVtX3JlcXVpcmVkKFZFUlNJT04gMy4yNSlcXG5wcm9qZWN0KE9wdGltaXphdGlvbiBMQU5HVUFHRVMgJHtjbWFrZUxhbmd1YWdlfSlcXG5pbmNsdWRlKG9wdGltaXphdGlvbi5jbWFrZSlcXG53b3JrYmVuY2hfb3B0aW1pemF0aW9uKCR7Y21ha2VMYW5ndWFnZX0pXFxuYCxcbiAgICAgICAgKTtcbiAgICAgICAgY29uc3QgY2FzZXM6IFtzdHJpbmcsIHN0cmluZ1tdLCBSZWdFeHBdW10gPSBbXG4gICAgICAgICAgW1wiaW52YWxpZC1tb2RlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz1pbnZhbGlkXCJdLCAvbXVzdCBzZWxlY3Qgb2ZmLCBnZW5lcmF0ZSwgb3IgdXNlL10sXG4gICAgICAgICAgW1wibWlzc2luZy1wcm9maWxlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz11c2VcIl0sIC9QR08gcHJvZmlsZXM/ICg/OmlzfGFyZSkgbWlzc2luZy9dLFxuICAgICAgICAgIFtcIm1peGVkLWNvdmVyYWdlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz1nZW5lcmF0ZVwiLCBcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCAvd2l0aG91dCBjb3ZlcmFnZSBvciBzYW5pdGl6ZXJzL10sXG4gICAgICAgIF07XG4gICAgICAgIGZvciAoY29uc3QgW25hbWUsIGZsYWdzLCBtZXNzYWdlXSBvZiBjYXNlcykge1xuICAgICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICAgICAgXCJjbWFrZVwiLFxuICAgICAgICAgICAgW1xuICAgICAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgICAgIHJlamVjdGlvbixcbiAgICAgICAgICAgICAgXCItQlwiLFxuICAgICAgICAgICAgICBqb2luKHJlamVjdGlvbiwgbmFtZSksXG4gICAgICAgICAgICAgIFwiLUdcIixcbiAgICAgICAgICAgICAgXCJOaW5qYVwiLFxuICAgICAgICAgICAgICAuLi5jb21waWxlckFyZ3VtZW50cygpLFxuICAgICAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsXG4gICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9QR09fRElSRUNUT1JZPSR7am9pbihyZWplY3Rpb24sIFwicHJvZmlsZXNcIil9YCxcbiAgICAgICAgICAgICAgLi4uZmxhZ3MsXG4gICAgICAgICAgICBdLFxuICAgICAgICAgICAgeyBjYXB0dXJlOiB0cnVlLCBjd2Q6IHJvb3QgfSxcbiAgICAgICAgICApO1xuICAgICAgICAgIGFzc2VydC5vayhcbiAgICAgICAgICAgICFyZXN1bHQuZXJyb3IgJiZcbiAgICAgICAgICAgICAgcmVzdWx0LnN0YXR1cyAhPT0gbnVsbCAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSAwICYmXG4gICAgICAgICAgICAgIG1lc3NhZ2UudGVzdChyZXN1bHQuc3Rkb3V0ICsgcmVzdWx0LnN0ZGVyciksXG4gICAgICAgICAgICBgUEdPICR7bmFtZX0gbXVzdCBmYWlsIHdpdGggYSB1c2VmdWwgZGlhZ25vc3RpYzogJHtTdHJpbmcocmVzdWx0LmVycm9yID8/IHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKX1gLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHJtU3luYyhyZWplY3Rpb24sIHsgZm9yY2U6IHRydWUsIHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgeyBuYXRpdmVQR08gfSA9IGF3YWl0IGltcG9ydChcIi4vbmF0aXZlLXBnby5tanNcIik7XG4gICAgICBhd2FpdCBuYXRpdmVQR08oe1xuICAgICAgICBidWlsZHMsXG4gICAgICAgIGxhbmd1YWdlLFxuICAgICAgICBjb21waWxlcjogc2VsZWN0ZWRDb21waWxlcixcbiAgICAgICAgY29uZmlndXJlLFxuICAgICAgICB0ZXN0LFxuICAgICAgICB2ZXJpZnk6IHZlcmlmeVJlbGVhc2UsXG4gICAgICAgIHZlcmlmeUJpbmFyeURpcmVjdG9yeSxcbiAgICAgICAgcmVsZWFzZUJpbmFyeSxcbiAgICAgICAgcnVuLFxuICAgICAgICBqb2IsXG4gICAgICB9KTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiaGFyZGVuaW5nXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBcImhhcmRlbmVkXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgXCItRFdPUktCRU5DSF9IQVJERU5JTkc9T05cIl0pO1xuICAgICAgY29uc3QgYmluYXJ5ID0gYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgY29uc3QgeyBpbnNwZWN0SGFyZGVuaW5nIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2V4ZWN1dGFibGUtaGFyZGVuaW5nLm1qc1wiKTtcbiAgICAgIGNvbnNvbGUubG9nKEpTT04uc3RyaW5naWZ5KGluc3BlY3RIYXJkZW5pbmcocmVhZEZpbGVTeW5jKGJpbmFyeSkpKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImJ1aWxkXCIgfHwgcm9sZSA9PT0gXCJkb2NzXCIgfHwgcm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IHJvbGUgPT09IFwicmVsZWFzZVwiID8gam9pbihidWlsZHMsIFwicmVsZWFzZVwiKSA6IGRlYnVnO1xuICAgICAgYXdhaXQgY29uZmlndXJlKFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgIHJvbGUgPT09IFwicmVsZWFzZVwiXG4gICAgICAgICAgPyBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBgLURXT1JLQkVOQ0hfTFRPPSR7cHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xUTyA/PyBcIm9mZlwifWBdXG4gICAgICAgICAgOiBbXSxcbiAgICAgICk7XG4gICAgICBpZiAocm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgICAgY29uc3QgYmluYXJ5ID0gYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgICBjb25zdCBvdXRwdXQgPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX09VVFBVVCA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVF9ESVIgPz8gXCJkaXN0XCIpO1xuICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgY29weUZpbGVTeW5jKGJpbmFyeSwgam9pbihvdXRwdXQsIGJhc2VuYW1lKGJpbmFyeSkpKTtcbiAgICAgICAgY29weUZpbGVTeW5jKFwiTElDRU5TRVwiLCBqb2luKG91dHB1dCwgXCJMSUNFTlNFXCIpKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgZGlyZWN0b3J5LCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgICAgaWYgKHJvbGUgPT09IFwiZG9jc1wiKVxuICAgICAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwiZG9jc1wiLCBcIlJFQURNRS5tZFwiXSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImx0b1wiKSB7XG4gICAgICBmb3IgKGNvbnN0IG1vZGUgb2Ygc2VsZWN0ZWRDb21waWxlciA9PT0gXCJjbGFuZ1wiID8gW1wib2ZmXCIsIFwidGhpblwiLCBcImZ1bGxcIl0gOiBbXCJvZmZcIiwgXCJmdWxsXCJdKSB7XG4gICAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBgbHRvLSR7bW9kZX1gKTtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgYC1EV09SS0JFTkNIX0xUTz0ke21vZGV9YF0pO1xuICAgICAgICBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICB9XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJpbnZhbGlkXCIsIFtcIi1EV09SS0JFTkNIX0xUTz11bmtub3duXCJdLCAvbXVzdCBzZWxlY3Qgb2ZmLCB0aGluLCBvciBmdWxsLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJkZWJ1Z1wiLCBbXCItRENNQUtFX0JVSUxEX1RZUEU9RGVidWdcIl0sIC9zZXBhcmF0ZSBvcHRpbWl6ZWQgc2luZ2xlLWNvbmZpZ3VyYXRpb24gYnVpbGQvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImNvdmVyYWdlXCIsIFtcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCAvc2VwYXJhdGUgTFRPIGJ1aWxkIGZyb20gY292ZXJhZ2UgYW5kIHNhbml0aXplcnMvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcInNhbml0aXplcnNcIiwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSwgL3NlcGFyYXRlIExUTyBidWlsZCBmcm9tIGNvdmVyYWdlIGFuZCBzYW5pdGl6ZXJzLyk7XG4gICAgICBpZiAoc2VsZWN0ZWRDb21waWxlciAhPT0gXCJjbGFuZ1wiKVxuICAgICAgICBhd2FpdCByZWplY3RMdG8oXCJ0aGluXCIsIFtcIi1EV09SS0JFTkNIX0xUTz10aGluXCJdLCAvZG9lcyBub3Qgc3VwcG9ydCB0aGUgcmVxdWVzdGVkIExUTyBtb2RlLyk7XG4gICAgICBlbHNlIGF3YWl0IHJlamVjdEx0byhcInRvb2wtdmVyc2lvblwiLCBbYC1EbHRvX2xpbmtlcj0ke3Byb2Nlc3MuZXhlY1BhdGh9YF0sIC9tdXN0XFxzK21hdGNoXFxzK0NsYW5nLyk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInRlc3RcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRlYnVnKTtcbiAgICAgIGF3YWl0IHRlc3QoZGVidWcpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJjb3ZlcmFnZVwiKSB7XG4gICAgICBjb25zdCB7IG5hdGl2ZUNvdmVyYWdlU291cmNlcywgYXNzZXJ0TmF0aXZlQ292ZXJhZ2VTY29wZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtY292ZXJhZ2UubWpzXCIpO1xuICAgICAgaWYgKGV4aXN0c1N5bmMoXCJjb3ZlcmFnZVwiKSAmJiBsc3RhdFN5bmMoXCJjb3ZlcmFnZVwiKS5pc1N5bWJvbGljTGluaygpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJjb3ZlcmFnZSBtdXN0IGJlIGEgcmVhbCBkaXJlY3RvcnlcIik7XG4gICAgICBta2RpclN5bmMoXCJjb3ZlcmFnZVwiLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhcImNvdmVyYWdlXCIpKVxuICAgICAgICBpZiAobmFtZSAhPT0gXCJjb3ZlcmFnZS1zdW1tYXJ5Lmpzb25cIikgcm1TeW5jKGpvaW4oXCJjb3ZlcmFnZVwiLCBuYW1lKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgICAgaWYgKHNlbGVjdGVkQ29tcGlsZXIgIT09IFwiY2xhbmdcIikge1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoZGVidWcpO1xuICAgICAgICBhd2FpdCB0ZXN0KGRlYnVnKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGluc3RydW1lbnRlZCA9IGpvaW4oYnVpbGRzLCBcImNvdmVyYWdlXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGluc3RydW1lbnRlZCwgW1wiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIFwiY2xhbmdcIik7XG4gICAgICBjb25zdCB0ZW1wb3JhcnkgPSBta2R0ZW1wU3luYyhqb2luKGluc3RydW1lbnRlZCwgXCJwcm9maWxlcy1cIikpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGVzdChpbnN0cnVtZW50ZWQsIHRlbXBvcmFyeSk7XG4gICAgICAgIGNvbnN0IHByb2ZpbGVzID0gZmlsZXModGVtcG9yYXJ5KS5maWx0ZXIoKGZpbGU6IHN0cmluZykgPT4gZmlsZS5lbmRzV2l0aChcIi5wcm9mcmF3XCIpKTtcbiAgICAgICAgaWYgKCFwcm9maWxlcy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIHByb2R1Y2VkIG5vIGV4ZWN1dGlvbiBwcm9maWxlc1wiKTtcbiAgICAgICAgY29uc3QgbWVyZ2VkID0gam9pbih0ZW1wb3JhcnksIFwibWVyZ2VkLnByb2ZkYXRhXCIpO1xuICAgICAgICBhd2FpdCBydW4oXCJsbHZtLXByb2ZkYXRhXCIsIFtcIm1lcmdlXCIsIFwiLXNwYXJzZVwiLCAuLi5wcm9maWxlcywgXCItb1wiLCBtZXJnZWRdKTtcbiAgICAgICAgY29uc3Qgc291cmNlRmlsZXMgPSBuYXRpdmVDb3ZlcmFnZVNvdXJjZXMoc291cmNlcy5maWx0ZXIoKGZpbGUpID0+ICFmaWxlLnN0YXJ0c1dpdGgoYHRlc3RzJHtzZXB9YCkpKTtcbiAgICAgICAgY29uc3QgY292ZXJhZ2VBcmdzID0gW1xuICAgICAgICAgIC4uLmNtYWtlVGFyZ2V0T3V0cHV0cyhpbnN0cnVtZW50ZWQsIFwiY292ZXJhZ2VcIiwgcG9saWN5LmNtYWtlKS5mbGF0TWFwKChwYXRoLCBpbmRleCkgPT5cbiAgICAgICAgICAgIGluZGV4ID8gW1wiLW9iamVjdFwiLCBwYXRoXSA6IFtwYXRoXSxcbiAgICAgICAgICApLFxuICAgICAgICAgIGAtaW5zdHItcHJvZmlsZT0ke21lcmdlZH1gLFxuICAgICAgICAgIC4uLnNvdXJjZUZpbGVzLFxuICAgICAgICBdO1xuICAgICAgICBhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJyZXBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSk7XG4gICAgICAgIGNvbnN0IHJlcG9ydCA9IEpTT04ucGFyc2UoYXdhaXQgcnVuKFwibGx2bS1jb3ZcIiwgW1wiZXhwb3J0XCIsIC4uLmNvdmVyYWdlQXJnc10sIHsgc3RkaW86IFwicGlwZVwiIH0pKSBhcyB7XG4gICAgICAgICAgZGF0YTogeyBmaWxlczogeyBmaWxlbmFtZTogc3RyaW5nIH1bXTsgdG90YWxzOiBSZWNvcmQ8c3RyaW5nLCB7IGNvdW50OiBudW1iZXI7IHBlcmNlbnQ6IG51bWJlciB9PiB9W107XG4gICAgICAgIH07XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXCJjb3ZlcmFnZS9yZXBvcnQuanNvblwiLCBKU09OLnN0cmluZ2lmeShyZXBvcnQpKTtcbiAgICAgICAgYXNzZXJ0Lm9rKHJlcG9ydC5kYXRhWzBdLCBcIkxMVk0gY292ZXJhZ2UgZGlkIG5vdCByZXBvcnQgdG90YWxzXCIpO1xuICAgICAgICBhc3NlcnROYXRpdmVDb3ZlcmFnZVNjb3BlKFxuICAgICAgICAgIHJlcG9ydC5kYXRhWzBdLmZpbGVzLm1hcCgoZmlsZSkgPT4gZmlsZS5maWxlbmFtZSksXG4gICAgICAgICAgc291cmNlRmlsZXMsXG4gICAgICAgICk7XG4gICAgICAgIGNvbnN0IHRvdGFsID0gcmVwb3J0LmRhdGFbMF0udG90YWxzO1xuICAgICAgICBmb3IgKGNvbnN0IFttZXRyaWMsIG1pbmltdW1dIG9mIE9iamVjdC5lbnRyaWVzKHBvbGljeS5jb3ZlcmFnZSkpIHtcbiAgICAgICAgICBpZiAoIXRvdGFsW21ldHJpY10gfHwgdG90YWxbbWV0cmljXS5jb3VudCA9PT0gMCB8fCB0b3RhbFttZXRyaWNdLnBlcmNlbnQgPCBtaW5pbXVtKVxuICAgICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAgICAgICBgJHttZXRyaWN9IGNvdmVyYWdlICR7U3RyaW5nKHRvdGFsW21ldHJpY10/LnBlcmNlbnQgPz8gXCJtaXNzaW5nXCIpfSUgaXMgYmVsb3cgJHtTdHJpbmcobWluaW11bSl9JWAsXG4gICAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBybVN5bmModGVtcG9yYXJ5LCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInNhbml0aXplcnNcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcImFcIiksIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIl0pO1xuICAgICAgYXdhaXQgdGVzdChqb2luKGJ1aWxkcywgXCJhXCIpKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJwXCIpLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIsIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PTlwiXSk7XG4gICAgICBhd2FpdCB0ZXN0KGpvaW4oYnVpbGRzLCBcInBcIikpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJleHBlY3RlZCBidWlsZCwgcmVsZWFzZSwgZm9ybWF0LCBmb3JtYXQtd3JpdGUsIGxpbnQsIHRlc3QsIGNvdmVyYWdlLCBzYW5pdGl6ZXJzLCBvciBsdG9cIik7XG4gICAgfVxuICB9KTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLE9BQU8sWUFBWTtBQUNuQixTQUFTLG9CQUFvQiwyQkFBc0Q7QUFDbkYsU0FBUywwQkFBMEQ7QUFFbkU7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUNQLFNBQVMsVUFBVSxTQUFTLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFDaEUsU0FBUyxxQkFBcUI7QUFFOUI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLE9BRUs7QUFFUCxlQUFzQixnQkFBZ0IsVUFBdUIsY0FBc0IsTUFBNkI7QUFDOUcsUUFBTSxPQUFPLGFBQWEsT0FBTyxRQUFRLElBQUksQ0FBQztBQUM5QyxRQUFNLEVBQUUsVUFBVSxJQUFLLE1BQU0sT0FDM0IsY0FBYyxLQUFLLGNBQWMsOENBQThDLENBQUMsRUFBRTtBQUdwRixRQUFNLEVBQUUsZ0JBQWdCLElBQUssTUFBTSxPQUNqQyxjQUFjLEtBQUssY0FBYyxxREFBcUQsQ0FBQyxFQUFFO0FBRTNGLFFBQU0sbUJBQW1CLFFBQVEsSUFBSTtBQUNyQyxNQUFJLENBQUMsaUJBQWtCLE9BQU0sSUFBSSxNQUFNLHdFQUF3RTtBQUMvRyxRQUFNLFNBQVM7QUFDZixRQUFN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QUcsV0FBVyxTQUFTLENBQUMsY0FBYyxPQUFPLE9BQU8sQ0FBQztBQUFBLFlBQ2hHO0FBQUEsUUFDSjtBQUFBLE1BQ0YsVUFBRTtBQUNBLGVBQU8sV0FBVyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUFBLE1BQ3BEO0FBQUEsSUFDRixXQUFXLFNBQVMsY0FBYztBQUNoQyxZQUFNLFVBQVUsS0FBSyxRQUFRLEdBQUcsR0FBRyxDQUFDLDJCQUEyQixDQUFDO0FBQ2hFLFlBQU0sS0FBSyxLQUFLLFFBQVEsR0FBRyxDQUFDO0FBQzVCLFlBQU0sVUFBVSxLQUFLLFFBQVEsR0FBRyxHQUFHLENBQUMsNkJBQTZCLDhCQUE4QixDQUFDO0FBQ2hHLFlBQU0sS0FBSyxLQUFLLFFBQVEsR0FBRyxDQUFDO0FBQUEsSUFDOUIsT0FBTztBQUNMLFlBQU0sSUFBSSxNQUFNLHlGQUF5RjtBQUFBLElBQzNHO0FBQUEsRUFDRixDQUFDO0FBQ0g7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9uYXRpdmUtYy1jaGVja3MubWpzIn0=
