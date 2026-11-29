import { publishCaseOutcomes } from "./scripts/coverage-evidence.mjs";
import { defineConfig, type ViteUserConfig } from "vitest/config";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { cpuBudget } from "./app/src/core/execution/checks/cpu-budget.mjs";
import { checkTestTimings, copyCheckTestTimings, prepareVitestCache } from "./scripts/vitest-build-cache.mjs";
import { transform } from "esbuild";
import type { Reporter } from "vitest/node";
import { ciCoverageOutput } from "./app/src/core/execution/ci/support/ci-reports.mjs";
import { boundedText, redact } from "./app/src/core/diagnostics/diagnostic-text.mjs";
import { emitCheckProgress } from "./app/src/core/execution/checks/check-progress-event.mjs";

function caseEvidence(output: string, revision: string): Reporter {
  const testResults: { name: string; assertionResults: { status: string; title: string; meta: unknown }[] }[] = [];
  return {
    onTestModuleEnd(module) {
      testResults.push({
        name: module.moduleId,
        assertionResults: [...module.children.allTests()].map((test) => ({
          title: test.fullName,
          status: test.result().state === "passed" ? "passed" : test.result().state,
          meta: test.meta(),
        })),
      });
    },
    onTestRunEnd() {
      publishCaseOutcomes({ testResults }, import.meta.dirname, output, revision);
    },
  };
}
function hostedTestProgress(): Reporter {
  const failures: string[] = [];
  let failureCount = 0;
  const active = new Map<string, { label: string; started: number }>();
  let timer: ReturnType<typeof setInterval> | undefined;
  function start(id: string, label: string) {
    active.set(id, { label, started: performance.now() });
  }
  return {
    onTestRunStart() {
      failures.length = 0;
      failureCount = 0;
      if (process.platform !== "win32") return;
      timer = setInterval(() => {
        const now = performance.now();
        for (const { label, started } of active.values()) {
          const seconds = Math.floor((now - started) / 1000);
          if (seconds >= 60) emitCheckProgress(`Still running after ${String(seconds)}s: ${label}`);
        }
      }, 60_000).unref();
    },
    onTestModuleStart(test) {
      if (timer) start(test.id, test.relativeModuleId);
    },
    onTestModuleEnd(test) {
      active.delete(test.id);
    },
    onTestCaseReady(test) {
      if (timer) start(test.id, `${test.module.relativeModuleId} > ${test.fullName}`);
    },
    onTestCaseResult(test) {
      active.delete(test.id);
      if (test.result().state !== "failed") return;
      failureCount++;
      if (failures.length < 6)
        failures.push(
          boundedText(redact(`${test.module.relativeModuleId} > ${test.fullName}`).replace(/\s+/g, " "), 350).text,
        );
    },
    onTestRunEnd() {
      clearInterval(timer);
      active.clear();
      if (failureCount) {
        const omitted = failureCount - failures.length;
        console.error(
          `Failed tests:\n${failures.map((name) => `- ${name}`).join("\n")}` +
            (omitted ? `\n${String(omitted)} more in the retained test report.` : ""),
        );
      }
    },
  };
}

export default defineConfig(async (): Promise<ViteUserConfig> => {
  const builds = process.env.WORKBENCH_BUILD_DIR ?? (await prepareVitestCache(import.meta.dirname));
  const coverage = Boolean(process.env.WORKBENCH_SUBPROCESS_COVERAGE);
  const privateCheck = process.env.WORKBENCH_CHECK_SCOPED === "1";
  const ciOutput = ciCoverageOutput(import.meta.dirname);
  const history = () => checkTestTimings(builds, coverage);
  let results: string | undefined;
  return {
    plugins: [
      {
        name: "workbench-commonjs-typescript",
        enforce: "pre",
        async transform(code: string, id: string) {
          if (!id.endsWith(".cts")) return;
          // Uncovered bootstrap sources need the same TypeScript transform as measured execution.
          const result = await transform(code, {
            loader: "ts",
            format: "cjs",
            target: "es2022",
            sourcefile: id,
            sourcemap: "external",
          });
          return { code: result.code, map: result.map };
        },
      },
      ...(privateCheck
        ? [
            {
              name: "workbench-test-timings",
              configResolved({ cacheDir }: { cacheDir: string }) {
                const path = join(cacheDir, "results.json");
                results = path;
                copyCheckTestTimings(history, () => path);
              },
            },
          ]
        : []),
    ],
    cacheDir: join(builds, coverage ? "vite-coverage" : "vite"),
    test: {
      fsModuleCachePath: process.env.VITEST_FS_MODULE_CACHE_PATH ?? join(builds, "vitest-modules"),
      // Also catches focused aliases and parameterized tests that bypass direct property linting.
      allowOnly: false,
      maxWorkers: Math.min(availableParallelism(), cpuBudget()),
      pool: "forks",
      isolate: true,
      reporters: [
        "default",
        "json",
        ...(ciOutput && !coverage && process.env.WORKBENCH_CI_COVERAGE_REVISION
          ? [caseEvidence(ciOutput, process.env.WORKBENCH_CI_COVERAGE_REVISION)]
          : []),
        ...(process.env.CI === "true" ? [hostedTestProgress()] : []),
        ...(privateCheck
          ? [
              {
                onTestRunEnd() {
                  const path = results;
                  if (path) copyCheckTestTimings(() => path, history);
                },
              },
            ]
          : []),
      ],
      outputFile: join(ciOutput ? join(ciOutput, "vitest") : "coverage", "tests.json"),
      slowTestThreshold: 2000,
      include: ["app/test/**/*.test.mts"],
      setupFiles: ["app/test/setup.mts"],
      // Timing caps are advisory, including on slow hosts.
      testTimeout: 0,
      hookTimeout: 0,
      coverage: {
        provider: "v8",
        // Emitted helpers carry inline maps back to their authored TypeScript.
        include: [
          "app/src/**/*.{ts,tsx,mts,mjs}",
          "app/test/integration/consumers/*.ts",
          "app/test/integration/browser/*.mts",
          "scripts/**/*.{mts,mjs}",
          "bin/*.{js,mjs,cts}",
        ],
        // Bundled dependency maps must obey the same declared project-source scope.
        excludeAfterRemap: true,
        reportsDirectory: "coverage/unit",
        reporter: ["json"],
        // The final gate merges direct imports with instrumented CLI subprocesses.
        clean: false,
      },
    },
  };
});
