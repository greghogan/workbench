import { checkLanguageSession } from "../../../../src/core/execution/checks/check-language-session.ts";
import { executionDigest } from "../../../../src/core/execution/checks/check-protocol.ts";
import { fixtureExecutablePin } from "../../../fixtures/project-pin.mts";
import { registerProject } from "../../../../src/core/projects/project-registry.ts";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { stringify } from "smol-toml";
import { afterEach, expect, test, vi } from "vitest";
import { readChecks } from "../../../../src/core/execution/checks/check-configuration.ts";
import { runChecks } from "../../../../src/core/execution/checks/checks.ts";
import { readConfig } from "../../../../src/core/projects/project-configuration.ts";
import { planChecks } from "../../../../src/core/execution/checks/check-plan.ts";
import { checkGraph, checkGroupDependencies } from "../../../../src/core/execution/checks/check-order.ts";
import { SessionTimeline, SessionQueue } from "../../../../src/core/execution/checks/check-scheduling.ts";
import { checkExecution } from "../../../../src/core/execution/checks/check-resources.ts";
import { required } from "../../../../src/core/runtime/invariants.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture(ordering: object[]) {
  const root = mkdtempSync(join(tmpdir(), "workbench-check-order-"));
  temporary.push(root);
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve(import.meta.dirname, "../../../../.."));
  mkdirSync(join(root, "workbench"));
  const paths = [".", "a", "a/child", "b"];
  for (const path of paths) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({
      project: [{ id: "demo", path: "." }],
      language_root: paths.map((path) => ({ path, language: "typescript" })),
    }),
  );
  writeFileSync(
    join(root, "workbench/config.toml"),
    stringify({
      schema_version: 1,
      tool: fixtureExecutablePin,
      markdown: { wrap_width: 120 },
      compatibility: { required: false },
      check: paths.flatMap((path) =>
        ["setup", "test"].map((role) => ({
          path,
          role,
          name: `${path} ${role}`,
          command: [process.execPath, "--version"],
        })),
      ),
    }),
  );
  writeFileSync(join(root, "workbench/automation.toml"), stringify({ check_order: ordering }));
  registerProject(root, "fixture");
  return root;
}

test("explicit setup ordering relaxes only its selected pair and keeps focused roots self-contained", () => {
  const root = fixture([
    { root: "a", after: ".", phase: "setup" },
    { root: "b", after: "a", phase: "complete" },
  ]);
  const checks = readChecks(root);
  const plan = planChecks(root, checks);
  expect(checkGroupDependencies(root, plan.sessions, plan.ordering, plan.automatic).dependencies).toEqual([
    [],
    [{ session: 0, phase: "setup" }],
    [
      { session: 0, phase: "complete" },
      { session: 1, phase: "complete" },
    ],
    [
      { session: 0, phase: "complete" },
      { session: 1, phase: "complete" },
    ],
  ]);
  const focused = planChecks(root, checks, { path: "a" });
  expect(focused.sessions).toHaveLength(1);
  expect(focused.sessions[0]?.checks.map((check) => check.role)).toEqual(["setup", "test"]);
  expect(checkGroupDependencies(root, focused.sessions, focused.ordering, focused.automatic).dependencies).toEqual([
    [],
  ]);
  const manual = planChecks(root, checks, { role: ["test"], stage: "commit" });
  expect(checkGroupDependencies(root, manual.sessions, manual.ordering, manual.automatic).dependencies[1]).toEqual([
    { session: 0, phase: "complete" },
  ]);
  const changedEnvironment = plan.sessions.map((session, index) => ({
    ...session,
    environment: index === 1 ? "nix" : "native",
  }));
  expect(checkGroupDependencies(root, changedEnvironment, plan.ordering, true).dependencies[1]).toEqual([
    { session: 0, phase: "complete" },
  ]);
  const noSetup = plan.sessions.map((session) => ({
    ...session,
    checks: session.checks.filter((check) => check.role !== "setup"),
  }));
  expect(checkGroupDependencies(root, noSetup, plan.ordering, true).dependencies[1]).toEqual([
    { session: 0, phase: "complete" },
  ]);
});

test("a focused worker validates global ordering without planning an unselected root's setup", async () => {
  const root = fixture([{ root: "a", after: ".", phase: "setup" }]);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("WORKBENCH_CONFIG_HOME", join(root, "preferences"));
  const config = readConfig(root);
  required(
    config.check?.find((check) => check.name === "a setup"),
    "unselected setup",
  ).stages = [];
  delete config.check_order;
  writeFileSync(join(root, "workbench/config.toml"), stringify(config));
  await expect(runChecks(root, { path: ".", environment: "native" })).resolves.toBeUndefined();
  expect(() => planChecks(root, readChecks(root))).toThrow(/setup is excluded/);
});

test.each(
  [
    [{ root: "unknown", after: ".", phase: "setup" }],
    [{ root: "a", after: "a", phase: "setup" }],
    [
      { root: "a", after: ".", phase: "setup" },
      { root: "a", after: ".", phase: "complete" },
    ],
    [{ root: ".", after: "a", phase: "setup" }],
    [
      { root: "a", after: "b", phase: "complete" },
      { root: "b", after: "a", phase: "setup" },
    ],
    [{ root: "../escape", after: ".", phase: "setup" }],
    [{ root: "a", after: ".", phase: "ready" }],
    [{ root: "a", after: "." }],
    [{ root: "a", phase: "setup" }],
  ].map((ordering) => [ordering] as const),
)("invalid ordering %j fails before selection or execution", (ordering) => {
  const root = fixture(ordering);
  expect(() => readChecks(root)).toThrow(/check_order/);
});

test.runIf(availableParallelism() >= 2)("wide parent checks leave a slot for the root released by setup", async () => {
  const root = fixture([{ root: "a", after: ".", phase: "setup" }]);
  vi.stubEnv("WORKBENCH_CONFIG_HOME", join(root, "preferences"));
  vi.stubEnv("WORKBENCH_MAX_JOBS", "2");
  vi.stubEnv("WORKBENCH_CPU_BUDGET", "2");
  const config = readConfig(root);
  for (const entry of config.check ?? []) {
    if (entry.name === ". test") {
      entry.command = [process.execPath, "await-child.cjs"];
      entry.role = "lint";
      entry.parallel = true;
    }
    if (entry.name === "a test")
      entry.command = [process.execPath, "-e", `require("node:fs").writeFileSync("ready", "")`];
  }
  config.check?.push({
    path: ".",
    role: "lint",
    name: "second parent lint",
    command: [process.execPath, "--version"],
    parallel: true,
  });
  delete config.check_order;
  writeFileSync(join(root, "workbench/config.toml"), stringify(config));
  writeFileSync(
    join(root, "await-child.cjs"),
    `const fs = require("node:fs");
     (async () => {
       const timer = setTimeout(() => process.exit(1), 8000);
       while (!fs.existsSync("a/ready")) await new Promise(resolve => setTimeout(resolve, 20));
       clearTimeout(timer);
     })();`,
  );
  await expect(runChecks(root, { path: [".", "a"], environment: "native", cache: false })).resolves.toBeUndefined();
});

test("refresh plans derive their own dependency graph without mutating the original plan", () => {
  const root = fixture([{ root: "a", after: ".", phase: "setup" }]);
  const plan = planChecks(root, readChecks(root));
  const selected = plan.sessions.slice(0, 2);
  const before = structuredClone(plan);
  const session = required(selected[1], "selected example");
  const check = required(session.checks[0], "selected setup");
  const refreshed = [{ ...session, checks: [{ ...check, role: "secret" }] }];
  expect(checkGroupDependencies(root, refreshed, plan.ordering, true).dependencies).toEqual([[]]);
  expect(checkExecution(root, { ...plan, sessions: refreshed }).dependencies).toEqual([[]]);
  expect(plan).toEqual(before);
});

test("reference examples can start after setup without waiting for application coverage", () => {
  const root = resolve(import.meta.dirname, "../../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const plan = planChecks(root, readChecks(root));
  const sessions = plan.sessions;
  const parent = sessions.findIndex((session) => session.directory === root && session.environment === "native");
  expect(parent).toBeGreaterThanOrEqual(0);
  const deps = checkGroupDependencies(root, sessions, plan.ordering, true).dependencies;
  const examples = sessions.flatMap((session, index) =>
    session.directory.startsWith(join(root, "examples")) && session.environment === "native" ? [index] : [],
  );
  expect(examples.length).toBeGreaterThan(0);
  for (const index of examples)
    expect(deps[index], sessions[index]?.directory).toContainEqual({ session: parent, phase: "setup" });
});

test("session diagnostics distinguish setup and readiness from the remaining parent's execution", () => {
  let now = 5;
  const timeline = new SessionTimeline(
    [[], [{ session: 0, phase: "setup" }], [{ session: 0, phase: "complete" }]],
    () => now,
  );
  now = 10;
  timeline.release(0, "setup");
  timeline.wait(1, "workers");
  now = 13;
  expect(timeline.admit(1, 2)).toEqual({
    slots: 2,
    dependencyMs: 5,
    readyWaitMs: 3,
    predecessor: { group: 0, phase: "setup" },
    limit: "workers",
  });
  now = 30;
  timeline.release(0, "complete");
  expect(timeline.admit(2, 1)).toMatchObject({
    dependencyMs: 25,
    readyWaitMs: 0,
    predecessor: { group: 0, phase: "complete" },
  });
});

test("the reference Raku suite inherits acquisition and stages its declared product", () => {
  const root = resolve(import.meta.dirname, "../../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const checks = readChecks(root).filter((check) => check.location === "examples/languages/raku");
  expect(checks.find((check) => check.role === "acquire")?.command.at(-1)).toBe("native-image-inputs");
  expect(checks.find((check) => check.role === "build")?.command.slice(-2)).toEqual(["install", "--product"]);
  expect(checks.filter((check) => check.role === "integration")).toHaveLength(2);
});

test("Perl preparation is stable across ordinary, coverage and offline role selection", () => {
  const root = resolve(import.meta.dirname, "../../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const checks = readChecks(root);
  for (const role of [["type"], ["coverage"], ["test", "type"], ["setup"]]) {
    const session = planChecks(root, checks, {
      role,
      offline: true,
      path: "examples/languages/perl",
      operatingSystem: "linux",
      architecture: "x64",
      environment: "native",
    }).sessions[0];
    expect(session?.coverageTools).toBe(true);
  }
  const managed = planChecks(root, checks, { role: ["type"], path: "examples/languages/perl", environment: "nix" })
    .sessions[0];
  expect(managed?.coverageTools).toBeUndefined();
});

test("admission detects changes to command, dependencies, isolation and worker limits", () => {
  const root = resolve(import.meta.dirname, "../../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const check = required(
    readChecks(root).find((check) => check.requiresBuild?.length),
    "Expected a dependent check",
  );
  const digest = executionDigest([check]);
  expect(executionDigest([{ ...check }])).toEqual(digest);
  for (const edit of [
    { command: ["another"] },
    { requiresBuild: ["elsewhere"] },
    { inputs: { groups: ["new"], paths: ["new"], outputs: ["other"] } },
    { maxWorkers: 123 },
  ]) {
    expect(executionDigest([{ ...check, ...edit }])).not.toEqual(digest);
  }
});

test("coordinator grants once, preserves space for setup and stops after cancellation", () => {
  const queue = new SessionQueue(
    checkGraph([[], [{ session: 0, phase: "setup" }], [{ session: 0, phase: "complete" }]]),
    [2, 2, 1],
    2,
    2,
    false,
  );
  expect(queue.grants()).toMatchObject([{ index: 0, admission: { slots: 1 } }]);
  expect(queue.grants()).toEqual([]);
  queue.release(0, "setup");
  queue.release(0, "setup");
  expect(queue.grants()).toMatchObject([{ index: 1, admission: { slots: 1 } }]);
  queue.release(0, "complete");
  queue.release(0, "complete");
  queue.stop();
  expect(queue.grants()).toEqual([]);
  expect(queue.pending).toBe(1);
});

test("suite setup at a mixed root follows the checks being run, independent of declaration order", () => {
  for (const order of [
    ["go", "perl", "raku"],
    ["raku", "perl", "go"],
  ]) {
    const root = mkdtempSync(join(tmpdir(), "wb-mixed-"));
    temporary.push(root);
    mkdirSync(join(root, "workbench"));
    writeFileSync(
      join(root, "workbench/projects.toml"),
      '[[project]]\nid="demo"\nname="demo"\npath="."\n' +
        order.map((l) => `[[language_root]]\nlanguage="${l}"\npath="."\n`).join(""),
    );
    const session = (environment: string, ...languages: string[]) =>
      checkLanguageSession(
        root,
        root,
        environment,
        true,
        languages.length ? languages.map((language) => ({ language })) : [{}],
      );
    expect(session("native", "go")).toBeUndefined();
    expect(session("native", "raku")).toBeDefined();
    expect(session("nix", "raku")?.prelude(["workbench"])).toEqual([]);
    expect(session("nix", "raku", "perl")?.prelude(["workbench"]).join(" ")).toContain("WORKBENCH_PERL_ABI");
    expect(session("guix")?.prelude(["workbench"]).join(" ")).toContain("WORKBENCH_PERL_ABI");
  }
});
