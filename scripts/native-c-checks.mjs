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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1jLWNoZWNrcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGFzc2VydCBmcm9tIFwibm9kZTphc3NlcnQvc3RyaWN0XCI7XG5pbXBvcnQgeyBjbWFrZVRhcmdldE91dHB1dHMsIHJlcXVlc3RDTWFrZVRhcmdldHMsIHR5cGUgQ01ha2VUYXJnZXRTZWxlY3Rpb24gfSBmcm9tIFwiLi9jbWFrZS10YXJnZXRzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aEVuZ2luZWVyaW5nUnVuLCB0eXBlIEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9lbmdpbmVlcmluZy1ydW4ubWpzXCI7XG5cbmltcG9ydCB7XG4gIGV4aXN0c1N5bmMsXG4gIGxzdGF0U3luYyxcbiAgcmVhZGRpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBta2RpclN5bmMsXG4gIG1rZHRlbXBTeW5jLFxuICBybVN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG4gIGNvcHlGaWxlU3luYyxcbn0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBkaXJuYW1lLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGF0aFRvRmlsZVVSTCB9IGZyb20gXCJub2RlOnVybFwiO1xuXG5pbXBvcnQge1xuICBjb21waWxlckNhdGFsb2csXG4gIGlzQ29tcGlsZXJGYW1pbHksXG4gIHR5cGUgQ29tcGlsZXJGYW1pbHksXG59IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jb21waWxlci1jYXRhbG9nLm1qc1wiO1xuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuTmF0aXZlQ2hlY2tzKGxhbmd1YWdlOiBcImNcIiB8IFwiY3BwXCIsIGRpc3RyaWJ1dGlvbjogc3RyaW5nLCByb2xlOiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYy5uYXRpdmUocHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IHsgY3B1QnVkZ2V0IH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY3B1LWJ1ZGdldC5tanNcIikpLmhyZWZcbiAgKSkgYXMgdHlwZW9mIGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vY2hlY2tzL2NwdS1idWRnZXQubWpzXCIpO1xuXG4gIGNvbnN0IHsgZW1pdENoZWNrRGV0YWlsIH0gPSAoYXdhaXQgaW1wb3J0KFxuICAgIHBhdGhUb0ZpbGVVUkwoam9pbihkaXN0cmlidXRpb24sIFwiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaGVja3MvY2hlY2stZGV0YWlsLWRhdGEubWpzXCIpKS5ocmVmXG4gICkpIGFzIHR5cGVvZiBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jaGVjay1kZXRhaWwtZGF0YS5tanNcIik7XG4gIGNvbnN0IGNvbmZpZ3VyZWRCdWlsZHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQlVJTERfRElSO1xuICBpZiAoIWNvbmZpZ3VyZWRCdWlsZHMpIHRocm93IG5ldyBFcnJvcihcInVzZSBXb3JrYmVuY2ggY2hlY2tzIG9yIGEgY29uZmlndXJlZCBXb3JrYmVuY2ggc2hlbGwgZm9yIG5hdGl2ZSBidWlsZHNcIik7XG4gIGNvbnN0IGJ1aWxkcyA9IGNvbmZpZ3VyZWRCdWlsZHM7XG4gIGNvbnN0IGRlYnVnID0gam9pbihidWlsZHMsIFwiZGVidWdcIik7XG4gIGNvbnN0IHBvbGljeSA9IEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKFwid29ya2JlbmNoL3F1YWxpdHkuanNvblwiLCBcInV0ZjhcIikpIGFzIHtcbiAgICBjbWFrZT86IENNYWtlVGFyZ2V0U2VsZWN0aW9uO1xuICAgIHNsb3dfdGVzdF9zZWNvbmRzOiBudW1iZXI7XG4gICAgY292ZXJhZ2U6IFJlY29yZDxzdHJpbmcsIG51bWJlcj47XG4gIH07XG4gIGZ1bmN0aW9uIHJlbGVhc2VCaW5hcnkoYnVpbGQ6IHN0cmluZykge1xuICAgIGNvbnN0IFtiaW5hcnldID0gY21ha2VUYXJnZXRPdXRwdXRzKGJ1aWxkLCBcInJlbGVhc2VcIiwgcG9saWN5LmNtYWtlKTtcbiAgICBhc3NlcnQub2soYmluYXJ5KTtcbiAgICByZXR1cm4gYmluYXJ5O1xuICB9XG4gIGNvbnN0IHJlcXVlc3RlZENvbXBpbGVyID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NPTVBJTEVSID8/IFwiY2xhbmdcIjtcbiAgaWYgKCFpc0NvbXBpbGVyRmFtaWx5KHJlcXVlc3RlZENvbXBpbGVyKSkgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IGEgZGVjbGFyZWQgbmF0aXZlIGNvbXBpbGVyXCIpO1xuICBjb25zdCBzZWxlY3RlZENvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHJlcXVlc3RlZENvbXBpbGVyO1xuICBpZiAoXG4gICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmXG4gICAgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIgJiZcbiAgICByb2xlICE9PSBcImZvcm1hdFwiICYmXG4gICAgcm9sZSAhPT0gXCJmb3JtYXQtd3JpdGVcIiAmJlxuICAgIHByb2Nlc3MuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIlxuICApIHtcbiAgICBjb25zdCB7IHJ1bldpbmRvd3NVdGY4Q29uc29sZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvd2luZG93cy11dGY4LWNvbnNvbGUubWpzXCIpO1xuICAgIGF3YWl0IHJ1bldpbmRvd3NVdGY4Q29uc29sZShwcm9jZXNzLmFyZ3Yuc2xpY2UoMSksIGJ1aWxkcyk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGF3YWl0IHdpdGhFbmdpbmVlcmluZ1J1bihidWlsZHMsIFwibmF0aXZlLWNoZWNrXCIsIGFzeW5jIChqb2IpID0+IHtcbiAgICBjb25zdCBtYW5hZ2VkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfQ09NUElMRVIgPT09IFwiMVwiO1xuICAgIGNvbnN0IHVzZVZjcGtnID0gIW1hbmFnZWQgJiYgZXhpc3RzU3luYyhqb2luKHJvb3QsIFwidmNwa2cuanNvblwiKSk7XG4gICAgY29uc3QgcGFyYWxsZWxpc20gPSBTdHJpbmcoY3B1QnVkZ2V0KCkpO1xuICAgIHByb2Nlc3MuZW52LkNURVNUX1BBUkFMTEVMX0xFVkVMID0gcGFyYWxsZWxpc207XG4gICAgY29uc3QgcnVuID0gKFxuICAgICAgY29tbWFuZDogc3RyaW5nLFxuICAgICAgYXJnczogc3RyaW5nW10gPSBbXSxcbiAgICAgIG9wdGlvbnM6IEVuZ2luZWVyaW5nQ29tbWFuZE9wdGlvbnMgJiB7IHN0ZGlvPzogXCJwaXBlXCIgfSA9IHt9LFxuICAgICkgPT4ge1xuICAgICAgY29uc3QgcGlwZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9KT0JTRVJWRVJfRklGTztcbiAgICAgIGlmIChwaXBlICYmIGNvbW1hbmQgPT09IFwiY21ha2VcIiAmJiBhcmdzWzBdID09PSBcIi0tYnVpbGRcIikge1xuICAgICAgICBjb25zdCBlbnYgPSB7IC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudikgfTtcbiAgICAgICAgZW52Lk1BS0VGTEFHUyA9IGAke2Vudi5NQUtFRkxBR1MgPz8gXCJcIn0gLWogLS1qb2JzZXJ2ZXItYXV0aD1maWZvOiR7cGlwZX1gLnRyaW0oKTtcbiAgICAgICAgZGVsZXRlIGVudi5DTUFLRV9CVUlMRF9QQVJBTExFTF9MRVZFTDtcbiAgICAgICAgY29uc3QgZXhwbGljaXQgPSBhcmdzLmluZGV4T2YoXCItLXBhcmFsbGVsXCIpO1xuICAgICAgICBpZiAoZXhwbGljaXQgIT09IC0xKSBhcmdzID0gWy4uLmFyZ3Muc2xpY2UoMCwgZXhwbGljaXQpLCAuLi5hcmdzLnNsaWNlKGV4cGxpY2l0ICsgMildO1xuICAgICAgICBvcHRpb25zID0geyAuLi5vcHRpb25zLCBlbnYgfTtcbiAgICAgIH1cbiAgICAgIHJldHVybiBqb2IucnVuKGNvbW1hbmQsIGFyZ3MsIHsgY3dkOiByb290LCAuLi5vcHRpb25zLCBjYXB0dXJlOiBvcHRpb25zLnN0ZGlvID09PSBcInBpcGVcIiB9KTtcbiAgICB9O1xuICAgIGZ1bmN0aW9uIGNvbGxlY3RDTWFrZUZhaWx1cmVMb2dzKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBjb25zdCBidWlsZHRyZWVzID0gam9pbihkaXJlY3RvcnksIFwiYnRcIik7XG4gICAgICB0cnkge1xuICAgICAgICBjb25zdCBvdXRwdXQgPSBqb2luKHJvb3QsIFwiY292ZXJhZ2VcIiwgXCJjbWFrZVwiLCByZWxhdGl2ZShidWlsZHMsIGRpcmVjdG9yeSkucmVwbGFjZUFsbChzZXAsIFwiLVwiKSk7XG4gICAgICAgIGNvbnN0IHBvcnRMb2dzID0gZXhpc3RzU3luYyhidWlsZHRyZWVzKVxuICAgICAgICAgID8gZmlsZXMoYnVpbGR0cmVlcykuZmlsdGVyKChwYXRoKSA9PiBwYXRoLmVuZHNXaXRoKFwiLmxvZ1wiKSAmJiBsc3RhdFN5bmMocGF0aCkuaXNGaWxlKCkpXG4gICAgICAgICAgOiBbXTtcbiAgICAgICAgZm9yIChjb25zdCBwYXRoIG9mIHBvcnRMb2dzKSB7XG4gICAgICAgICAgY29uc3QgZGVzdGluYXRpb24gPSBqb2luKG91dHB1dCwgXCJ2Y3BrZ19idWlsZHRyZWVzXCIsIHJlbGF0aXZlKGJ1aWxkdHJlZXMsIHBhdGgpKTtcbiAgICAgICAgICBta2RpclN5bmMoam9pbihkZXN0aW5hdGlvbiwgXCIuLlwiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICAgICAgY29weUZpbGVTeW5jKHBhdGgsIGRlc3RpbmF0aW9uKTtcbiAgICAgICAgICBpZiAoLy0ob3V0fGVycilcXC5sb2ckLy50ZXN0KHBhdGgpKVxuICAgICAgICAgICAgY29uc29sZS5lcnJvcihgJHtwYXRofVxcbiR7cmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKS5zbGljZSgtODE5Mikuc3BsaXQoL1xccj9cXG4vKS5zbGljZSgtNDApLmpvaW4oXCJcXG5cIil9YCk7XG4gICAgICAgIH1cbiAgICAgICAgLy8gQ29tcGlsZXIgZGV0ZWN0aW9uIGNhbiBzdWNjZWVkIGJlZm9yZSBhIGRlcGVuZGVuY3kgZmFpbHMuIFByZXNlcnZlIHRoZSBtYW5pZmVzdCdzIGFjdHVhbCBlcnJvcixcbiAgICAgICAgLy8gYW5kIHByaW50IGl0IGxhc3Qgc28gYm91bmRlZCB0ZXJtaW5hbCBleGNlcnB0cyByZXRhaW4gdGhlIGNhdXNlIHJhdGhlciB0aGFuIGNvbXBpbGVyIHdhcm5pbmdzLlxuICAgICAgICBjb25zdCBtYW5pZmVzdCA9IGpvaW4oZGlyZWN0b3J5LCBcInZjcGtnLW1hbmlmZXN0LWluc3RhbGwubG9nXCIpO1xuICAgICAgICBpZiAoZXhpc3RzU3luYyhtYW5pZmVzdCkgJiYgbHN0YXRTeW5jKG1hbmlmZXN0KS5pc0ZpbGUoKSkge1xuICAgICAgICAgIG1rZGlyU3luYyhvdXRwdXQsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgICAgIGNvcHlGaWxlU3luYyhtYW5pZmVzdCwgam9pbihvdXRwdXQsIFwidmNwa2ctbWFuaWZlc3QtaW5zdGFsbC5sb2dcIikpO1xuICAgICAgICAgIGNvbnNvbGUuZXJyb3IoXG4gICAgICAgICAgICAvLyBjb2RlcWxbanMvZmlsZS1zeXN0ZW0tcmFjZV0gVGhpcyBpcyBhIHJlYWQtb25seSBkaWFnbm9zdGljIGZyb20gdGhlIG93bmVkIGJ1aWxkIGRpcmVjdG9yeTsgdGhlIGNoZWNrIGdyYW50cyBubyBwZXJtaXNzaW9uIHRvIG1vZGlmeSBpdC5cbiAgICAgICAgICAgIGAke21hbmlmZXN0fVxcbiR7cmVhZEZpbGVTeW5jKG1hbmlmZXN0LCBcInV0ZjhcIikuc2xpY2UoLTgxOTIpLnNwbGl0KC9cXHI/XFxuLykuc2xpY2UoLTQwKS5qb2luKFwiXFxuXCIpfWAsXG4gICAgICAgICAgKTtcbiAgICAgICAgfVxuICAgICAgICBpZiAocG9ydExvZ3MubGVuZ3RoIHx8IGV4aXN0c1N5bmMobWFuaWZlc3QpKSBjb25zb2xlLmVycm9yKGBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7b3V0cHV0fWApO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgY29uc29sZS5lcnJvcihgQ291bGQgbm90IHJldGFpbiBDTWFrZSBmYWlsdXJlIGxvZ3M6ICR7U3RyaW5nKGVycm9yKX1gKTtcbiAgICAgIH1cbiAgICB9XG4gICAgZnVuY3Rpb24gZmlsZXMoZGlyZWN0b3J5OiBzdHJpbmcpOiBzdHJpbmdbXSB7XG4gICAgICByZXR1cm4gcmVhZGRpclN5bmMoZGlyZWN0b3J5LCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgICAgIGVudHJ5LmlzRGlyZWN0b3J5KCkgPyBmaWxlcyhqb2luKGRpcmVjdG9yeSwgZW50cnkubmFtZSkpIDogW2pvaW4oZGlyZWN0b3J5LCBlbnRyeS5uYW1lKV0sXG4gICAgICApO1xuICAgIH1cbiAgICBjb25zdCBzb3VyY2VzID0gW1wic3JjXCIsIFwiaW5jbHVkZVwiLCBcInRlc3RzXCJdXG4gICAgICAuZmlsdGVyKChkaXIpID0+IGV4aXN0c1N5bmMoZGlyKSlcbiAgICAgIC5mbGF0TWFwKGZpbGVzKVxuICAgICAgLmZpbHRlcigoZmlsZSkgPT4gL1xcLig/OmN8Y3BwfGh8aHBwKSQvLnRlc3QoZmlsZSkpO1xuICAgIGZ1bmN0aW9uIGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIGNvbnN0IGV4ZWN1dGFibGUgPVxuICAgICAgICBjb21waWxlciA9PT0gc2VsZWN0ZWRDb21waWxlciA/IHByb2Nlc3MuZW52W2xhbmd1YWdlID09PSBcImNcIiA/IFwiV09SS0JFTkNIX0NDXCIgOiBcIldPUktCRU5DSF9DWFhcIl0gOiB1bmRlZmluZWQ7XG4gICAgICByZXR1cm4gW1xuICAgICAgICBgLURDTUFLRV8ke2xhbmd1YWdlID09PSBcImNcIiA/IFwiQ1wiIDogXCJDWFhcIn1fQ09NUElMRVI9JHtleGVjdXRhYmxlID8/IGNvbXBpbGVyQ2F0YWxvZ1tjb21waWxlcl0uZXhlY3V0YWJsZXNbbGFuZ3VhZ2VdfWAsXG4gICAgICBdO1xuICAgIH1cbiAgICBhc3luYyBmdW5jdGlvbiBjb25maWd1cmUoZGlyZWN0b3J5OiBzdHJpbmcsIG9wdGlvbnM6IHN0cmluZ1tdID0gW10sIGNvbXBpbGVyOiBDb21waWxlckZhbWlseSA9IHNlbGVjdGVkQ29tcGlsZXIpIHtcbiAgICAgIHJlcXVlc3RDTWFrZVRhcmdldHMoZGlyZWN0b3J5KTtcbiAgICAgIGlmICh1c2VWY3BrZykge1xuICAgICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwidmNwa2ctcHJlcGFyZVwiLFxuICAgICAgICAgIHJvb3QsXG4gICAgICAgICAgZGlyZWN0b3J5LFxuICAgICAgICAgIFwiLS1jb21waWxlclwiLFxuICAgICAgICAgIGNvbXBpbGVyLFxuICAgICAgICAgIC4uLihvcHRpb25zLmluY2x1ZGVzKFwiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiKSA/IFtcIi0tc2FuaXRpemVyc1wiXSA6IFtdKSxcbiAgICAgICAgXSk7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX0RJU0FCTEVfTUVUUklDUyA9IFwiMVwiO1xuICAgICAgICBwcm9jZXNzLmVudi5WQ1BLR19GT1JDRV9TWVNURU1fQklOQVJJRVMgPSBcIjFcIjtcbiAgICAgICAgZGVsZXRlIHByb2Nlc3MuZW52LlZDUEtHX0ZPUkNFX0RPV05MT0FERURfQklOQVJJRVM7XG4gICAgICAgIHByb2Nlc3MuZW52LlZDUEtHX01BWF9DT05DVVJSRU5DWSA9IHBhcmFsbGVsaXNtO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1xuICAgICAgICAgIFwiLVNcIixcbiAgICAgICAgICByb290LFxuICAgICAgICAgIFwiLUJcIixcbiAgICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1EZWJ1Z1wiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfTFRPPW9mZlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T0ZGXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9GRlwiLFxuICAgICAgICAgIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1BHTz1vZmZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX1NUQVRJQ19BTkFMWVNJUz1PRkZcIixcbiAgICAgICAgICBcIi1EV09SS0JFTkNIX0hBUkRFTklORz1PRkZcIixcbiAgICAgICAgICAuLi4odXNlVmNwa2dcbiAgICAgICAgICAgID8gW2AtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihkaXJlY3RvcnksIFwid29ya2JlbmNoLXZjcGtnLmNtYWtlXCIpfWBdXG4gICAgICAgICAgICA6IGNvbXBpbGVyQXJndW1lbnRzKGNvbXBpbGVyKSksXG4gICAgICAgICAgLi4uKChwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz9cbiAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQpXG4gICAgICAgICAgICA/IFtcbiAgICAgICAgICAgICAgICBgLURXT1JLQkVOQ0hfTEFOR1VBR0VfU1RBTkRBUkQ9JHtwcm9jZXNzLmVudltsYW5ndWFnZSA9PT0gXCJjXCIgPyBcIldPUktCRU5DSF9DX1NUQU5EQVJEXCIgOiBcIldPUktCRU5DSF9DWFhfU1RBTkRBUkRcIl0gPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xBTkdVQUdFX1NUQU5EQVJEID8/IFwiXCJ9YCxcbiAgICAgICAgICAgICAgXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgYC1EV09SS0JFTkNIX0NPTVBJTEVSX0ZBTUlMWT0ke2NvbXBpbGVyfWAsXG4gICAgICAgICAgYC1EV09SS0JFTkNIX0NPTVBJTEVSX01JTklNVU09JHtjb21waWxlciA9PT0gc2VsZWN0ZWRDb21waWxlciA/IChwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ09NUElMRVJfTUlOSU1VTSA/PyBcIlwiKSA6IFwiXCJ9YCxcbiAgICAgICAgICAuLi4ocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIG9wdGlvbnMuaW5jbHVkZXMoXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIpXG4gICAgICAgICAgICA/IFtcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxXaXRoRGViSW5mb1wiXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4ub3B0aW9ucyxcbiAgICAgICAgXSk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBjb2xsZWN0Q01ha2VGYWlsdXJlTG9ncyhkaXJlY3RvcnkpO1xuICAgICAgICB0aHJvdyBlcnJvcjtcbiAgICAgIH1cbiAgICB9XG4gICAgYXN5bmMgZnVuY3Rpb24gdGVzdChkaXJlY3Rvcnk6IHN0cmluZywgcHJvZmlsZXM/OiBzdHJpbmcpIHtcbiAgICAgIG1rZGlyU3luYyhcImNvdmVyYWdlXCIsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgICAgY29uc3QgcmVzdWx0cyA9IGpvaW4ocm9vdCwgXCJjb3ZlcmFnZVwiLCBgdGVzdHMtJHtkaXJlY3Rvcnkuc2xpY2UoYnVpbGRzLmxlbmd0aCArIDEpLnJlcGxhY2VBbGwoc2VwLCBcIi1cIil9LnhtbGApO1xuICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBkaXJlY3RvcnksIFwiLS1wYXJhbGxlbFwiLCBwYXJhbGxlbGlzbV0pO1xuICAgICAgYXdhaXQgcnVuKFxuICAgICAgICBcImN0ZXN0XCIsXG4gICAgICAgIFtcIi0tdGVzdC1kaXJcIiwgZGlyZWN0b3J5LCBcIi0tb3V0cHV0LW9uLWZhaWx1cmVcIiwgXCItLW5vLXRlc3RzPWVycm9yXCIsIFwiLS1vdXRwdXQtanVuaXRcIiwgcmVzdWx0c10sXG4gICAgICAgIHtcbiAgICAgICAgICBlbnY6IHsgLi4ucHJvY2Vzcy5lbnYsIC4uLihwcm9maWxlcyA/IHsgTExWTV9QUk9GSUxFX0ZJTEU6IGpvaW4ocHJvZmlsZXMsIFwiJXAtJW0ucHJvZnJhd1wiKSB9IDoge30pIH0sXG4gICAgICAgIH0sXG4gICAgICApO1xuICAgICAgY29uc3QgcmVwb3J0ID0gcmVhZEZpbGVTeW5jKHJlc3VsdHMsIFwidXRmOFwiKTtcbiAgICAgIGZvciAoY29uc3QgbWF0Y2ggb2YgcmVwb3J0Lm1hdGNoQWxsKC88dGVzdGNhc2VcXGIoW14+XSspPi9nKSkge1xuICAgICAgICBhc3NlcnQub2sobWF0Y2hbMV0sIFwiTWlzc2luZyB0ZXN0Y2FzZSBhdHRyaWJ1dGVzXCIpO1xuICAgICAgICBjb25zdCBuYW1lID0gL1xcYm5hbWU9XCIoW15cIl0rKVwiLy5leGVjKG1hdGNoWzFdKT8uWzFdO1xuICAgICAgICBjb25zdCBlbGFwc2VkID0gTnVtYmVyKC9cXGJ0aW1lPVwiKFteXCJdKylcIi8uZXhlYyhtYXRjaFsxXSk/LlsxXSk7XG4gICAgICAgIGlmIChyb2xlICE9PSBcImNvdmVyYWdlXCIgJiYgZWxhcHNlZCA+IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcykge1xuICAgICAgICAgIGVtaXRDaGVja0RldGFpbCh7XG4gICAgICAgICAgICB2ZXJzaW9uOiAxLFxuICAgICAgICAgICAga2luZDogXCJzbG93XCIsXG4gICAgICAgICAgICBzY29wZTogXCJ0ZXN0XCIsXG4gICAgICAgICAgICBuYW1lOiBTdHJpbmcobmFtZSksXG4gICAgICAgICAgICBlbGFwc2VkU2Vjb25kczogZWxhcHNlZCxcbiAgICAgICAgICAgIHRocmVzaG9sZFNlY29uZHM6IHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyxcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBjb25zb2xlLmVycm9yKFxuICAgICAgICAgICAgYFNMT1cgdGVzdCAke1N0cmluZyhuYW1lKX06ICR7U3RyaW5nKGVsYXBzZWQpfXMgKHNvZnQgY2FwICR7U3RyaW5nKHBvbGljeS5zbG93X3Rlc3Rfc2Vjb25kcyl9czsgYWR2aXNvcnkgb25seSlgLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCB0ZXN0KGRpcmVjdG9yeSk7XG4gICAgICBjb25zdCBiaW5hcnkgPSByZWxlYXNlQmluYXJ5KGRpcmVjdG9yeSk7XG4gICAgICBhd2FpdCB2ZXJpZnlCaW5hcnlEaXJlY3RvcnkoZGlybmFtZShiaW5hcnkpKTtcbiAgICAgIHJldHVybiBiaW5hcnk7XG4gICAgfVxuXG4gICAgYXN5bmMgZnVuY3Rpb24gdmVyaWZ5QmluYXJ5RGlyZWN0b3J5KGRpcmVjdG9yeTogc3RyaW5nKSB7XG4gICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICBqb2luKHJvb3QsIHBvbGljeS5jbWFrZT8ucmVsZWFzZV92ZXJpZmllciA/PyBcInNjcmlwdHMvcmVsZWFzZS12ZXJpZnkubWpzXCIpLFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICBdKTtcbiAgICB9XG5cbiAgICBhc3luYyBmdW5jdGlvbiByZWplY3RMdG8obmFtZTogc3RyaW5nLCBvcHRpb25zOiBzdHJpbmdbXSwgZGlhZ25vc3RpYzogUmVnRXhwKSB7XG4gICAgICAvLyBSZXVzZSB0aGUgdmVyaWZpZWQgb2ZmLW1vZGUgZGVwZW5kZW5jeSBpbnN0YWxsYXRpb24sIHdpdGhvdXQgcmVpbnN0YWxsaW5nIGRlcGVuZGVuY2llcy5cbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICBcImNtYWtlXCIsXG4gICAgICAgIFtcbiAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgXCIuXCIsXG4gICAgICAgICAgXCItQlwiLFxuICAgICAgICAgIGpvaW4oYnVpbGRzLCBgbHRvLXJlamVjdC0ke25hbWV9YCksXG4gICAgICAgICAgXCItR1wiLFxuICAgICAgICAgIFwiTmluamFcIixcbiAgICAgICAgICAuLi4oIXVzZVZjcGtnXG4gICAgICAgICAgICA/IGNvbXBpbGVyQXJndW1lbnRzKClcbiAgICAgICAgICAgIDogW1xuICAgICAgICAgICAgICAgIGAtRENNQUtFX1RPT0xDSEFJTl9GSUxFPSR7am9pbihidWlsZHMsIFwibHRvLW9mZlwiLCBcIndvcmtiZW5jaC12Y3BrZy5jbWFrZVwiKX1gLFxuICAgICAgICAgICAgICAgIFwiLURWQ1BLR19NQU5JRkVTVF9JTlNUQUxMPU9GRlwiLFxuICAgICAgICAgICAgICBdKSxcbiAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsXG4gICAgICAgICAgXCItRFdPUktCRU5DSF9MVE89ZnVsbFwiLFxuICAgICAgICAgIC4uLm9wdGlvbnMsXG4gICAgICAgIF0sXG4gICAgICAgIHsgY2FwdHVyZTogdHJ1ZSwgY3dkOiByb290IH0sXG4gICAgICApO1xuICAgICAgY29uc3Qgb3V0cHV0ID0gYCR7cmVzdWx0LnN0ZG91dH0ke3Jlc3VsdC5zdGRlcnJ9YDtcbiAgICAgIGlmIChyZXN1bHQuZXJyb3IgfHwgcmVzdWx0LnN0YXR1cyA9PT0gbnVsbCB8fCByZXN1bHQuc3RhdHVzID09PSAwIHx8ICFkaWFnbm9zdGljLnRlc3Qob3V0cHV0KSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBFeHBlY3RlZCBMVE8gcmVqZWN0aW9uIGZvciAke25hbWV9OiAke3Jlc3VsdC5lcnJvciA/PyBvdXRwdXR9YCk7XG4gICAgICBjb25zb2xlLmxvZyhgVmVyaWZpZWQgTFRPIHJlamVjdGlvbjogJHtuYW1lfWApO1xuICAgIH1cblxuICAgIGlmIChyb2xlID09PSBcInJlbGVhc2UtdmVyaWZ5XCIpIHtcbiAgICAgIGF3YWl0IHZlcmlmeUJpbmFyeURpcmVjdG9yeShcbiAgICAgICAgcmVzb2x2ZShcbiAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUkVMRUFTRV9BUlRJRkFDVCA/P1xuICAgICAgICAgICAgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUID8/XG4gICAgICAgICAgICBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVF9ESVIgPz9cbiAgICAgICAgICAgIFwiZGlzdFwiLFxuICAgICAgICApLFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiYWNxdWlyZVwiKSB7XG4gICAgICBhd2FpdCBjb25maWd1cmUoam9pbihidWlsZHMsIFwiZGVwZW5kZW5jeS1wcmVwYXJhdGlvblwiKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImZvcm1hdFwiIHx8IHJvbGUgPT09IFwiZm9ybWF0LXdyaXRlXCIpIHtcbiAgICAgIGF3YWl0IHJ1bihcImNsYW5nLWZvcm1hdFwiLCBbLi4uKHJvbGUgPT09IFwiZm9ybWF0XCIgPyBbXCItLWRyeS1ydW5cIiwgXCItLVdlcnJvclwiXSA6IFtcIi1pXCJdKSwgLi4uc291cmNlc10pO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJsaW50XCIpIHtcbiAgICAgIGF3YWl0IHJ1bihcImNsYW5nLXRpZHlcIiwgW1wiLS12ZXJpZnktY29uZmlnXCJdKTtcbiAgICAgIGNvbnN0IGFuYWx5c2lzID0gc2VsZWN0ZWRDb21waWxlciA9PT0gXCJjbGFuZ1wiID8gZGVidWcgOiBqb2luKGJ1aWxkcywgXCJhbmFseXNpcy1jbGFuZ1wiKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShhbmFseXNpcywgW10sIFwiY2xhbmdcIik7XG4gICAgICBhd2FpdCBydW4oXCJjbWFrZVwiLCBbXCItLWJ1aWxkXCIsIGFuYWx5c2lzLCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMuZmlsdGVyKChmaWxlKSA9PiAvXFwuKD86Y3xjcHApJC8udGVzdChmaWxlKSkpXG4gICAgICAgIGF3YWl0IHJ1bihcImNsYW5nLXRpZHlcIiwgW1wiLXBcIiwgYW5hbHlzaXMsIHNvdXJjZV0pO1xuICAgICAgaWYgKChzZWxlY3RlZENvbXBpbGVyID09PSBcImdjY1wiICYmIGxhbmd1YWdlID09PSBcImNcIikgfHwgc2VsZWN0ZWRDb21waWxlciA9PT0gXCJtc3ZjXCIpIHtcbiAgICAgICAgY29uc3QgYWRkaXRpb25hbCA9IGpvaW4oYnVpbGRzLCBgYW5hbHlzaXMtJHtzZWxlY3RlZENvbXBpbGVyfWApO1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoYWRkaXRpb25hbCwgW1wiLURXT1JLQkVOQ0hfU1RBVElDX0FOQUxZU0lTPU9OXCJdKTtcbiAgICAgICAgYXdhaXQgcnVuKFwiY21ha2VcIiwgW1wiLS1idWlsZFwiLCBhZGRpdGlvbmFsLCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgIH1cbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwicGdvXCIpIHtcbiAgICAgIGNvbnN0IHJlamVjdGlvbiA9IGpvaW4oam9iLmRpcmVjdG9yeSwgXCJvcHRpbWl6YXRpb24tY29udHJhY3RcIik7XG4gICAgICBta2RpclN5bmMocmVqZWN0aW9uKTtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvcHlGaWxlU3luYyhqb2luKHJvb3QsIFwiY21ha2UvV29ya2JlbmNoT3B0aW1pemF0aW9uLmNtYWtlXCIpLCBqb2luKHJlamVjdGlvbiwgXCJvcHRpbWl6YXRpb24uY21ha2VcIikpO1xuICAgICAgICBjb25zdCBjbWFrZUxhbmd1YWdlID0gbGFuZ3VhZ2UgPT09IFwiY1wiID8gXCJDXCIgOiBcIkNYWFwiO1xuICAgICAgICB3cml0ZUZpbGVTeW5jKFxuICAgICAgICAgIGpvaW4ocmVqZWN0aW9uLCBcIkNNYWtlTGlzdHMudHh0XCIpLFxuICAgICAgICAgIGBjbWFrZV9taW5pbXVtX3JlcXVpcmVkKFZFUlNJT04gMy4yNSlcXG5wcm9qZWN0KE9wdGltaXphdGlvbiBMQU5HVUFHRVMgJHtjbWFrZUxhbmd1YWdlfSlcXG5pbmNsdWRlKG9wdGltaXphdGlvbi5jbWFrZSlcXG53b3JrYmVuY2hfb3B0aW1pemF0aW9uKCR7Y21ha2VMYW5ndWFnZX0pXFxuYCxcbiAgICAgICAgKTtcbiAgICAgICAgY29uc3QgY2FzZXM6IFtzdHJpbmcsIHN0cmluZ1tdLCBSZWdFeHBdW10gPSBbXG4gICAgICAgICAgW1wiaW52YWxpZC1tb2RlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz1pbnZhbGlkXCJdLCAvbXVzdCBzZWxlY3Qgb2ZmLCBnZW5lcmF0ZSwgb3IgdXNlL10sXG4gICAgICAgICAgW1wibWlzc2luZy1wcm9maWxlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz11c2VcIl0sIC9QR08gcHJvZmlsZXM/ICg/OmlzfGFyZSkgbWlzc2luZy9dLFxuICAgICAgICAgIFtcIm1peGVkLWNvdmVyYWdlXCIsIFtcIi1EV09SS0JFTkNIX1BHTz1nZW5lcmF0ZVwiLCBcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCAvd2l0aG91dCBjb3ZlcmFnZSBvciBzYW5pdGl6ZXJzL10sXG4gICAgICAgIF07XG4gICAgICAgIGZvciAoY29uc3QgW25hbWUsIGZsYWdzLCBtZXNzYWdlXSBvZiBjYXNlcykge1xuICAgICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGpvYi5jb21tYW5kKFxuICAgICAgICAgICAgXCJjbWFrZVwiLFxuICAgICAgICAgICAgW1xuICAgICAgICAgICAgICBcIi1TXCIsXG4gICAgICAgICAgICAgIHJlamVjdGlvbixcbiAgICAgICAgICAgICAgXCItQlwiLFxuICAgICAgICAgICAgICBqb2luKHJlamVjdGlvbiwgbmFtZSksXG4gICAgICAgICAgICAgIFwiLUdcIixcbiAgICAgICAgICAgICAgXCJOaW5qYVwiLFxuICAgICAgICAgICAgICAuLi5jb21waWxlckFyZ3VtZW50cygpLFxuICAgICAgICAgICAgICBcIi1EQ01BS0VfQlVJTERfVFlQRT1SZWxlYXNlXCIsXG4gICAgICAgICAgICAgIGAtRFdPUktCRU5DSF9QR09fRElSRUNUT1JZPSR7am9pbihyZWplY3Rpb24sIFwicHJvZmlsZXNcIil9YCxcbiAgICAgICAgICAgICAgLi4uZmxhZ3MsXG4gICAgICAgICAgICBdLFxuICAgICAgICAgICAgeyBjYXB0dXJlOiB0cnVlLCBjd2Q6IHJvb3QgfSxcbiAgICAgICAgICApO1xuICAgICAgICAgIGFzc2VydC5vayhcbiAgICAgICAgICAgICFyZXN1bHQuZXJyb3IgJiZcbiAgICAgICAgICAgICAgcmVzdWx0LnN0YXR1cyAhPT0gbnVsbCAmJlxuICAgICAgICAgICAgICByZXN1bHQuc3RhdHVzICE9PSAwICYmXG4gICAgICAgICAgICAgIG1lc3NhZ2UudGVzdChyZXN1bHQuc3Rkb3V0ICsgcmVzdWx0LnN0ZGVyciksXG4gICAgICAgICAgICBgUEdPICR7bmFtZX0gbXVzdCBmYWlsIHdpdGggYSB1c2VmdWwgZGlhZ25vc3RpYzogJHtTdHJpbmcocmVzdWx0LmVycm9yID8/IHJlc3VsdC5zdGRvdXQgKyByZXN1bHQuc3RkZXJyKX1gLFxuICAgICAgICAgICk7XG4gICAgICAgIH1cbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHJtU3luYyhyZWplY3Rpb24sIHsgZm9yY2U6IHRydWUsIHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIH1cblxuICAgICAgY29uc3QgeyBuYXRpdmVQR08gfSA9IGF3YWl0IGltcG9ydChcIi4vbmF0aXZlLXBnby5tanNcIik7XG4gICAgICBhd2FpdCBuYXRpdmVQR08oe1xuICAgICAgICBidWlsZHMsXG4gICAgICAgIGxhbmd1YWdlLFxuICAgICAgICBjb21waWxlcjogc2VsZWN0ZWRDb21waWxlcixcbiAgICAgICAgY29uZmlndXJlLFxuICAgICAgICB0ZXN0LFxuICAgICAgICB2ZXJpZnk6IHZlcmlmeVJlbGVhc2UsXG4gICAgICAgIHZlcmlmeUJpbmFyeURpcmVjdG9yeSxcbiAgICAgICAgcmVsZWFzZUJpbmFyeSxcbiAgICAgICAgcnVuLFxuICAgICAgICBqb2IsXG4gICAgICB9KTtcbiAgICB9IGVsc2UgaWYgKHJvbGUgPT09IFwiaGFyZGVuaW5nXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBcImhhcmRlbmVkXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgXCItRFdPUktCRU5DSF9IQVJERU5JTkc9T05cIl0pO1xuICAgICAgY29uc3QgYmluYXJ5ID0gYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgY29uc3QgeyBpbnNwZWN0SGFyZGVuaW5nIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2V4ZWN1dGFibGUtaGFyZGVuaW5nLm1qc1wiKTtcbiAgICAgIGNvbnNvbGUubG9nKEpTT04uc3RyaW5naWZ5KGluc3BlY3RIYXJkZW5pbmcocmVhZEZpbGVTeW5jKGJpbmFyeSkpKSk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImJ1aWxkXCIgfHwgcm9sZSA9PT0gXCJkb2NzXCIgfHwgcm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IHJvbGUgPT09IFwicmVsZWFzZVwiID8gam9pbihidWlsZHMsIFwicmVsZWFzZVwiKSA6IGRlYnVnO1xuICAgICAgYXdhaXQgY29uZmlndXJlKFxuICAgICAgICBkaXJlY3RvcnksXG4gICAgICAgIHJvbGUgPT09IFwicmVsZWFzZVwiXG4gICAgICAgICAgPyBbXCItRENNQUtFX0JVSUxEX1RZUEU9UmVsZWFzZVwiLCBgLURXT1JLQkVOQ0hfTFRPPSR7cHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xUTyA/PyBcIm9mZlwifWBdXG4gICAgICAgICAgOiBbXSxcbiAgICAgICk7XG4gICAgICBpZiAocm9sZSA9PT0gXCJyZWxlYXNlXCIpIHtcbiAgICAgICAgY29uc3QgYmluYXJ5ID0gYXdhaXQgdmVyaWZ5UmVsZWFzZShkaXJlY3RvcnkpO1xuICAgICAgICBjb25zdCBvdXRwdXQgPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX09VVFBVVCA/PyBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVF9ESVIgPz8gXCJkaXN0XCIpO1xuICAgICAgICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgICAgY29weUZpbGVTeW5jKGJpbmFyeSwgam9pbihvdXRwdXQsIGJhc2VuYW1lKGJpbmFyeSkpKTtcbiAgICAgICAgY29weUZpbGVTeW5jKFwiTElDRU5TRVwiLCBqb2luKG91dHB1dCwgXCJMSUNFTlNFXCIpKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGF3YWl0IHJ1bihcImNtYWtlXCIsIFtcIi0tYnVpbGRcIiwgZGlyZWN0b3J5LCBcIi0tcGFyYWxsZWxcIiwgcGFyYWxsZWxpc21dKTtcbiAgICAgICAgaWYgKHJvbGUgPT09IFwiZG9jc1wiKVxuICAgICAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwiZG9jc1wiLCBcIlJFQURNRS5tZFwiXSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcImx0b1wiKSB7XG4gICAgICBmb3IgKGNvbnN0IG1vZGUgb2Ygc2VsZWN0ZWRDb21waWxlciA9PT0gXCJjbGFuZ1wiID8gW1wib2ZmXCIsIFwidGhpblwiLCBcImZ1bGxcIl0gOiBbXCJvZmZcIiwgXCJmdWxsXCJdKSB7XG4gICAgICAgIGNvbnN0IGRpcmVjdG9yeSA9IGpvaW4oYnVpbGRzLCBgbHRvLSR7bW9kZX1gKTtcbiAgICAgICAgYXdhaXQgY29uZmlndXJlKGRpcmVjdG9yeSwgW1wiLURDTUFLRV9CVUlMRF9UWVBFPVJlbGVhc2VcIiwgYC1EV09SS0JFTkNIX0xUTz0ke21vZGV9YF0pO1xuICAgICAgICBhd2FpdCB2ZXJpZnlSZWxlYXNlKGRpcmVjdG9yeSk7XG4gICAgICB9XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJpbnZhbGlkXCIsIFtcIi1EV09SS0JFTkNIX0xUTz11bmtub3duXCJdLCAvbXVzdCBzZWxlY3Qgb2ZmLCB0aGluLCBvciBmdWxsLyk7XG4gICAgICBhd2FpdCByZWplY3RMdG8oXCJkZWJ1Z1wiLCBbXCItRENNQUtFX0JVSUxEX1RZUEU9RGVidWdcIl0sIC9zZXBhcmF0ZSBvcHRpbWl6ZWQgc2luZ2xlLWNvbmZpZ3VyYXRpb24gYnVpbGQvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcImNvdmVyYWdlXCIsIFtcIi1EV09SS0JFTkNIX0NPVkVSQUdFPU9OXCJdLCAvc2VwYXJhdGUgTFRPIGJ1aWxkIGZyb20gY292ZXJhZ2UgYW5kIHNhbml0aXplcnMvKTtcbiAgICAgIGF3YWl0IHJlamVjdEx0byhcInNhbml0aXplcnNcIiwgW1wiLURXT1JLQkVOQ0hfU0FOSVRJWkVSUz1PTlwiXSwgL3NlcGFyYXRlIExUTyBidWlsZCBmcm9tIGNvdmVyYWdlIGFuZCBzYW5pdGl6ZXJzLyk7XG4gICAgICBpZiAoc2VsZWN0ZWRDb21waWxlciAhPT0gXCJjbGFuZ1wiKVxuICAgICAgICBhd2FpdCByZWplY3RMdG8oXCJ0aGluXCIsIFtcIi1EV09SS0JFTkNIX0xUTz10aGluXCJdLCAvZG9lcyBub3Qgc3VwcG9ydCB0aGUgcmVxdWVzdGVkIExUTyBtb2RlLyk7XG4gICAgICBlbHNlIGF3YWl0IHJlamVjdEx0byhcInRvb2wtdmVyc2lvblwiLCBbYC1EbHRvX2xpbmtlcj0ke3Byb2Nlc3MuZXhlY1BhdGh9YF0sIC9tdXN0XFxzK21hdGNoXFxzK0NsYW5nLyk7XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInRlc3RcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGRlYnVnKTtcbiAgICAgIGF3YWl0IHRlc3QoZGVidWcpO1xuICAgIH0gZWxzZSBpZiAocm9sZSA9PT0gXCJjb3ZlcmFnZVwiKSB7XG4gICAgICBjb25zdCB7IG5hdGl2ZUNvdmVyYWdlU291cmNlcywgYXNzZXJ0TmF0aXZlQ292ZXJhZ2VTY29wZSB9ID0gYXdhaXQgaW1wb3J0KFwiLi9uYXRpdmUtY292ZXJhZ2UubWpzXCIpO1xuICAgICAgaWYgKGV4aXN0c1N5bmMoXCJjb3ZlcmFnZVwiKSAmJiBsc3RhdFN5bmMoXCJjb3ZlcmFnZVwiKS5pc1N5bWJvbGljTGluaygpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJjb3ZlcmFnZSBtdXN0IGJlIGEgcmVhbCBkaXJlY3RvcnlcIik7XG4gICAgICBta2RpclN5bmMoXCJjb3ZlcmFnZVwiLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICAgIGZvciAoY29uc3QgbmFtZSBvZiByZWFkZGlyU3luYyhcImNvdmVyYWdlXCIpKVxuICAgICAgICBpZiAobmFtZSAhPT0gXCJjb3ZlcmFnZS1zdW1tYXJ5Lmpzb25cIikgcm1TeW5jKGpvaW4oXCJjb3ZlcmFnZVwiLCBuYW1lKSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICAgICAgaWYgKHNlbGVjdGVkQ29tcGlsZXIgIT09IFwiY2xhbmdcIikge1xuICAgICAgICBhd2FpdCBjb25maWd1cmUoZGVidWcpO1xuICAgICAgICBhd2FpdCB0ZXN0KGRlYnVnKTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGluc3RydW1lbnRlZCA9IGpvaW4oYnVpbGRzLCBcImNvdmVyYWdlXCIpO1xuICAgICAgYXdhaXQgY29uZmlndXJlKGluc3RydW1lbnRlZCwgW1wiLURXT1JLQkVOQ0hfQ09WRVJBR0U9T05cIl0sIFwiY2xhbmdcIik7XG4gICAgICBjb25zdCB0ZW1wb3JhcnkgPSBta2R0ZW1wU3luYyhqb2luKGluc3RydW1lbnRlZCwgXCJwcm9maWxlcy1cIikpO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgdGVzdChpbnN0cnVtZW50ZWQsIHRlbXBvcmFyeSk7XG4gICAgICAgIGNvbnN0IHByb2ZpbGVzID0gZmlsZXModGVtcG9yYXJ5KS5maWx0ZXIoKGZpbGU6IHN0cmluZykgPT4gZmlsZS5lbmRzV2l0aChcIi5wcm9mcmF3XCIpKTtcbiAgICAgICAgaWYgKCFwcm9maWxlcy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcImNvdmVyYWdlIHByb2R1Y2VkIG5vIGV4ZWN1dGlvbiBwcm9maWxlc1wiKTtcbiAgICAgICAgY29uc3QgbWVyZ2VkID0gam9pbih0ZW1wb3JhcnksIFwibWVyZ2VkLnByb2ZkYXRhXCIpO1xuICAgICAgICBhd2FpdCBydW4oXCJsbHZtLXByb2ZkYXRhXCIsIFtcIm1lcmdlXCIsIFwiLXNwYXJzZVwiLCAuLi5wcm9maWxlcywgXCItb1wiLCBtZXJnZWRdKTtcbiAgICAgICAgY29uc3Qgc291cmNlRmlsZXMgPSBuYXRpdmVDb3ZlcmFnZVNvdXJjZXMoc291cmNlcy5maWx0ZXIoKGZpbGUpID0+ICFmaWxlLnN0YXJ0c1dpdGgoYHRlc3RzJHtzZXB9YCkpKTtcbiAgICAgICAgY29uc3QgY292ZXJhZ2VBcmdzID0gW1xuICAgICAgICAgIC4uLmNtYWtlVGFyZ2V0T3V0cHV0cyhpbnN0cnVtZW50ZWQsIFwiY292ZXJhZ2VcIiwgcG9saWN5LmNtYWtlKS5mbGF0TWFwKChwYXRoLCBpbmRleCkgPT5cbiAgICAgICAgICAgIGluZGV4ID8gW1wiLW9iamVjdFwiLCBwYXRoXSA6IFtwYXRoXSxcbiAgICAgICAgICApLFxuICAgICAgICAgIGAtaW5zdHItcHJvZmlsZT0ke21lcmdlZH1gLFxuICAgICAgICAgIC4uLnNvdXJjZUZpbGVzLFxuICAgICAgICBdO1xuICAgICAgICBhd2FpdCBydW4oXCJsbHZtLWNvdlwiLCBbXCJyZXBvcnRcIiwgLi4uY292ZXJhZ2VBcmdzXSk7XG4gICAgICAgIGNvbnN0IHJlcG9ydCA9IEpTT04ucGFyc2UoYXdhaXQgcnVuKFwibGx2bS1jb3ZcIiwgW1wiZXhwb3J0XCIsIC4uLmNvdmVyYWdlQXJnc10sIHsgc3RkaW86IFwicGlwZVwiIH0pKSBhcyB7XG4gICAgICAgICAgZGF0YTogeyBmaWxlczogeyBmaWxlbmFtZTogc3RyaW5nIH1bXTsgdG90YWxzOiBSZWNvcmQ8c3RyaW5nLCB7IGNvdW50OiBudW1iZXI7IHBlcmNlbnQ6IG51bWJlciB9PiB9W107XG4gICAgICAgIH07XG4gICAgICAgIHdyaXRlRmlsZVN5bmMoXCJjb3ZlcmFnZS9yZXBvcnQuanNvblwiLCBKU09OLnN0cmluZ2lmeShyZXBvcnQpKTtcbiAgICAgICAgYXNzZXJ0Lm9rKHJlcG9ydC5kYXRhWzBdLCBcIkxMVk0gY292ZXJhZ2UgZGlkIG5vdCByZXBvcnQgdG90YWxzXCIpO1xuICAgICAgICBhc3NlcnROYXRpdmVDb3ZlcmFnZVNjb3BlKFxuICAgICAgICAgIHJlcG9ydC5kYXRhWzBdLmZpbGVzLm1hcCgoZmlsZSkgPT4gZmlsZS5maWxlbmFtZSksXG4gICAgICAgICAgc291cmNlRmlsZXMsXG4gICAgICAgICk7XG4gICAgICAgIGNvbnN0IHRvdGFsID0gcmVwb3J0LmRhdGFbMF0udG90YWxzO1xuICAgICAgICBmb3IgKGNvbnN0IFttZXRyaWMsIG1pbmltdW1dIG9mIE9iamVjdC5lbnRyaWVzKHBvbGljeS5jb3ZlcmFnZSkpIHtcbiAgICAgICAgICBpZiAoIXRvdGFsW21ldHJpY10gfHwgdG90YWxbbWV0cmljXS5jb3VudCA9PT0gMCB8fCB0b3RhbFttZXRyaWNdLnBlcmNlbnQgPCBtaW5pbXVtKVxuICAgICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAgICAgICBgJHttZXRyaWN9IGNvdmVyYWdlICR7U3RyaW5nKHRvdGFsW21ldHJpY10/LnBlcmNlbnQgPz8gXCJtaXNzaW5nXCIpfSUgaXMgYmVsb3cgJHtTdHJpbmcobWluaW11bSl9JWAsXG4gICAgICAgICAgICApO1xuICAgICAgICB9XG4gICAgICB9IGZpbmFsbHkge1xuICAgICAgICBybVN5bmModGVtcG9yYXJ5LCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChyb2xlID09PSBcInNhbml0aXplcnNcIikge1xuICAgICAgYXdhaXQgY29uZmlndXJlKGpvaW4oYnVpbGRzLCBcImFcIiksIFtcIi1EV09SS0JFTkNIX1NBTklUSVpFUlM9T05cIl0pO1xuICAgICAgYXdhaXQgdGVzdChqb2luKGJ1aWxkcywgXCJhXCIpKTtcbiAgICAgIGF3YWl0IGNvbmZpZ3VyZShqb2luKGJ1aWxkcywgXCJwXCIpLCBbXCItRFdPUktCRU5DSF9TQU5JVElaRVJTPU9OXCIsIFwiLURXT1JLQkVOQ0hfUE9SVEFCTEVfT05MWT1PTlwiXSk7XG4gICAgICBhd2FpdCB0ZXN0KGpvaW4oYnVpbGRzLCBcInBcIikpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJleHBlY3RlZCBidWlsZCwgcmVsZWFzZSwgZm9ybWF0LCBmb3JtYXQtd3JpdGUsIGxpbnQsIHRlc3QsIGNvdmVyYWdlLCBzYW5pdGl6ZXJzLCBvciBsdG9cIik7XG4gICAgfVxuICB9KTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLE9BQU8sWUFBWTtBQUNuQixTQUFTLG9CQUFvQiwyQkFBc0Q7QUFDbkYsU0FBUywwQkFBMEQ7QUFFbkU7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUNQLFNBQVMsVUFBVSxTQUFTLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFDaEUsU0FBUyxxQkFBcUI7QUFFOUI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLE9BRUs7QUFFUCxlQUFzQixnQkFBZ0IsVUFBdUIsY0FBc0IsTUFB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aUJBQWlCO0FBQ2hELGNBQU0sSUFBSSxpQkFBaUIsQ0FBQyxTQUFTLFdBQVcsR0FBRyxVQUFVLE1BQU0sTUFBTSxDQUFDO0FBQzFFLGNBQU0sY0FBYyxzQkFBc0IsUUFBUSxPQUFPLENBQUMsU0FBUyxDQUFDLEtBQUssV0FBVyxRQUFRLEdBQUcsRUFBRSxDQUFDLENBQUM7QUFDbkcsY0FBTSxlQUFlO0FBQUEsVUFDbkIsR0FBRyxtQkFBbUIsY0FBYyxZQUFZLE9BQU8sS0FBSyxFQUFFO0FBQUEsWUFBUSxDQUFDLE1BQU0sVUFDM0UsUUFBUSxDQUFDLFdBQVcsSUFBSSxJQUFJLENBQUMsSUFBSTtBQUFBLFVBQ25DO0FBQUEsVUFDQSxrQkFBa0IsTUFBTTtBQUFBLFVBQ3hCLEdBQUc7QUFBQSxRQUNMO0FBQ0EsY0FBTSxJQUFJLFlBQVksQ0FBQyxVQUFVLEdBQUcsWUFBWSxDQUFDO0FBQ2pELGNBQU0sU0FBUyxLQUFLLE1BQU0sTUFBTSxJQUFJLFlBQVksQ0FBQyxVQUFVLEdBQUcsWUFBWSxHQUFHLEVBQUUsT0FBTyxPQUFPLENBQUMsQ0FBQztBQUcvRixzQkFBYyx3QkFBd0IsS0FBSyxVQUFVLE1BQU0sQ0FBQztBQUM1RCxlQUFPLEdBQUcsT0FBTyxLQUFLLENBQUMsR0FBRyxxQ0FBcUM7QUFDL0Q7QUFBQSxVQUNFLE9BQU8sS0FBSyxDQUFDLEVBQUUsTUFBTSxJQUFJLENBQUMsU0FBUyxLQUFLLFFBQVE7QUFBQSxVQUNoRDtBQUFBLFFBQ0Y7QUFDQSxjQUFNLFFBQVEsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUM3QixtQkFBVyxDQUFDLFFBQVEsT0FBTyxLQUFLLE9BQU8sUUFBUSxPQUFPLFFBQVEsR0FBRztBQUMvRCxjQUFJLENBQUMsTUFBTSxNQUFNLEtBQUssTUFBTSxNQUFNLEVBQUUsVUFBVSxLQUFLLE1BQU0sTUFBTSxFQUFFLFVBQVU7QUFDekUsa0JBQU0sSUFBSTtBQUFBLGNBQ1IsR0FBRyxNQUFNLGFBQWEsT0FBTyxNQUFNLE1BQU0sR0FBRyxXQUFXLFNBQVMsQ0FBQyxjQUFjLE9BQU8sT0FBTyxDQUFDO0FBQUEsWUFDaEc7QUFBQSxRQUNKO0FBQUEsTUFDRixVQUFFO0FBQ0EsZUFBTyxXQUFXLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsTUFDcEQ7QUFBQSxJQUNGLFdBQVcsU0FBUyxjQUFjO0FBQ2hDLFlBQU0sVUFBVSxLQUFLLFFBQVEsR0FBRyxHQUFHLENBQUMsMkJBQTJCLENBQUM7QUFDaEUsWUFBTSxLQUFLLEtBQUssUUFBUSxHQUFHLENBQUM7QUFDNUIsWUFBTSxVQUFVLEtBQUssUUFBUSxHQUFHLEdBQUcsQ0FBQyw2QkFBNkIsOEJBQThCLENBQUM7QUFDaEcsWUFBTSxLQUFLLEtBQUssUUFBUSxHQUFHLENBQUM7QUFBQSxJQUM5QixPQUFPO0FBQ0wsWUFBTSxJQUFJLE1BQU0seUZBQXlGO0FBQUEsSUFDM0c7QUFBQSxFQUNGLENBQUM7QUFDSDsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL25hdGl2ZS1jLWNoZWNrcy5tanMifQ==
