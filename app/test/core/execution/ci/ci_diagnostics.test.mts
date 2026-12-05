import { resolve } from "node:path";
import { expect, test } from "vitest";
import { diagnosticFiles } from "../../../../../scripts/ci-diagnostic-tests.mts";
import { planDiagnostic } from "../../../../../scripts/ci-diagnostics.mts";

const repository = resolve(import.meta.dirname, "../../../../..");

test("diagnostics choose one configured runner, profile and explicit test group", () => {
  const plan = planDiagnostic(repository, "windows-x64", "node-22", "windows-process-ownership");
  expect(plan).toMatchObject({
    selection: { path: ".", toolchain: "node-22" },
    runner: "windows-2025",
    architecture: "x64",
    node: expect.stringMatching(/^22\./),
    files: ["app/test/integration/tooling/windows_process.test.mts"],
  });
  expect(plan.image).toBeUndefined();
  expect(planDiagnostic(repository, "linux-arm64", "development", "rust-release").image).toBe("native-toolchain");
});

test("diagnostics reject unsupported selections before running tests", () => {
  expect(() => diagnosticFiles("windows-process-ownership", "macos-arm64")).toThrow(/requires windows-x64/);
  expect(() => diagnosticFiles("constructor", "windows-x64")).toThrow(/Unknown diagnostic test group/);
  expect(() => planDiagnostic(repository, "linux-x64", "missing", "check-scheduling")).toThrow(/not configured/);
});
