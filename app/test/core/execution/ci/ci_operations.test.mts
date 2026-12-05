import { expect, test } from "vitest";
import {
  assertOperationCoverage,
  ciJobCacheSelection,
  configuredCIJobs,
  CIOperation,
  nativeCIJobs,
  planConsumerCoverage,
  readPlannedJob,
} from "../../../../src/core/execution/ci/support/ci-operations.mjs";
import { readCITargets } from "../../../../src/core/execution/ci/support/ci-contract.mjs";
import { required } from "../../../../src/core/runtime/invariants.ts";

function catalog() {
  const native = (id: string, path: string, profile?: string) => ({
    id,
    path,
    kind: "native",
    os: "linux",
    architecture: "x64",
    environment: "native",
    checks: [],
    release: profile === undefined,
    integration: profile === undefined && path === ".",
    ...(profile ? { toolchain: profile } : {}),
    phases: [
      "native-install",
      "native-check",
      ...(profile === undefined && path === "." ? ["integration"] : []),
      ...(profile === undefined ? ["release"] : []),
    ],
  });
  return readCITargets([
    native("root", "."),
    native("library", "library"),
    native("root-other-runtime", ".", "other-runtime"),
    native("library-other-runtime", "library", "other-runtime"),
    {
      id: "older-python",
      path: "library",
      kind: "compatibility",
      os: "linux",
      architecture: "x64",
      environment: "native",
      checks: [],
      release: false,
      runtime: "python",
      version: "3.13.0",
      roles: ["test"],
      phases: ["python"],
    },
  ]);
}

test("hosted development checks split application and examples without splitting other profiles", () => {
  const targets = catalog(),
    jobs = nativeCIJobs(targets, "linux", "x64");
  assertOperationCoverage(targets, jobs);
  const checks = jobs.filter((job) => job.operation === CIOperation.Checks);
  expect(checks.map((job) => job.targets.map((target) => target.id))).toEqual([
    ["root"],
    ["library"],
    ["root-other-runtime", "library-other-runtime"],
    ["older-python"],
  ]);
  expect(checks.map((job) => job.label)).toEqual([
    "Checks / application",
    "Checks / examples",
    "Checks / other-runtime",
    "Checks / python 3.13.0",
  ]);
  expect(checks.map(ciJobCacheSelection)).toEqual([
    { paths: ["."], selections: [{ path: "." }] },
    { paths: ["library"], selections: [{ path: "library" }] },
    {
      paths: [".", "library"],
      selections: [
        { path: ".", toolchain: "other-runtime" },
        { path: "library", toolchain: "other-runtime" },
      ],
    },
    { paths: ["library"], selections: [{ path: "library" }], runtime: "python", version: "3.13.0" },
  ]);
  expect(jobs.find((job) => job.operation === CIOperation.Integration)?.targets.map((target) => target.id)).toEqual([
    "root",
  ]);
  expect(jobs.find((job) => job.operation === CIOperation.Release)?.targets.map((target) => target.id)).toEqual([
    "root",
    "library",
  ]);
  expect(new Set(jobs.map((job) => job.artifact)).size).toBe(jobs.length);
  expect(configuredCIJobs(targets).filter(({ operation }) => operation === CIOperation.Checks)).toHaveLength(3);
});

test("hosted development checks group registered roots by language", () => {
  const targets = catalog();
  const library = required(
    targets.find(({ id }) => id === "library"),
    "Expected library target",
  );
  targets.push({ ...library, id: "react", path: "react" }, { ...library, id: "go", path: "go" });
  const jobs = nativeCIJobs(
    targets,
    "linux",
    "x64",
    new Map([
      ["library", "typescript"],
      ["react", "typescript"],
      ["go", "go"],
    ]),
  );
  assertOperationCoverage(targets, jobs);
  expect(
    jobs.filter(({ language }) => language).map(({ language, targets }) => [language, targets.map(({ path }) => path)]),
  ).toEqual([
    ["typescript", ["library", "react"]],
    ["go", ["go"]],
  ]);
});

test("language jobs and the shared integration job together own every consumer journey", () => {
  const jobs = nativeCIJobs(catalog(), "linux", "x64", new Map([["library", "go"]]));
  const language = required(
    jobs.find((job) => job.language === "go"),
    "Missing Go job",
  );
  const integration = required(
    jobs.find((job) => job.operation === CIOperation.Integration),
    "Missing shared job",
  );
  const coverage = planConsumerCoverage(jobs, ["go", "rust"]);
  for (const job of [language, integration]) {
    const input = { ...job, consumer: coverage.get(job.artifact) };
    const restored = readPlannedJob(input);
    expect(input).toMatchObject(restored);
    expect(restored.consumer).toEqual(input.consumer);
  }
  expect(() => readPlannedJob({ ...language, targets: [] })).toThrow(/no applicable phase/);
  expect(() => readPlannedJob({ ...language, consumer: { kind: "language", language: "ruby" } })).toThrow(
    /does not belong/,
  );
  expect(() => readPlannedJob({ ...language, consumer: coverage.get(integration.artifact) })).toThrow(
    /does not belong/,
  );
  expect(coverage.get(language.artifact)).toEqual({ kind: "language", language: "go" });
  expect(coverage.get(integration.artifact)).toEqual({ kind: "shared", remaining: ["rust"] });
  expect(() => planConsumerCoverage([...jobs, language], ["go"])).toThrow(/Duplicate consumer coverage/);
  expect(planConsumerCoverage([language], ["go"]).get(language.artifact)).toEqual({ kind: "language", language: "go" });
});

test.each([
  ["linux", "x64"],
  ["linux", "arm64"],
  ["macos", "arm64"],
  ["windows", "x64"],
])("applies the same split to %s %s and omits empty groups", (os, architecture) => {
  const targets = catalog()
    .slice(0, 2)
    .map((target) => ({ ...target, os, architecture }));
  const jobs = nativeCIJobs(targets, os, architecture);
  assertOperationCoverage(targets, jobs);
  expect(jobs.filter(({ operation }) => operation === CIOperation.Checks).map(({ label }) => label)).toEqual([
    "Checks / application",
    "Checks / examples",
  ]);
  expect(nativeCIJobs(targets.slice(1), os, architecture).map(({ label }) => label)).toEqual([
    "Checks / examples",
    "Release verification",
  ]);
});

test("missing, duplicated, and unexpected work cannot satisfy the operation plan", () => {
  const targets = catalog(),
    jobs = nativeCIJobs(targets, "linux", "x64");
  expect(() => {
    assertOperationCoverage(targets, jobs.slice(1));
  }).toThrow(/exactly once/);
  expect(() => {
    assertOperationCoverage(targets, [...jobs, ...jobs]);
  }).toThrow(/exactly once/);
  expect(() => {
    assertOperationCoverage(targets.slice(1), jobs);
  }).toThrow(/exactly once/);
  expect(() => nativeCIJobs([...targets, ...targets], "linux", "x64")).toThrow(/unique targets/);
  expect(() => nativeCIJobs(targets, "windows", "arm64")).toThrow(/nonempty/);
});
