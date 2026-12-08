import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import {
  diagnosticDispatch,
  diagnosticFiles,
  diagnosticGroups,
  readDiagnosticDispatch,
} from "../../../../../scripts/ci-diagnostic-groups.mts";
import { planDiagnostic, verifyDiagnosticCheck } from "../../../../../scripts/ci-diagnostics.mts";
import { removeOwnedTree } from "../../../../src/core/runtime/owned-scratch.mjs";
import { ciPlatforms } from "../../../../src/core/execution/ci/support/ci-platforms.mts";
import { parseAllDocuments } from "../../../../src/core/configuration/runtime-parsers.mjs";
import { planChecks } from "../../../../src/core/execution/checks/check-plan.ts";
import { checkGroupDependencies } from "../../../../src/core/execution/checks/check-order.ts";
import { readChecks } from "../../../../src/core/execution/checks/check-configuration.ts";

const repository = resolve(import.meta.dirname, "../../../../..");

test("diagnostics choose one configured runner, profile and explicit test group", () => {
  const plan = planDiagnostic(repository, "windows-x64", "node-22", "windows-process-ownership");
  expect(plan).toMatchObject({
    selection: { path: ".", toolchain: "node-22" },
    runner: "windows-2025",
    architecture: "x64",
    operation: { kind: "tests", files: ["app/test/integration/tooling/windows_process.test.mts"] },
  });
  expect(plan.node).toMatch(/^22\./);
  expect(plan.image).toBeUndefined();
  expect(planDiagnostic(repository, "linux-arm64", "development", "rust-tooling-tests").image).toBe("native-toolchain");
});

test("diagnostics reject unsupported selections before running tests", () => {
  expect(() => diagnosticFiles("windows-process-ownership", "macos-arm64")).toThrow(/requires windows-x64/);
  expect(() => diagnosticFiles("constructor", "windows-x64")).toThrow(/Unknown diagnostic test group/);
  expect(() => planDiagnostic(repository, "linux-x64", "missing", "check-scheduling")).toThrow(/not configured/);
  expect(() => planDiagnostic(repository, "linux-x64", "development", "signed-archive-import")).toThrow(/requires/);
  expect(planDiagnostic(repository, "linux-x64", "development", "pinned-consumer-installation")).toMatchObject({
    image: undefined,
    operation: { kind: "consumer" },
  });
});

test("the lightweight entry point plans a dispatch without application bundles", () => {
  const output = mkdtempSync(join(tmpdir(), "workbench-diagnostic-plan-"));
  try {
    const values = join(output, "workflow-output");
    execFileSync(process.execPath, ["scripts/ci-diagnostic-plan.mts"], {
      cwd: repository,
      env: {
        ...process.env,
        DIAGNOSTIC_TARGET: "windows-x64",
        DIAGNOSTIC_PROFILE: "node-22",
        DIAGNOSTIC_GROUP: "windows-process-ownership",
        GITHUB_OUTPUT: values,
      },
    });
    const outputs = readFileSync(values, "utf8");
    expect(outputs).toMatch(/^node=22\./m);
    const wire = /^selection=(.+)$/m.exec(outputs)?.[1];
    if (!wire) throw new Error("Missing native diagnostic selection");
    const selected = { ...(JSON.parse(wire) as object), revision: "expected" };
    expect(readDiagnosticDispatch(selected, "expected")).toMatchObject({
      target: "windows-x64",
      operation: { kind: "tests" },
    });
    expect(readDiagnosticDispatch(selected, "expected").node).toMatch(/^22\./);
    expect(() => readDiagnosticDispatch(selected, "other")).toThrow(/differs from the checked-out revision/);
  } finally {
    removeOwnedTree(output);
  }
});

test("workflow choices match the supported diagnostic platforms and groups", () => {
  const [workflow] = parseAllDocuments(
    readFileSync(join(repository, ".github/workflows/native-diagnostics.yml"), "utf8"),
  );
  const inputs = (
    workflow?.toJSON() as { on: { workflow_dispatch: { inputs: Record<string, { options: string[] }> } } }
  ).on.workflow_dispatch.inputs;
  expect(inputs.target?.options).toEqual(Object.keys(ciPlatforms));
  expect(inputs.group?.options).toEqual(Object.keys(diagnosticGroups));
  for (const target of Object.keys(ciPlatforms))
    expect(planDiagnostic(repository, target, "development", "browser-startup").operation.kind).toBe("browser");
  expect(planDiagnostic(repository, "linux-x64", "development", "browser-startup")).toMatchObject({
    operation: { kind: "browser", focus: "startup" },
    focusedCheck: "Workbench browser integration",
  });
  expect(planDiagnostic(repository, "windows-x64", "development", "browser-integration")).toMatchObject({
    operation: { kind: "browser" },
    focusedCheck: "Workbench browser integration",
  });
});

test("shared-source diagnostics prepare both check roots on each eligible native runner", () => {
  for (const target of ["macos-arm64", "windows-x64"]) {
    const diagnostic = planDiagnostic(repository, target, "development", "shared-source");
    expect(diagnostic).toMatchObject({
      operation: { kind: "shared-source" },
      cacheSelections: [{ path: "." }, { path: "examples/languages/php" }],
      image: undefined,
    });
    const paths = diagnostic.cacheSelections.map(({ path }) => path);
    const plan = planChecks(repository, readChecks(repository), {
      stage: "ci",
      path: paths,
      environment: "native",
      toolchain: false,
      operatingSystem: diagnostic.os,
      architecture: diagnostic.architecture,
    });
    expect(plan.sessions.map(({ directory }) => directory)).toEqual(paths.map((path) => resolve(repository, path)));
    for (const { checks } of plan.sessions)
      expect(checks.map(({ role }) => role)).toEqual(expect.arrayContaining(["setup", "test"]));
    expect(checkGroupDependencies(repository, plan.sessions, plan.ordering, plan.automatic)).toEqual([
      [],
      [{ session: 0, phase: "setup" }],
    ]);
  }
  expect(() => planDiagnostic(repository, "linux-x64", "development", "shared-source")).toThrow(/requires/);
  expect(() => planDiagnostic(repository, "windows-x64", "node-22", "shared-source")).toThrow(/development pins/);
});

test("registered project roots use their native profiles and configured network partitions", () => {
  const project = "examples/languages/c";
  const plan = planDiagnostic(repository, "linux-x64", "gcc", "project-checks", { project });
  expect(plan.selection).toEqual({ path: project, toolchain: "gcc" });
  expect(plan.node).toBe(readFileSync(join(repository, ".node-version"), "utf8").trim());
  expect(plan.image).toBe("native-toolchain");
  expect(plan.configuredChecks).toBe(true);
  expect(planDiagnostic(repository, "linux-x64", "gcc", "project-setup", { project })).toMatchObject({
    operation: { kind: "setup" },
    configuredChecks: true,
    selection: { path: project, toolchain: "gcc" },
  });
  expect(() => planDiagnostic(repository, "linux-x64", "gcc", "project-setup", { project, check: "test" })).toThrow(
    /requires the project-checks group/,
  );
  const check = plan.selected.checks.find(({ role, ciNetwork }) => role === "test" && ciNetwork);
  if (!check) throw new Error("Missing configured C diagnostic check");
  const focused = planDiagnostic(repository, "linux-x64", "gcc", "project-checks", { project, check: check.name });
  expect(focused.focusedCheck).toBe(check.name);
  expect(readDiagnosticDispatch({ ...focused, revision: "expected" }, "expected")).toMatchObject({
    check: check.name,
    selection: { path: project, toolchain: "gcc" },
  });
  expect(() =>
    planDiagnostic(repository, "linux-x64", "gcc", "project-checks", {
      project,
      check: "unconfigured check",
    }),
  ).toThrow(/configured CI check/);
  expect(() => planDiagnostic(repository, "macos-arm64", "gcc", "project-checks", { project })).toThrow(/unavailable/);
  expect(() =>
    planDiagnostic(repository, "linux-x64", "development", "project-checks", {
      project: "app/../examples/languages/c",
    }),
  ).toThrow(/registered project root/);
  expect(
    planDiagnostic(repository, "windows-x64", "development", "project-checks", {
      project: "examples/languages/rust",
    }),
  ).toMatchObject({ msvc: true, configuredChecks: true });
});

test("language, services, and package diagnostics bind their distinct native inputs", () => {
  const ruby = planDiagnostic(repository, "linux-x64", "development", "consumer-language", { language: "ruby" });
  expect(ruby).toMatchObject({
    language: "ruby",
    operation: { kind: "consumer", focus: "language" },
    image: undefined,
    candidate: true,
  });
  expect(ruby.cacheSelections).toContainEqual({ path: "examples/languages/ruby" });
  expect(() => planDiagnostic(repository, "linux-x64", "development", "consumer-language")).toThrow(/one consumer/);
  expect(() =>
    planDiagnostic(repository, "linux-x64", "development", "consumer-language", {
      language: "react",
    }),
  ).toThrow(/No consumer integration/);
  for (const target of Object.keys(ciPlatforms)) {
    expect(planDiagnostic(repository, target, "development", "installed-services")).toMatchObject({
      service: ["node", "scripts/check-installed-services.mts"],
      image: undefined,
      candidate: true,
    });
    expect(planDiagnostic(repository, target, "development", "release-package")).toMatchObject({
      candidate: true,
      image: undefined,
      releasePackage: `native.${target}.archive.workbench-release`,
    });
  }
  expect(() => planDiagnostic(repository, "linux-x64", "node-22", "release-package")).toThrow(
    /require the development selection/,
  );
  expect(
    planDiagnostic(repository, "linux-x64", "development", "release-package", {
      project: "examples/languages/rust",
      releasePackage: "rust-linux-x64-musl.linux-x64-musl.archive.rust-linux-x64-musl",
    }),
  ).toMatchObject({
    candidate: false,
    releasePackage: "rust-linux-x64-musl.linux-x64-musl.archive.rust-linux-x64-musl",
  });
  expect(() =>
    planDiagnostic(repository, "linux-arm64", "development", "release-package", {
      project: "examples/languages/go",
    }),
  ).toThrow(/Available: none/);
});

test("focused diagnostics require a reported execution of the requested check", () => {
  const name = "Workbench browser integration";
  const check = { name, status: "passed", started: "2026-12-06T12:00:00.000Z" };
  for (const runs of [[], [{ checks: [{ ...check, name: "setup" }] }], [{ checks: [check], reused: true }]])
    expect(() => {
      verifyDiagnosticCheck({ success: true, runs }, name);
    }).toThrow(/no passing execution/);
  verifyDiagnosticCheck({ success: true, runs: [{ checks: [check] }] }, name);
});

test("the bundled runner reaches its own revision check without executing the planner", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-diagnostic-run-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "commit",
        "--allow-empty",
        "-qm",
        "Diagnostic fixture",
      ],
      { cwd: root },
    );
    const result = spawnSync(process.execPath, [join(repository, "scripts/ci-diagnostics.mjs")], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, GITHUB_SHA: "0".repeat(40), GITHUB_OUTPUT: undefined },
    });
    expect(result.status, result.stderr).toBe(1);
    expect(result.stderr).toContain("Diagnostic checkout differs from the selected revision");
  } finally {
    removeOwnedTree(root);
  }
});

test.each([0, 7])("large diagnostic streams retain the actual child status %s", (status) => {
  const output = mkdtempSync(join(tmpdir(), "workbench-diagnostic-logs-"));
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
      import { runDiagnosticTests } from "./scripts/ci-diagnostic-tests.mts";
      try {
        await runDiagnosticTests(process.execPath, ["-e", "console.log('first'); process.stdout.write('x'.repeat(80000)); console.error('failure detail'); console.log('last'); process.exitCode = ${String(status)}"], process.argv[1], new AbortController().signal);
      } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
      }
    `,
        output,
      ],
      { cwd: repository, encoding: "utf8", maxBuffer: 1024 * 1024 },
    );
    expect(result.status, result.stderr).toBe(status ? 1 : 0);
    expect(result.stdout.length).toBeGreaterThan(80000);
    const retained = readFileSync(join(output, "test-stdout.log"), "utf8");
    expect(retained).toContain("diagnostic bytes omitted");
    expect(retained).toContain("first");
    expect(retained).toContain("last");
    expect(readFileSync(join(output, "test-stderr.log"), "utf8")).toContain("failure detail");
    if (status) expect(result.stderr).toContain("status=7");
  } finally {
    removeOwnedTree(output);
  }
});

test("the native dispatch selects the matching destination and rejects excluded profiles before setup", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-diagnostic-destination-"));
  try {
    mkdirSync(join(root, "workbench"));
    writeFileSync(join(root, ".node-version"), "26.13.1\n");
    writeFileSync(
      join(root, "workbench/config.toml"),
      `
[ci]
operating_systems = ["linux", "windows"]
toolchains = ["alternate"]
[ci.images]
native = "native-toolchain"
[[ci.destinations]]
remote = "fork"
provider = "github"
repository = "https://github.com/example/fork"
[ci.destinations.registries]
native = "registry.example.invalid/images/native"
[[toolchains.profiles]]
name = "alternate"
paths = ["."]
platforms = ["windows-x64"]
tools.node = "22.23.5"
`,
    );
    expect(diagnosticDispatch(root, "linux-x64", "development", "rust-tooling-tests", "Example/Fork")).toMatchObject({
      destination: "fork",
      registryHost: "registry.example.invalid",
      image: "native-toolchain",
    });
    expect(() => diagnosticDispatch(root, "linux-x64", "alternate", "rust-tooling-tests", "example/fork")).toThrow(
      /unavailable for the project root/,
    );
  } finally {
    removeOwnedTree(root);
  }
});
