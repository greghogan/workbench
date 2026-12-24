import { required } from "../../../../src/core/runtime/invariants.ts";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { checkToolDigests } from "../../../../src/core/execution/checks/check-tool-digests.ts";
import { type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  sourceFingerprint,
  checkFingerprint,
  changedCheckInputs,
} from "../../../../src/core/execution/checks/check-inputs.ts";
import { inspectBuildCache } from "../../../../src/core/storage/build-cache.ts";
import { configFromData } from "../../../../src/core/projects/project-configuration.ts";
import { checkCacheFixtures } from "../../../fixtures/check-cache.mjs";
import { checkCompilerUse, checkPolicy } from "../../../../src/core/execution/checks/check-plan.ts";
import { checkExecutionDescription } from "../../../../src/core/execution/checks/check-configuration.ts";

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

test("prepared package bindings participate in check evidence and require setup", () => {
  const check = required(fixture().plan.sessions[0]?.checks[0], "fixture check");
  const input = { name: "Run application", role: "test", command: ["test"], prepared_inputs: ["racket"] };
  expect(checkPolicy(input).preparedInputs).toEqual(["racket"]);
  expect(() => checkPolicy({ ...input, requires_setup: false })).toThrow(/requires a check that depends on setup/);
  expect(() => checkPolicy({ ...input, prepared_inputs: ["unknown"] })).toThrow(/expected a list drawn from/);
  expect(checkExecutionDescription({ ...check, ...checkPolicy(input) })).not.toEqual(checkExecutionDescription(check));
});

test("Nim formatting has no C toolchain requirement and mixed C checks retain LLVM analysis", () => {
  const check = required(fixture().plan.sessions[0]?.checks[0], "fixture check");
  const format = { ...check, role: "format", language: "nim" };
  expect(checkCompilerUse([format], {})).toBe("none");
  expect(checkCompilerUse([format, { ...format, role: "test" }], {})).toBe("compile");
  expect(checkCompilerUse([format, { ...format, language: "c" }], {})).toBeUndefined();
});

test("an edited executable with the same size and restored modification time invalidates its saved digest", () => {
  const { base } = fixture();
  const file = join(base, "tool");
  writeFileSync(file, Buffer.alloc(1024 ** 2, 65), { mode: 0o755 });
  const timestamp = new Date(1_700_000_000_000);
  utimesSync(file, timestamp, timestamp);
  const before = checkToolDigests();
  const original = before.read(file);
  before.save();
  expect(checkToolDigests().read(file)).toEqual(original);
  const { atime, mtime } = statSync(file);
  writeFileSync(file, Buffer.alloc(1024 ** 2, 66));
  utimesSync(file, atime, mtime);
  expect(checkToolDigests().read(file)[0]).not.toBe(original[0]);
});

test("check evidence fingerprints the resolved ordering graph and fixed per-session CPU budgets", async () => {
  const f = fixture();
  const original = required(f.plan.sessions[0], "root session");
  const child = join(f.root, "child");
  mkdirSync(child);
  f.plan.sessions.push({
    ...original,
    directory: child,
    checks: original.checks.map((check) => ({ ...check, directory: child })),
  });
  original.checks.unshift({ ...required(original.checks[0], "fixture check"), name: "setup", role: "setup" });
  f.plan.automatic = true;
  const serial = await checkFingerprint(f.root, {}, f.plan);
  f.plan.ordering = [{ root: "child", after: ".", phase: "setup" }];
  const overlap = await checkFingerprint(f.root, {}, f.plan);
  expect(overlap.key).not.toBe(serial.key);
  expect(overlap.components.checks).not.toBe(serial.components.checks);
  expect(overlap.components.allocation).not.toBe(serial.components.allocation);
  f.plan.automatic = false;
  expect((await checkFingerprint(f.root, {}, f.plan)).key).toBe(serial.key);
});

test("working and staged content identities agree; untracked, deleted, executable, and edited inputs change identity", async () => {
  const { root, base, git } = fixture();
  const snapshot = join(base, "snapshot");
  mkdirSync(snapshot);
  git("checkout-index", "--all", `--prefix=${snapshot}/`);
  const original = await sourceFingerprint(root);
  expect(await sourceFingerprint(snapshot, root, true)).toBe(original);
  writeFileSync(join(root, "ignored-output"), "ignored generated bytes");
  expect(await sourceFingerprint(root)).toBe(original);
  writeFileSync(join(root, "extra.txt"), "untracked input");
  expect(await sourceFingerprint(root)).not.toBe(original);
  rmSync(join(root, "extra.txt"));
  if (process.platform !== "win32") {
    chmodSync(join(root, "source.txt"), 0o755);
    expect(await sourceFingerprint(root)).not.toBe(original);
    chmodSync(join(root, "source.txt"), 0o644);
  }
  rmSync(join(root, "source.txt"));
  const deleted = await sourceFingerprint(root);
  expect(deleted).not.toBe(original);
  git("add", "-u");
  expect(await sourceFingerprint(root)).toBe(deleted);
  writeFileSync(join(root, "source.txt"), "second source");
  expect(await sourceFingerprint(root)).not.toBe(original);
});

test("a proposed-tree fingerprint follows Git's selected alternate index", async () => {
  const f = fixture();
  const index = join(f.base, "proposed-index");
  copyFileSync(join(f.root, ".git/index"), index);
  vi.stubEnv("GIT_INDEX_FILE", index);
  writeFileSync(join(f.root, "new-source.txt"), "proposed source input");
  f.git("add", "new-source.txt");
  const snapshot = join(f.base, "snapshot");
  mkdirSync(snapshot);
  f.git("checkout-index", "--all", `--prefix=${snapshot}/`);
  expect(await sourceFingerprint(snapshot, f.root, true)).toBe(await sourceFingerprint(f.root));
});

test("invocation bookkeeping does not invalidate evidence while execution settings do", async () => {
  const f = fixture();
  await f.run();
  for (const name of [
    "CODEX_TOOL_CALL_ID",
    "CODEX_SESSION_ID",
    "CODEX_THREAD_ID",
    "UNRELATED_SESSION_ID",
    "DIRENV_DIFF",
    "DIRENV_WATCHES",
  ])
    vi.stubEnv(name, "new invocation");
  await f.run();
  expect(f.executions()).toBe(1);
  vi.stubEnv("UNDECLARED_RESOURCE_LIMIT", "123456");
  await f.run();
  expect(f.executions()).toBe(1);
});

test("source, command selection, environment, distribution, and CPU preferences invalidate success", async () => {
  const f = fixture();
  await f.run();
  const changes = [
    () => {
      writeFileSync(join(f.root, "source.txt"), "second source");
    },
    () =>
      required(
        required(f.plan.sessions[0], "Expected fixture value: f.plan.sessions[0]").checks[0],
        "Expected fixture value: f.plan.sessions[0].checks[0]",
      ).command.push("extra"),
    () => vi.stubEnv("WORKBENCH_CACHE_TEST_INPUT", "changed environment"),
    () => {
      writeFileSync(join(f.distribution, "new-helper.mjs"), "export const changed = true;");
    },
    () => {
      writeFileSync(join(f.root, "workbench/local.toml"), "[execution]\nmax_jobs=1\n");
    },
  ];
  for (const [index, change] of changes.entries()) {
    change();
    await f.run();
    await f.run();
    expect(f.executions()).toBe(index + 2);
  }
});

test("external command bytes invalidate the cache even when the project has not changed", async () => {
  const f = fixture();
  const command = join(f.base, "external-command");
  writeFileSync(command, "first executable bytes", { mode: 0o755 });
  required(
    required(f.plan.sessions[0], "Expected fixture value: f.plan.sessions[0]").checks[0],
    "Expected fixture value: f.plan.sessions[0].checks[0]",
  ).command = [command];
  await f.run();
  await f.run();
  expect(f.executions()).toBe(1);
  writeFileSync(command, "second executable bytes");
  await f.run();
  expect(f.executions()).toBe(2);
});

test("generated Python bytecode in an installed distribution does not invalidate successful checks", async () => {
  const f = fixture();
  await f.run();
  const bytecode = join(f.distribution, "scripts", "__pycache__");
  mkdirSync(bytecode);
  writeFileSync(join(bytecode, "bootstrap.cpython-311.pyc"), "generated bytecode");
  await f.run();
  expect(f.executions()).toBe(1);
  writeFileSync(join(f.distribution, "scripts", "bootstrap.py"), "changed source");
  await f.run();
  expect(f.executions()).toBe(2);
});

test("records, sidecars, maps, and generated summaries do not invalidate code evidence", async () => {
  const f = fixture();
  await f.run();
  const records = [
    "AGENTS.md",
    "workbench/CHARTER.md",
    "workbench/decision-map.md",
    "workbench/task-map.md",
    "workbench/source-map.md",
    "workbench/source-maps/records.md",
    "workbench/release-index.tsv",
    "workbench/decisions/ADR-00.md",
    "workbench/tasks/TSK-00.md",
    "workbench/experiments/EXP-00.md",
    "workbench/environments/ENV-00.md",
    "workbench/citations/CIT-00.json",
    "workbench/releases/REL-00.yaml",
    "workbench/experiments/EXP-00/evidence.json",
    "workbench/collections/company/decisions/ADR-00.md",
    "coverage/coverage-summary.json",
  ];
  for (const name of records) {
    mkdirSync(join(f.root, name, ".."), { recursive: true });
    writeFileSync(join(f.root, name), "project-owned material");
  }
  f.git("add", ".");
  await f.run();
  for (const name of records) writeFileSync(join(f.root, name), "updated material");
  await f.run();
  mkdirSync(join(f.distribution, "workbench/decisions"), { recursive: true });
  writeFileSync(join(f.distribution, "workbench/decisions/ADR-00.md"), "distribution policy");
  await f.run();
  expect(f.executions()).toBe(1);
  writeFileSync(join(f.distribution, "workbench-dependency.txt"), "runtime input");
  await f.run();
  expect(f.executions()).toBe(2);
});

test("subproject records are excluded while test-owned records and executable configuration remain inputs", async () => {
  const f = fixture();
  writeFileSync(
    join(f.root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[project]]\nid="api"\npath="api"\n',
  );
  const names = [
    "api/workbench/decisions/ADR-00/diagram.svg",
    "app/test/fixtures/workbench/decisions/ADR-00.md",
    "workbench/quality.json",
  ];
  for (const name of names) {
    mkdirSync(join(f.root, name, ".."), { recursive: true });
    writeFileSync(join(f.root, name), "original");
  }
  const original = await sourceFingerprint(f.root);
  writeFileSync(join(f.root, required(names[0], "Fixture value names[0]")), "new diagram");
  expect(await sourceFingerprint(f.root)).toBe(original);
  for (const name of names.slice(1)) {
    writeFileSync(join(f.root, name), "changed input");
    expect(await sourceFingerprint(f.root)).not.toBe(original);
    writeFileSync(join(f.root, name), "original");
  }
});

test("declared inputs reinclude record files, directories, and otherwise ignored files", async () => {
  const f = fixture();
  const config = join(f.root, "workbench/config.toml");
  writeFileSync(config, readFileSync(config, "utf8") + 'inputs=["workbench/experiments/EXP-00", "ignored-output"]\n');
  mkdirSync(join(f.root, "workbench/experiments/EXP-00"), { recursive: true });
  const input = join(f.root, "workbench/experiments/EXP-00/driver.py");
  writeFileSync(input, "original");
  await f.run();
  await f.run();
  expect(f.executions()).toBe(1);
  writeFileSync(input, "changed");
  await f.run();
  expect(f.executions()).toBe(2);
  writeFileSync(join(f.root, "ignored-output"), "explicitly included");
  await f.run();
  expect(f.executions()).toBe(3);
});

test.each(["../external", "/absolute", "a/.git/config", "C:/external", "."])(
  "declared check input rejects unsafe path %s",
  (input) => {
    expect(() =>
      configFromData({ schema_version: 1, checks: { inputs: [input] } }, undefined, "config.toml"),
    ).toThrow();
  },
);

test("record-only commits preserve evidence and a coverage baseline affects only coverage checks", async () => {
  const f = fixture();
  const commit = () =>
    f.git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgSign=false",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    );
  commit();
  await f.run();
  mkdirSync(join(f.root, "workbench/tasks"), { recursive: true });
  writeFileSync(join(f.root, "workbench/tasks/TSK-00.md"), "task");
  f.git("add", ".");
  commit();
  await f.run();
  expect(f.executions()).toBe(1);
  mkdirSync(join(f.root, "coverage"));
  const baseline = join(f.root, "coverage/coverage-summary.json");
  writeFileSync(baseline, "{}");
  f.git("add", ".");
  commit();
  await f.run();
  expect(f.executions()).toBe(1);

  const session = required(f.plan.sessions[0], "Expected a fixture session");
  required(session.checks[0], "Expected a fixture check").role = "coverage";
  await f.run();
  await f.run();
  expect(f.executions()).toBe(2);
  writeFileSync(baseline, '{"value.js":{"lines":{"covered":1,"total":2}}}');
  f.git("add", ".");
  commit();
  await f.run();
  expect(f.executions()).toBe(3);
});

test("fingerprint diagnostics identify check, environment, tool, and allocation changes using digests only", async () => {
  const f = fixture();
  const command = join(f.base, "external-command");
  const session = required(f.plan.sessions[0], "Expected a fixture session");
  const check = required(session.checks[0], "Expected a fixture check");
  writeFileSync(command, "first executable bytes", { mode: 0o755 });
  check.command = [command];
  let before = await checkFingerprint(f.root, {}, f.plan);
  const offline = await checkFingerprint(f.root, { offline: true }, f.plan);
  expect(offline.key).not.toBe(before.key);
  expect(changedCheckInputs(before, offline)).toContain("checks");
  const changes = {
    checks: () => {
      check.name = "Renamed check";
    },
    environment: () => vi.stubEnv("WORKBENCH_PRIVATE_INPUT", "must never appear in diagnostics"),
    tools: () => {
      writeFileSync(command, "second executable bytes");
    },
    allocation: () => {
      writeFileSync(join(f.root, "workbench/local.toml"), "[execution]\nmax_jobs=1\ncpus_per_job=1\n");
    },
  };
  for (const [category, change] of Object.entries(changes)) {
    change();
    const after = await checkFingerprint(f.root, {}, f.plan);
    expect(after.key, category).not.toBe(before.key);
    expect(changedCheckInputs(before, after)).toContain(category);
    expect(JSON.stringify(after)).not.toContain("must never appear");
    for (const digest of [after.key, ...Object.values(after.components)]) expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(changedCheckInputs(after, after)).toEqual([]);
    before = after;
  }
});

test("cache misses name added, changed, and removed environment inputs without exposing values", async () => {
  const f = fixture();
  const messages = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.stubEnv("WORKBENCH_PRIVATE_INPUT", undefined);
  await f.run();
  const baseline = required(
    inspectBuildCache(f.root).entries.find(({ kind }) => kind === "checks"),
    "Expected the initial check receipt",
  );
  for (const [index, value] of ["first private value", "second private value", undefined].entries()) {
    // Removing the variable restores the initial key. Evict its receipt to exercise the removal diagnostic.
    if (value === undefined) rmSync(join(baseline.directory, "result.json"));
    messages.mockClear();
    vi.stubEnv("WORKBENCH_PRIVATE_INPUT", value);
    await f.run();
    expect(f.executions()).toBe(index + 2);
    const output = messages.mock.calls.flat().join("\n");
    expect(output).toContain("Changed environment variables: WORKBENCH_PRIVATE_INPUT.");
    expect(output).not.toContain("private value");
    for (const entry of inspectBuildCache(f.root).entries.filter(({ kind }) => kind === "checks"))
      expect(readFileSync(join(entry.directory, "result.json"), "utf8")).not.toContain("private value");
  }
});

test("cache misses identify changed configuration files without exposing private settings", async () => {
  const f = fixture(),
    config = join(f.root, "workbench/config.toml"),
    input = join(f.base, "tool-settings.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf8") + `environment_files=[${JSON.stringify(input.replaceAll("\\", "/"))}]\n`,
  );
  writeFileSync(input, "first private setting");
  await f.run();
  writeFileSync(input, "second private setting");
  const messages = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await f.run();
  expect(f.executions()).toBe(2);
  const output = messages.mock.calls.flat().join("\n");
  expect(output.replace(/\s+/g, " ")).toContain(`Changed configuration files: ${input}.`);
  expect(output).not.toContain("private setting");
  const previous = inspectBuildCache(f.root).entries.find(({ kind }) => kind === "checks");
  expect(previous).toBeDefined();
  for (const entry of inspectBuildCache(f.root).entries.filter(({ kind }) => kind === "checks"))
    expect(readFileSync(join(entry.directory, "result.json"), "utf8")).not.toContain("private setting");
});

test.each([undefined, { "unsafe\nreceipt text": "a".repeat(64) }, { WORKBENCH_PRIVATE_INPUT: "private value" }])(
  "unavailable or invalid variable diagnostics retain category diagnostics without rendering receipt text",
  async (variables) => {
    const f = fixture();
    vi.stubEnv("WORKBENCH_PRIVATE_INPUT", "before");
    await f.run();
    const entry = required(
      inspectBuildCache(f.root).entries.find(({ kind }) => kind === "checks"),
      "Check receipt",
    );
    const path = join(entry.directory, "result.json");
    const saved = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    saved.environmentVariables = variables;
    writeFileSync(path, JSON.stringify(saved));
    const messages = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.stubEnv("WORKBENCH_PRIVATE_INPUT", "after");
    await f.run();
    expect(f.executions()).toBe(2);
    const output = messages.mock.calls.flat().join("\n");
    expect(output).toContain("Check cache miss: environment changed.");
    expect(output).not.toMatch(/Changed environment variables|unsafe|private value/);
  },
);
