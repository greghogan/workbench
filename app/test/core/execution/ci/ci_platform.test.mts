import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { nativeCIJobs, CIOperation } from "../../../../src/core/execution/ci/support/ci-operations.mjs";
import { readCITargets } from "../../../../src/core/execution/ci/support/ci-contract.mjs";

const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
const repository = resolve(import.meta.dirname, "../../../../..");
test.each([CIOperation.Integration, CIOperation.Release])(
  "%s jobs acquire tools, preserve independent failures, and reject undeclared work",
  (operation) => {
    const root = mkdtempSync(join(tmpdir(), "workbench-ci-platform-"));
    try {
      const temporary = join(root, "temporary"),
        candidate = join(root, "candidate");
      for (const directory of ["bin", "scripts", "temporary", "candidate/workbench-artifacts"])
        mkdirSync(join(root, directory), { recursive: true });
      const targets = readCITargets(
        [".", "library"].map((path) => ({
          id: path,
          path,
          kind: "native",
          os,
          architecture: process.arch,
          environment: "native",
          checks: [],
          release: true,
          integration: true,
          phases: ["native-install", "native-check", "integration", "release"],
        })),
      );
      writeFileSync(
        join(root, "targets.json"),
        JSON.stringify({ targets, starters: [], jobs: nativeCIJobs(targets, os, process.arch) }),
      );
      writeFileSync(
        join(root, "bin/workbench.mjs"),
        `import {readFileSync} from 'node:fs';
const [command]=process.argv.slice(2);
if(command==='project') {}
else if(command==='check') console.log(readFileSync('targets.json','utf8'));
else if(command==='config') console.log(process.env.FIXTURE_CI_IMAGES ?? '<unset>');
else throw new Error('Unexpected CLI operation');`,
      );
      writeFileSync(
        join(root, "scripts/ci-run.mjs"),
        `import {appendFileSync,existsSync,writeFileSync} from 'node:fs';
const phase=process.argv[2], root=JSON.parse(process.env.CHECK_ROOTS)[0], installed='.tools-'+encodeURIComponent(root);
appendFileSync('events', JSON.stringify({phase,root})+'\\n');
if(phase==='native-install') writeFileSync(installed,'verified fixture tools');
else if(!existsSync(installed)) throw new Error('Required tools were not acquired');
if(phase!=='native-install' && process.env.WORKBENCH_CI_TARGET==='.' && process.env.FAIL_TARGET==='1') process.exitCode=2;`,
      );
      const revision = "a".repeat(40);
      writeCandidate(candidate, revision);
      const job = nativeCIJobs(targets, os, process.arch).find((entry) => entry.operation === operation);
      if (!job) throw new Error("Missing configured operation");
      const env = {
        ...process.env,
        CI_MATRIX: JSON.stringify({ os, architecture: process.arch }),
        CI_OPERATION: job.artifact,
        RUNNER_TEMP: temporary,
        WORKBENCH_CI_CANDIDATE: candidate,
        GITHUB_REPOSITORY: "owner/project",
        GITHUB_SHA: revision,
        GITHUB_OUTPUT: join(temporary, "github-output"),
        FAIL_TARGET: "1",
      };
      const run = (extra: NodeJS.ProcessEnv = {}, stage = "run") =>
        spawnSync(process.execPath, [join(repository, "scripts/ci-platform.mts"), stage], {
          cwd: root,
          env: { ...env, ...extra },
          encoding: "utf8",
        });
      const plan = run({}, "plan");
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      expect(() => readFileSync(join(root, "events"))).toThrow(/ENOENT/);
      const failure = run();
      expect(failure.stderr, failure.stdout + failure.stderr).not.toContain("CI candidate source identity");
      expect(failure.status, failure.stdout + failure.stderr).toBe(1);
      expect(
        readFileSync(join(root, "events"), "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as unknown),
      ).toEqual([
        { phase: "native-install", root: "." },
        { phase: operation, root: "." },
        { phase: "native-install", root: "library" },
        { phase: operation, root: "library" },
      ]);
      const report = JSON.parse(readFileSync(join(temporary, "workbench-reports/results.json"), "utf8")) as {
        targets: { id: string; success: boolean; finished: string }[];
        timings: { phase: string }[];
      };
      expect(report.targets.map(({ id, success }) => ({ id, success }))).toEqual([
        { id: ".", success: false },
        { id: "library", success: true },
      ]);
      expect(report.targets.every((result) => Number.isFinite(Date.parse(result.finished)))).toBe(true);
      expect(report.timings.map(({ phase }) => phase)).toEqual([
        "native-install",
        operation,
        "native-install",
        operation,
      ]);
      writeFileSync(join(root, "events"), "");
      const rejected = run({ CI_OPERATION: "unconfigured" });
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toContain("Operation is not configured");
      expect(readFileSync(join(root, "events"), "utf8")).toBe("");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

function writeCandidate(candidate: string, revision: string) {
  mkdirSync(join(candidate, "workbench-artifacts"), { recursive: true });
  const bytes = Buffer.from("candidate"),
    sha256 = createHash("sha256").update(bytes).digest("hex");
  writeFileSync(join(candidate, "workbench-artifacts/workbench.tar.gz"), bytes);
  writeFileSync(join(candidate, "workbench-artifacts/SHA256SUMS"), `${sha256}  workbench.tar.gz\n`);
  writeFileSync(
    join(candidate, "candidate.json"),
    JSON.stringify({
      version: 1,
      target: os + "-" + process.arch,
      repository: "owner/project",
      revision,
      release: "1.2.3",
      sha256,
    }),
  );
}

test.skipIf(process.platform !== "linux")(
  "a prepared-image worker delegates its exact selected operation and immutable handoff once",
  () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-ci-image-handoff-"));
    try {
      const temporary = join(root, "temporary"),
        candidate = join(root, "candidate"),
        revision = "a".repeat(40);
      for (const directory of ["bin", "temporary/platform-inputs"])
        mkdirSync(join(root, directory), { recursive: true });
      const targets = readCITargets([
        {
          id: ".",
          path: ".",
          kind: "native",
          os: "linux",
          architecture: process.arch,
          environment: "native",
          checks: [],
          release: true,
          integration: true,
          phases: ["native-install", "native-check", "integration", "release"],
        },
      ]);
      writeFileSync(
        join(root, "targets.json"),
        JSON.stringify({ targets, starters: [], jobs: nativeCIJobs(targets, "linux", process.arch) }),
      );
      writeCandidate(candidate, revision);
      const image = {
        version: 1,
        profile: "fixture",
        platform: "linux-" + process.arch,
        inputs: "a".repeat(64),
        reference: "registry.example/project:fixture",
        published: "registry.example/project@sha256:" + "c".repeat(64),
      };
      writeFileSync(
        join(root, "bin/workbench.mjs"),
        `
import {readFileSync,writeFileSync} from 'node:fs';
const args=process.argv.slice(2);
if(args[0]==='project') {}
else if(args[0]==='check') console.log(readFileSync('targets.json','utf8'));
else if(args[0]==='config') console.log(JSON.stringify({native:'fixture'}));
else if(args[0]==='ci-image-job') {
 const option = (name) => args[args.indexOf(name)+1];
 const targets = JSON.parse(readFileSync(option('--targets'),'utf8'));
 writeFileSync('executed.json',JSON.stringify({
   profile: args[1], operation: option('--operation'), candidate: option('--candidate'),
   image: JSON.parse(readFileSync(option('--prepared'),'utf8')),
   targets,
 }), { flag: 'wx' });
 const now = new Date().toISOString();
 writeFileSync(option('--result'), JSON.stringify({version: 1, targets: targets.map(({id}) => ({id, success: true, report: 'report', started: now, finished: now})), errors: []}));
} else throw Error('Unexpected CLI operation');
`,
      );
      const job = nativeCIJobs(targets, "linux", process.arch).find((job) => job.operation === CIOperation.Release);
      if (!job) throw Error("Missing release operation");
      const run = (stage: string) =>
        spawnSync(process.execPath, [join(repository, "scripts/ci-platform.mts"), stage], {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            CI_MATRIX: JSON.stringify({ os: "linux", architecture: process.arch, images: [image] }),
            GITHUB_OUTPUT: join(temporary, "github-output"),
            CI_OPERATION: job.artifact,
            RUNNER_TEMP: temporary,
            WORKBENCH_CI_CANDIDATE: candidate,
            GITHUB_REPOSITORY: "owner/project",
            GITHUB_SHA: revision,
          },
        });
      const plan = run("plan");
      expect(plan.status, plan.stdout + plan.stderr).toBe(0);
      const result = run("run");
      expect(result.status, result.stdout + result.stderr).toBe(0);
      const executed = JSON.parse(readFileSync(join(root, "executed.json"), "utf8")) as Record<string, string>;
      expect(executed).toEqual({ profile: "fixture", operation: CIOperation.Release, image, candidate, targets });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
