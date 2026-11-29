import { bundleSource } from "../../../src/core/distribution/bundle-artifacts.mts";
import { assertProcessSuccess } from "../../fixtures/process.mjs";
import { required } from "../../../src/core/runtime/invariants.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { test, vi } from "vitest";
import {
  coverageWorkspace,
  runCoverage,
  subprocessCoverage,
  type CoverageTimings,
} from "../../../../scripts/test-coverage.mjs";
import {
  collectNodeCoverageBatch,
  drainNodeCoverageReports,
  type NodeCoverageReport,
} from "../../../../scripts/node-coverage-reports.mjs";
import { bundleOptions } from "../../../../scripts/bundle-options.mjs";
import { buildTooling } from "../../../../scripts/build-tooling.mts";
import { linkDependencies } from "../../../../scripts/link-dependencies.mjs";
import { captureOwnedChild } from "../../../src/core/runtime/owned-child.mjs";
import { checkTestTimings } from "../../../src/core/execution/checks/check-test-timings.ts";

const repository = resolve(import.meta.dirname, "../../../..");
const vitest = [join(repository, "node_modules/vitest/vitest.mjs"), "run", "--configLoader", "native"];
const vitestConfig = JSON.stringify(pathToFileURL(join(repository, "vitest.config.mts")).href);

test("coverage retires complete reports during tests and waits for unfinished writes", async () => {
  const raw = mkdtempSync(join(tmpdir(), "workbench-coverage-drain-"));
  const first = join(raw, "coverage-112-1000-0.json");
  const second = join(raw, "coverage-113-1000-0.json");
  const reports: NodeCoverageReport[] = [];
  const report = { result: [{ url: "file:///fixture.mjs", functions: [] }] };
  const drain = drainNodeCoverageReports(raw, [
    (batch) =>
      Promise.resolve(
        collectNodeCoverageBatch(raw, batch, (data) => {
          reports.push(data);
        }),
      ),
  ]);
  try {
    writeFileSync(first, JSON.stringify(report));
    writeFileSync(second, '{"result":');
    writeFileSync(join(raw, "notes.txt"), "not coverage");
    for (let i = 0; i < 24; i++) writeFileSync(join(raw, `partial-${String(i)}.json`), '{"result":');
    await vi.waitFor(() => {
      assert.deepEqual(reports, [report]);
    });
    assert.equal(existsSync(first), false);
    assert.equal(existsSync(second), true);
    for (let i = 0; i < 24; i++) rmSync(join(raw, `partial-${String(i)}.json`));
    writeFileSync(second, JSON.stringify({ result: [] }));
    const collection = await drain.finish();
    assert.equal(collection.count, 2);
    assert.equal(
      collection.bytes,
      Buffer.byteLength(JSON.stringify(report)) + Buffer.byteLength(JSON.stringify({ result: [] })),
    );
    assert.deepEqual(reports, [report, { result: [] }]);
    assert.deepEqual(readdirSync(raw), ["notes.txt"]);
  } finally {
    await drain.stop();
    rmSync(raw, { recursive: true, force: true });
  }
});

test("Vitest uses owned build storage and seeds scheduling in a fresh scoped test run", async ({ signal }) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-vitest-cache-"))),
    builds = join(root, "owned-build");
  const scratch = { preserve: false };
  try {
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    linkDependencies(join(repository, "node_modules"), join(root, "node_modules"), ["vitest"]);
    writeFileSync(
      join(root, "sample.test.mjs"),
      'import { test, expect } from "vitest"; test("result", () => expect(6 * 7).toBe(42));\n',
    );
    writeFileSync(
      join(root, "extra.test.mjs"),
      'import { test, expect } from "vitest"; test("longer source file", () => expect(6 * 7).toBe(42));\n',
    );
    writeFileSync(
      join(root, "vitest.config.mjs"),
      `import base from ${vitestConfig};
export default async context => {
  const config = await base(context);
  return { ...config, root: ${JSON.stringify(root)}, test: { ...config.test,
    include: ["*.test.mjs"], setupFiles: [], maxWorkers: 1, outputFile: "report.json"
  }};
};\n`,
    );
    const run = async () => {
      const result = await captureOwnedChild(process.execPath, vitest, {
        cwd: root,
        env: {
          ...process.env,
          WORKBENCH_BUILD_DIR: builds,
          WORKBENCH_CHECK_SCOPED: "1",
          WORKBENCH_SUBPROCESS_COVERAGE: undefined,
        },
        signal,
      });
      scratch.preserve = result.descendantsActive === true;
      assert.equal(scratch.preserve, false, `Uncertain test descendants; preserving ${root}`);
      assert.equal(result.status, 0, result.stdout + result.stderr);
      return result.stdout
        .split("\n")
        .filter((line) => line.includes("✓"))
        .map((line) => /(?:extra|sample)\.test\.mjs/.exec(line)?.[0]);
    };
    assert.deepEqual(await run(), ["extra.test.mjs", "sample.test.mjs"]);
    assert.ok(readdirSync(join(builds, "vitest-modules")).length > 0);
    assert.equal(existsSync(join(root, "node_modules/.vitest-cache")), false);
    const history = checkTestTimings(builds, false);
    const timings = JSON.parse(readFileSync(history, "utf8")) as {
      projects: Record<string, { files: Record<string, { duration: number }> }>;
    };
    const files = required(timings.projects[""], "Unlabelled test project").files;
    required(files["sample.test.mjs"], "Sample timing").duration = 60_000;
    required(files["extra.test.mjs"], "Extra timing").duration = 1;
    writeFileSync(history, JSON.stringify(timings));
    rmSync(join(builds, "vite"), { recursive: true });
    assert.deepEqual(await run(), ["sample.test.mjs", "extra.test.mjs"]);
  } finally {
    if (!scratch.preserve) rmSync(root, { recursive: true, force: true });
  }
});

test("project coverage attributes directly imported emitted helpers to authored TypeScript", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-unit-helper-coverage-")));
  try {
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    symlinkSync(resolve(import.meta.dirname, "../../../../node_modules"), join(root, "node_modules"), "junction");
    mkdirSync(join(root, "vendor"));
    writeFileSync(join(root, "vendor/library.mjs"), "export function result() { return 42; }\n");
    const source = join(root, "scripts/helper.mts");
    writeFileSync(
      source,
      'import { result } from "../vendor/library.mjs";\nexport function used(): number { return result(); }\nexport function unused(): number { return 0; }\n',
    );
    await build({
      entryPoints: [source],
      outfile: join(root, "scripts/helper.mjs"),
      bundle: true,
      format: "esm",
      platform: "node",
      sourcemap: "inline",
    });
    writeFileSync(
      join(root, "helper.test.mjs"),
      'import { test, expect } from "vitest"; import { used } from "./scripts/helper.mjs"; test("helper result", () => expect(used()).toBe(42));',
    );
    writeFileSync(
      join(root, "vitest.config.mjs"),
      `import base from ${vitestConfig};
export default async (context) => {
  const config = typeof base === "function" ? await base(context) : await base;
  return { ...config, root: ${JSON.stringify(root)}, cacheDir: ${JSON.stringify(join(root, "cache/vite"))}, test: { ...config.test,
    fsModuleCachePath: ${JSON.stringify(join(root, "cache/modules"))},
    include: ["helper.test.mjs"], setupFiles: [], maxWorkers: 1, reporters: ["json"], outputFile: "tests.json",
    coverage: { ...config.test.coverage, reportsDirectory: "coverage", reporter: ["json"] }
  }};
};`,
    );
    const result = spawnSync(process.execPath, [...vitest, "--coverage"], {
      cwd: root,
      env: { ...process.env, NODE_V8_COVERAGE: "" },
      encoding: "utf8",
    });
    assertProcessSuccess("Direct helper coverage", result);
    const measured = JSON.parse(readFileSync(join(root, "coverage/coverage-final.json"), "utf8")) as Record<
      string,
      { fnMap: Record<string, { name: string }>; f: Record<string, number> }
    >;
    assert.deepEqual(
      Object.keys(measured).map((path) => resolve(path)),
      [source],
    );
    const file = required(Object.values(measured)[0], "Authored helper coverage"),
      counts = Object.entries(file.fnMap).map(([id, fn]) => [fn.name, file.f[id]] as const);
    assert.ok(counts.some(([name, count]) => name === "used" && required(count, "Used helper count") > 0));
    assert.ok(counts.some(([name, count]) => name === "unused" && count === 0));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coverage keeps final evidence and cleans selected scratch storage after success or failure", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-coverage-storage-")));
  const root = join(temporary, "project");
  const external = join(temporary, "external");
  try {
    for (const name of ["main", "skills", "launcher"])
      mkdirSync(dirname(join(root, bundleSource(name))), { recursive: true });
    mkdirSync(join(root, "bundle"));
    mkdirSync(join(root, "workbench"));
    mkdirSync(join(root, "app/test"));
    mkdirSync(join(root, "languages"));
    writeFileSync(join(root, "languages/index.toml"), "# inherited language definitions\n");
    mkdirSync(join(root, "collections"));
    writeFileSync(join(root, "collections/index.toml"), "# pinned collection dependencies\n");
    symlinkSync(external, join(root, "workbench/.collections"), "junction");
    writeFileSync(join(root, ".pnpmfile.cjs"), "// managed dependency storage\n");
    mkdirSync(external);
    writeFileSync(join(external, "keep"), "unrelated build product");
    symlinkSync(resolve(import.meta.dirname, "../../../../node_modules"), join(root, "node_modules"), "junction");
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    writeFileSync(
      join(root, "app/src/value.js"),
      "export function value() { return 42; }\nexport function unused() { return 0; }\n",
    );
    writeFileSync(join(root, "app/src/cli/main.ts"), 'import { value } from "../value.js"; console.log(value());');
    writeFileSync(join(root, "app/src/core/skills/skills.ts"), 'export function skill() { return "fixture"; }');
    writeFileSync(join(root, "app/src/cli/launcher.ts"), 'export function launch() { return "launcher fixture"; }');
    const shipped = new Map<string, string>();
    for (const name of ["main", "skills", "launcher"]) {
      await build(bundleOptions(root, name));
      const contents = readFileSync(join(root, `bundle/${name}.cjs`), "utf8");
      assert.equal(contents.includes("sourceMappingURL="), false);
      shipped.set(name, contents);
    }
    writeFileSync(
      join(root, "vitest.config.mjs"),
      `import base from ${vitestConfig};
export default async (context) => {
  const config = typeof base === "function" ? await base(context) : await base;
  return { cacheDir: ${JSON.stringify(join(root, "cache/vite"))}, test: {
    fsModuleCachePath: ${JSON.stringify(join(root, "cache/modules"))},
    allowOnly: config.test.allowOnly, testTimeout: config.test.testTimeout, hookTimeout: config.test.hookTimeout,
    include: ["app/test/value.test.mjs"], setupFiles: ["app/test/setup.mjs"], reporters: ["json"], outputFile: "coverage/tests.json",
    coverage: { provider: "v8", include: ["app/src/*.js"], reporter: ["json"] }
  }};
};`,
    );
    writeFileSync(
      join(root, "app/test/setup.mjs"),
      "process.env.NODE_V8_COVERAGE = process.env.WORKBENCH_SUBPROCESS_COVERAGE;\n",
    );
    for (const outcome of ["pass", "test failure", "coverage failure", "invalid report", "write failure"]) {
      const summaryPath = join(root, "coverage/coverage-summary.json");
      const previousSummary = existsSync(summaryPath) ? readFileSync(summaryPath, "utf8") : undefined;
      writeFileSync(
        join(root, "app/test/value.test.mjs"),
        `import {test,expect} from "vitest"; import {spawnSync} from "node:child_process"; import {existsSync,readFileSync,writeFileSync} from "node:fs"; import {fileURLToPath} from "node:url"; import {value} from "../src/value.js"; test("value", () => {
          const bundle = new URL("../../bundle/main.cjs", import.meta.url);
          expect(readFileSync(bundle, "utf8")).toContain("sourceMappingURL=");
          const launcher = new URL("../../bundle/launcher.cjs", import.meta.url);
          expect(readFileSync(launcher, "utf8")).toContain("sourceMappingURL=");
          expect(readFileSync(new URL("../../languages/index.toml", import.meta.url), "utf8")).toBe("# inherited language definitions\\n");
          expect(readFileSync(new URL("../../collections/index.toml", import.meta.url), "utf8")).toBe("# pinned collection dependencies\\n");
          expect(existsSync(new URL("../../workbench/.collections", import.meta.url))).toBe(false);
          expect(readFileSync(new URL("../../.pnpmfile.cjs", import.meta.url), "utf8")).toBe("// managed dependency storage\\n");
          const cli = spawnSync(process.execPath, [fileURLToPath(bundle)], {encoding: "utf8"});
          expect(cli.status).toBe(0); expect(cli.stdout.trim()).toBe("42");
          expect(value()).toBe(${outcome === "test failure" ? "0" : "42"});
          ${outcome === "invalid report" ? `writeFileSync(process.env.NODE_V8_COVERAGE + "/coverage-123-456-7.json", '{"PRIVATE SOURCE');` : ""}
          ${outcome === "write failure" ? `process.stderr.write("ENOSPC: Failed to write file " + process.env.NODE_V8_COVERAGE + "/coverage-123-456-7.json\\n");` : ""}
        });`,
      );
      writeFileSync(
        join(root, "workbench/quality.json"),
        JSON.stringify({
          coverage: { lines: 0, statements: 0, branches: 0, functions: outcome === "coverage failure" ? 100 : 0 },
        }),
      );
      // Use both an external build root and the direct runner's ordinary local default.
      const run = () => runCoverage(root, outcome === "test failure" ? undefined : external);
      if (outcome === "pass") await run();
      else
        await assert.rejects(
          run,
          outcome === "test failure"
            ? /Failed tests:\n- value: AssertionError/
            : outcome === "invalid report"
              ? /Invalid Node coverage report/
              : outcome === "write failure"
                ? /write-failed: ENOSPC/
                : /functions coverage .* below 100/,
        );
      assert.deepEqual(readdirSync(external), ["keep"]);
      if (outcome === "test failure") assert.deepEqual(readdirSync(join(root, "build")), []);
      const results = JSON.parse(readFileSync(join(root, "coverage/tests.json"), "utf8")) as {
        success: boolean;
        numTotalTests: number;
        testResults: {
          name: string;
          startTime: number;
          endTime: number;
          assertionResults: { title: string; status: string; duration: number; failureMessages: string[] }[];
        }[];
      };
      assert.equal(results.success, outcome !== "test failure");
      assert.equal(Object.hasOwn(results, "coverageMap"), false);
      assert.equal(results.numTotalTests, 1);
      const suite = required(results.testResults[0], "Test suite result");
      assert.equal(resolve(suite.name), join(root, "app/test/value.test.mjs"));
      assert.ok(suite.endTime >= suite.startTime);
      const assertion = required(suite.assertionResults[0], "Assertion result");
      assert.equal(assertion.title, "value");
      assert.equal(assertion.status, outcome === "test failure" ? "failed" : "passed");
      assert.ok(assertion.duration >= 0);
      if (outcome === "test failure") assert.ok(assertion.failureMessages.length > 0);
      assert.equal(existsSync(summaryPath), true);
      if (outcome !== "pass") assert.equal(readFileSync(summaryPath, "utf8"), previousSummary);
      const collectionFailed = outcome === "invalid report" || outcome === "write failure";
      if (collectionFailed) {
        const diagnostics = readFileSync(join(root, "coverage/collection-error.json"), "utf8");
        assert.deepEqual(JSON.parse(diagnostics), {
          file: "coverage-123-456-7.json",
          bytes: outcome === "invalid report" ? 16 : null,
          pid: 123,
          thread: 7,
          reason: outcome === "invalid report" ? "invalid-json" : "write-failed: ENOSPC",
        });
        assert.ok(!diagnostics.includes("PRIVATE SOURCE"));
      }
      assert.ok(
        readdirSync(join(root, "coverage")).every((name) =>
          [
            "coverage-final.json",
            "coverage-summary.json",
            "tests.json",
            "skipped-tests.json",
            "timings.json",
            ...(collectionFailed ? ["collection-error.json"] : []),
          ].includes(name),
        ),
      );
      const timings = JSON.parse(readFileSync(join(root, "coverage/timings.json"), "utf8")) as CoverageTimings;
      assert.equal(timings.version, 1);
      assert.ok(Number.isFinite(timings.totalMs) && timings.totalMs >= 0);
      assert.ok(timings.phases.cleanup);
      assert.ok(timings.phases.tests);
      assert.equal(timings.execution.node, process.version);
      assert.ok(timings.execution.workerBudget > 0);
      assert.ok(timings.execution.workerBudget <= timings.execution.availableCPUs);
      assert.ok(Number.isFinite(Date.parse(timings.execution.startedAt)));
      if (process.platform === "win32") {
        assert.equal(timings.execution.loadAverageStart, null);
        assert.equal(timings.execution.loadAverageEnd, null);
      } else {
        assert.equal(timings.execution.loadAverageStart?.length, 3);
        assert.equal(timings.execution.loadAverageEnd?.length, 3);
      }
      for (const phase of Object.values(timings.phases))
        assert.ok(Number.isFinite(phase.milliseconds) && phase.milliseconds >= 0);
      if (outcome === "pass") {
        assert.ok(required(timings.phases.subprocessReports?.count, "Raw report count") > 0);
        assert.ok(required(timings.phases.subprocessConversion?.count, "Converted script count") > 0);
      }
      for (const [name, contents] of shipped)
        assert.equal(readFileSync(join(root, `bundle/${name}.cjs`), "utf8"), contents);
      if (outcome !== "test failure" && !collectionFailed) {
        const measured = JSON.parse(readFileSync(join(root, "coverage/coverage-final.json"), "utf8")) as Record<
          string,
          { path: string }
        >;
        const valueSource = join(root, "app/src/value.js");
        assert.equal(measured[valueSource]?.path, valueSource);
        assert.ok(Object.keys(measured).every((path) => path.startsWith(join(root, "app/src"))));
        assert.ok(Object.values(measured).every((file) => file.path.startsWith(join(root, "app/src"))));
      }
    }
    assert.equal(readFileSync(join(external, "keep"), "utf8"), "unrelated build product");
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("coverage merges direct imports and disposable CLI copies without crediting changed sources", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-coverage-merge-")));
  const copy = realpathSync(mkdtempSync(join(tmpdir(), "workbench-coverage-copy-")));
  const { mergeCoverage } = await import("../../../../scripts/test-coverage.mjs");
  const run = (args: readonly string[], env = {}) => {
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      env: { ...process.env, NODE_V8_COVERAGE: "", ...env },
      encoding: "utf8",
    });
    assertProcessSuccess(`Coverage fixture ${args[0] ?? "Node child"}`, result);
  };
  try {
    mkdirSync(join(root, "src"));
    mkdirSync(join(copy, "src"));
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    symlinkSync(resolve(import.meta.dirname, "../../../../node_modules"), join(root, "node_modules"), "junction");
    writeFileSync(
      join(root, "src/direct.js"),
      "export function direct() { return 42; }\nexport function neverDirect() { return 0; }\n",
    );
    writeFileSync(
      join(root, "src/copied.js"),
      "export function copied() { return 7; }\nexport function neverCopied() { return 0; }\nconsole.log(copied());\n",
    );
    writeFileSync(join(root, "src/changed.js"), "export function changed() { return 1; }\nconsole.log(changed());\n");
    writeFileSync(join(root, "src/unimported.js"), "export function unimported() { return 99; }\n");
    const { copyFileSync } = await import("node:fs");
    mkdirSync(join(copy, "bundle"));
    for (const name of ["copied", "changed"]) {
      await build({
        entryPoints: [join(root, `src/${name}.js`)],
        outfile: join(root, `bundle/${name}.cjs`),
        bundle: true,
        format: "cjs",
        platform: "node",
        sourcemap: "inline",
      });
      copyFileSync(join(root, `bundle/${name}.cjs`), join(copy, `bundle/${name}.cjs`));
    }
    writeFileSync(
      join(copy, "src/changed.js"),
      readFileSync(join(root, "src/changed.js"), "utf8").replace("return 1", "return 2"),
    );
    await build({
      entryPoints: [join(copy, "src/changed.js")],
      outfile: join(copy, "bundle/changed.cjs"),
      bundle: true,
      format: "cjs",
      platform: "node",
      sourcemap: "inline",
    });
    writeFileSync(
      join(root, "direct.test.mjs"),
      'import { test, expect } from "vitest"; import { direct } from "./src/direct.js"; test("direct result", () => expect(direct()).toBe(42));',
    );
    writeFileSync(
      join(root, "vitest.config.mjs"),
      `export default { cacheDir: ${JSON.stringify(join(root, "cache/vite"))}, test: { fsModuleCachePath: ${JSON.stringify(join(root, "cache/modules"))}, include: ["direct.test.mjs"], coverage: { provider: "v8", include: ["src/*.js"], reporter: ["json"], reportsDirectory: "coverage/unit", clean: false } } };`,
    );
    run([...vitest, "--coverage"]);
    const temporary = join(root, "coverage/tmp");
    for (const name of ["copied", "changed"]) run([join(copy, `bundle/${name}.cjs`)], { NODE_V8_COVERAGE: temporary });
    // The source trees are gone by reporting time, as in update/setup integration tests.
    rmSync(copy, { recursive: true, force: true });
    const cli = await subprocessCoverage(temporary, root);
    const map = mergeCoverage([join(root, "coverage/unit/coverage-final.json"), cli], join(root, "coverage"), {});
    for (const name of ["direct", "copied"]) {
      const file = map.fileCoverageFor(join(root, `src/${name}.js`));
      assert.equal(file.toSummary().functions.total, 2, name);
      const counts = Object.entries(file.fnMap).map(([id, fn]) => [fn.name, file.f[id]] as const);
      assert.ok(
        counts.some(([fn, count]) => fn === name && required(count, "Fixture value count") > 0),
        JSON.stringify(counts),
      );
      assert.deepEqual(
        counts.filter(([fn]) => fn.startsWith("never")).map(([, count]) => count),
        [0],
      );
    }
    for (const name of ["changed", "unimported"])
      assert.equal(map.fileCoverageFor(join(root, `src/${name}.js`)).toSummary().functions.covered, 0);
    assert.throws(
      () =>
        mergeCoverage([join(root, "coverage/coverage-final.json")], join(root, "coverage/strict"), { functions: 100 }),
      /below 100/,
    );
    writeFileSync(join(temporary, "incomplete.json"), "");
    await assert.rejects(subprocessCoverage(temporary, root), /Invalid Node coverage report: incomplete.json/);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(copy, { recursive: true, force: true });
  }
});

test("subprocess coverage measures standalone ESM helpers and CommonJS launchers", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-helper-coverage-")));
  try {
    for (const directory of ["bundle", "scripts", "bin", "raw"]) mkdirSync(join(root, directory));
    for (const [file, header] of [
      ["scripts/helper.mjs", "export "],
      ["bin/launcher.cjs", ""],
    ] as const) {
      writeFileSync(
        join(root, required(file, "Fixture value file")),
        `${header}function choose(value) { if (value === "yes") return 42; return 0; }\n${header}function never() { return 9; }\nconsole.log(choose(process.argv[2]));\n`,
      );
      for (const argument of ["yes", "no"]) {
        const result = spawnSync(process.execPath, [join(root, required(file, "Fixture value file")), argument], {
          env: { ...process.env, NODE_V8_COVERAGE: join(root, "raw") },
          encoding: "utf8",
        });
        assertProcessSuccess("Coverage helper", result);
        assert.equal(result.stdout.trim(), argument === "yes" ? "42" : "0");
      }
    }
    const map = await subprocessCoverage(join(root, "raw"), root);
    for (const file of ["scripts/helper.mjs", "bin/launcher.cjs"]) {
      const measured = map.fileCoverageFor(join(root, file));
      const counts = Object.entries(measured.fnMap).map(([id, fn]) => [fn.name, measured.f[id]] as const);
      assert.ok(
        counts.some(([name, count]) => name === "choose" && required(count, "Fixture value count") > 0),
        JSON.stringify(counts),
      );
      assert.ok(
        counts.some(([name, count]) => name === "never" && count === 0),
        JSON.stringify(counts),
      );
      assert.ok(measured.toSummary().branches.covered > 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("compact subprocess coverage matches a full source map after the copied bundle is deleted", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-compact-coverage-")));
  try {
    const root = join(temporary, "source");
    const buildRoot = join(temporary, "capture");
    for (const directory of ["app/src/cli", "app/src/core/skills", "node_modules"])
      mkdirSync(join(root, directory), { recursive: true });
    mkdirSync(buildRoot);
    writeFileSync(join(root, "app/src/core/skills/skills.ts"), "export const skill = 42;\n");
    writeFileSync(
      join(root, "app/src/cli/main.ts"),
      'function choose(value: string) { if (value === "yes") return 42; return 0; }\n' +
        'console.log(choose(process.argv[2] ?? "no"));\n',
    );
    const captured = await coverageWorkspace(root, buildRoot);
    const executable = join(captured.root, "bundle/main.cjs");
    const copied = join(temporary, "moved.cjs");
    const source = join(captured.root, "app/src/cli/main.ts");
    const collect = async (kind: string, workspace: Parameters<typeof subprocessCoverage>[1]) => {
      const raw = join(temporary, kind);
      mkdirSync(raw);
      cpSync(executable, copied);
      for (const argument of ["yes", "no"]) {
        const result = spawnSync(process.execPath, ["--enable-source-maps", copied, argument], {
          env: { ...process.env, NODE_V8_COVERAGE: raw },
          encoding: "utf8",
        });
        assertProcessSuccess("Copied coverage bundle", result);
        assert.equal(result.stdout.trim(), argument === "yes" ? "42" : "0");
      }
      rmSync(copied);
      const measured = await subprocessCoverage(raw, workspace);
      assert.deepEqual(measured.files(), [source]);
      const report = JSON.parse(readFileSync(join(raw, readdirSync(raw)[0] ?? ""), "utf8")) as NodeCoverageReport;
      const map = required(report["source-map-cache"]?.[pathToFileURL(copied).href]?.data, "Captured map");
      return { measured: measured.fileCoverageFor(source).data, map };
    };
    const compact = await collect("compact", captured);
    assert.deepEqual(compact.map.sources, []);
    assert.equal(compact.map.mappings, "");
    assert.equal(compact.map.sourcesContent, undefined);
    await build(bundleOptions(captured.root, "main", true));
    const full = await collect("full", captured);
    assert.ok(full.map.sourcesContent?.length);
    assert.deepEqual(compact.measured, full.measured);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("subprocess coverage attributes copied TypeScript helpers to their original source", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-typescript-helper-coverage-")));
  const root = join(temporary, "project");
  const copy = join(temporary, "copied-helper.mjs");
  try {
    for (const directory of ["scripts", "raw"]) mkdirSync(join(root, directory), { recursive: true });
    const source = join(root, "scripts/helper.mts");
    const emitted = join(root, "scripts/helper.mjs");
    writeFileSync(
      source,
      'export function choose(value: string): number { if (value === "yes") return 42; return 0; }\n' +
        'export function never(): number { return 9; }\nconsole.log(choose(process.argv[2] ?? "no"));\n',
    );
    await build({
      entryPoints: [source],
      outfile: emitted,
      format: "esm",
      platform: "node",
      target: "es2022",
      sourcemap: "inline",
    });
    cpSync(emitted, copy);
    for (const argument of ["yes", "no"]) {
      const result = spawnSync(process.execPath, [copy, argument], {
        env: { ...process.env, NODE_V8_COVERAGE: join(root, "raw") },
        encoding: "utf8",
      });
      assertProcessSuccess("Coverage helper", result);
      assert.equal(result.stdout.trim(), argument === "yes" ? "42" : "0");
    }
    rmSync(copy);
    const map = await subprocessCoverage(join(root, "raw"), root);
    assert.deepEqual(map.files(), [source]);
    const measured = map.fileCoverageFor(source);
    const counts = Object.entries(measured.fnMap).map(([id, fn]) => [fn.name, measured.f[id]] as const);
    assert.ok(
      counts.some(([name, count]) => name === "choose" && required(count, "Covered function count") > 0),
      JSON.stringify(counts),
    );
    assert.ok(
      counts.some(([name, count]) => name === "never" && count === 0),
      JSON.stringify(counts),
    );
    assert.ok(measured.toSummary().branches.covered > 0);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test.each([
  ["first", "second"],
  ["one/helper", "two/helper"],
])(
  "subprocess coverage retains distinct original and copied helpers with identical contents (%s, %s)",
  async (first, second) => {
    const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-identical-helper-coverage-")));
    const root = join(temporary, "project");
    try {
      for (const directory of ["scripts", "examples", "bin", "app/test/fixtures", "raw"])
        mkdirSync(join(root, directory), { recursive: true });
      for (const name of ["ci-docker", "ci-workbench"])
        writeFileSync(join(root, `app/test/fixtures/${name}.mts`), 'export const fixture: string = "unused";\n');
      const sources: string[] = [];
      for (const name of [first, second]) {
        const source = join(root, `scripts/${name}.mts`);
        sources.push(source);
        mkdirSync(dirname(source), { recursive: true });
        writeFileSync(
          source,
          "export function used(): number { return 42; }\nexport function never(): number { return 0; }\nconsole.log(used());\n",
        );
      }
      await buildTooling({ root, operation: "build" });
      for (const [index, name] of [first, second].entries()) {
        const emitted = join(root, `scripts/${name}.mjs`);
        const copy = join(temporary, `relocated-${String(index)}.mjs`);
        cpSync(emitted, copy);
        for (const executable of [emitted, copy]) {
          const result = spawnSync(process.execPath, [executable], {
            env: { ...process.env, NODE_V8_COVERAGE: join(root, "raw") },
            encoding: "utf8",
          });
          assertProcessSuccess("Coverage helper", result);
          assert.equal(result.stdout.trim(), "42");
        }
        rmSync(copy);
      }
      const map = await subprocessCoverage(join(root, "raw"), root);
      assert.deepEqual(map.files().sort(), sources.sort());
      for (const source of sources) {
        const measured = map.fileCoverageFor(source);
        const counts = Object.entries(measured.fnMap).map(([id, fn]) => [fn.name, measured.f[id]] as const);
        assert.ok(
          counts.some(([name, count]) => name === "used" && count === 2),
          JSON.stringify(counts),
        );
        assert.ok(
          counts.some(([name, count]) => name === "never" && count === 0),
          JSON.stringify(counts),
        );
      }
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  },
);

test("subprocess coverage rejects an ambiguous copied map without a portable file identity", async () => {
  const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-ambiguous-helper-coverage-")));
  const root = join(temporary, "project");
  const raw = join(root, "raw");
  const copiedRaw = join(root, "copied-raw");
  const copy = join(temporary, "relocated.mjs");
  try {
    const sources: string[] = [];
    for (const directory of ["one", "two"]) {
      const source = join(root, `scripts/${directory}/helper.mts`);
      const emitted = join(root, `scripts/${directory}/helper.mjs`);
      sources.push(source);
      mkdirSync(dirname(source), { recursive: true });
      writeFileSync(source, "export function used(): number { return 42; }\nconsole.log(used());\n");
      await build({ entryPoints: [source], outfile: emitted, format: "esm", sourcemap: "inline" });
      const result = spawnSync(process.execPath, [emitted], {
        env: { ...process.env, NODE_V8_COVERAGE: raw },
        encoding: "utf8",
      });
      assertProcessSuccess("Coverage helper", result);
      if (directory === "one") cpSync(emitted, copy);
    }
    assert.deepEqual((await subprocessCoverage(raw, root)).files().sort(), sources.sort());
    const copied = spawnSync(process.execPath, [copy], {
      env: { ...process.env, NODE_V8_COVERAGE: copiedRaw },
      encoding: "utf8",
    });
    assertProcessSuccess("Coverage helper", copied);
    rmSync(copy);
    await assert.rejects(subprocessCoverage(copiedRaw, root), /copied coverage source is ambiguous/);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("subprocess coverage preserves execution counts and block precedence across merge batches", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-batched-coverage-")));
  try {
    const raw = join(root, "raw");
    const repeated = join(root, "repeated");
    const helper = join(root, "scripts/helper.mjs");
    mkdirSync(dirname(helper));
    mkdirSync(repeated);
    writeFileSync(
      helper,
      'export function choose(value) { if (value === "yes") return 42; return 0; }\n' +
        "export function never() { return 9; }\nconsole.log(choose(process.argv[2]));\n",
    );
    for (const argument of ["yes", "no"]) {
      const result = spawnSync(process.execPath, [helper, argument], {
        env: { ...process.env, NODE_V8_COVERAGE: raw },
        encoding: "utf8",
      });
      assertProcessSuccess("Coverage helper", result);
    }
    const reference = (await subprocessCoverage(raw, root)).fileCoverageFor(helper);
    const reports = readdirSync(raw).map((name) => readFileSync(join(raw, name), "utf8"));
    assert.equal(reports.length, 2);
    for (let index = 0; index < 70; index++)
      writeFileSync(join(repeated, `${String(index).padStart(3, "0")}.json`), required(reports[index % 2], "Report"));
    const functionOnly = JSON.parse(required(reports[0], "Report")) as NodeCoverageReport;
    for (const script of functionOnly.result) {
      if (!script.url.endsWith("/scripts/helper.mjs")) continue;
      script.functions = script.functions.filter((fn) => fn.functionName === "choose");
      for (const fn of script.functions) {
        fn.isBlockCoverage = false;
        fn.ranges = [{ ...required(fn.ranges[0], "Function range"), count: 999 }];
      }
    }
    // Function-only counts must lose to block coverage both before and after a batch is merged.
    for (const name of ["000-before", "999-after"])
      writeFileSync(join(repeated, `${name}.json`), JSON.stringify(functionOnly));
    const measured = (await subprocessCoverage(repeated, root)).fileCoverageFor(helper);
    assert.deepEqual(measured.statementMap, reference.statementMap);
    assert.deepEqual(measured.fnMap, reference.fnMap);
    assert.deepEqual(measured.branchMap, reference.branchMap);
    assert.deepEqual(
      measured.s,
      Object.fromEntries(Object.entries(reference.s).map(([id, count]) => [id, count * 35])),
    );
    assert.deepEqual(
      measured.f,
      Object.fromEntries(Object.entries(reference.f).map(([id, count]) => [id, count * 35])),
    );
    assert.deepEqual(
      measured.b,
      Object.fromEntries(Object.entries(reference.b).map(([id, counts]) => [id, counts.map((count) => count * 35)])),
    );
    const choose = Object.entries(measured.fnMap).find(([, fn]) => fn.name === "choose");
    assert.equal(measured.f[required(choose, "Measured function")[0]], 70);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["mappings", "names", "sourcesContent"] as const)(
  "subprocess coverage checks %s again when a report reuses a source-map identity",
  async (field) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-map-identity-")));
    try {
      const source = join(root, "scripts/helper.mts");
      const emitted = join(root, "scripts/helper.mjs");
      const raw = join(root, "raw");
      mkdirSync(dirname(source));
      writeFileSync(source, "export function used(): number { return 42; }\nconsole.log(used());\n");
      await build({ entryPoints: [source], outfile: emitted, format: "esm", sourcemap: "inline" });
      const executed = spawnSync(process.execPath, [emitted], {
        env: { ...process.env, NODE_V8_COVERAGE: raw },
        encoding: "utf8",
      });
      assertProcessSuccess("Coverage helper", executed);
      const reference = await subprocessCoverage(raw, root);
      const report = JSON.parse(
        readFileSync(join(raw, required(readdirSync(raw)[0], "Raw report")), "utf8"),
      ) as NodeCoverageReport;
      const sourceMap = required(Object.values(required(report["source-map-cache"], "Source maps"))[0]?.data, "Map");
      if (field === "mappings") sourceMap.mappings += "A";
      else if (field === "names") sourceMap.names = [...sourceMap.names, "different"];
      else sourceMap.sourcesContent = ["export function used(): number { return 99; }\nconsole.log(used());\n"];
      writeFileSync(join(raw, "reused-identity.json"), JSON.stringify(report));
      assert.deepEqual((await subprocessCoverage(raw, root)).toJSON(), reference.toJSON());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
