import { defineConfig } from "vitest/config";

const budgets = [process.env.WORKBENCH_CPU_BUDGET, process.env.WORKBENCH_CPUS]
  .filter((value) => value !== undefined)
  .map(Number);

export default defineConfig({
  cacheDir:
    process.env.WORKBENCH_STORAGE_EXTERNAL !== "false" && process.env.WORKBENCH_BUILD_DIR
      ? `${process.env.WORKBENCH_BUILD_DIR}/vite`
      : "node_modules/.vite",
  test: {
    ...(process.env.WORKBENCH_BUILD_DIR
      ? { fsModuleCachePath: `${process.env.WORKBENCH_BUILD_DIR}/vitest-modules` }
      : {}),
    // Also catches focused aliases and parameterized tests that bypass direct property linting.
    allowOnly: false,
    ...(budgets.length ? { maxWorkers: Math.min(...budgets) } : {}),
    reporters: ["default", "json"],
    outputFile: "coverage/tests.json",
    include: ["test/**/*.test.js"],
    slowTestThreshold: 2000,
    testTimeout: 0,
    hookTimeout: 0,
    coverage: {
      reportsDirectory: process.env.WORKBENCH_COVERAGE_DIR ?? "coverage",
      enabled: false,
      provider: "v8",
      clean: process.env.WORKBENCH_CHECK_SCOPED !== "1",
      include: ["src/**/*.js"],
      reporter: ["text", "json-summary"],
      thresholds: { lines: 100, statements: 100, functions: 100, branches: 100 },
    },
  },
});
