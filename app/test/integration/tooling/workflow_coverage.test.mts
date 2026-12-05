import { referenceLanguages } from "../../../../scripts/reference-languages.mts";
import { coverageProducers } from "../../../../scripts/coverage-producers.mts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, vi } from "vitest";
import { git } from "../../fixtures/adoption.mjs";
import {
  changedLineReader,
  coverageTarget,
  combineCoverageEvidence,
  coverageHash,
  coverageCaseId,
  measurableSource,
  publishCoverageGap,
  readCoverageEvidence,
  summarizeLineEvidence,
} from "../../../../scripts/coverage-evidence.mts";
import { mergeWorkflowReports, captureWorkflowCoverage } from "../../../../scripts/workflow-coverage.mts";
import { convertCoverageScript } from "../../../../scripts/coverage-processing.mts";

test("line coverage handles a minified statement mapped across reordered source lines", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-minified-coverage-"));
  try {
    const path = join(root, "fixture.ts"),
      url = pathToFileURL(join(root, "bundle.cjs")).href;
    const code = "example();",
      original = "const value = 1;\n\nexample();\n";
    writeFileSync(path, original);
    const measured = await convertCoverageScript(
      {
        url,
        code,
        minified: true,
        sourceType: "script",
        included: new Set([path]),
        // Generated offsets 0 and 9 point to original lines 3 and 1 respectively.
        map: { version: 3, sources: ["fixture.ts"], names: [], sourcesContent: [original], mappings: "AAEA,SAFA" },
      },
      {
        url,
        scriptId: "fixture",
        functions: [
          { functionName: "", isBlockCoverage: true, ranges: [{ startOffset: 0, endOffset: code.length, count: 1 }] },
        ],
      },
    );
    const source = measured[path];
    expect(Object.values(source?.statementMap ?? {}).map(({ start }) => start.line)).toContain(3);
    expect(Object.values(source?.s ?? {})).toContain(1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("coverage combines duplicate hits by source and retains target-specific denominators", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-line-evidence-"));
  try {
    writeFileSync(join(root, "fixture.ts"), "const a = 1;\nconst b = 2;\n");
    const sha256 = coverageHash(readFileSync(join(root, "fixture.ts")));
    const identity = { version: 1, revision: "chosen", workflow: "fixture", collector: "node" };
    const first = readCoverageEvidence({
      ...identity,
      target: "linux-x64",
      files: {
        "fixture.ts": { sha256, executable: [1, 2], covered: [1] },
      },
    });
    const second = readCoverageEvidence({
      ...identity,
      target: "darwin-arm64",
      files: {
        "fixture.ts": { sha256, executable: [2], covered: [2] },
      },
    });
    const result = combineCoverageEvidence([first, first, second], "chosen", root);
    expect(result.workflows).toEqual([{ workflow: "fixture", exclusiveLines: 2 }]);
    const shared = combineCoverageEvidence([first, first, second, { ...first, workflow: "other" }], "chosen", root);
    expect(shared.workflows).toEqual([
      { workflow: "fixture", exclusiveLines: 1 },
      { workflow: "other", exclusiveLines: 0 },
    ]);
    expect(result.subsystems).toEqual({ Tooling: { covered: 2, uncovered: 0 } });
    expect(summarizeLineEvidence(result.total)).toEqual({ Tooling: { covered: 2, uncovered: 0 } });
    expect(result.targets).toEqual({ "linux-x64": first.files, "darwin-arm64": second.files });
    const reader = changedLineReader(first.files);
    reader.write(
      [
        "diff --git a/fixture.ts b/fixture.ts",
        "--- a/fixture.ts",
        "+++ b/fixture.ts",
        "@@ -1,0 +2 @@",
        "+const b = 2;",
        "@@ -5 +5,0 @@",
        "-deleted",
      ].join("\n"),
    );
    expect(reader.finish().changed).toEqual({ "fixture.ts": { covered: [], uncovered: [2] } });
    expect(() => combineCoverageEvidence([first], "other", root)).toThrow(/different revision/);
    writeFileSync(join(root, "fixture.ts"), "const a = 0;\n");
    expect(() => combineCoverageEvidence([first], "chosen", root)).toThrow(/Coverage source changed/);
    expect(() => readCoverageEvidence({ ...first, files: { "../fixture.ts": first.files["fixture.ts"] } })).toThrow(
      /path/,
    );
    expect(() =>
      readCoverageEvidence({
        ...first,
        files: {
          "fixture.ts": { sha256, executable: [1], covered: [2] },
        },
      }),
    ).toThrow(/must be executable/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a real Node workflow maps typed code and retains no passing evidence for a failed command", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-workflow-evidence-"));
  const output = join(root, "coverage.json");
  vi.stubEnv("GITHUB_SHA", undefined);
  vi.stubEnv("WORKBENCH_CI_COVERAGE_REVISION", undefined);
  try {
    git(root, "init", "-q");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(join(root, "scripts"));
    writeFileSync(
      join(root, "scripts/fixture.mts"),
      "function optionalBranch(enabled: boolean) {\n  if (enabled) {\n    return 7;\n  }\n  return 3;\n}\noptionalBranch(false);\n",
    );
    git(root, "add", ".");
    git(root, "commit", "-qm", "Coverage fixture");
    writeFileSync(output + ".unavailable.json", JSON.stringify({ workflow: "fixture", message: "earlier failure" }));
    await captureWorkflowCoverage(root, output, "fixture", [process.execPath, "scripts/fixture.mts"]);
    expect(() => readFileSync(output + ".unavailable.json")).toThrow(/ENOENT/);
    const result = readCoverageEvidence(JSON.parse(readFileSync(output, "utf8")) as unknown);
    expect(result.files["scripts/fixture.mts"]?.covered).toContain(5);
    expect(result.files["scripts/fixture.mts"]?.covered).not.toContain(3);
    const failed = output;
    await expect(
      captureWorkflowCoverage(root, failed, "fixture", [process.execPath, "-e", "process.exit(7)"]),
    ).rejects.toThrow(/7/);
    expect(() => readFileSync(failed)).toThrow(/ENOENT/);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing collectors and skipped tests stay outside the executable line population", () => {
  const root = mkdtempSync(join(tmpdir(), "workflow-gaps-"));
  try {
    const output = join(root, "client-coverage.json"),
      skipped = join(root, "skipped-tests.json");
    publishCoverageGap(output, "browser", "revision", "collector unavailable");
    writeFileSync(
      skipped,
      JSON.stringify({
        revision: "revision",
        target: "linux-x64-native",
        tests: [{ file: "test.ts", test: "requires Windows" }],
      }),
    );
    const paths = [output + ".unavailable.json", skipped];
    const { missing, skips, result } = mergeWorkflowReports([...paths, skipped], "revision", root);
    expect(missing).toMatchObject([{ workflow: "browser", message: "collector unavailable" }]);
    expect(skips).toHaveLength(1);
    expect(skips).toMatchObject([{ count: 1 }]);
    expect(result.total).toEqual({});
    expect(() => mergeWorkflowReports(paths, "unrelated", root)).toThrow(/different revision/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("partial reruns replace failed producers without combining attempts or losing independent jobs", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-coverage-"));
  try {
    function retain(name: string, file: string, value: unknown) {
      const path = join(root, name, file);
      mkdirSync(join(root, name), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
      return path;
    }
    const arch = "x64";
    const plan = {
      native: { include: [] },
      compatibility: { include: [] },
      environments: {
        include: ["guix", "nix"].map((environment) => ({
          path: ".",
          paths: ["."],
          msvc: false,
          runner: "linux",
          architecture: arch,
          node: "26",
          environment,
        })),
      },
      devcontainer: { paths: ["."] },
    };
    retain("ci-plan-7-1", "workbench-ci-plan.json", plan);
    function upload(name: string, attempt: number, status: string) {
      const directory = "coverage-" + name + "-7-" + String(attempt);
      retain(directory, "coverage-producer.json", { name, revision: "abc", run: "7", attempt, status });
      return retain(directory, "line-coverage.json", {});
    }
    upload("environment-guix-x64", 1, "success");
    const kept = upload("environment-nix-x64", 1, "success");
    upload("environment-guix-x64", 2, "failure");
    const proof = retain("coverage-environment-nix-x64-7-1", "check-qualification.json", {
      version: 1,
      revision: "abc",
      operation: "environment",
      run: "7",
      attempt: 1,
      targets: [
        {
          id: "environment:linux:x64:nix:.",
          kind: "environment",
          path: ".",
          os: "linux",
          architecture: "x64",
          environment: "nix",
          status: "passed",
        },
      ],
    });
    const correct = readFileSync(proof, "utf8");
    writeFileSync(proof, correct.replace('"attempt":1', '"attempt":2'));
    expect(() => coverageProducers(root, "abc", "7")).toThrow(/attempt/);
    writeFileSync(proof, correct);
    const result = coverageProducers(root, "abc", "7");
    expect(result.qualifications.map((item) => item.status)).toEqual(["unobserved", "unobserved", "passed"]);
    expect(result.paths).toEqual([kept]);
    expect(result.producers.map((item) => item.state)).toEqual(["missing", "failed", "measured"]);
    const fresh = upload("environment-guix-x64", 3, "success");
    const selected = coverageProducers(root, "abc", "7");
    expect(selected.paths).toEqual([fresh, kept]);
    const report = {
      revision: "abc",
      version: 1,
      target: "windows-x64-native",
      workflow: "application-gate",
      collector: "v8",
      files: {},
    };
    writeFileSync(fresh, JSON.stringify(report));
    expect(() => mergeWorkflowReports([fresh], "abc", root, selected.owners)).toThrow(/unexpected coverage target/);
    writeFileSync(fresh, JSON.stringify({ ...report, target: "linux-x64-guix", workflow: "native-archive" }));
    expect(() => mergeWorkflowReports([fresh], "abc", root, selected.owners)).toThrow(/workflow/);
    writeFileSync(
      join(root, "attempts.json"),
      JSON.stringify([{ name: "Guix / Linux x64 / All examples", attempt: 4, outcome: "cancelled" }]),
    );
    const newer = coverageProducers(root, "abc", "7");
    expect(newer.paths).toEqual([kept]);
    expect(newer.producers[1]).toMatchObject({ state: "missing", attempt: 4, jobOutcome: "cancelled" });
    expect(() => coverageProducers(root, "another", "7")).toThrow(/revision/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([
  ["", 0],
  ["one", 1],
  ["one\n", 1],
  ["one\r\ntwo", 2],
  ["one\r\ntwo\r\n", 2],
] as const)("coverage checks physical lines for %j", (body, lines) => {
  const root = mkdtempSync(join(tmpdir(), "wb-coordinate-"));
  try {
    writeFileSync(join(root, "case.ts"), body);
    function merge(line: number) {
      return combineCoverageEvidence(
        [
          {
            version: 1,
            workflow: "fixture",
            collector: "node",
            revision: "a",
            target: "test",
            files: { "case.ts": { sha256: coverageHash(body), executable: line ? [line] : [], covered: [] } },
          },
        ],
        "a",
        root,
      );
    }
    expect(() => merge(lines)).not.toThrow();
    expect(() => merge(lines + 1)).toThrow(/test fixture: coverage exceeds case.ts/);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test("streamed comparisons distinguish unmeasured code from non-source edits and skip huge bodies", () => {
  const reader = changedLineReader({});
  for (const name of ["README.md", "scripts/package-lock.json", "app/src/new.ts", 'app/src/a"b.ts']) {
    const header = "diff --git ignored\n+++ " + JSON.stringify("b/" + name) + "\n@@ -0,0 +1 @@\n+";
    for (const ch of header) reader.write(ch);
    for (let size = 0; size < 140; size++) reader.write("a".repeat(65536));
    reader.write("\n");
  }
  expect(reader.finish()).toMatchObject({
    unmeasured: ["app/src/new.ts", 'app/src/a"b.ts'],
    outside: ["README.md", "scripts/package-lock.json"],
  });
});

test.each(["native", "guix", "nix", "devcontainer"])(
  "collector uses the planned %s execution target",
  (environment) => {
    vi.stubEnv("WORKBENCH_CI_COVERAGE_TARGET", "linux-arm64-" + environment);
    try {
      expect(coverageTarget()).toBe("linux-arm64-" + environment);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

test("missing native outcomes remain visible independently of attempted jobs", () => {
  const root = mkdtempSync(join(tmpdir(), "native-coverage-"));
  try {
    const producer = join(root, "native-qualification-windows-x64-7-1"),
      plan = join(root, "ci-plan-7-1");
    mkdirSync(plan);
    mkdirSync(producer);
    writeFileSync(
      join(plan, "workbench-ci-plan.json"),
      JSON.stringify({
        native: {
          include: [
            { os: "windows", architecture: "x64", runner: "windows", node: "26", path: ".", paths: ["."], msvc: false },
          ],
        },
        compatibility: { include: [] },
        environments: { include: [] },
        devcontainer: { paths: [] },
      }),
    );
    function read(platform: string, results: unknown[]) {
      writeFileSync(
        join(producer, "native-qualification.json"),
        JSON.stringify({ platform, results, run: "7", attempt: 1, revision: "abc", hosted: false }),
      );
      return coverageProducers(root, "abc", "7").producers.filter((row) => row.operation);
    }
    const skip = {
      check: "services",
      applicability: "requires a disposable hosted runner",
      expected: "skipped",
      outcome: "skipped",
    };
    expect(read("win32-x64", []).map((item) => item.state)).toEqual(["missing", "missing"]);
    expect(read("win32-x64", [skip]).map((item) => item.state)).toEqual(["skipped", "missing"]);
    expect(() => read("win32-arm64", [skip])).toThrow(/platform/);
    expect(() => read("win32-x64", [skip, skip])).toThrow(/invalid qualification/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a configured language can intentionally omit checks without claiming a pass", () => {
  const languages = referenceLanguages(process.cwd());
  expect(languages.find(({ id }) => id === "raku")?.omitted).toEqual(["format", "coverage", "advisory"]);
  expect(languages.find(({ id }) => id === "typescript")?.omitted).toEqual([]);
});

test("application source inventory and skipped test observations are independent of host", () => {
  expect(
    ["tsx", "mts", "cts", "ts", "d.ts", "d.cts", "d.mts"].map((ext) => measurableSource("app/src/x." + ext)),
  ).toEqual([true, true, true, true, false, false, false]);
  const root = mkdtempSync(join(tmpdir(), "coverage-skips-"));
  try {
    const file = "windows.test.mts",
      test = "waits for release";
    const paths = ["linux", "windows"].map((os, i) => {
      mkdirSync(join(root, os));
      const path = join(root, os, "skipped-tests.json");
      writeFileSync(
        path,
        JSON.stringify({
          target: os,
          revision: "one",
          tests: i ? [] : [{ file, test }],
          passed: i ? [coverageCaseId(file, test)] : [],
        }),
      );
      return path;
    });
    expect(mergeWorkflowReports(paths, "one", root).skippedCases).toMatchObject([
      { file, test, target: "linux", observedOn: ["windows"] },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
