import { promised } from "../../../fixtures/promised.mjs";
import type { planChecks } from "../../../../src/core/execution/checks/check-plan.ts";
import { required } from "../../../../src/core/runtime/invariants.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { CheckRunResult } from "../../../../src/core/execution/checks/check-report.ts";
import { type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { withCachedChecks } from "../../../../src/core/execution/checks/check-cache.ts";
import { inspectBuildCache, pruneBuildCache } from "../../../../src/core/storage/build-cache.ts";
import { buildPaths } from "../../../../src/core/artifacts/builds.ts";
import { checkCacheFixtures } from "../../../fixtures/check-cache.mjs";
import { checkExecution } from "../../../../src/core/execution/checks/check-resources.ts";
import { checkFingerprintBatch } from "../../../../src/core/execution/checks/check-inputs.ts";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  availableParallelism: () => 8,
}));

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn((command: string, args: readonly string[] = [], options?: SpawnSyncOptionsWithStringEncoding) =>
      command === process.execPath && args.length === 1 && args[0] === "--version"
        ? { status: 0, stdout: `${process.version}\n`, stderr: "" }
        : actual.spawnSync(command, args, options),
    ),
  };
});

const fixture = checkCacheFixtures();

test("a container inventories its mounted checkout using a host path only as a cache name", async () => {
  const f = fixture();
  const before = await checkFingerprintBatch(f.root, {}).freshSource();
  vi.stubEnv("WORKBENCH_CONTAINER_CHECKOUT", join(f.base, "unmounted-host-checkout"));
  expect(await checkFingerprintBatch(f.root, {}).freshSource()).toBe(before);
  writeFileSync(join(f.root, "source.txt"), "changed in the container");
  expect(await checkFingerprintBatch(f.root, {}).freshSource()).not.toBe(before);
});

test("whole-project groups refresh independently and cannot validate a changed reused input", async () => {
  const f = fixture();
  const broad = required(f.plan.sessions[0], "fixture session");
  const original = required(broad.checks[0], "fixture check");
  broad.directory = join(f.root, "broad");
  broad.checks.push({ ...original, name: "Security scan", role: "secret", requiresSetup: false });
  const scope = join(f.root, "scoped");
  for (const directory of [broad.directory, scope]) mkdirSync(directory);
  const input = join(scope, "source.txt");
  writeFileSync(input, "scoped input");
  f.plan.sessions.push({
    ...broad,
    directory: scope,
    checks: [{ ...original, name: "Independent check", inputs: { groups: ["example"], paths: ["scoped"] } }],
  });
  await f.run();
  writeFileSync(join(f.root, "source.txt"), "a change only for the broad group");
  const reports: CheckRunResult[] = [];
  const scoped = process.platform !== "win32";
  const expectedDirectories = scoped ? [broad.directory] : [broad.directory, scope];
  await expect(
    f.run(
      {},
      (selected) =>
        promised(() => {
          expect(selected.sessions.map((session) => session.directory)).toEqual(expectedDirectories);
          writeFileSync(input, "changed while refreshing");
        }),
      (report) => {
        reports.push(report);
      },
    ),
  ).rejects.toThrow("check inputs changed during execution");
  const reused = reports
    .filter((report) => report.reused)
    .flatMap((report) => report.checks.map((check) => check.name));
  expect(reused).toEqual(scoped ? ["Independent check"] : []);
  if (scoped) expect(inspectBuildCache(f.root).entries.filter((entry) => entry.kind === "checks")).toHaveLength(2);
});

test("security refresh recomputes only selected ordering and leaves the full evidence plan unchanged", async () => {
  const f = fixture();
  const group = required(f.plan.sessions[0], "root session");
  const check = required(group.checks[0], "root check");
  group.checks.unshift({ ...check, name: "setup", role: "setup" });
  group.checks.push({ ...check, name: "secret", role: "secret", requiresSetup: false });
  const child = join(f.root, "child");
  mkdirSync(child);
  f.plan.sessions.push({ ...group, directory: child, checks: [{ ...check, directory: child }] });
  f.plan.automatic = true;
  f.plan.ordering = [{ root: "child", after: ".", phase: "setup" }];
  const before = structuredClone(f.plan);
  const runs: { roles: string[]; dependencies: ReturnType<typeof checkExecution>["dependencies"] }[] = [];
  const run = (plan: ReturnType<typeof planChecks>) =>
    promised(() => {
      runs.push({
        roles: plan.sessions.flatMap((session) => session.checks.map((check) => check.role)),
        dependencies: checkExecution(f.root, plan).dependencies,
      });
    });
  await f.run({}, run);
  await f.run({}, run);
  expect(runs).toEqual([
    { roles: ["setup", "test", "secret", "test"], dependencies: [[], [{ session: 0, phase: "setup" }]] },
    { roles: ["secret"], dependencies: [[]] },
  ]);
  expect(f.plan).toEqual(before);
});

test("successful complete gates are reused; explicit fresh runs replace evidence and CI/roles remain fresh", async () => {
  const f = fixture();
  await f.run();
  await f.run();
  expect(f.executions()).toBe(1);
  await f.run({ cache: false });
  await f.run();
  expect(f.executions()).toBe(2);
  await f.run({ stage: "ci" });
  await f.run({ role: ["test"] });
  vi.stubEnv("CI", "true");
  await f.run();
  expect(f.executions()).toBe(5);
});

test.each([false, true])(
  "report exports reuse ordinary and report-producing gates (report first: %s)",
  async (firstReport) => {
    const f = fixture(),
      reports: CheckRunResult[] = [];
    const record = (report: CheckRunResult) => {
      reports.push(report);
    };
    await f.run(firstReport ? { report: join(f.base, "first.json") } : {}, undefined, record);
    const original = required(reports[0], "fresh report");
    await f.run({ report: join(f.base, "second.json") }, undefined, record);
    expect(f.executions()).toBe(1);
    expect(reports[1]).toEqual({
      ...original,
      reused: { verified: expect.any(String) as unknown },
      cache: { outcome: "reused", inputScope: original.cache?.inputScope },
    });
    await f.run({ cache: false, report: join(f.base, "forced.json") }, undefined, record);
    await f.run({}, undefined, record);
    expect(f.executions()).toBe(2);
    expect(reports[2]?.reused).toBeUndefined();
    expect(reports[3]?.reused).toBeDefined();
  },
);

test("cache-owned details survive log removal, while missing or damaged details require fresh evidence", async () => {
  const f = fixture(),
    logs = join(f.base, "old-logs"),
    reports: CheckRunResult[] = [];
  mkdirSync(logs);
  await withCachedChecks(f.root, {}, f.plan, async (plan) => {
    const report = await f.action(plan);
    report.logs = logs;
    return report;
  });
  rmSync(logs, { recursive: true });
  await f.run({ report: join(f.base, "reused.json") }, undefined, (report) => {
    reports.push(report);
  });
  expect(f.executions()).toBe(1);
  expect(reports[0]).toMatchObject({ logs, reused: { verified: expect.any(String) as unknown } });
  const entry = required(
    inspectBuildCache(f.root).entries.find(({ kind }) => kind === "checks"),
    "cache entry",
  );
  const path = join(entry.directory, "run.json");
  const detail = readFileSync(path, "utf8");
  writeFileSync(path, detail.replace('"Suite"', '"Corrupted result"'));
  await f.run();
  expect(f.executions()).toBe(2);
  rmSync(path);
  await f.run();
  expect(f.executions()).toBe(3);
});

test("failed forced reruns invalidate earlier success; corrupt results also run fresh", async () => {
  const f = fixture();
  await f.run();
  await expect(
    f.run({ cache: false }, () => {
      return promised(() => {
        throw new Error("suite failed");
      });
    }),
  ).rejects.toThrow("suite failed");
  await f.run();
  expect(f.executions()).toBe(2);
  const entry = inspectBuildCache(f.root).entries.find(({ kind }) => kind === "checks");
  writeFileSync(join(required(entry, "Expected fixture value: entry").directory, "result.json"), "corrupt JSON");
  await f.run();
  expect(f.executions()).toBe(3);
  await pruneBuildCache({ report: inspectBuildCache(f.root), dependencies: false, apply: true });
  expect(existsSync(required(entry, "Expected fixture value: entry").directory)).toBe(false);
  await f.run();
  expect(f.executions()).toBe(4);
});

test("inputs changed during a successful run do not acquire success evidence", async () => {
  const f = fixture();
  const messages = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await f.run({}, () => {
    return promised(() => {
      writeFileSync(join(f.root, "source.txt"), "edited during gate");
    });
  });
  expect(messages.mock.calls.flat().join("\n")).toContain("inputs changed during execution (source)");
  expect(inspectBuildCache(f.root).entries.filter(({ kind }) => kind === "checks")).toHaveLength(0);
  await f.run();
  await f.run();
  expect(f.executions()).toBe(1);
});

test("cancellation before result publication cannot save or retain successful evidence", async () => {
  const f = fixture();
  await f.run();
  const cancellation = new AbortController();
  await expect(
    withCachedChecks(
      f.root,
      { cache: false },
      f.plan,
      async () => {
        const report = await f.action();
        setImmediate(() => {
          cancellation.abort();
        });
        return report;
      },
      cancellation.signal,
    ),
  ).rejects.toThrow("aborted");
  await f.run();
  expect(f.executions()).toBe(3);
});

test("coverage generated during a successful gate does not prevent saving its evidence", async () => {
  const f = fixture();
  await f.run({}, async () => {
    await f.action();
    mkdirSync(join(f.root, "coverage"));
    writeFileSync(join(f.root, "coverage/coverage-summary.json"), "{}");
  });
  await f.run();
  expect(f.executions()).toBe(1);
});

test("independent security checks refresh without setup required only by cached tests", async () => {
  const f = fixture();
  const group = f.plan.sessions[0];
  required(group, "Expected fixture value: group").checks.push(
    {
      ...required(required(group, "Expected fixture value: group").checks[0], "Fixture check"),
      name: "setup",
      role: "setup",
    },
    {
      ...required(required(group, "Expected fixture value: group").checks[0], "Fixture check"),
      name: "secret",
      role: "secret",
      requiresSetup: false,
    },
  );
  const phases: string[][] = [];
  const run = (plan: ReturnType<typeof planChecks>) => {
    return promised(() => {
      phases.push(plan.sessions.flatMap((session) => session.checks.map((check) => check.role)));
    });
  };
  await f.run({}, run);
  await f.run({}, run);
  expect(phases).toEqual([["test", "setup", "secret"], ["secret"]]);
});

test("security checks and their setup run fresh on cache hits and failures propagate", async () => {
  const f = fixture();
  const group = f.plan.sessions[0];
  for (const role of ["setup", "docs", "secret"])
    required(group, "Expected fixture value: group").checks.push({
      ...required(required(group, "Expected fixture value: group").checks[0], "Fixture check"),
      name: role,
      role,
    });
  const phases: string[][] = [];
  const run = (plan: ReturnType<typeof planChecks>) => {
    return promised(() => {
      phases.push(plan.sessions.flatMap((session) => session.checks.map((check) => check.role)));
    });
  };
  await f.run({}, run);
  await f.run({}, run);
  expect(phases).toEqual([
    ["test", "setup", "docs", "secret"],
    ["setup", "secret"],
  ]);
  await expect(
    f.run({}, () => {
      return promised(() => {
        throw new Error("security failure");
      });
    }),
  ).rejects.toThrow("security failure");
  await f.run({}, run);
  expect(phases[2]).toEqual(["setup", "secret"]);
  await expect(
    f.run({}, () => {
      return promised(() => {
        writeFileSync(join(f.root, "source.txt"), "changed during refresh");
      });
    }),
  ).rejects.toThrow(/inputs changed/);
});

test.skipIf(process.platform === "win32")(
  "scoped reuse includes setup modes and still detects changes during a fresh whole-project scan",
  async () => {
    const f = fixture();
    const group = required(f.plan.sessions[0], "fixture session");
    const test = required(group.checks[0], "fixture check");
    const helper = join(f.root, "helper");
    writeFileSync(helper, "#!/bin/sh\nexit 0\n");
    test.inputs = { groups: ["suite"], paths: ["source.txt"] };
    group.checks.push(
      { ...test, name: "Setup", role: "setup", inputs: { groups: ["shared"], paths: ["helper"] } },
      { ...test, name: "Security", role: "secret", requiresSetup: false, inputs: test.inputs },
    );
    const outsider = join(f.root, "out-of-scope.txt");
    writeFileSync(outsider, "unchanged");
    await f.run();
    writeFileSync(outsider, "unrelated edit");
    await f.run();
    expect(f.executions()).toBe(2); // One gate and one security refresh.
    const phases: string[][] = [];
    await f.run({}, (selected) =>
      promised(() => {
        phases.push(selected.sessions.flatMap((session) => session.checks.map((check) => check.role)));
      }),
    );
    chmodSync(helper, 0o755);
    await f.run({}, (selected) =>
      promised(() => {
        phases.push(selected.sessions.flatMap((session) => session.checks.map((check) => check.role)));
      }),
    );
    expect(phases).toEqual([["secret"], ["test", "setup", "secret"]]);
    await expect(
      f.run({}, () =>
        promised(() => {
          writeFileSync(outsider, "edited during security refresh");
        }),
      ),
    ).rejects.toThrow(/source.*rerun checks/);
  },
);

test.skipIf(process.platform === "win32").each(["../source.txt", "ignored-target"])(
  "a symlink to uncaptured %s uses whole-project evidence",
  async (target) => {
    const f = fixture();
    const group = required(f.plan.sessions[0], "fixture session");
    const test = required(group.checks[0], "fixture check");
    const suite = join(f.root, "suite");
    mkdirSync(suite);
    writeFileSync(join(suite, ".gitignore"), "/ignored-target\n");
    writeFileSync(join(suite, target), "link target contents");
    symlinkSync(target, join(suite, "input"));
    writeFileSync(join(f.root, "ignored-output"), "explicit input outside the Git inventory");
    test.inputs = { groups: ["suite"], paths: ["suite", "ignored-output"] };
    const reports: CheckRunResult[] = [];
    const run = () => f.run({}, undefined, (report) => reports.push(report));
    await run();
    await run();
    writeFileSync(join(suite, target), "new link target contents");
    await run();
    writeFileSync(join(f.root, "ignored-output"), "explicit input changed");
    await run();
    expect(reports.map((report) => report.cache)).toMatchObject(
      ["fresh", "reused", "fresh", "fresh"].map((outcome) => ({
        outcome,
        inputScope: { mode: "whole-project", reason: "Declared inputs could not be inventoried safely" },
      })),
    );
  },
);

test.each([false, true])("working success satisfies a staged snapshot with external storage %s", async (external) => {
  const f = fixture();
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", String(external));
  const workingPaths = buildPaths(f.root, f.root, "native");
  vi.stubEnv("WORKBENCH_PRIVATE_INPUT", JSON.stringify(workingPaths.directory));
  await f.run({ report: join(f.base, "working.json") });
  const snapshot = join(f.base, "snapshot");
  mkdirSync(snapshot);
  f.git("checkout-index", "--all", `--prefix=${snapshot}/`);
  writeFileSync(join(f.root, "source.txt"), "unstaged and unverified");
  vi.stubEnv("WORKBENCH_EPHEMERAL_CHECKOUT", "1");
  vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", f.root);
  vi.stubEnv("WORKBENCH_PROJECT_ROOT", snapshot);
  const snapshotPaths = buildPaths(snapshot, snapshot, "native");
  vi.stubEnv("WORKBENCH_PRIVATE_INPUT", JSON.stringify(snapshotPaths.directory));
  expect(snapshotPaths.directory).not.toBe(workingPaths.directory);
  expect(snapshotPaths.dependencies).not.toBe(workingPaths.dependencies);
  const stagedPlan = {
    ...f.plan,
    sessions: [{ ...required(f.plan.sessions[0], "Fixture session"), directory: snapshot }],
  };
  await withCachedChecks(snapshot, {}, stagedPlan, f.action);
  expect(f.executions()).toBe(1);
});

test("unidentified managed environments and non-Git projects execute fresh without success receipts", async () => {
  const f = fixture();
  required(f.plan.sessions[0], "Expected fixture value: f.plan.sessions[0]").environment = "nix";
  await f.run();
  await f.run();
  required(f.plan.sessions[0], "Expected fixture value: f.plan.sessions[0]").environment = "native";
  rmSync(join(f.root, ".git"), { recursive: true });
  await f.run();
  expect(f.executions()).toBe(3);
  expect(inspectBuildCache(f.root).entries).toHaveLength(0);
});

test("unavailable pinned SDKs fail before running unrelated checks", async () => {
  const f = fixture();
  writeFileSync(join(f.root, ".go-version"), "1.27.1\n");
  f.git("add", ".");
  await expect(f.run()).rejects.toThrow(/Pinned go 1\.27\.1.*verified artifact metadata/);
  expect(f.executions()).toBe(0);
});
