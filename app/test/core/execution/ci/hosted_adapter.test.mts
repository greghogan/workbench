import { registerProject } from "../../../../src/core/projects/project-registry.ts";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { planCI } from "../../../../../scripts/ci-plan.mts";

const repository = resolve(import.meta.dirname, "../../../../..");

const revision = "a".repeat(40);
const writeImageResults = `
const selected = JSON.parse(readFileSync(args[args.indexOf('--targets') + 1], 'utf8'));
const now = new Date().toISOString();
const targets = selected.map(({id}) => ({id, success: true, started: now, finished: now, report: 'fixture'}));
writeFileSync(args[args.indexOf('--result') + 1], JSON.stringify({version: 1, targets, errors: []}));
`;

function qualification(root: string) {
  return JSON.parse(readFileSync(join(root, "workbench-reports/check-qualification.json"), "utf8")) as unknown;
}

test.skipIf(process.platform !== "linux").each([true, false])(
  "CI registration state stays separate from guest reports (container: %s)",
  (container) => {
    const root = mkdtempSync(join(tmpdir(), "workbench-ci-state-"));
    try {
      const reports = join(root, "reports"),
        temporary = join(root, "temporary");
      mkdirSync(reports);
      mkdirSync(temporary);
      mkdirSync(join(root, "bin"));
      writeFileSync(
        join(root, "bin/workbench.mjs"),
        `
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
mkdirSync(process.env.WORKBENCH_STATE_HOME, {recursive:true,mode:0o700});
writeFileSync(join(process.env.WORKBENCH_STATE_HOME,'registration'), 'private registration');
`,
      );
      const result = spawnSync(process.execPath, [join(repository, "scripts/ci-run.mjs"), "native-install"], {
        cwd: root,
        env: {
          ...process.env,
          CHECK_ROOTS: '["."]',
          WORKBENCH_DISTRIBUTION_ROOT: root,
          WORKBENCH_CI_TARGET: "fixture",
          WORKBENCH_DEVCONTAINER: container ? "1" : "",
          RUNNER_TEMP: reports,
          GITHUB_OUTPUT: join(root, "output"),
          TMPDIR: temporary,
        },
        encoding: "utf8",
      });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(readFileSync(join(container ? temporary : reports, "workbench-state/registration"), "utf8")).toBe(
        "private registration",
      );
      if (container) expect(existsSync(join(reports, "workbench-state"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test
  .skipIf(process.platform !== "linux")
  .each(["nix", "guix"].flatMap((builder) => [true, false].map((available) => [builder, available])))(
  "hosted %s delegates one required image operation (available: %s)",
  (builder, available) => {
    const root = mkdtempSync(join(tmpdir(), "workbench-hosted-managed-"));
    try {
      mkdirSync(join(root, "bin"));
      const native = {
        kind: "environment",
        id: "managed",
        path: ".",
        environment: builder,
        release: false,
        os: "linux",
        architecture: process.arch,
        phases: ["environment"],
        checks: [],
      };
      writeFileSync(
        join(root, "catalog.json"),
        JSON.stringify([
          native,
          { ...native, id: "other-architecture", architecture: process.arch === "arm64" ? "x64" : "arm64" },
        ]),
      );
      writeFileSync(
        join(root, "bin/workbench.mjs"),
        `
import { readFileSync, writeFileSync, appendFileSync } from 'node:fs';
const args=process.argv.slice(2);
appendFileSync('calls.jsonl',JSON.stringify(args)+'\\n');
if(args[0]==='project' && args[1]==='add') {}
else if(args[0]==='check') console.log(readFileSync('catalog.json','utf8'));
else if(args[0]==='config') console.log(JSON.stringify({${String(builder)}:'managed'}));
else if(args[0]==='ci-image-job') {
  if(process.env.IMAGE_AVAILABLE!=='true') process.exitCode=1;
  else {
    writeFileSync('executed','verified', { flag:'wx' });
    ${writeImageResults}
  }
}
else throw new Error('unexpected operation');
`,
      );
      const result = spawnSync(process.execPath, [join(repository, "scripts/ci-hosted.mts"), "environment"], {
        cwd: root,
        env: {
          ...process.env,
          CI_MATRIX: JSON.stringify({ paths: ["."], environment: builder, architecture: process.arch }),
          RUNNER_TEMP: root,
          IMAGE_AVAILABLE: String(available),
          GITHUB_SHA: revision,
        },
        encoding: "utf8",
      });
      expect(result.status === 0, result.stdout + result.stderr).toBe(available);
      expect(existsSync(join(root, "executed"))).toBe(available);
      const calls = readFileSync(join(root, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      expect(calls.filter(([command]) => command === "ci-image-job")).toEqual([
        [
          "ci-image-job",
          "managed",
          "--targets",
          join(root, "workbench-reports", "targets.json"),
          "--reports",
          join(root, "workbench-reports"),
          "--result",
          join(root, "workbench-reports", "results.json"),
          "--operation",
          "checks",
        ],
      ]);
      expect(JSON.parse(readFileSync(join(root, "workbench-reports", "targets.json"), "utf8"))).toEqual([native]);
      expect(qualification(root)).toMatchObject({
        revision,
        targets: [{ id: native.id, status: available ? "passed" : "not-run" }],
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
test("the hosted planner emits executable configuration and retained matrix evidence", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-hosted-plan-"));
  try {
    const output = join(root, "output"),
      summary = join(root, "summary");
    registerProject(repository, "workbench");
    const matrix = planCI(
      { ...process.env, RUNNER_TEMP: root, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary },
      repository,
    );
    expect(JSON.parse(readFileSync(join(root, "workbench-ci-plan.json"), "utf8"))).toEqual(matrix);
    expect(readFileSync(output, "utf8")).toContain(
      `matrix=${JSON.stringify(matrix)}\nartifact=ci-plan-${process.env.GITHUB_RUN_ID ?? "local"}-${process.env.GITHUB_RUN_ATTEMPT ?? "1"}\n`,
    );
    expect(readFileSync(summary, "utf8")).toContain("Every configured root is checked");
    mkdirSync(join(root, "bin"));
    // An unavailable image should fail its consumers without losing the other platforms.
    const unavailable = { platform: "linux-x64", profile: "native-toolchain", failure: "Missing from the registry" };
    writeFileSync(
      join(root, "bin/workbench.mjs"),
      `import {writeFileSync} from "node:fs";
if(process.argv[2]==="ci-image-plan")writeFileSync(process.argv.at(-1),JSON.stringify({"linux-x64":[${JSON.stringify(unavailable)}]}));
else console.log(${JSON.stringify(JSON.stringify(matrix))});`,
    );
    const resolved = planCI({ RUNNER_TEMP: root, GITHUB_OUTPUT: join(root, "partial") }, root, true);
    expect(resolved.native.include.find((row) => row.os === "linux" && row.architecture === "x64")?.images).toEqual([
      unavailable,
    ]);
    expect(
      resolved.native.include
        .filter((row) => row.os !== "linux")
        .every((row) => Array.isArray(row.images) && row.images.length === 0),
    ).toBe(true);
    for (const os of ["linux", "macos", "windows"]) {
      const include = matrix.native.include.filter((target) => target.os === os);
      const selected = {
        ...matrix,
        native: { include },
        compatibility: { include: [] },
        environments: { include: [] },
      };
      if (matrix.packages)
        selected.packages = { ...matrix.packages, include: matrix.packages.include.filter((job) => job.os === os) };
      writeFileSync(join(root, "bin/workbench.mjs"), `console.log(${JSON.stringify(JSON.stringify(selected))});`);
      const platformOutput = join(root, os);
      planCI({ GITHUB_OUTPUT: platformOutput }, root);
      const lines = readFileSync(platformOutput, "utf8").split("\n");
      expect(include.length).toBeGreaterThan(0);
      expect(lines).toContain(`releases=${JSON.stringify(include.map((target) => os + "-" + target.architecture))}`);
      const readers = include.flatMap(({ runner }) =>
        os === "linux" ? [] : [{ reader: os === "macos" ? "VoiceOver" : "NVDA", runner }],
      );
      expect(lines).toContain(`readers=${JSON.stringify({ include: readers })}`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")(
  "hosted checks select their targets and execute the prepared image without publishing",
  () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-hosted-gate-"));
    try {
      mkdirSync(join(root, "bin"));
      const targets = [
        { kind: "native", id: "linux", path: ".", os: "linux", architecture: "x64" },
        { kind: "native", id: "windows", path: ".", os: "windows", architecture: "x64" },
        { kind: "compatibility", id: "minimum", path: ".", runtime: "node", version: "22.23.3", architecture: "x64" },
        { kind: "compatibility", id: "foreign", path: ".", runtime: "node", version: "22.23.3", architecture: "arm64" },
      ];
      writeFileSync(
        join(root, "catalog.json"),
        JSON.stringify(
          targets.map((target) => ({
            release: false,
            os: "linux",
            environment: "native",
            checks: [],
            roles: ["test"],
            ...target,
            phases: target.kind === "native" ? ["native-install", "native-check"] : ["compatibility"],
          })),
        ),
      );
      writeFileSync(
        join(root, "bin/workbench.mjs"),
        `import {readFileSync,writeFileSync,appendFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
const args=process.argv.slice(2);
appendFileSync('calls.jsonl',JSON.stringify(args)+'\\n');
if(args[0]==='project' && args[1]==='add') {}
else if(args[0]==='check') console.log(readFileSync('catalog.json','utf8'));
else if(args[0]==='config') console.log(JSON.stringify({native:'offline'}));
else if(args[0]==='ci-image-job' && args[1]==='offline') {
  writeFileSync('executed','complete', { flag:'wx' });
  ${writeImageResults}
}
else throw new Error('unexpected or unauthorized operation');
`,
      );
      const result = spawnSync(process.execPath, [join(repository, "scripts/ci-hosted.mts"), "native"], {
        cwd: root,
        env: {
          ...process.env,
          CI_MATRIX: JSON.stringify({ paths: ["."], os: "linux", architecture: "x64" }),
          RUNNER_TEMP: root,
          WORKBENCH_PUBLISH_IMAGES: "true",
          GITHUB_SHA: revision,
        },
        encoding: "utf8",
      });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(readFileSync(join(root, "executed"), "utf8")).toBe("complete");
      expect(
        (JSON.parse(readFileSync(join(root, "workbench-reports/targets.json"), "utf8")) as { id: string }[]).map(
          ({ id }) => id,
        ),
      ).toEqual(["linux", "minimum"]);
      expect(qualification(root)).toMatchObject({
        revision,
        targets: [
          { id: "linux", status: "passed" },
          { id: "minimum", status: "passed" },
        ],
      });
      const calls = readFileSync(join(root, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as string[]);
      expect(calls.some((args) => args[0] === "development" && args[1] === "publish")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
