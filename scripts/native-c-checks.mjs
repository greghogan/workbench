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
    } else if (role === "acquire") {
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkaXJuYW1lLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGF0aFRvRmlsZVVSTCB9IGZyb20gXCJub2RlOnVybFwiO1xuXG5pbXBvcnQge1xuICBjb21waWxlckNhdGFsb2csXG4gIGlzQ29tcGlsZXJGYW1pbHksXG4gIHR5cGUgQ29tcGlsZXJGYW1pbHksXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jb21waWxlci1jYXRhbG9nLm1qc1wiO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0aXZlQ2hlY2tzKGxhbmd1YWdlOiBcImNcIiB8IFwiY3BwXCIsIGRpc3RyaWJ1dGlvbjogc3RyaW5nLCByb2xlOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYy5uYXRpdmUocHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IHsgY3B1QnVkZ2V0IH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY3B1LWJ1ZGdldC5tanNcIikpLmhyZWZcbiAgKSkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpO1xuXG4gIGNvbnN0IHsgZW1pdENoZWNrRGV0YWlsIH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jaGVjay1kZXRhaWwtZGF0YS5tanNcIik7XG4gIGNvbnN0IGNvbmZpZ3VyZWRCdWlsZHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQlVJTERfRElSO1xuICBpZiAoIWNvbmZpZ3VyZWRCdWlsZHMpIHRocm93IG5ldyBFcnJvcihcInVzZSBXb3JrYmVuY2ggY2hlY2tzIG9yIGEgY29uZmlndXJlZCBXb3JrYmVuY2ggc2hlbGwgZm9yIG5hdGl2ZSBidWlsZHNcIik7XG4gIGNvbnN0IGJ1aWxkcyA9IGNvbmZpZ3VyZWRCdWlsZHM7XG4gIGNvbnN0IGRlYnVnID0gam9pbihidWlsZHMsIFwiZGVidWdcIik7XG4gIGNvbnN0IHBvbGljeSA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKFwid29ya2JlbmNoL3F1YWxpdHkuanNvblwiLCBcInV0ZjhcIikpIGFzIHtcbiAgICBjbWFrZT86IENNYWtlVGFyZ2V0U2VsZWN0aW9uO1xuICAgIHNsb3dfdGVzdF9zZWNvbmRzOiBudW1iZXI7XG4gICAgY292ZXJhZ2U6IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG4gIH07XG4gIGZ1bmN0aW9uIHJlbGVhc2VCaW5hcnkoYnVpbGQ6IHN0cmluZykge1xuICAgIGNvbnN0IFtiaW5hcnldID0gY21ha2VUYXJnZXRPdXRwdXRzKGJ1aWxkLCBcInJlbGVhc2VcIiwgcG9saWN5LmNtYWtlKTtcbiAgICBhc3NlcnQub2soYmluYXJ5KTtcbiAgICByZXR1cm4gYmluYXJ5O1xuICB9XG4gIGNvbnN0IHJlcXVlc3RlZENvbXBpbGVyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSID8/IFwiY2xhbmdcIjtcbiAgaWYgKCFpc0NvbXBpbGVyRmFtaWx5KHJlcXVlc3RlZENvbXBpbGVyKSkgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IGEgZGVjbGFyZWQgbmF0aXZlIGNvbXBpbGVyXCIpO1xuICBjb25zdCBzZWxlY3RlZENvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHJlcXVlc3RlZENvbXBpbGVyO1xuICBpZiAoXG4gICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmXG4gICAgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIgJiZcbiAgICByb2xlICE9PSBcImZvcm1hdFwiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXQtd3JpdGVcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIlxuICApIHtcbiAgICBjb25zdCB7IHJ1bldpbmRvd3NVdGY4Q29uc29sZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvd2luZG93cy11dGY4LWNvbnNvbGUubWpzXCIpO1xuICAgIGF3YWl0IHJ1bldpbmRvd3NVdGY4Q29uc29sZShwcm9jZXNzLmFyZ3Yuc2xpY2UoMSksIGJ1aWxkcyk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGF3YWl0IHdpdGhFbmdpbmVlcmluZ1J1bihidWlsZHMsIFwibmF0aXZlLWNoZWNrXCIsIGFzeW5jIChqb2IpID0+IHtcbiAgICBjb25zdCBtYW5hZ2VkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfQ09NUElMRVIgPT09IFwiMVwiO1xuICAgIGNvbnN0IHVzZVZjcGtnID0gIW1hbmFnZWQgJiYgZXhpc3RzU3luYyhqb2luKHJvb3QsIFwidmNwa2cuanNvblwiKSk7XG4gICAgY29uc3QgcGFyYWxsZWxpc20gPSBTdHJpbmcoY3B1QnVkZ2V0KCkpO1xuICAgIHByb2Nlc3MuZW52LkNURVNUX1BBUkFMTEVMX0xFVkVMID0gcGFyYWxsZWxpc207XG4gICAgY29uc3QgcnVuID0gKFxuICAgICAgY29tbWFuZDogc3RyaW5nLFxuICAgICAgYXJnczogc3RyaW5nW10gPSBbXSxcbiAgICAgIG9wdGlvbnM6IEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgJiB7IHN0ZGlvPzogXCJwaXBlXCIgfSA9IHt9LFxuICAgICkgPT4ge1xuICAgICAgY29uc3QgYXV0aCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9KT0JTRVJWRVJfQVVUSDtcbiAgICAgIGlmIChhdXRoICYmIGNvbW1hbmQgPT09IFwiY21ha2VcIiAmJiBhcmdzWzBdID09PSBcIi0tYnVpbGRcIikge1xuICAgICAgICBjb25zdCBlbnYgPSB7IC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudikgfTtcbiAgICAgICAgZW52Lk1BS0VGTEFHUyA9IGAke2Vudi5NQUtFRkxBR1MgPz8gXCJcIn0gLWogLS1qb2JzZXJ2ZXItYXV0aD0ke2F1dGh9YC50cmltKCk7XG4gICAgICAgIGRlbGV0ZSBlbnYuQ01BS0VfQlVJTERfUEFSQUxMRUxfTEVWRUw7XG4gICAgICAgIGNvbnN0IGV4cGxpY2l0ID0gYXJncy5pbmRleE9mKFwiLS1wYXJhbGxlbFwiKTtcbiAgICAgICAgaWYgKGV4cGxpY2l0ICE9PSAtMSkgYXJncyA9IFsuLi5hcmdzLnNsaWNlKDAsIGV4cGxpY2l0KSwgLi4uYXJncy5zbGljZShleHBsaWNpdCArIDIpXTtcbiAgICAgICAgb3B0aW9ucyA9IHsgLi4ub3B0aW9ucywgZW52IH07XG4gICAgICB9XG4gICAgICByZXR1cm4gam9iLnJ1bihjb21tYW5kLCBhcmdzLCB7IGN3ZDogcm9vdCwgLi4ub3B0aW9ucywgY2FwdHVyZTogb3B0aW9ucy5zdGRpbyA9PT0gXCJwaXBlXCIgfSk7XG4gICAgfTtcbiAgICBmdW5jdGlvbiBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhkaXJlY3Rvcnk6IHN0cmluZykge1xuICAgICAgY29uc3QgYnVpbGR0cmVlcyA9IGpvaW4oZGlyZWN0b3J5LCBcImJ0XCIpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3Qgb3V0cHV0ID0gam9pbihyb290LCBcImNvdmVyYWdlXCIsIFwiY21ha2VcIiwgcmVsYXRpdmUoYnVpbGRzLCBkaXJlY3RvcnkpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIikpO1xuICAgICAgICBjb25zdCBwb3J0TG9ncyA9IGV4aXN0c1N5bmMoYnVpbGR0cmVlcylcbiAgICAgICAgICA/IGZpbGVzKGJ1aWxkdHJlZXMpLmZpbHRlcigocGF0aCkgPT4gcGF0aC5lbmRzV2l0aChcIi5sb2dcIikgJiYgbHN0YXRTeW5jKHBhdGgpLmlzRmlsZSgpKVxuICAgICAgICAgIDogW107XG4gICAgICAgIGZvciAoY29uc3QgcGF0aCBvZiBwb3J0TG9ncykge1xuICAgICAgICAgIGNvbnN0IGRlc3RpbmF0aW9uID0gam9pbihvdXRwdXQsIFwidmNwa2dfYnVpbGR0cmVlc1wiLCByZWxhdGl2ZShidWlsZHRyZWVzLCBwYXRoKSk7XG4gICAgICAgICAgbWtkaXJTeW5jKGpvaW4oZGVzdGluYXRpb24sIFwiLi5cIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhwYXRoLCBkZXN0aW5hdGlvbik7XG4gICAgICAgICAgaWYgKC8tKG91dHxlcnIpXFwubG9nJC8udGVzdChwYXRoKSlcbiAgICAgICAgICAgIGNvbnNvbGUuZXJyb3IoYCR7cGF0aH1cXG4ke3JlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWApO1xuICAgICAgICB9XG4gICAgICAgIC8vIENvbXBpbGVyIGRldGVjdGlvbiBjYW4gc3VjY2VlZCBiZWZvcmUgYSBkZXBlbmRlbmN5IGZhaWxzLiBQcmVzZXJ2ZSB0aGUgbWFuaWZlc3QncyBhY3R1YWwgZXJyb3IsXG4gICAgICAgIC8vIGFuZCBwcmludCBpdCBsYXN0IHNvIGJvdW5kZWQgdGVybWluYWwgZXhjZXJwdHMgcmV0YWluIHRoZSBjYXVzZSByYXRoZXIgdGhhbiBjb21waWxlciB3YXJuaW5ncy5cbiAgICAgICAgY29uc3QgbWFuaWZlc3QgPSBqb2luKGRpcmVjdG9yeSwgXCJ2Y3BrZy1tYW5pZmVzdC1pbnN0YWxsLmxvZ1wiKTtcbiAgICAgICAgaWYgKGV4aXN0c1N5bmMobWFuaWZlc3QpICYmIGxzdGF0U3luYyhtYW5pZmVzdCkuaXNGaWxlKCkpIHtcbiAgICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgICBjb3B5RmlsZVN5bmMobWFuaWZlc3QsIGpvaW4ob3V0cHV0LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpKTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgLy8gY29kZXFsW2pzL2ZpbGUtc3lzdGVtLXJhY2VdIFRoaXMgaXMgYSByZWFkLW9ubHkgZGlhZ25vc3RpYyBmcm9tIHRoZSBvd25lZCBidWlsZCBkaXJlY3Rvcnk7IHRoZSBjaGVjayBncmFudHMgbm8gcGVybWlzc2lvbiB0byBtb2RpZnkgaXQuXG4gICAgICAgICAgICBgJHttYW5pZmVzdH1cXG4ke3JlYWRGaWxlU3luYyhtYW5pZmVzdCwgXCJ1dGY4XCIpLnNsaWNlKC04MTkyKS5zcGxpdCgvXFxyP1xcbi8pLnNsaWNlKC00MCkuam9pbihcIlxcblwiKX1gLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKHBvcnRMb2dzLmxlbmd0aCB8fCBleGlzdHNTeW5jKG1hbmlmZXN0KSkgY29uc29sZS5lcnJvcihgQ01ha2UgZmFpbHVyZSBsb2dzOiAke291dHB1dH1gKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGNvbnNvbGUuZXJyb3IoYENvdWxkIG5vdCByZXRhaW4gQ01ha2UgZmFpbHVyZSBsb2dzOiAke1N0cmluZyhlcnJvcil9YCk7XG4gICAgICB9XG4gICAgfVxuICAgIGZ1bmN0aW9uIGZpbGVzKGRpcmVjdG9yeTogc3RyaW5nKTogc3RyaW5nW10ge1xuICAgICAgcmV0dXJuIHJlYWRkaXJTeW5jKGRpcmVjdG9yeSwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgICAgICBlbnRyeS5pc0RpcmVjdG9yeSgpID8gZmlsZXMoam9pbihkaXJlY3RvcnksIGVudHJ5Lm5hbWUpKSA6IFtqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSldLFxuICAgICAgKTtcbiAgICB9XG4gICAgY29uc3Qgc291cmNlcyA9IFtcInNyY1wiLCBcImluY2x1ZGVcIiwgXCJ0ZXN0c1wiXVxuICAgICAgLmZpbHRlcigoZGlyKSA9PiBleGlzdHNTeW5jKGRpcikpXG4gICAgICAuZmxhdE1hcChmaWxlcylcbiAgICAgIC5maWx0ZXIoKGZpbGUpID0+IC9cXC4oPzpjfGNwcHxofGhwcCkkLy50ZXN0KGZpbGUpKTtcbiAgICBmdW5jdGlvbiBjb21waWxlckFyZ3VtZW50cyhjb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSBzZWxlY3RlZENvbXBpbGVyKSB7XG4gICAgICBjb25zdCBleGVjdXRhYmxlID1cbiAgICAgICAgY29tcGlsZXIgPT09IHNlbGVjdGVkQ29tcGlsZXIgPyBwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DQ1wiIDogXCJXT1JLQkVOQ0hfQ1hYXCJdIDogdW5kZWZpbmVkO1xuICAgICAgcmV0dXJuIFtcbiAgICAgICAgYC1EQ01BS0VfJHtsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIkNcIiA6IFwiQ1hYXCJ9X0NPTVBJTEVSPSR7ZXhlY3V0YWJsZSA/PyBjb21waWxlckNhdGFsb2dbY29tcGlsZXJdLmV4ZWN1dGFibGVzW2xhbmd1YWdlXX1gLFxuICAgICAgXTtcbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gY29uZmlndXJlKGRpcmVjdG9yeTogc3RyaW5nLCBvcHRpb25zOiBzdHJpbmdbXSA9IFtdLCBjb21waWxlcjogQ29tcGlsZXJGYW1pbHkgPSBzZWxlY3RlZENvbXBpbGVyKSB7XG4gICAgICByZXF1ZXN0Q01ha2VUYXJnZXRzKGRpcmVjdG9yeSk7XG4gICAgICBpZiAodXNlVmNwa2cpIHtcbiAgICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICBcInZjcGtnLXByZXBhcmVcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIGRpcmVjdG9yeSxcbiAgICAgICAgICBcIi0tY29tcGlsZXJcIixcbiAgICAgICAgICBjb21waWxlcixcbiAgICAgICAgICAuLi4ob3B0aW9ucy5pbmNsdWRlcyhcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIikgPyBbXCItLXNhbml0aXplcnNcIl0gOiBbXSksXG4gICAgICAgIF0pO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19ESVNBQkxFX01FVFJJQ1MgPSBcIjFcIjtcbiAgICAgICAgcHJvY2Vzcy5lbnYuVkNQS0dfRk9SQ0VfU1lTVEVNX0JJTkFSSUVTID0gXCIxXCI7XG4gICAgICAgIGRlbGV0ZSBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9ET1dOTE9BREVEX0JJTkFSSUVTO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19NQVhfQ09OQ1VSUkVOQ1kgPSBwYXJhbGxlbGlzbTtcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgcm9vdCxcbiAgICAgICAgICBcIi1CXCIsXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIFwiLUdcIixcbiAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgXCItRENNQUtFX0JVSUxEX1RZUEU9RGVidWdcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0xUTz1vZmZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9GRlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1BPUlRBQkxFX09OTFk9T0ZGXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9QR089b2ZmXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9TVEFUSUNfQU5BTFlTSVM9T0ZGXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9IQVJERU5JTkc9T0ZGXCIsXG4gICAgICAgICAgLi4uKHVzZVZjcGtnXG4gICAgICAgICAgICA/IFtgLURDTUFLRV9UT09MQ0hBSU5fRklMRT0ke2pvaW4oZGlyZWN0b3J5LCBcIndvcmtiZW5jaC12Y3BrZy5jbWFrZVwiKX1gXVxuICAgICAgICAgICAgOiBjb21waWxlckFyZ3VtZW50cyhjb21waWxlcikpLFxuICAgICAgICAgIC4uLigocHJvY2Vzcy5lbnZbbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJXT1JLQkVOQ0hfQ19TVEFOREFSRFwiIDogXCJXT1JLQkVOQ0hfQ1hYX1NUQU5EQVJEXCJdID8/XG4gICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEKVxuICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgYC1EV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEPSR7cHJvY2Vzcy5lbnZbbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJXT1JLQkVOQ0hfQ19TVEFOREFSRFwiIDogXCJXT1JLQkVOQ0hfQ1hYX1NUQU5EQVJEXCJdID8/IHByb2Nlc3MuZW52LldPUktCRU5DSF9MQU5HVUFHRV9TVEFOREFSRCA/PyBcIlwifWAsXG4gICAgICAgICAgICAgIF1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIGAtRFdPUktCRU5DSF9DT01QSUxFUl9GQU1JTFk9JHtjb21waWxlcn1gLFxuICAgICAgICAgIGAtRFdPUktCRU5DSF9DT01QSUxFUl9NSU5JTVVNPSR7Y29tcGlsZXIgPT09IHNlbGVjdGVkQ29tcGlsZXIgPyAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSX01JTklNVU0gPz8gXCJcIikgOiBcIlwifWAsXG4gICAgICAgICAgLi4uKHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiBvcHRpb25zLmluY2x1ZGVzKFwiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiKVxuICAgICAgICAgICAgPyBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsV2l0aERlYkluZm9cIl1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIF0pO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgY29sbGVjdENNYWtlRmFpbHVyZUxvZ3MoZGlyZWN0b3J5KTtcbiAgICAgICAgdGhyb3cgZXJyb3I7XG4gICAgICB9XG4gICAgfVxuICAgIGFzeW5jIGZ1bmN0aW9uIHRlc3QoZGlyZWN0b3J5OiBzdHJpbmcsIHByb2ZpbGVzPzogc3RyaW5nKSB7XG4gICAgICBta2RpclN5bmMoXCJjb3ZlcmFnZVwiLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGNvbnN0IHJlc3VsdHMgPSBqb2luKHJvb3QsIFwiY292ZXJhZ2VcIiwgYHRlc3RzLSR7ZGlyZWN0b3J5LnNsaWNlKGJ1aWxkcy5sZW5ndGggKyAxKS5yZXBsYWNlQWxsKHNlcCwgXCItXCIpfS54bWxgKTtcbiAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgZGlyZWN0b3J5LCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgIGF3YWl0IHJ1bihcbiAgICAgICAgXCJjdGVzdFwiLFxuICAgICAgICBbXCItLXRlc3QtZGlyXCIsIGRpcmVjdG9yeSwgXCItLW91dHB1dC1vbi1mYWlsdXJlXCIsIFwiLS1uby10ZXN0cz1lcnJvclwiLCBcIi0tb3V0cHV0LWp1bml0XCIsIHJlc3VsdHNdLFxuICAgICAgICB7XG4gICAgICAgICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCAuLi4ocHJvZmlsZXMgPyB7IExMVk1fUFJPRklMRV9GSUxFOiBqb2luKHByb2ZpbGVzLCBcIiVwLSVtLnByb2ZyYXdcIikgfSA6IHt9KSB9LFxuICAgICAgICB9LFxuICAgICAgKTtcbiAgICAgIGNvbnN0IHJlcG9ydCA9IHJlYWRGaWxlU3luYyhyZXN1bHRzLCBcInV0ZjhcIik7XG4gICAgICBmb3IgKGNvbnN0IG1hdGNoIG9mIHJlcG9ydC5tYXRjaEFsbCgvPHRlc3RjYXNlXFxiKFtePl0rKT4vZykpIHtcbiAgICAgICAgYXNzZXJ0Lm9rKG1hdGNoWzFdLCBcIk1pc3NpbmcgdGVzdGNhc2UgYXR0cmlidXRlc1wiKTtcbiAgICAgICAgY29uc3QgbmFtZSA9IC9cXGJuYW1lPVwiKFteXCJdKylcIi8uZXhlYyhtYXRjaFsxXSk/LlsxXTtcbiAgICAgICAgY29uc3QgZWxhcHNlZCA9IE51bWJlcigvXFxidGltZT1cIihbXlwiXSspXCIvLmV4ZWMobWF0Y2hbMV0pPy5bMV0pO1xuICAgICAgICBpZiAocm9sZSAhPT0gXCJjb3ZlcmFnZVwiICYmIGVsYXBzZWQgPiBwb2xpY3kuc2xvd190ZXN0X3NlY29uZHMpIHtcbiAgICAgICAgICBlbWl0Q2hlY2tEZXRhaWwoe1xuICAgICAgICAgICAgdmVyc2lvbjogMSxcbiAgICAgICAgICAgIGtpbmQ6IFwic2xvd1wiLFxuICAgICAgICAgICAgc2NvcGU6IFwidGVzdFwiLFxuICAgICAgICAgICAgbmFtZTogU3RyaW5nKG5hbWUpLFxuICAgICAgICAgICAgZWxhcHNlZFNlY29uZHM6IGVsYXBzZWQsXG4gICAgICAgICAgICB0aHJlc2hvbGRTZWNvbmRzOiBwb2xpY3kuc2xvd190ZXN0X3NlY29uZHMsXG4gICAgICAgICAgfSk7XG4gICAgICAgICAgY29uc29sZS5lcnJvcihcbiAgICAgICAgICAgIGBTTE9XIHRlc3QgJHtTdHJpbmcobmFtZSl9OiAke1N0cmluZyhlbGFwc2VkKX1zIChzb2Z0IGNhcCAke1N0cmluZyhwb2xpY3kuc2xvd190ZXN0X3NlY29uZHMpfXM7IGFkdmlzb3J5IG9ubHkpYCxcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgYXN5bmMgZnVuY3Rpb24gdmVyaWZ5UmVsZWFzZShkaXJlY3Rvcnk6IHN0cmluZykge1xuICAgICAgYXdhaXQgdGVzdChkaXJlY3RvcnkpO1xuICAgICAgY29uc3QgYmluYXJ5ID0gcmVsZWFzZUJpbmFyeShkaXJlY3RvcnkpO1xuICAgICAgYXdhaXQgdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KGRpcm5hbWUoYmluYXJ5KSk7XG4gICAgICByZXR1cm4gYmluYXJ5O1xuICAgIH1cblxuICAgIGFzeW5jIGZ1bmN0aW9uIHZlcmlmeUJpbmFyeURpcmVjdG9yeShkaXJlY3Rvcnk6IHN0cmluZykge1xuICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgam9pbihyb290LCBwb2xpY3kuY21ha2U/LnJlbGVhc2VfdmVyaWZpZXIgPz8gXCJzY3JpcHRzL3JlbGVhc2UtdmVyaWZ5Lm1qc1wiKSxcbiAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgXSk7XG4gICAgfVxuXG4gICAgYXN5bmMgZnVuY3Rpb24gcmVqZWN0THRvKG5hbWU6IHN0cmluZywgb3B0aW9uczogc3RyaW5nW10sIGRpYWdub3N0aWM6IFJlZ0V4cCkge1xuICAgICAgLy8gUmV1c2UgdGhlIHZlcmlmaWVkIG9mZi1tb2RlIGRlcGVuZGVuY3kgaW5zdGFsbGF0aW9uLCB3aXRob3V0IHJlaW5zdGFsbGluZyBkZXBlbmRlbmNpZXMuXG4gICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBqb2IuY29tbWFuZChcbiAgICAgICAgXCJjbWFrZVwiLFxuICAgICAgICBbXG4gICAgICAgICAgXCItU1wiLFxuICAgICAgICAgIFwiLlwiLFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBqb2luKGJ1aWxkcywgYGx0by1yZWplY3QtJHtuYW1lfWApLFxuICAgICAgICAgIFwiLUdcIixcbiAgICAgICAgICBcIk5pbmphXCIsXG4gICAgICAgICAgLi4uKCF1c2VWY3BrZ1xuICAgICAgICAgICAgPyBjb21waWxlckFyZ3VtZW50cygpXG4gICAgICAgICAgICA6IFtcbiAgICAgICAgICAgICAgICBgLURDTUFLRV9UT09MQ0hBSU5fRklMRT0ke2pvaW4oYnVpbGRzLCBcImx0by1vZmZcIiwgXCJ3b3JrYmVuY2gtdmNwa2cuY21ha2VcIil9YCxcbiAgICAgICAgICAgICAgICBcIi1EVkNQS0dfTUFOSUZFU1RfSU5TVEFMTD1PRkZcIixcbiAgICAgICAgICAgICAgXSksXG4gICAgICAgICAgXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPWZ1bGxcIixcbiAgICAgICAgICAuLi5vcHRpb25zLFxuICAgICAgICBdLFxuICAgICAgICB7IGNhcHR1cmU6IHRydWUsIGN3ZDogcm9vdCB9LFxuICAgICAgKTtcbiAgICAgIGNvbnN0IG91dHB1dCA9IGAke3Jlc3VsdC5zdGRvdXR9JHtyZXN1bHQuc3RkZXJyfWA7XG4gICAgICBpZiAocmVzdWx0LmVycm9yIHx8IHJlc3VsdC5zdGF0dXMgPT09IG51bGwgfHwgcmVzdWx0LnN0YXR1cyA9PT0gMCB8fCAhZGlhZ25vc3RpYy50ZXN0KG91dHB1dCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgRXhwZWN0ZWQgTFRPIHJlamVjdGlvbiBmb3IgJHtuYW1lfTogJHtyZXN1bHQuZXJyb3IgPz8gb3V0cHV0fWApO1xuICAgICAgY29uc29sZS5sb2coYFZlcmlmaWVkIExUTyByZWplY3Rpb246ICR7bmFtZX1gKTtcbiAgICB9XG5cbiAgICBpZiAocm9sZSA9PT0gXCJyZWxlYXNlLXZlcmlmeVwiKSB7XG4gICAgICBhd2FpdCB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoXG4gICAgICAgIHJlc29sdmUoXG4gICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfQVJUSUZBQ1QgPz9cbiAgICAgICAgICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX09VVFBVVCA/P1xuICAgICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSID8/XG4gICAgICAgICAgICBcImRpc3RcIixcbiAgICAgICAgKSxcbiAgICAgICk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImFjcXVpcmVcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcImRlcGVuZGVuY3ktcHJlcGFyYXRpb25cIikpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJmb3JtYXRcIiB8fCByb2xlID09PSBcImZvcm1hdC13cml0ZVwiKSB7XG4gICAgICBhd2FpdCBydW4oXCJjbGFuZy1mb3JtYXRcIiwgWy4uLihyb2xlID09PSBcImZvcm1hdFwiID8gW1wiLS1kcnktcnVuXCIsIFwiLS1XZXJyb3JcIl0gOiBbXCItaVwiXSksIC4uLnNvdXJjZXNdKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwibGludFwiKSB7XG4gICAgICBhd2FpdCBydW4oXCJjbGFuZy10aWR5XCIsIFtcIi0tdmVyaWZ5LWNvbmZpZ1wiXSk7XG4gICAgICBjb25zdCBhbmFseXNpcyA9IHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiY2xhbmdcIiA/IGRlYnVnIDogam9pbihidWlsZHMsIFwiYW5hbHlzaXMtY2xhbmdcIik7XG4gICAgICBhd2FpdCBjb25maWd1cmUoYW5hbHlzaXMsIFtdLCBcImNsYW5nXCIpO1xuICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBhbmFseXNpcywgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzLmZpbHRlcigoZmlsZSkgPT4gL1xcLig/OmN8Y3BwKSQvLnRlc3QoZmlsZSkpKVxuICAgICAgICBhd2FpdCBydW4oXCJjbGFuZy10aWR5XCIsIFtcIi1wXCIsIGFuYWx5c2lzLCBzb3VyY2VdKTtcbiAgICAgIGlmICgoc2VsZWN0ZWRDb21waWxlciA9PT0gXCJnY2NcIiAmJiBsYW5ndWFnZSA9PT0gXCJjXCIpIHx8IHNlbGVjdGVkQ29tcGlsZXIgPT09IFwibXN2Y1wiKSB7XG4gICAgICAgIGNvbnN0IGFkZGl0aW9uYWwgPSBqb2luKGJ1aWxkcywgYGFuYWx5c2lzLSR7c2VsZWN0ZWRDb21waWxlcn1gKTtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGFkZGl0aW9uYWwsIFtcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PTlwiXSk7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgYWRkaXRpb25hbCwgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInBnb1wiKSB7XG4gICAgICBjb25zdCByZWplY3Rpb24gPSBqb2luKGpvYi5kaXJlY3RvcnksIFwib3B0aW1pemF0aW9uLWNvbnRyYWN0XCIpO1xuICAgICAgbWtkaXJTeW5jKHJlamVjdGlvbik7XG4gICAgICB0cnkge1xuICAgICAgICBjb3B5RmlsZVN5bmMoam9pbihyb290LCBcImNtYWtlL1dvcmtiZW5jaE9wdGltaXphdGlvbi5jbWFrZVwiKSwgam9pbihyZWplY3Rpb24sIFwib3B0aW1pemF0aW9uLmNtYWtlXCIpKTtcbiAgICAgICAgY29uc3QgY21ha2VMYW5ndWFnZSA9IGxhbmd1YWdlID09PSBcImNcIiA/IFwiQ1wiIDogXCJDWFhcIjtcbiAgICAgICAgd3JpdGVGaWxlU3luYyhcbiAgICAgICAgICBqb2luKHJlamVjdGlvbiwgXCJDTWFrZUxpc3RzLnR4dFwiKSxcbiAgICAgICAgICBgY21ha2VfbWluaW11bV9yZXF1aXJlZChWRVJTSU9OIDMuMjUpXFxucHJvamVjdChPcHRpbWl6YXRpb24gTEFOR1VBR0VTICR7Y21ha2VMYW5ndWFnZX0pXFxuaW5jbHVkZShvcHRpbWl6YXRpb24uY21ha2UpXFxud29ya2JlbmNoX29wdGltaXphdGlvbigke2NtYWtlTGFuZ3VhZ2V9KVxcbmAsXG4gICAgICAgICk7XG4gICAgICAgIGNvbnN0IGNhc2VzOiBbc3RyaW5nLCBzdHJpbmdbXSwgUmVnRXhwXVtdID0gW1xuICAgICAgICAgIFtcImludmFsaWQtbW9kZVwiLCBbXCItRFdPUktCRU5DSF9QR089aW52YWxpZFwiXSwgL211c3Qgc2VsZWN0IG9mZiwgZ2VuZXJhdGUsIG9yIHVzZS9dLFxuICAgICAgICAgIFtcIm1pc3NpbmctcHJvZmlsZVwiLCBbXCItRFdPUktCRU5DSF9QR089dXNlXCJdLCAvUEdPIHByb2ZpbGVzPyAoPzppc3xhcmUpIG1pc3NpbmcvXSxcbiAgICAgICAgICBbXCJtaXhlZC1jb3ZlcmFnZVwiLCBbXCItRFdPUktCRU5DSF9QR089Z2VuZXJhdGVcIiwgXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PTlwiXSwgL3dpdGhvdXQgY292ZXJhZ2Ugb3Igc2FuaXRpemVycy9dLFxuICAgICAgICBdO1xuICAgICAgICBmb3IgKGNvbnN0IFtuYW1lLCBmbGFncywgbWVzc2FnZV0gb2YgY2FzZXMpIHtcbiAgICAgICAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBqb2IuY29tbWFuZChcbiAgICAgICAgICAgIFwiY21ha2VcIixcbiAgICAgICAgICAgIFtcbiAgICAgICAgICAgICAgXCItU1wiLFxuICAgICAgICAgICAgICByZWplY3Rpb24sXG4gICAgICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICAgICAgam9pbihyZWplY3Rpb24sIG5hbWUpLFxuICAgICAgICAgICAgICBcIi1HXCIsXG4gICAgICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICAgICAgLi4uY29tcGlsZXJBcmd1bWVudHMoKSxcbiAgICAgICAgICAgICAgXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLFxuICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfUEdPX0RJUkVDVE9SWT0ke2pvaW4ocmVqZWN0aW9uLCBcInByb2ZpbGVzXCIpfWAsXG4gICAgICAgICAgICAgIC4uLmZsYWdzLFxuICAgICAgICAgICAgXSxcbiAgICAgICAgICAgIHsgY2FwdHVyZTogdHJ1ZSwgY3dkOiByb290IH0sXG4gICAgICAgICAgKTtcbiAgICAgICAgICBhc3NlcnQub2soXG4gICAgICAgICAgICAhcmVzdWx0LmVycm9yICYmXG4gICAgICAgICAgICAgIHJlc3VsdC5zdGF0dXMgIT09IG51bGwgJiZcbiAgICAgICAgICAgICAgcmVzdWx0LnN0YXR1cyAhPT0gMCAmJlxuICAgICAgICAgICAgICBtZXNzYWdlLnRlc3QocmVzdWx0LnN0ZG91dCArIHJlc3VsdC5zdGRlcnIpLFxuICAgICAgICAgICAgYFBHTyAke25hbWV9IG11c3QgZmFpbCB3aXRoIGEgdXNlZnVsIGRpYWdub3N0aWM6ICR7U3RyaW5nKHJlc3VsdC5lcnJvciA/PyByZXN1bHQuc3Rkb3V0ICsgcmVzdWx0LnN0ZGVycil9YCxcbiAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBybVN5bmMocmVqZWN0aW9uLCB7IGZvcmNlOiB0cnVlLCByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICB9XG5cbiAgICAgIGNvbnN0IHsgbmF0aXZlUEdPIH0gPSBhd2FpdCBpbXBvcnQoXCIuL25hdGl2ZS1wZ28ubWpzXCIpO1xuICAgICAgYXdhaXQgbmF0aXZlUEdPKHtcbiAgICAgICAgYnVpbGRzLFxuICAgICAgICBsYW5ndWFnZSxcbiAgICAgICAgY29tcGlsZXI6IHNlbGVjdGVkQ29tcGlsZXIsXG4gICAgICAgIGNvbmZpZ3VyZSxcbiAgICAgICAgdGVzdCxcbiAgICAgICAgdmVyaWZ5OiB2ZXJpZnlSZWxlYXNlLFxuICAgICAgICB2ZXJpZnlCaW5hcnlEaXJlY3RvcnksXG4gICAgICAgIHJlbGVhc2VCaW5hcnksXG4gICAgICAgIHJ1bixcbiAgICAgICAgam9iLFxuICAgICAgfSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImhhcmRlbmluZ1wiKSB7XG4gICAgICBjb25zdCBkaXJlY3RvcnkgPSBqb2luKGJ1aWxkcywgXCJoYXJkZW5lZFwiKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShkaXJlY3RvcnksIFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIFwiLURXT1JLQkVOQ0hfSEFSREVOSU5HPU9OXCJdKTtcbiAgICAgIGNvbnN0IGJpbmFyeSA9IGF3YWl0IHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5KTtcbiAgICAgIGNvbnN0IHsgaW5zcGVjdEhhcmRlbmluZyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9leGVjdXRhYmxlLWhhcmRlbmluZy5tanNcIik7XG4gICAgICBjb25zb2xlLmxvZyhKU09OLnN0cmluZ2lmeShpbnNwZWN0SGFyZGVuaW5nKHJlYWRGaWxlU3luYyhiaW5hcnkpKSkpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJidWlsZFwiIHx8IHJvbGUgPT09IFwiZG9jc1wiIHx8IHJvbGUgPT09IFwicmVsZWFzZVwiKSB7XG4gICAgICBjb25zdCBkaXJlY3RvcnkgPSByb2xlID09PSBcInJlbGVhc2VcIiA/IGpvaW4oYnVpbGRzLCBcInJlbGVhc2VcIikgOiBkZWJ1ZztcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShcbiAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICByb2xlID09PSBcInJlbGVhc2VcIlxuICAgICAgICAgID8gW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgYC1EV09SS0JFTkNIX0xUTz0ke3Byb2Nlc3MuZW52LldPUktCRU5DSF9MVE8gPz8gXCJvZmZcIn1gXVxuICAgICAgICAgIDogW10sXG4gICAgICApO1xuICAgICAgaWYgKHJvbGUgPT09IFwicmVsZWFzZVwiKSB7XG4gICAgICAgIGNvbnN0IGJpbmFyeSA9IGF3YWl0IHZlcmlmeVJlbGVhc2UoZGlyZWN0b3J5KTtcbiAgICAgICAgY29uc3Qgb3V0cHV0ID0gcmVzb2x2ZShwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUkVMRUFTRV9PVVRQVVQgPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSID8/IFwiZGlzdFwiKTtcbiAgICAgICAgbWtkaXJTeW5jKG91dHB1dCwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICAgIGNvcHlGaWxlU3luYyhiaW5hcnksIGpvaW4ob3V0cHV0LCBiYXNlbmFtZShiaW5hcnkpKSk7XG4gICAgICAgIGNvcHlGaWxlU3luYyhcIkxJQ0VOU0VcIiwgam9pbihvdXRwdXQsIFwiTElDRU5TRVwiKSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGRpcmVjdG9yeSwgXCItLXBhcmFsbGVsXCIsIHBhcmFsbGVsaXNtXSk7XG4gICAgICAgIGlmIChyb2xlID09PSBcImRvY3NcIilcbiAgICAgICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcImRvY3NcIiwgXCJSRUFETUUubWRcIl0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJsdG9cIikge1xuICAgICAgZm9yIChjb25zdCBtb2RlIG9mIHNlbGVjdGVkQ29tcGlsZXIgPT09IFwiY2xhbmdcIiA/IFtcIm9mZlwiLCBcInRoaW5cIiwgXCJmdWxsXCJdIDogW1wib2ZmXCIsIFwiZnVsbFwiXSkge1xuICAgICAgICBjb25zdCBkaXJlY3RvcnkgPSBqb2luKGJ1aWxkcywgYGx0by0ke21vZGV9YCk7XG4gICAgICAgIGF3YWl0IGNvbmZpZ3VyZShkaXJlY3RvcnksIFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsIGAtRFdPUktCRU5DSF9MVE89JHttb2RlfWBdKTtcbiAgICAgICAgYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgfVxuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiaW52YWxpZFwiLCBbXCItRFdPUktCRU5DSF9MVE89dW5rbm93blwiXSwgL211c3Qgc2VsZWN0IG9mZiwgdGhpbiwgb3IgZnVsbC8pO1xuICAgICAgYXdhaXQgcmVqZWN0THRvKFwiZGVidWdcIiwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPURlYnVnXCJdLCAvc2VwYXJhdGUgb3B0aW1pemVkIHNpbmdsZS1jb25maWd1cmF0aW9uIGJ1aWxkLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJjb3ZlcmFnZVwiLCBbXCItRFdPUktCRU5DSF9DT1ZFUkFHRT1PTlwiXSwgL3NlcGFyYXRlIExUTyBidWlsZCBmcm9tIGNvdmVyYWdlIGFuZCBzYW5pdGl6ZXJzLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJzYW5pdGl6ZXJzXCIsIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIl0sIC9zZXBhcmF0ZSBMVE8gYnVpbGQgZnJvbSBjb3ZlcmFnZSBhbmQgc2FuaXRpemVycy8pO1xuICAgICAgaWYgKHNlbGVjdGVkQ29tcGlsZXIgIT09IFwiY2xhbmdcIilcbiAgICAgICAgYXdhaXQgcmVqZWN0THRvKFwidGhpblwiLCBbXCItRFdPUktCRU5DSF9MVE89dGhpblwiXSwgL2RvZXMgbm90IHN1cHBvcnQgdGhlIHJlcXVlc3RlZCBMVE8gbW9kZS8pO1xuICAgICAgZWxzZSBhd2FpdCByZWplY3RMdG8oXCJ0b29sLXZlcnNpb25cIiwgW2AtRGx0b19saW5rZXI9JHtwcm9jZXNzLmV4ZWNQYXRofWBdLCAvbXVzdFxccyttYXRjaFxccytDbGFuZy8pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJ0ZXN0XCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShkZWJ1Zyk7XG4gICAgICBhd2FpdCB0ZXN0KGRlYnVnKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiY292ZXJhZ2VcIikge1xuICAgICAgY29uc3QgeyBuYXRpdmVDb3ZlcmFnZVNvdXJjZXMsIGFzc2VydE5hdGl2ZUNvdmVyYWdlU2NvcGUgfSA9IGF3YWl0IGltcG9ydChcIi4vbmF0aXZlLWNvdmVyYWdlLm1qc1wiKTtcbiAgICAgIGlmIChleGlzdHNTeW5jKFwiY292ZXJhZ2VcIikgJiYgbHN0YXRTeW5jKFwiY292ZXJhZ2VcIikuaXNTeW1ib2xpY0xpbmsoKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiY292ZXJhZ2UgbXVzdCBiZSBhIHJlYWwgZGlyZWN0b3J5XCIpO1xuICAgICAgbWtkaXJTeW5jKFwiY292ZXJhZ2VcIiwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgcmVhZGRpclN5bmMoXCJjb3ZlcmFnZVwiKSlcbiAgICAgICAgaWYgKG5hbWUgIT09IFwiY292ZXJhZ2Utc3VtbWFyeS5qc29uXCIpIHJtU3luYyhqb2luKFwiY292ZXJhZ2VcIiwgbmFtZSksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgICAgIGlmIChzZWxlY3RlZENvbXBpbGVyICE9PSBcImNsYW5nXCIpIHtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGRlYnVnKTtcbiAgICAgICAgYXdhaXQgdGVzdChkZWJ1Zyk7XG4gICAgICB9XG4gICAgICBjb25zdCBpbnN0cnVtZW50ZWQgPSBqb2luKGJ1aWxkcywgXCJjb3ZlcmFnZVwiKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShpbnN0cnVtZW50ZWQsIFtcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCBcImNsYW5nXCIpO1xuICAgICAgY29uc3QgdGVtcG9yYXJ5ID0gbWtkdGVtcFN5bmMoam9pbihpbnN0cnVtZW50ZWQsIFwicHJvZmlsZXMtXCIpKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHRlc3QoaW5zdHJ1bWVudGVkLCB0ZW1wb3JhcnkpO1xuICAgICAgICBjb25zdCBwcm9maWxlcyA9IGZpbGVzKHRlbXBvcmFyeSkuZmlsdGVyKChmaWxlOiBzdHJpbmcpID0+IGZpbGUuZW5kc1dpdGgoXCIucHJvZnJhd1wiKSk7XG4gICAgICAgIGlmICghcHJvZmlsZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJjb3ZlcmFnZSBwcm9kdWNlZCBubyBleGVjdXRpb24gcHJvZmlsZXNcIik7XG4gICAgICAgIGNvbnN0IG1lcmdlZCA9IGpvaW4odGVtcG9yYXJ5LCBcIm1lcmdlZC5wcm9mZGF0YVwiKTtcbiAgICAgICAgYXdhaXQgcnVuKFwibGx2bS1wcm9mZGF0YVwiLCBbXCJtZXJnZVwiLCBcIi1zcGFyc2VcIiwgLi4ucHJvZmlsZXMsIFwiLW9cIiwgbWVyZ2VkXSk7XG4gICAgICAgIGNvbnN0IHNvdXJjZUZpbGVzID0gbmF0aXZlQ292ZXJhZ2VTb3VyY2VzKHNvdXJjZXMuZmlsdGVyKChmaWxlKSA9PiAhZmlsZS5zdGFydHNXaXRoKGB0ZXN0cyR7c2VwfWApKSk7XG4gICAgICAgIGNvbnN0IGNvdmVyYWdlQXJncyA9IFtcbiAgICAgICAgICAuLi5jbWFrZVRhcmdldE91dHB1dHMoaW5zdHJ1bWVudGVkLCBcImNvdmVyYWdlXCIsIHBvbGljeS5jbWFrZSkuZmxhdE1hcCgocGF0aCwgaW5kZXgpID0+XG4gICAgICAgICAgICBpbmRleCA/IFtcIi1vYmplY3RcIiwgcGF0aF0gOiBbcGF0aF0sXG4gICAgICAgICAgKSxcbiAgICAgICAgICBgLWluc3RyLXByb2ZpbGU9JHttZXJnZWR9YCxcbiAgICAgICAgICAuLi5zb3VyY2VGaWxlcyxcbiAgICAgICAgXTtcbiAgICAgICAgYXdhaXQgcnVuKFwibGx2bS1jb3ZcIiwgW1wicmVwb3J0XCIsIC4uLmNvdmVyYWdlQXJnc10pO1xuICAgICAgICBjb25zdCByZXBvcnQgPSBKU09OLnBhcnNlKGF3YWl0IHJ1bihcImxsdm0tY292XCIsIFtcImV4cG9ydFwiLCAuLi5jb3ZlcmFnZUFyZ3NdLCB7IHN0ZGlvOiBcInBpcGVcIiB9KSkgYXMge1xuICAgICAgICAgIGRhdGE6IHsgZmlsZXM6IHsgZmlsZW5hbWU6IHN0cmluZyB9W107IHRvdGFsczogUmVjb3JkPHN0cmluZywgeyBjb3VudDogbnVtYmVyOyBwZXJjZW50OiBudW1iZXIgfT4gfVtdO1xuICAgICAgICB9O1xuICAgICAgICB3cml0ZUZpbGVTeW5jKFwiY292ZXJhZ2UvcmVwb3J0Lmpzb25cIiwgSlNPTi5zdHJpbmdpZnkocmVwb3J0KSk7XG4gICAgICAgIGFzc2VydC5vayhyZXBvcnQuZGF0YVswXSwgXCJMTFZNIGNvdmVyYWdlIGRpZCBub3QgcmVwb3J0IHRvdGFsc1wiKTtcbiAgICAgICAgYXNzZXJ0TmF0aXZlQ292ZXJhZ2VTY29wZShcbiAgICAgICAgICByZXBvcnQuZGF0YVswXS5maWxlcy5tYXAoKGZpbGUpID0+IGZpbGUuZmlsZW5hbWUpLFxuICAgICAgICAgIHNvdXJjZUZpbGVzLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCB0b3RhbCA9IHJlcG9ydC5kYXRhWzBdLnRvdGFscztcbiAgICAgICAgZm9yIChjb25zdCBbbWV0cmljLCBtaW5pbXVtXSBvZiBPYmplY3QuZW50cmllcyhwb2xpY3kuY292ZXJhZ2UpKSB7XG4gICAgICAgICAgaWYgKCF0b3RhbFttZXRyaWNdIHx8IHRvdGFsW21ldHJpY10uY291bnQgPT09IDAgfHwgdG90YWxbbWV0cmljXS5wZXJjZW50IDwgbWluaW11bSlcbiAgICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICAgICAgYCR7bWV0cmljfSBjb3ZlcmFnZSAke1N0cmluZyh0b3RhbFttZXRyaWNdPy5wZXJjZW50ID8/IFwibWlzc2luZ1wiKX0lIGlzIGJlbG93ICR7U3RyaW5nKG1pbmltdW0pfSVgLFxuICAgICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgfSBmaW5hbGx5IHtcbiAgICAgICAgcm1TeW5jKHRlbXBvcmFyeSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJzYW5pdGl6ZXJzXCIpIHtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJhXCIpLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCJdKTtcbiAgICAgIGF3YWl0IHRlc3Qoam9pbihidWlsZHMsIFwiYVwiKSk7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwicFwiKSwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiLCBcIi1EV09SS0JFTkNIX1BPUlRBQkxFX09OTFk9T05cIl0pO1xuICAgICAgYXdhaXQgdGVzdChqb2luKGJ1aWxkcywgXCJwXCIpKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiZXhwZWN0ZWQgYnVpbGQsIHJlbGVhc2UsIGZvcm1hdCwgZm9ybWF0LXdyaXRlLCBsaW50LCB0ZXN0LCBjb3ZlcmFnZSwgc2FuaXRpemVycywgb3IgbHRvXCIpO1xuICAgIH1cbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxPQUFPLFlBQVk7QUFDbkIsU0FBUyxvQkFBb0IsMkJBQXNEO0FBQ25GLFNBQVMsMEJBQTBEO0FBRW5FO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLFVBQVUsU0FBUyxNQUFNLFVBQVUsU0FBUyxXQUFXO0FBQ2hFLFNBQVMscUJBQXFCO0FBRTlCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxPQUVLO0FBRVAsZUFBc0IsZ0JBQWdCLFVBQXVCLGNBQXNCLE1BQTZCO0FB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QjtBQUNoRCxjQUFNLElBQUksaUJBQWlCLENBQUMsU0FBUyxXQUFXLEdBQUcsVUFBVSxNQUFNLE1BQU0sQ0FBQztBQUMxRSxjQUFNLGNBQWMsc0JBQXNCLFFBQVEsT0FBTyxDQUFDLFNBQVMsQ0FBQyxLQUFLLFdBQVcsUUFBUSxHQUFHLEVBQUUsQ0FBQyxDQUFDO0FBQ25HLGNBQU0sZUFBZTtBQUFBLFVBQ25CLEdBQUcsbUJBQW1CLGNBQWMsWUFBWSxPQUFPLEtBQUssRUFBRTtBQUFBLFlBQVEsQ0FBQyxNQUFNLFVBQzNFLFFBQVEsQ0FBQyxXQUFXLElBQUksSUFBSSxDQUFDLElBQUk7QUFBQSxVQUNuQztBQUFBLFVBQ0Esa0JBQWtCLE1BQU07QUFBQSxVQUN4QixHQUFHO0FBQUEsUUFDTDtBQUNBLGNBQU0sSUFBSSxZQUFZLENBQUMsVUFBVSxHQUFHLFlBQVksQ0FBQztBQUNqRCxjQUFNLFNBQVMsS0FBSyxNQUFNLE1BQU0sSUFBSSxZQUFZLENBQUMsVUFBVSxHQUFHLFlBQVksR0FBRyxFQUFFLE9BQU8sT0FBTyxDQUFDLENBQUM7QUFHL0Ysc0JBQWMsd0JBQXdCLEtBQUssVUFBVSxNQUFNLENBQUM7QUFDNUQsZUFBTyxHQUFHLE9BQU8sS0FBSyxDQUFDLEdBQUcscUNBQXFDO0FBQy9EO0FBQUEsVUFDRSxPQUFPLEtBQUssQ0FBQyxFQUFFLE1BQU0sSUFBSSxDQUFDLFNBQVMsS0FBSyxRQUFRO0FBQUEsVUFDaEQ7QUFBQSxRQUNGO0FBQ0EsY0FBTSxRQUFRLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFDN0IsbUJBQVcsQ0FBQyxRQUFRLE9BQU8sS0FBSyxPQUFPLFFBQVEsT0FBTyxRQUFRLEdBQUc7QUFDL0QsY0FBSSxDQUFDLE1BQU0sTUFBTSxLQUFLLE1BQU0sTUFBTSxFQUFFLFVBQVUsS0FBSyxNQUFNLE1BQU0sRUFBRSxVQUFVO0FBQ3pFLGtCQUFNLElBQUk7QUFBQSxjQUNSLEdBQUcsTUFBTSxhQUFhLE9BQU8sTUFBTSxNQUFNLEdBQUcsV0FBVyxTQUFTLENBQUMsY0FBYyxPQUFPLE9BQU8sQ0FBQztBQUFBLFlBQ2hHO0FBQUEsUUFDSjtBQUFBLE1BQ0YsVUFBRTtBQUNBLGVBQU8sV0FBVyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUFBLE1BQ3BEO0FBQUEsSUFDRixXQUFXLFNBQVMsY0FBYztBQUNoQyxZQUFNLFVBQVUsS0FBSyxRQUFRLEdBQUcsR0FBRyxDQUFDLDJCQUEyQixDQUFDO0FBQ2hFLFlBQU0sS0FBSyxLQUFLLFFBQVEsR0FBRyxDQUFDO0FBQzVCLFlBQU0sVUFBVSxLQUFLLFFBQVEsR0FBRyxHQUFHLENBQUMsNkJBQTZCLDhCQUE4QixDQUFDO0FBQ2hHLFlBQU0sS0FBSyxLQUFLLFFBQVEsR0FBRyxDQUFDO0FBQUEsSUFDOUIsT0FBTztBQUNMLFlBQU0sSUFBSSxNQUFNLHlGQUF5RjtBQUFBLElBQzNHO0FBQUEsRUFDRixDQUFDO0FBQ0g7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9uYXRpdmUtYy1jaGVja3MubWpzIn0=
