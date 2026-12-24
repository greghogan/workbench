import { required } from "../../../../src/core/runtime/invariants.ts";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync, symlinkSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { inspectChecks, runChecks } from "../../../../src/core/execution/checks/checks.ts";
import { checkSuiteWarnings, readChecks } from "../../../../src/core/execution/checks/check-configuration.ts";
import { planChecks, type CheckSelection } from "../../../../src/core/execution/checks/check-plan.ts";
import { CheckNetwork } from "../../../../src/core/execution/checks/check-network.mjs";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import { ciMatrix } from "../../../../src/core/execution/ci/ci.ts";
import { stageFixtures } from "../../../fixtures/check-stages.mjs";
import { parse, stringify } from "smol-toml";

const distribution = resolve(import.meta.dirname, "../../../../..");

const fixture = stageFixtures();

test("validation identifies roots missing bundled roles and accepts an explicit custom root", () => {
  const { root } = fixture();
  const path = join(root, "workbench/projects.toml");
  const registry = parse(readFileSync(path, "utf8"));
  const warnings = checkSuiteWarnings(root);
  expect(warnings).toHaveLength(4);
  expect(warnings[0]).toMatch(/typescript@\.: no \[\[check_suite\]\].*Unconfigured roles: .*lint/);
  writeFileSync(
    path,
    stringify({
      ...registry,
      language_root: [{ path: ".", language: "typescript", checks: "custom" }],
    }),
  );
  expect(checkSuiteWarnings(root)).toEqual([]);
});

test("check planning revalidates a shared root when it is replaced", () => {
  const { root, config, save } = fixture();
  const directory = join(root, "standalone");
  mkdirSync(directory);
  for (const role of ["setup", "test"])
    config.check.push({
      name: `standalone ${role}`,
      role,
      path: "standalone",
      command: [process.execPath, "step.cjs", role],
    });
  save();
  expect(
    readChecks(root)
      .filter((check) => check.location === "standalone")
      .map((check) => check.directory),
  ).toEqual([directory, directory]);
  rmSync(directory, { recursive: true });
  writeFileSync(directory, "replaced");
  expect(() => readChecks(root)).toThrow(/standalone setup.*real directory/);
});

test("extended checks preserve the ordinary gate and match the scope and platform preview", async () => {
  const { root, config, save, events, clear } = fixture();
  const extra = {
    role: "integration",
    command: [process.execPath, "step.cjs", "extended"],
    extended: true,
    ci: { operating_systems: ["linux"], environments: ["native"] },
  };
  config.check.unshift({ ...extra, name: "Linux exercise", path: "." });
  config.check.push(
    { ...extra, name: "Service exercise", path: "service" },
    { ...extra, name: "Online exercise", path: ".", online: true },
    {
      ...extra,
      name: "Always exercised",
      path: ".",
      stages: ["commit", "ci"],
      command: [process.execPath, "step.cjs", "ordinary"],
    },
  );
  save();

  const selection = { path: ".", operatingSystem: "linux" };
  const preview = { ...selection, extended: true };
  const names = (options: CheckSelection) => inspectChecks(root, options).selected.map((check) => check.name);
  expect(names(selection)).toEqual([". setup", ". test", "Always exercised"]);
  expect(names(preview)).toEqual([". setup", ". test", "Always exercised", "Linux exercise"]);
  expect(names({ ...preview, operatingSystem: "macos" })).toEqual(names(selection));
  expect(names({ ...preview, stage: "ci", network: CheckNetwork.Online })).toEqual([". setup", "Online exercise"]);
  expect(names({ project: "service", operatingSystem: "linux", extended: true })).toContain("Service exercise");
  expect(inspectChecks(root, preview).structuralValidation).toBe(true);

  await runChecks(root, selection);
  expect(events()).toEqual(["setup", "test", "ordinary"]);
  clear();
  await runChecks(root, preview);
  expect(events()).toEqual(["setup", "test", "ordinary", "extended"]);
});

test("commit, CI and manual runs execute one test variant with fresh setup", async () => {
  const { root, events, clear, config, save } = fixture();
  await runChecks(root, { path: "." });
  expect(events()).toEqual(["setup", "test"]);
  clear();
  const alias = join(root, "checkout-alias");
  symlinkSync(root, alias, "junction");
  await runChecks(alias, { path: "." });
  expect(events()).toEqual(["setup", "test"]);
  clear();
  await runChecks(root, { path: ".", stage: "ci", operatingSystem: "linux" });
  expect(events()).toEqual(["setup", "coverage"]);
  expect(
    required(
      required(
        planChecks(root, readChecks(root), { path: ".", stage: "ci", operatingSystem: "linux" }).sessions[0],
        'Expected fixture value: planChecks(root, readChecks(root), { path: ".", stage: "ci", operatingSystem: "linux" }).sessions[0]',
      ).checks[1],
      'Expected fixture value: planChecks(root, readChecks(root), { path: ".", stage: "ci", operatingSystem: "linux" }).sessions[0]',
    ).warnSeconds,
  ).toBeUndefined();
  clear();
  await runChecks(root, { path: ".", stage: "ci", operatingSystem: "macos" });
  expect(events()).toEqual(["setup", "test"]);
  clear();
  required(
    required(config.check[1], "Expected fixture value: config.check[1]").coverage,
    'Fixture value required(config.check[1], "Expected fixture value: config.check[1]").c',
  ).stages = [];
  save();
  await expect(runChecks(root, { path: ".", role: ["coverage"], stage: "ci" })).rejects.toThrow(/no configured checks/);
  expect(existsSync(join(root, "events"))).toBe(false);
  await runChecks(root, { path: ".", role: ["coverage"] });
  expect(events()).toEqual(["setup", "coverage"]);
  clear();
  writeFileSync(join(root, "fail-coverage"), "fail");
  mkdirSync(join(root, "coverage"));
  const previous = '{"saved":"baseline"}\n';
  writeFileSync(join(root, "coverage/coverage-summary.json"), previous);
  writeFileSync(join(root, "emit-coverage"), "emit");
  await expect(runChecks(root, { path: ".", role: ["coverage"] })).rejects.toThrow(/failed/);
  expect(events()).toEqual(["setup", "coverage"]);
  expect(readFileSync(join(root, "coverage/coverage-summary.json"), "utf8")).toBe(previous);
});

test("language command suites retain gate stages, coverage variants, and manual commands", () => {
  const { root, config, save } = fixture();
  config.check = config.check.filter((check) => check.path !== "web");
  config.check_suite = [{ language: "typescript", path: "web" }];
  save();
  const checks = readChecks(root);
  const roles = (options: CheckSelection | undefined) =>
    required(
      planChecks(root, checks, { path: "web", environment: "native", ...options }).sessions[0],
      'Expected fixture value: planChecks(root, checks, { path: "web", environment: "native", ...options }).sessions[0]',
    ).checks.map((check) => check.role);
  expect(roles({ stage: "commit" })).toEqual(["setup", "format", "lint", "type", "coverage", "build", "docs"]);
  expect(roles({ role: ["test"] })).toEqual(["setup", "test"]);
  expect(roles({ role: ["release"] })).toEqual(["setup", "release"]);
  expect(roles({ role: ["clean"] })).toEqual(["clean"]);
  const ci = planChecks(root, checks, {
    path: "web",
    environment: "native",
    stage: "ci",
    operatingSystem: "linux",
    architecture: "x64",
  });
  expect(
    required(
      required(ci.sessions[0], "Expected fixture value: ci.sessions[0]").checks.find(
        (check) => check.role === "coverage",
      ),
      'Expected fixture value: ci.sessions[0].checks.find((check) => check.role === "coverage")',
    ).command,
  ).toEqual(["{packageManager}", "run", "coverage"]);
});

test.each(["c", "cpp"])(
  "%s keeps its LTO matrix in CI and explicit runs while release preparation stays selectable",
  (language) => {
    vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
    const checks = readChecks(distribution);
    const roles = (selection: CheckSelection | undefined) =>
      planChecks(distribution, checks, {
        path: `examples/languages/${language}`,
        environment: "native",
        operatingSystem: "linux",
        architecture: "x64",
        toolchain: false,
        ...selection,
      }).sessions.flatMap((session) => session.checks.map((check) => check.role));
    const commit = roles({ stage: "commit" });
    expect(commit).toContain("coverage");
    expect(commit).not.toContain("lto");
    expect(roles({ stage: "ci" })).toContain("lto");
    expect(roles({ role: ["lto"] })).toEqual(["lto"]);
    expect(roles({ role: ["release"] })).toEqual(["release"]);
  },
);

test("CI coverage selectors preserve commit coverage and execute one selected variant", async () => {
  const { root, config, save, events, clear } = fixture();
  const coverage = required(config.check[1], "Expected fixture value: config.check[1]").coverage;
  delete required(coverage, "Fixture value coverage").stages;
  delete required(coverage, "Fixture value coverage").operating_systems;
  required(coverage, "Fixture value coverage").ci = {
    operating_systems: ["linux"],
    architectures: ["x64"],
    toolchain: false,
  };
  save();
  for (const operatingSystem of ["linux", "macos", "windows"]) {
    await runChecks(root, { path: ".", operatingSystem });
    expect(events()).toEqual(["setup", "coverage"]);
    clear();
  }
  for (const [operatingSystem, architecture, expected] of [
    ["linux", "x64", "coverage"],
    ["linux", "arm64", "test"],
    ["macos", "arm64", "test"],
    ["windows", "x64", "test"],
  ] as const) {
    await runChecks(root, { path: ".", stage: "ci", operatingSystem, architecture });
    expect(events()).toEqual(["setup", expected]);
    clear();
  }
  await runChecks(root, { path: ".", role: ["test"] });
  expect(events()).toEqual(["setup", "test"]);

  config.toolchains = { profiles: [{ name: "alternate", paths: ["."], tools: { node: "22.23.3" } }] };
  required(coverage, "Fixture value coverage").ci = {
    operating_systems: ["linux"],
    architectures: ["x64"],
    toolchain: "alternate",
  };
  save();
  const roles = (toolchain: string | false, environment = "native") =>
    required(
      planChecks(root, readChecks(root), {
        path: ".",
        stage: "ci",
        operatingSystem: "linux",
        architecture: "x64",
        toolchain,
        environment,
      }).sessions[0],
      'Expected fixture value: planChecks(root, readChecks(root), { path: ".", stage: "ci", operatingSystem: "linux", architecture:',
    ).checks.map((check) => check.role);
  expect(roles("alternate")).toEqual(["setup", "coverage"]);
  expect(roles(false)).toEqual(["setup", "test"]);
  expect(roles("alternate", "nix")).toEqual(["setup", "test"]);
  Reflect.deleteProperty(required(coverage, "Fixture value coverage").ci as object, "toolchain");
  save();
  expect(roles("alternate")).toEqual(["setup", "coverage"]);
  expect(roles(false)).toEqual(["setup", "coverage"]);
});

test("reference CI coverage follows each root's platform policy and excludes alternate toolchain profiles", () => {
  const targets = ciTargets(distribution);
  const owners = new Map<string, string[]>();
  for (const target of targets) {
    if (!target.checks.some((check) => check.role === "coverage")) continue;
    expect(target.kind === "environment" || (target.kind === "native" && !target.toolchain)).toBe(true);
    const platforms = owners.get(target.path) ?? [];
    platforms.push(`${target.environment}/${target.os}/${target.architecture}`);
    owners.set(target.path, platforms);
  }
  const configured = readChecks(distribution);
  const coverageRoots = configured
    .filter((check) => check.coverage?.stages.includes("ci"))
    .map((check) => relative(distribution, check.directory).replaceAll("\\", "/") || ".");
  expect([...owners.keys()].sort()).toEqual(coverageRoots.sort());
  const managedPlatforms = ["guix", "nix"].flatMap((environment) =>
    ["x64", "arm64"].map((architecture) => `${environment}/linux/${architecture}`),
  );
  const expandedCoverage = new Map([
    ["examples/languages/ocaml", ["guix/linux/x64"]],
    ["examples/languages/haskell", ["native/linux/x64", "guix/linux/x64", "nix/linux/x64"]],
    [
      "examples/languages/racket",
      ["native/linux/x64", "native/linux/arm64", "native/macos/arm64", "native/windows/x64", ...managedPlatforms],
    ],
  ]);
  for (const [path, actual] of owners)
    expect(actual.sort(), path).toEqual((expandedCoverage.get(path) ?? ["native/linux/x64"]).sort());
  expect(targets.some((target) => target.kind === "native" && target.toolchain)).toBe(true);
  for (const operatingSystem of ["macos", "windows"]) {
    const plan = planChecks(distribution, configured, {
      path: "examples/languages/php",
      environment: "native",
      operatingSystem,
      toolchain: false,
    });
    expect(
      required(plan.sessions[0], "Expected fixture value: plan.sessions[0]").checks.some(
        (check: { role: string }) => check.role === "test",
      ),
    ).toBe(true);
    expect(
      required(plan.sessions[0], "Expected fixture value: plan.sessions[0]").checks.some(
        (check: { role: string }) => check.role === "coverage",
      ),
    ).toBe(false);
  }
  expect(
    targets
      .filter((target) => target.kind === "native" && target.toolchain)
      .every((target) => target.checks.some((check) => check.role === "test")),
  ).toBe(true);
});

test("invalid or unreachable CI coverage selectors fail explicitly", () => {
  const { root, config, save } = fixture();
  const coverage = required(config.check[1], "Expected fixture value: config.check[1]").coverage;
  for (const ci of [
    { architectures: [] },
    { architectures: ["riscv64"] },
    { architectures: ["x64", "x64"] },
    { operating_systems: [] },
    { environments: [] },
    { toolchain: true },
    { toolchain: "" },
    { unknown: "x64" },
  ]) {
    required(coverage, "Fixture value coverage").ci = ci;
    save();
    expect(() => readChecks(root)).toThrow(/coverage|architectures|toolchain|unknown/);
  }
  required(coverage, "Fixture value coverage").ci = { architectures: ["arm64"] };
  save();
  expect(() => ciMatrix(root)).toThrow(/no matching matrix target/);
});

test("invalid schedules and unreachable CI coverage are rejected", () => {
  const { root, config, save } = fixture();
  const coverage = required(config.check[1], "Expected fixture value: config.check[1]").coverage;
  required(coverage, "Fixture value coverage").operating_systems = ["windows"];
  save();
  expect(() => ciMatrix(root)).toThrow(/no matching matrix target/);
  required(coverage, "Fixture value coverage").operating_systems = ["linux"];
  for (const stages of [["commti"], ["ci", "ci"], "ci"]) {
    required(config.check[1], "Expected fixture value: config.check[1]").stages = stages;
    save();
    expect(() => readChecks(root)).toThrow(/stages/);
  }
  required(config.check[1], "Expected fixture value: config.check[1]").stages = ["commit"];
  save();
  expect(() => readChecks(root)).toThrow(/coverage stages/);
});

test("container coverage selection follows the Linux target on a macOS host", () => {
  const { root, config, save } = fixture();
  for (const check of config.check) if (check.coverage) check.coverage.environments = ["devcontainer"];
  save();
  const original = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    Object.defineProperty(process, "platform", { ...original, value: "darwin" });
    const plan = planChecks(root, readChecks(root), { path: ".", stage: "ci", environment: "devcontainer" });
    expect(
      required(plan.sessions[0], "Expected fixture value: plan.sessions[0]").checks.map(({ role }) => role),
    ).toEqual(["setup", "coverage"]);
  } finally {
    Object.defineProperty(process, "platform", required(original, "Fixture value original"));
  }
});

test.each(["linux", "macos", "windows"])(
  "%s CI keeps behavior tests on every Node profile while maintainer checks run once",
  (operatingSystem) => {
    vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
    const checks = readChecks(distribution);
    const names = (stage: string, toolchain: string | false) =>
      planChecks(distribution, checks, {
        path: ".",
        stage,
        operatingSystem,
        environment: "native",
        toolchain,
      }).sessions.flatMap((session) => session.checks.map((check) => check.name));
    const maintainer = names("ci", false);
    expect(maintainer).toContain("TypeScript lint");
    for (const toolchain of ["node-22", "node-24"]) {
      const selected = names("ci", toolchain);
      expect(selected).toContain("TypeScript tests");
      expect(selected).toContain("Workbench browser integration");
      expect(selected).not.toContain("TypeScript lint");
      expect(names("commit", toolchain)).toContain("TypeScript lint");
    }
  },
);
