import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { diagnosticFiles } from "../../../../../scripts/ci-diagnostic-groups.mts";
import { planDiagnostic } from "../../../../../scripts/ci-diagnostics.mts";
import { removeOwnedTree } from "../../../../src/core/runtime/owned-scratch.mjs";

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

test("the emitted diagnostic entry point plans a dispatch independently", () => {
  const output = mkdtempSync(join(tmpdir(), "workbench-diagnostic-plan-"));
  try {
    const values = join(output, "workflow-output");
    execFileSync(process.execPath, ["scripts/ci-diagnostics.mjs", "plan"], {
      cwd: repository,
      env: {
        ...process.env,
        DIAGNOSTIC_TARGET: "windows-x64",
        DIAGNOSTIC_PROFILE: "node-22",
        DIAGNOSTIC_GROUP: "windows-process-ownership",
        GITHUB_OUTPUT: values,
      },
    });
    expect(readFileSync(values, "utf8")).toMatch(/^node=22\./m);
  } finally {
    removeOwnedTree(output);
  }
});
