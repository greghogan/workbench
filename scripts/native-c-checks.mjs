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
      const pipe = process.env.WORKBENCH_JOBSERVER_FIFO;
      if (pipe && command === "cmake" && args[0] === "--build") {
        const env = { ...options.env ?? process.env };
        env.MAKEFLAGS = `${env.MAKEFLAGS ?? ""} -j --jobserver-auth=fifo:${pipe}`.trim();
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
    async function configure(directory, options = [], compiler = selectedCompiler) {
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
          ...useVcpkg ? [`-DCMAKE_TOOLCHAIN_FILE=${join(directory, "workbench-vcpkg.cmake")}`] : compilerArguments(compiler),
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
      await verifyBinaryDirectory(
        resolve(
          process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist"
        )
      );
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
    } else if (role === "build" || role === "release") {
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
      } else await run("cmake", ["--build", directory, "--parallel", parallelism]);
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkaXJuYW1lLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGF0aFRvRmlsZVVSTCB9IGZyb20gXCJub2RlOnVybFwiO1xuXG5pbXBvcnQge1xuICBjb21waWxlckNhdGFsb2csXG4gIGlzQ29tcGlsZXJGYW1pbHksXG4gIHR5cGUgQ29tcGlsZXJGYW1pbHksXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jb21waWxlci1jYXRhbG9nLm1qc1wiO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0aXZlQ2hlY2tzKGxhbmd1YWdlOiBcImNcIiB8IFwiY3BwXCIsIGRpc3RyaWJ1dGlvbjogc3RyaW5nLCByb2xlOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYy5uYXRpdmUocHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IHsgY3B1QnVkZ2V0IH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY3B1LWJ1ZGdldC5tanNcIikpLmhyZWZcbiAgKSkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpO1xuXG4gIGNvbnN0IHsgZW1pdENoZWNrRGV0YWlsIH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jaGVjay1kZXRhaWwtZGF0YS5tanNcIik7XG4gIGNvbnN0IGNvbmZpZ3VyZWRCdWlsZHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQlVJTERfRElSO1xuICBpZiAoIWNvbmZpZ3VyZWRCdWlsZHMpIHRocm93IG5ldyBFcnJvcihcInVzZSBXb3JrYmVuY2ggY2hlY2tzIG9yIGEgY29uZmlndXJlZCBXb3JrYmVuY2ggc2hlbGwgZm9yIG5hdGl2ZSBidWlsZHNcIik7XG4gIGNvbnN0IGJ1aWxkcyA9IGNvbmZpZ3VyZWRCdWlsZHM7XG4gIGNvbnN0IGRlYnVnID0gam9pbihidWlsZHMsIFwiZGVidWdcIik7XG4gIGNvbnN0IHBvbGljeSA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKFwid29ya2JlbmNoL3F1YWxpdHkuanNvblwiLCBcInV0ZjhcIikpIGFzIHtcbiAgICBjbWFrZT86IENNYWtlVGFyZ2V0U2VsZWN0aW9uO1xuICAgIHNsb3dfdGVzdF9zZWNvbmRzOiBudW1iZXI7XG4gICAgY292ZXJhZ2U6IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG4gIH07XG4gIGZ1bmN0aW9uIHJlbGVhc2VCaW5hcnkoYnVpbGQ6IHN0cmluZykge1xuICAgIGNvbnN0IFtiaW5hcnldID0gY21ha2VUYXJnZXRPdXRwdXRzKGJ1aWxkLCBcInJlbGVhc2VcIiwgcG9saWN5LmNtYWtlKTtcbiAgICBhc3NlcnQub2soYmluYXJ5KTtcbiAgICByZXR1cm4gYmluYXJ5O1xuICB9XG4gIGNvbnN0IHJlcXVlc3RlZENvbXBpbGVyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSID8/IFwiY2xhbmdcIjtcbiAgaWYgKCFpc0NvbXBpbGVyRmFtaWx5KHJlcXVlc3RlZENvbXBpbGVyKSkgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IGEgZGVjbGFyZWQgbmF0aXZlIGNvbXBpbGVyXCIpO1xuICBjb25zdCBzZWxlY3RlZENvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHJlcXVlc3RlZENvbXBpbGVyO1xuICBpZiAoXG4gICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmXG4gICAgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIgJiZcbiAgICByb2xlICE9PSBcImZvcm1hdFwiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXQtd3JpdGVcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIlxuICApIHtcbiAgICBjb25zdCB7IHJ1bldpbmRvd3NVdGY4Q29uc29sZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvd2luZG93cy11dGY4LWNvbnNvbGUubWpzXCIpO1xuICAgIGF3YWl0IHJ1bldpbmRvd3NVdGY4Q29uc29sZShwcm9jZXNzLmFyZ3Yuc2xpY2UoMSksIGJ1aWxkcyk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGF3YWl0IHdpdGhFbmdpbmVlcmluZ1J1bihidWlsZHMsIFwibmF0aXZlLWNoZWNrXCIsIGFzeW5jIChqb2IpID0+IHtcbiAgICBjb25zdCBtYW5hZ2VkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfQ09NUElMRVIgPT09IFwiMVwiO1xuICAgIGNvbnN0IHVzZVZjcGtnID0gIW1hbmFnZWQgJiYgZXhpc3RzU3luYyhqb2luKHJvb3QsIFwidmNwa2cuanNvblwiKSk7XG4gICAgY29uc3QgcGFyYWxsZWxpc20gPSBTdHJpbmcoY3B1QnVkZ2V0KCkpO1xuICAgIHByb2Nlc3MuZW52LkNURVNUX1BBUkFMTEVMX0xFVkVMID0gcGFyYWxsZWxpc207XG4gICAgY29uc3QgcnVuID0gKFxuICAgICAgY29tbWFuZDogc3RyaW5nLFxuICAgICAgYXJnczogc3RyaW5nW10gPSBbXSxcbiAgICAgIG9wdGlvbnM6IEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgJiB7IHN0ZGlvPzogXCJwaXBlXCIgfSA9IHt9LFxuICAgICkgPT4ge1xuICAgICAgY29uc3QgcGlwZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9KT0JTRVJWRVJfRklGTztcbiAgICAgIGlmIChwaXBlICYmIGNvbW1hbmQgPT09IFwiY21ha2VcIiAmJiBhcmdzWzBdID09PSBcIi0tYnVpbGRcIikge1xuICAgICAgICBjb25zdCBlbnYgPSB7IC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudikgfTtcbiAgICAgICAgZW52Lk1BS0VGTEFHUyA9IGAke2Vudi5NQUtFRkxBR1MgPz8gXCJcIn0gLWogLS1qb2JzZXJ2ZXItYXV0aD1maWZvOiR7cGlwZX1gLnRyaW0oKTtcbiAgICAgICAgZGVsZXRlIGVudi5DTUFLRV9CVUlMRF9QQVJBTExFTF9MRVZFTDtcbiAgICAgICAgY29uc3QgZXhwbGljaXQgPSBhcmdzLmluZGV4T2YoXCItLXBhcmFsbGVsXCIpO1xuICAgICAgICBpZiAoZXhwbGljaXQgIT09IC0xKSBhcmdzID0gWy4uLmFyZ3Muc2xpY2UoMCwgZXhwbGljaXQpLCAuLi5hcmdzLnNsaWNlKGV4cGxpY2l0ICsgMildO1xuICAgICAgICBvcHRpb25zID0geyAuLi5vcHRpb25zLCBlbnYgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBqb2IucnVuKGNvbW1hbmQsIGFyZ3MsIHsgY3dkOiByb290LCAuLi5vcHRpb25zLCBjYXB0dXJlOiBvcHRpb25zLnN0ZGlvID09PSBcInBpcGVcIiB9KTtcbiAgICB9O1xuICAgIGZ1bmN0aW9uIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBjb25zdCBidWlsZHRyZWVzID0gam9pbihkaXJlY3RvcnksIFwiYnRcIik7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBvdXRwdXQgPSBqb2luKHJvb3QsIFwiY292ZXJhZ2VcIiwgXCJjbWFrZVwiLCByZWxhdGl2ZShidWlsZHMsIGRpcmVjdG9yeSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKSk7XG4gICAgICAgIGNvbnN0IHBvcnRMb2dzID0gZXhpc3RzU3luYyhidWlsZHRyZWVzKVxuICAgICAgICAgID8gZmlsZXMoYnVpbGR0cmVlcykuZmlsdGVyKChwYXRoKSA9PiBwYXRoLmVuZHNXaXRoKFwiLmxvZ1wiKSAmJiBsc3RhdFN5bmMocGF0aCkuaXNGaWxlKCkpXG4gICAgICAgICAgOiBbXTtcbiAgICAgICAgZm9yIChjb25zdCBwYXRoIG9mIHBvcnRMb2dzKSB7XG4gICAgICAgICAgY29uc3QgZGVzdGluYXRpb24gPSBqb2luKG91dHB1dCwgXCJ2Y3BrZ19idWlsZHRyZWVzXCIsIHJlbGF0aXZlKGJ1aWxkdHJlZXMsIHBhdGgpKTtcbiAgICAgICAgICBta2RpclN5bmMoam9pbihkZXN0aW5hdGlvbiwgXCIuLlwiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICAgICAgY29weUZpbGVTeW5jKHBhdGgsIGRlc3RpbmF0aW9uKTtcbiAgICAgICAgICBpZiAoLy0ob3V0fGVycilcXC5sb2ckLy50ZXN0KHBhdGgpKVxuICAgICAgICAgICAgY29uc29sZS5lcnJvcihgJHtwYXRofVxcbiR7cmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKS5zbGljZSgtODE5Mikuc3BsaXQoL1xccj9cXG4vKS5zbGljZSgtNDApLmpvaW4oXCJcXG5cIil9YCk7XG4gICAgICAgIH1cbiAgICAgICAgLy8gQ29tcGlsZXIgZGV0ZWN0aW9uIGNhbiBzdWNjZWVkIGJlZm9yZSBhIGRlcGVuZGVuY3kgZmFpbHMuIFByZXNlcnZlIHRoZSBtYW5pZmVzdCdzIGFjdHVhbCBlcnJvcixcbiAgICAgICAgLy8gYW5kIHByaW50IGl0IGxhc3Qgc28gYm91bmRlZCB0ZXJtaW5hbCBleGNlcnB0cyByZXRhaW4gdGhlIGNhdXNlIHJhdGhlciB0aGFuIGNvbXBpbGVyIHdhcm5pbmdzLlxuICAgICAgICBjb25zdCBtYW5pZmVzdCA9IGpvaW4oZGlyZWN0b3J5LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpO1xuICAgICAgICBpZiAoZXhpc3RzU3luYyhtYW5pZmVzdCkgJiYgbHN0YXRTeW5jKG1hbmlmZXN0KS5pc0ZpbGUoKSkge1xuICAgICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhtYW5pZmVzdCwgam9pbihvdXRwdXQsIFwidmNwa2ctbWFuaWZlc3QtaW5zdGFsbC5sb2dcIikpO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICAvLyBjb2RlcWxbanMvZmlsZS1zeXN0ZW0tcmFjZV0gVGhpcyBpcyBhIHJlYWQtb25seSBkaWFnbm9zdGljIGZyb20gdGhlIG93bmVkIGJ1aWxkIGRpcmVjdG9yeTsgdGhlIGNoZWNrIGdyYW50cyBubyBwZXJtaXNzaW9uIHRvIG1vZGlmeSBpdC5cbiAgICAgICAgICAgIGAke21hbmlmZXN0fVxcbiR7cmVhZEZpbGVTeW5jKG1hbmlmZXN0LCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAocG9ydExvZ3MubGVuZ3RoIHx8IGV4aXN0c1N5bmMobWFuaWZlc3QpKSBjb25zb2xlLmVycm9yKGBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7b3V0cHV0fWApO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgY29uc29sZS5lcnJvcihgQ291bGQgbm90IHJldGFpbiBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7U3RyaW5nKGVycm9yKX1gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgZnVuY3Rpb24gZmlsZXMoZGlyZWN0b3J5OiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZGlyZWN0b3J5LCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgICAgIGVudHJ5LmlzRGlyZWN0b3J5KCkgPyBmaWxlcyhqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSkpIDogW2pvaW4oZGlyZWN0b3J5LCBlbnRyeS5uYW1lKV0sXG4gICAgICApO1xuICAgIH1cbiAgICBjb25zdCBzb3VyY2VzID0gW1wic3JjXCIsIFwiaW5jbHVkZVwiLCBcInRlc3RzXCJdXG4gICAgICAuZmlsdGVyKChkaXIpID0+IGV4aXN0c1N5bmMoZGlyKSlcbiAgICAgIC5mbGF0TWFwKGZpbGVzKVxuICAgICAgLmZpbHRlcigoZmlsZSkgPT4gL1xcLig/OmN8Y3BwfGh8aHBwKSQvLnRlc3QoZmlsZSkpO1xuICAgIGZ1bmN0aW9uIGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIGNvbnN0IGV4ZWN1dGFibGUgPVxuICAgICAgICBjb21waWxlciA9PT0gc2VsZWN0ZWRDb21waWxlciA/IHByb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NDXCIgOiBcIldPUktCRU5DSF9DWFhcIl0gOiB1bmRlZmluZWQ7XG4gICAgICByZXR1cm4gW1xuICAgICAgICBgLURDTUFLRV8ke2xhbmd1YWdlID09PSBcImNcIiA/IFwiQ1wiIDogXCJDWFhcIn1fQ09NUElMRVI9JHtleGVjdXRhYmxlID8/IGNvbXBpbGVyQ2F0YWxvZ1tjb21waWxlcl0uZXhlY3V0YWJsZXNbbGFuZ3VhZ2VdfWAsXG4gICAgICBdO1xuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiBjb25maWd1cmUoZGlyZWN0b3J5OiBzdHJpbmcsIG9wdGlvbnM6IHN0cmluZ1tdID0gW10sIGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIHJlcXVlc3RDTWFrZVRhcmdldHMoZGlyZWN0b3J5KTtcbiAgICAgIGlmICh1c2VWY3BrZykge1xuICAgICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwidmNwa2ctcHJlcGFyZVwiLFxuICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIFwiLS1jb21waWxlclwiLFxuICAgICAgICAgIGNvbXBpbGVyLFxuICAgICAgICAgIC4uLihvcHRpb25zLmluY2x1ZGVzKFwiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiKSA/IFtcIi0tc2FuaXRpemVyc1wiXSA6IFtdKSxcbiAgICAgICAgXSk7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX0RJU0FCTEVfTUVUUklDUyA9IFwiMVwiO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9TWVNURU1fQklOQVJJRVMgPSBcIjFcIjtcbiAgICAgICAgZGVsZXRlIHByb2Nlc3MuZW52LlZDUEtHX0ZPUkNFX0RPV05MT0FERURfQklOQVJJRVM7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX01BWF9DT05DVVJSRU5DWSA9IHBhcmFsbGVsaXNtO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPW9mZlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T0ZGXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9GRlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1BHTz1vZmZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PRkZcIixcbiAgICAgICAgICAuLi4odXNlVmNwa2dcbiAgICAgICAgICAgID8gW2AtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihkaXJlY3RvcnksIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWBdXG4gICAgICAgICAgICA6IGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyKSksXG4gICAgICAgICAgLi4uKChwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz9cbiAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQpXG4gICAgICAgICAgICA/IFtcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQ9JHtwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEID8/IFwiXCJ9YCxcbiAgICAgICAgICAgICAgXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgYC1EV09SS0JFTkNIX0NPTVBJTEVSX0ZBTUlMWT0ke2NvbXBpbGVyfWAsXG4gICAgICAgICAgYC1EV09SS0JFTkNIX0NPTVBJTEVSX01JTklNVU09JHtjb21waWxlciA9PT0gc2VsZWN0ZWRDb21waWxlciA/IChwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ09NUElMRVJfTUlOSU1VTSA/PyBcIlwiKSA6IFwiXCJ9YCxcbiAgICAgICAgICAuLi4ocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIG9wdGlvbnMuaW5jbHVkZXMoXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIpXG4gICAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxXaXRoRGViSW5mb1wiXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhkaXJlY3RvcnkpO1xuICAgICAgICB0aHJvdyBlcnJvcjtcbiAgICAgIH1cbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gdGVzdChkaXJlY3Rvcnk6IHN0cmluZywgcHJvZmlsZXM/OiBzdHJpbmcpIHtcbiAgICAgIG1rZGlyU3luYyhcImNvdmVyYWdlXCIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29uc3QgcmVzdWx0cyA9IGpvaW4ocm9vdCwgXCJjb3ZlcmFnZVwiLCBgdGVzdHMtJHtkaXJlY3Rvcnkuc2xpY2UoYnVpbGRzLmxlbmd0aCArIDEpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIil9LnhtbGApO1xuICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBkaXJlY3RvcnksIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgYXdhaXQgcnVuKFxuICAgICAgICBcImN0ZXN0XCIsXG4gICAgICAgIFtcIi0tdGVzdC1kaXJcIiwgZGlyZWN0b3J5LCBcIi0tb3V0cHV0LW9uLWZhaWx1cmVcIiwgXCItLW5vLXRlc3RzPWVycm9yXCIsIFwiLS1vdXRwdXQtanVuaXRcIiwgcmVzdWx0c10sXG4gICAgICAgIHtcbiAgICAgICAgICBlbnY6IHsgLi4ucHJvY2Vzcy5lbnYsIC4uLihwcm9maWxlcyA/IHsgTExWTV9QUk9GSUxFX0ZJTEU6IGpvaW4ocHJvZmlsZXMsIFwiJXAtJW0ucHJvZnJhd1wiKSB9IDoge30pIH0sXG4gICAgICAgIH0sXG4gICAgICApO1xuICAgICAgY29uc3QgcmVwb3J0ID0gcmVhZEZpbGVTeW5jKHJlc3VsdHMsIFwidXRmOFwiKTtcbiAgICAgIGZvciAoY29uc3QgbWF0Y2ggb2YgcmVwb3J0Lm1hdGNoQWxsKC88dGVzdGNhc2VcXGIoW14+XSspPi9nKSkge1xuICAgICAgICBhc3NlcnQub2sobWF0Y2hbMV0sIFwiTWlzc2luZyB0ZXN0Y2FzZSBhdHRyaWJ1dGVzXCIpO1xuICAgICAgICBjb25zdCBuYW1lID0gL1xcYm5hbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdO1xuICAgICAgICBjb25zdCBlbGFwc2VkID0gTnVtYmVyKC9cXGJ0aW1lPVwiKFteXCJdKylcIi8uZXhlYyhtYXRjaFsxXSk/LlsxXSk7XG4gICAgICAgIGlmIChyb2xlICE9PSBcImNvdmVyYWdlXCIgJiYgZWxhcHNlZCA+IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcykge1xuICAgICAgICAgIGVtaXRDaGVja0RldGFpbCh7XG4gICAgICAgICAgICB2ZXJzaW9uOiAxLFxuICAgICAgICAgICAga2luZDogXCJzbG93XCIsXG4gICAgICAgICAgICBzY29wZTogXCJ0ZXN0XCIsXG4gICAgICAgICAgICBuYW1lOiBTdHJpbmcobmFtZSksXG4gICAgICAgICAgICBlbGFwc2VkU2Vjb25kczogZWxhcHNlZCxcbiAgICAgICAgICAgIHRocmVzaG9sZFNlY29uZHM6IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgYFNMT1cgdGVzdCAke1N0cmluZyhuYW1lKX06ICR7U3RyaW5nKGVsYXBzZWQpfXMgKHNvZnQgY2FwICR7U3RyaW5nKHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyl9czsgYWR2aXNvcnkgb25seSlgLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCB0ZXN0KGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSByZWxlYXNlQmluYXJ5KGRpcmVjdG9yeSk7XG4gICAgICBhd2FpdCB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoZGlybmFtZShiaW5hcnkpKTtcbiAgICAgIHJldHVybiBiaW5hcnk7XG4gICAgfVxuXG4gICAgYXN5bmMgZnVuY3Rpb24gdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICBqb2luKHJvb3QsIHBvbGljeS5jbWFrZT8ucmVsZWFzZV92ZXJpZmllciA/PyBcInNjcmlwdHMvcmVsZWFzZS12ZXJpZnkubWpzXCIpLFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICBdKTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiByZWplY3RMdG8obmFtZTogc3RyaW5nLCBvcHRpb25zOiBzdHJpbmdbXSwgZGlhZ25vc3RpYzogUmVnRXhwKSB7XG4gICAgICAvLyBSZXVzZSB0aGUgdmVyaWZpZWQgb2ZmLW1vZGUgZGVwZW5kZW5jeSBpbnN0YWxsYXRpb24sIHdpdGhvdXQgcmVpbnN0YWxsaW5nIGRlcGVuZGVuY2llcy5cbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgXCIuXCIsXG4gICAgICAgICAgXCItQlwiLFxuICAgICAgICAgIGpvaW4oYnVpbGRzLCBgbHRvLXJlamVjdC0ke25hbWV9YCksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICAuLi4oIXVzZVZjcGtnXG4gICAgICAgICAgICA/IGNvbXBpbGVyQXJndW1lbnRzKClcbiAgICAgICAgICAgIDogW1xuICAgICAgICAgICAgICAgIGAtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihidWlsZHMsIFwibHRvLW9mZlwiLCBcIndvcmtiZW5jaC12Y3BrZy5jbWFrZVwiKX1gLFxuICAgICAgICAgICAgICAgIFwiLURWQ1BLR19NQU5JRkVTVF9JTlNUQUxMPU9GRlwiLFxuICAgICAgICAgICAgICBdKSxcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9MVE89ZnVsbFwiLFxuICAgICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIF0sXG4gICAgICAgIHsgY2FwdHVyZTogdHJ1ZSwgY3dkOiByb290IH0sXG4gICAgICApO1xuICAgICAgY29uc3Qgb3V0cHV0ID0gYCR7cmVzdWx0LnN0ZG91dH0ke3Jlc3VsdC5zdGRlcnJ9YDtcbiAgICAgIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyA9PT0gbnVsbCB8fCByZXN1bHQuc3RhdHVzID09PSAwIHx8ICFkaWFnbm9zdGljLnRlc3Qob3V0cHV0KSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBFeHBlY3RlZCBMVE8gcmVqZWN0aW9uIGZvciAke25hbWV9OiAke3Jlc3VsdC5lcnJvciA/PyBvdXRwdXR9YCk7XG4gICAgICBjb25zb2xlLmxvZyhgVmVyaWZpZWQgTFRPIHJlamVjdGlvbjogJHtuYW1lfWApO1xuICAgIH1cblxuICAgIGlmIChyb2xlID09PSBcInJlbGVhc2UtdmVyaWZ5XCIpIHtcbiAgICAgIGF3YWl0IHZlcmlmeUJpbmFyeURpcmVjdG9yeShcbiAgICAgICAgcmVzb2x2ZShcbiAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUkVMRUFTRV9BUlRJRkFDVCA/P1xuICAgICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUID8/XG4gICAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVF9ESVIgPz9cbiAgICAgICAgICAgIFwiZGlzdFwiLFxuICAgICAgICApLFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiZm9ybWF0XCIgfHwgcm9sZSA9PT0gXCJmb3JtYXQtd3JpdGVcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctZm9ybWF0XCIsIFsuLi4ocm9sZSA9PT0gXCJmb3JtYXRcIiA/IFtcIi0tZHJ5LXJ1blwiLCBcIi0tV2Vycm9yXCJdIDogW1wiLWlcIl0pLCAuLi5zb3VyY2VzXSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImxpbnRcIikge1xuICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItLXZlcmlmeS1jb25maWdcIl0pO1xuICAgICAgY29uc3QgYW5hbHlzaXMgPSBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBkZWJ1ZyA6IGpvaW4oYnVpbGRzLCBcImFuYWx5c2lzLWNsYW5nXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGFuYWx5c2lzLCBbXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgYW5hbHlzaXMsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcy5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcCkkLy50ZXN0KGZpbGUpKSlcbiAgICAgICAgYXdhaXQgcnVuKFwiY2xhbmctdGlkeVwiLCBbXCItcFwiLCBhbmFseXNpcywgc291cmNlXSk7XG4gICAgICBpZiAoKHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiZ2NjXCIgJiYgbGFuZ3VhZ2UgPT09IFwiY1wiKSB8fCBzZWxlY3RlZENvbXBpbGVyID09PSBcIm1zdmNcIikge1xuICAgICAgICBjb25zdCBhZGRpdGlvbmFsID0gam9pbihidWlsZHMsIGBhbmFseXNpcy0ke3NlbGVjdGVkQ29tcGlsZXJ9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShhZGRpdGlvbmFsLCBbXCItRFdPUktCRU5DSF9TVEFUSUNfQU5BTFlTSVM9T05cIl0pO1xuICAgICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFkZGl0aW9uYWwsIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJwZ29cIikge1xuICAgICAgY29uc3QgcmVqZWN0aW9uID0gam9pbihqb2IuZGlyZWN0b3J5LCBcIm9wdGltaXphdGlvbi1jb250cmFjdFwiKTtcbiAgICAgIG1rZGlyU3luYyhyZWplY3Rpb24pO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29weUZpbGVTeW5jKGpvaW4ocm9vdCwgXCJjbWFrZS9Xb3JrYmVuY2hPcHRpbWl6YXRpb24uY21ha2VcIiksIGpvaW4ocmVqZWN0aW9uLCBcIm9wdGltaXphdGlvbi5jbWFrZVwiKSk7XG4gICAgICAgIGNvbnN0IGNtYWtlTGFuZ3VhZ2UgPSBsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCI7XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXG4gICAgICAgICAgam9pbihyZWplY3Rpb24sIFwiQ01ha2VMaXN0cy50eHRcIiksXG4gICAgICAgICAgYGNtYWtlX21pbmltdW1fcmVxdWlyZWQoVkVSU0lPTiAzLjI1KVxcbnByb2plY3QoT3B0aW1pemF0aW9uIExBTkdVQUdFUyAke2NtYWtlTGFuZ3VhZ2V9KVxcbmluY2x1ZGUob3B0aW1pemF0aW9uLmNtYWtlKVxcbndvcmtiZW5jaF9vcHRpbWl6YXRpb24oJHtjbWFrZUxhbmd1YWdlfSlcXG5gLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBjYXNlczogW3N0cmluZywgc3RyaW5nW10sIFJlZ0V4cF1bXSA9IFtcbiAgICAgICAgICBbXCJpbnZhbGlkLW1vZGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWludmFsaWRcIl0sIC9tdXN0IHNlbGVjdCBvZmYsIGdlbmVyYXRlLCBvciB1c2UvXSxcbiAgICAgICAgICBbXCJtaXNzaW5nLXByb2ZpbGVcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPXVzZVwiXSwgL1BHTyBwcm9maWxlcz8gKD86aXN8YXJlKSBtaXNzaW5nL10sXG4gICAgICAgICAgW1wibWl4ZWQtY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfUEdPPWdlbmVyYXRlXCIsIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC93aXRob3V0IGNvdmVyYWdlIG9yIHNhbml0aXplcnMvXSxcbiAgICAgICAgXTtcbiAgICAgICAgZm9yIChjb25zdCBbbmFtZSwgZmxhZ3MsIG1lc3NhZ2VdIG9mIGNhc2VzKSB7XG4gICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgam9iLmNvbW1hbmQoXG4gICAgICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICAgICAgcmVqZWN0aW9uLFxuICAgICAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBuYW1lKSxcbiAgICAgICAgICAgICAgXCItR1wiLFxuICAgICAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgICAgIC4uLmNvbXBpbGVyQXJndW1lbnRzKCksXG4gICAgICAgICAgICAgIFwiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIixcbiAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX1BHT19ESVJFQ1RPUlk9JHtqb2luKHJlamVjdGlvbiwgXCJwcm9maWxlc1wiKX1gLFxuICAgICAgICAgICAgICAuLi5mbGFncyxcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgICAgICk7XG4gICAgICAgICAgYXNzZXJ0Lm9rKFxuICAgICAgICAgICAgIXJlc3VsdC5lcnJvciAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSBudWxsICYmXG4gICAgICAgICAgICAgIHJlc3VsdC5zdGF0dXMgIT09IDAgJiZcbiAgICAgICAgICAgICAgbWVzc2FnZS50ZXN0KHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKSxcbiAgICAgICAgICAgIGBQR08gJHtuYW1lfSBtdXN0IGZhaWwgd2l0aCBhIHVzZWZ1bCBkaWFnbm9zdGljOiAke1N0cmluZyhyZXN1bHQuZXJyb3IgPz8gcmVzdWx0LnN0ZG91dCArIHJlc3VsdC5zdGRlcnIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHJlamVjdGlvbiwgeyBmb3JjZTogdHJ1ZSwgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgfVxuXG4gICAgICBjb25zdCB7IG5hdGl2ZVBHTyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtcGdvLm1qc1wiKTtcbiAgICAgIGF3YWl0IG5hdGl2ZVBHTyh7XG4gICAgICAgIGJ1aWxkcyxcbiAgICAgICAgbGFuZ3VhZ2UsXG4gICAgICAgIGNvbXBpbGVyOiBzZWxlY3RlZENvbXBpbGVyLFxuICAgICAgICBjb25maWd1cmUsXG4gICAgICAgIHRlc3QsXG4gICAgICAgIHZlcmlmeTogdmVyaWZ5UmVsZWFzZSxcbiAgICAgICAgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5LFxuICAgICAgICByZWxlYXNlQmluYXJ5LFxuICAgICAgICBydW4sXG4gICAgICAgIGpvYixcbiAgICAgIH0pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJoYXJkZW5pbmdcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIFwiaGFyZGVuZWRcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PTlwiXSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCB7IGluc3BlY3RIYXJkZW5pbmcgfSA9IGF3YWl0IGltcG9ydChcIi4vZXhlY3V0YWJsZS1oYXJkZW5pbmcubWpzXCIpO1xuICAgICAgY29uc29sZS5sb2coSlNPTi5zdHJpbmdpZnkoaW5zcGVjdEhhcmRlbmluZyhyZWFkRmlsZVN5bmMoYmluYXJ5KSkpKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiYnVpbGRcIiB8fCByb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgY29uc3QgZGlyZWN0b3J5ID0gcm9sZSA9PT0gXCJyZWxlYXNlXCIgPyBqb2luKGJ1aWxkcywgXCJyZWxlYXNlXCIpIDogZGVidWc7XG4gICAgICBhd2FpdCBjb25maWd1cmUoXG4gICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgcm9sZSA9PT0gXCJyZWxlYXNlXCJcbiAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIGAtRFdPUktCRU5DSF9MVE89JHtwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTFRPID8/IFwib2ZmXCJ9YF1cbiAgICAgICAgICA6IFtdLFxuICAgICAgKTtcbiAgICAgIGlmIChyb2xlID09PSBcInJlbGVhc2VcIikge1xuICAgICAgICBjb25zdCBiaW5hcnkgPSBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICAgIGNvbnN0IG91dHB1dCA9IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUX0RJUiA/PyBcImRpc3RcIik7XG4gICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICBjb3B5RmlsZVN5bmMoYmluYXJ5LCBqb2luKG91dHB1dCwgYmFzZW5hbWUoYmluYXJ5KSkpO1xuICAgICAgICBjb3B5RmlsZVN5bmMoXCJMSUNFTlNFXCIsIGpvaW4ob3V0cHV0LCBcIkxJQ0VOU0VcIikpO1xuICAgICAgfSBlbHNlIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgZGlyZWN0b3J5LCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwibHRvXCIpIHtcbiAgICAgIGZvciAoY29uc3QgbW9kZSBvZiBzZWxlY3RlZENvbXBpbGVyID09PSBcImNsYW5nXCIgPyBbXCJvZmZcIiwgXCJ0aGluXCIsIFwiZnVsbFwiXSA6IFtcIm9mZlwiLCBcImZ1bGxcIl0pIHtcbiAgICAgICAgY29uc3QgZGlyZWN0b3J5ID0gam9pbihidWlsZHMsIGBsdG8tJHttb2RlfWApO1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoZGlyZWN0b3J5LCBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBgLURXT1JLQkVOQ0hfTFRPPSR7bW9kZX1gXSk7XG4gICAgICAgIGF3YWl0IHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5KTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImludmFsaWRcIiwgW1wiLURXT1JLQkVOQ0hfTFRPPXVua25vd25cIl0sIC9tdXN0IHNlbGVjdCBvZmYsIHRoaW4sIG9yIGZ1bGwvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImRlYnVnXCIsIFtcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiXSwgL3NlcGFyYXRlIG9wdGltaXplZCBzaW5nbGUtY29uZmlndXJhdGlvbiBidWlsZC8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiY292ZXJhZ2VcIiwgW1wiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIC9zZXBhcmF0ZSBMVE8gYnVpbGQgZnJvbSBjb3ZlcmFnZSBhbmQgc2FuaXRpemVycy8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwic2FuaXRpemVyc1wiLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCJdLCAvc2VwYXJhdGUgTFRPIGJ1aWxkIGZyb20gY292ZXJhZ2UgYW5kIHNhbml0aXplcnMvKTtcbiAgICAgIGlmIChzZWxlY3RlZENvbXBpbGVyICE9PSBcImNsYW5nXCIpXG4gICAgICAgIGF3YWl0IHJlamVjdEx0byhcInRoaW5cIiwgW1wiLURXT1JLQkVOQ0hfTFRPPXRoaW5cIl0sIC9kb2VzIG5vdCBzdXBwb3J0IHRoZSByZXF1ZXN0ZWQgTFRPIG1vZGUvKTtcbiAgICAgIGVsc2UgYXdhaXQgcmVqZWN0THRvKFwidG9vbC12ZXJzaW9uXCIsIFtgLURsdG9fbGlua2VyPSR7cHJvY2Vzcy5leGVjUGF0aH1gXSwgL211c3RcXHMrbWF0Y2hcXHMrQ2xhbmcvKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwidGVzdFwiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoZGVidWcpO1xuICAgICAgYXdhaXQgdGVzdChkZWJ1Zyk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImNvdmVyYWdlXCIpIHtcbiAgICAgIGNvbnN0IHsgbmF0aXZlQ292ZXJhZ2VTb3VyY2VzLCBhc3NlcnROYXRpdmVDb3ZlcmFnZVNjb3BlIH0gPSBhd2FpdCBpbXBvcnQoXCIuL25hdGl2ZS1jb3ZlcmFnZS5tanNcIik7XG4gICAgICBpZiAoZXhpc3RzU3luYyhcImNvdmVyYWdlXCIpICYmIGxzdGF0U3luYyhcImNvdmVyYWdlXCIpLmlzU3ltYm9saWNMaW5rKCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIG11c3QgYmUgYSByZWFsIGRpcmVjdG9yeVwiKTtcbiAgICAgIG1rZGlyU3luYyhcImNvdmVyYWdlXCIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgZm9yIChjb25zdCBuYW1lIG9mIHJlYWRkaXJTeW5jKFwiY292ZXJhZ2VcIikpXG4gICAgICAgIGlmIChuYW1lICE9PSBcImNvdmVyYWdlLXN1bW1hcnkuanNvblwiKSBybVN5bmMoam9pbihcImNvdmVyYWdlXCIsIG5hbWUpLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gICAgICBpZiAoc2VsZWN0ZWRDb21waWxlciAhPT0gXCJjbGFuZ1wiKSB7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShkZWJ1Zyk7XG4gICAgICAgIGF3YWl0IHRlc3QoZGVidWcpO1xuICAgICAgfVxuICAgICAgY29uc3QgaW5zdHJ1bWVudGVkID0gam9pbihidWlsZHMsIFwiY292ZXJhZ2VcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoaW5zdHJ1bWVudGVkLCBbXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PTlwiXSwgXCJjbGFuZ1wiKTtcbiAgICAgIGNvbnN0IHRlbXBvcmFyeSA9IG1rZHRlbXBTeW5jKGpvaW4oaW5zdHJ1bWVudGVkLCBcInByb2ZpbGVzLVwiKSk7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCB0ZXN0KGluc3RydW1lbnRlZCwgdGVtcG9yYXJ5KTtcbiAgICAgICAgY29uc3QgcHJvZmlsZXMgPSBmaWxlcyh0ZW1wb3JhcnkpLmZpbHRlcigoZmlsZTogc3RyaW5nKSA9PiBmaWxlLmVuZHNXaXRoKFwiLnByb2ZyYXdcIikpO1xuICAgICAgICBpZiAoIXByb2ZpbGVzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiY292ZXJhZ2UgcHJvZHVjZWQgbm8gZXhlY3V0aW9uIHByb2ZpbGVzXCIpO1xuICAgICAgICBjb25zdCBtZXJnZWQgPSBqb2luKHRlbXBvcmFyeSwgXCJtZXJnZWQucHJvZmRhdGFcIik7XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tcHJvZmRhdGFcIiwgW1wibWVyZ2VcIiwgXCItc3BhcnNlXCIsIC4uLnByb2ZpbGVzLCBcIi1vXCIsIG1lcmdlZF0pO1xuICAgICAgICBjb25zdCBzb3VyY2VGaWxlcyA9IG5hdGl2ZUNvdmVyYWdlU291cmNlcyhzb3VyY2VzLmZpbHRlcigoZmlsZSkgPT4gIWZpbGUuc3RhcnRzV2l0aChgdGVzdHMke3NlcH1gKSkpO1xuICAgICAgICBjb25zdCBjb3ZlcmFnZUFyZ3MgPSBbXG4gICAgICAgICAgLi4uY21ha2VUYXJnZXRPdXRwdXRzKGluc3RydW1lbnRlZCwgXCJjb3ZlcmFnZVwiLCBwb2xpY3kuY21ha2UpLmZsYXRNYXAoKHBhdGgsIGluZGV4KSA9PlxuICAgICAgICAgICAgaW5kZXggPyBbXCItb2JqZWN0XCIsIHBhdGhdIDogW3BhdGhdLFxuICAgICAgICAgICksXG4gICAgICAgICAgYC1pbnN0ci1wcm9maWxlPSR7bWVyZ2VkfWAsXG4gICAgICAgICAgLi4uc291cmNlRmlsZXMsXG4gICAgICAgIF07XG4gICAgICAgIGF3YWl0IHJ1bihcImxsdm0tY292XCIsIFtcInJlcG9ydFwiLCAuLi5jb3ZlcmFnZUFyZ3NdKTtcbiAgICAgICAgY29uc3QgcmVwb3J0ID0gSlNPTi5wYXJzZShhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJleHBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSwgeyBzdGRpbzogXCJwaXBlXCIgfSkpIGFzIHtcbiAgICAgICAgICBkYXRhOiB7IGZpbGVzOiB7IGZpbGVuYW1lOiBzdHJpbmcgfVtdOyB0b3RhbHM6IFJlY29yZDxzdHJpbmcsIHsgY291bnQ6IG51bWJlcjsgcGVyY2VudDogbnVtYmVyIH0+IH1bXTtcbiAgICAgICAgfTtcbiAgICAgICAgd3JpdGVGaWxlU3luYyhcImNvdmVyYWdlL3JlcG9ydC5qc29uXCIsIEpTT04uc3RyaW5naWZ5KHJlcG9ydCkpO1xuICAgICAgICBhc3NlcnQub2socmVwb3J0LmRhdGFbMF0sIFwiTExWTSBjb3ZlcmFnZSBkaWQgbm90IHJlcG9ydCB0b3RhbHNcIik7XG4gICAgICAgIGFzc2VydE5hdGl2ZUNvdmVyYWdlU2NvcGUoXG4gICAgICAgICAgcmVwb3J0LmRhdGFbMF0uZmlsZXMubWFwKChmaWxlKSA9PiBmaWxlLmZpbGVuYW1lKSxcbiAgICAgICAgICBzb3VyY2VGaWxlcyxcbiAgICAgICAgKTtcbiAgICAgICAgY29uc3QgdG90YWwgPSByZXBvcnQuZGF0YVswXS50b3RhbHM7XG4gICAgICAgIGZvciAoY29uc3QgW21ldHJpYywgbWluaW11bV0gb2YgT2JqZWN0LmVudHJpZXMocG9saWN5LmNvdmVyYWdlKSkge1xuICAgICAgICAgIGlmICghdG90YWxbbWV0cmljXSB8fCB0b3RhbFttZXRyaWNdLmNvdW50ID09PSAwIHx8IHRvdGFsW21ldHJpY10ucGVyY2VudCA8IG1pbmltdW0pXG4gICAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICAgICAgICAgIGAke21ldHJpY30gY292ZXJhZ2UgJHtTdHJpbmcodG90YWxbbWV0cmljXT8ucGVyY2VudCA/PyBcIm1pc3NpbmdcIil9JSBpcyBiZWxvdyAke1N0cmluZyhtaW5pbXVtKX0lYCxcbiAgICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHJtU3luYyh0ZW1wb3JhcnksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwic2FuaXRpemVyc1wiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwiYVwiKSwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSk7XG4gICAgICBhd2FpdCB0ZXN0KGpvaW4oYnVpbGRzLCBcImFcIikpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcInBcIiksIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIiwgXCItRFdPUktCRU5DSF9QT1JUQUJMRV9PTkxZPU9OXCJdKTtcbiAgICAgIGF3YWl0IHRlc3Qoam9pbihidWlsZHMsIFwicFwiKSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRocm93IG5ldyBFcnJvcihcImV4cGVjdGVkIGJ1aWxkLCByZWxlYXNlLCBmb3JtYXQsIGZvcm1hdC13cml0ZSwgbGludCwgdGVzdCwgY292ZXJhZ2UsIHNhbml0aXplcnMsIG9yIGx0b1wiKTtcbiAgICB9XG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsT0FBTyxZQUFZO0FBQ25CLFNBQVMsb0JBQW9CLDJCQUFzRDtBQUNuRixTQUFTLDBCQUEwRDtBQUVuRTtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxVQUFVLFNBQVMsTUFBTSxVQUFVLFNBQVMsV0FBVztBQUNoRSxTQUFTLHFCQUFxQjtBQUU5QjtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsT0FFSztBQUVQLGVBQXNCLGdCQUFnQixVQUF1QixjQUFzQixNQUE2QjtBQUM5RyxRQUFNLE9BQU8sYUFBYSxPQUFPLFFBQVEsSUFBSSxDQUFDO0FBQzlDLFFBQU0sRUFBRSxVQUFVLElBQUssTUFBTSxPQUMzQixjQUFjLEtBQUssY0FBYyw4Q0FBOEMsQ0FBQyxFQUFFO0FBR3BGLFFBQU0sRUFBRSxnQkFBZ0IsSUFBSyxNQUFNLE9BQ2pDLGNBQWMsS0FBSyxjQUFjLHFEQUFxRCxDQUFDLEVBQUU7QUFFM0YsUUFBTSxtQkFBbUIsUUFBUSxJQUFJO0FBQ3JDLE1BQUksQ0FBQyxpQkFBa0IsT0FBTSxJQUFJLE1BQU0sd0VBQXdFO0FBQy9HLFFBQU0sU0FBUztBQUNmLFFBQU0sUUFBUSxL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
