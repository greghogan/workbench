import { admissionReader, admissionTag } from "../../../../src/core/execution/checks/check-protocol.ts";
import { checkGraph, checkGroupDependencies } from "../../../../src/core/execution/checks/check-order.ts";
import { availableParallelism } from "node:os";
import { stubCheckMemory } from "../../../fixtures/check-memory.ts";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { CheckReport, type CheckRunResult } from "../../../../src/core/execution/checks/check-report.ts";
import { planChecks } from "../../../../src/core/execution/checks/check-plan.ts";
import { readChecks } from "../../../../src/core/execution/checks/check-configuration.ts";
import { runChecks } from "../../../../src/core/execution/checks/checks.ts";
import {
  checkTimings,
  prioritizeMeasured,
  readySessionPriority,
} from "../../../../src/core/execution/checks/check-scheduling.ts";
import { buildStorageSettings } from "../../../../src/core/artifacts/builds.ts";
import { inspectBuildCache } from "../../../../src/core/storage/build-cache.ts";
import { required } from "../../../../src/core/runtime/invariants.ts";
import { stageFixtures } from "../../../fixtures/check-stages.mjs";

const fixture = stageFixtures();
test("priority accounts for setup overlap and preserves measured paths through missing estimates", () => {
  const scores = readySessionPriority(
    [{ setup: 2, complete: 20 }, {}, { complete: 25 }, { complete: 12 }, {}],
    checkGraph([[], [], [{ session: 1, phase: "complete" }], [{ session: 0, phase: "setup" }], []]),
    (time) => time,
  );
  expect(scores).toEqual([20, 25, 25, 12, undefined]);
  expect(prioritizeMeasured([0, 4, 1, 2], (i) => scores[i])).toEqual([1, 4, 2, 0]);
});

test.runIf(availableParallelism() >= 2)(
  "workers start the long check in the first pair, preserve the barrier, and report each command's own details",
  async ({ onTestFinished }) => {
    // Exercise ordering with two admitted slots even on runners that currently have little free memory.
    onTestFinished(stubCheckMemory(6 * 1024 ** 3));
    const { root, config, save } = fixture();
    vi.stubEnv("WORKBENCH_CPUS", "2");
    vi.stubEnv("WORKBENCH_CPU_BUDGET", "2");
    vi.stubEnv("WORKBENCH_MAX_JOBS", "2");
    vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", root);
    const names = ["short-waits-for-long", "short-runs-after-long-starts", "long", "barrier"];
    config.check = names.map((name, i) => ({
      name,
      path: ".",
      role: "lint",
      command: [process.execPath, "order.cjs", name, String(i + 1)],
      parallel: name !== "barrier",
      requires_setup: false,
    }));
    save();
    writeFileSync(
      join(root, "order.cjs"),
      `
    const fs=require("node:fs");
    const [name,n]=process.argv.slice(2);
    (async () => {
      if(name==="long") fs.writeFileSync("long-started","");
      if(name==="short-waits-for-long") {
        for(let i=0; i<150 && !fs.existsSync("long-started"); i++) await new Promise(r=>setTimeout(r,20));
        if(!fs.existsSync("long-started")) process.exit(11);
      }
      if(name==="short-runs-after-long-starts" && !fs.existsSync("long-started")) process.exit(12);
      if(name==="barrier" && fs.readFileSync("done","utf8").trim().split("\\n").length!==3) process.exit(13);
      fs.appendFileSync("done",name+"\\n");
      console.log("WORKBENCH_CHECK_DETAIL\\t"+JSON.stringify({version:1,kind:"worker-count",workers:Number(n)}));
    })().catch(e=>{console.error(e);process.exitCode=1});
  `,
    );
    const checks = readChecks(root);
    const plan = planChecks(root, checks);
    const storage = buildStorageSettings(root).root;
    const timing = checkTimings(storage, root, plan, 2);
    const seed = new CheckReport("fixture", plan).result;
    seed.status = "passed";
    for (const c of seed.checks) {
      c.status = "passed";
      c.durationMs = c.name === "long" ? 100 : 1;
    }
    timing.record(seed);
    const bounded = checks.map((c) => ({ ...c, maxWorkers: 2 }));
    expect(
      checkTimings(storage, root, planChecks(root, bounded), 2).estimate(required(bounded[0], "missing bounded check")),
    ).toBeUndefined();
    expect(inspectBuildCache(root).entries.some((entry) => entry.kind === "checks")).toBe(true);
    const runs: CheckRunResult[] = [];
    await runChecks(root, { stage: "commit", cache: false }, undefined, (r) => runs.push(r));
    expect(readFileSync(join(root, "done"), "utf8").trim().split("\n").at(-1)).toBe("barrier");
    expect(runs.flatMap((r) => r.checks).map((c) => [c.name, c.details])).toEqual(
      names.map((name, i) => [name, [{ version: 1, kind: "worker-count", workers: i + 1 }]]),
    );
  },
  20_000,
);

test("measuring a single check preserves its routine timing history", async () => {
  const { root, config, save } = fixture();
  vi.stubEnv("WORKBENCH_CPU_BUDGET", "1");
  vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", root);
  config.check = [
    {
      name: "sample",
      path: ".",
      role: "lint",
      command: [process.execPath, "-e", "console.log('measured')"],
      requires_setup: false,
    },
  ];
  save();
  const checks = readChecks(root),
    check = required(checks[0], "missing check"),
    plan = planChecks(root, checks),
    storage = buildStorageSettings(root).root;
  const seed = new CheckReport("fixture", plan).result;
  seed.status = "passed";
  for (const entry of seed.checks) {
    entry.status = "passed";
    entry.durationMs = 100_000;
  }
  checkTimings(storage, root, plan, 1).record(seed);
  const latest = () => checkTimings(storage, root, plan, 1).estimate(check);
  expect(latest()).toBe(100_000);
  await runChecks(root, { checkName: check.name, measure: true });
  expect(latest()).toBe(100_000);
});

test("long repeated roots have linear completion dependencies and iterative priority", () => {
  const sessions = Array.from({ length: 5000 }, () => ({
    directory: process.cwd(),
    environment: "native",
    checks: [],
  }));
  const graph = checkGroupDependencies(process.cwd(), sessions, [], true);
  expect(graph.dependencies.flat()).toHaveLength(sessions.length - 1);
  expect(readySessionPriority(sessions, graph, () => ({ complete: 1 }))[0]).toBe(sessions.length);
});

test("admission progress cannot signal completion and only belongs to its original session", () => {
  const control = "b".repeat(32);
  const read = admissionReader(control, 2);
  const job = `WORKBENCH_JOB\t${admissionTag(control)}:`;
  expect(read(job + "2\t102\tmemory pressure")).toEqual({ step: 2, elapsed: 102, reason: "memory pressure" });
  expect(read(job + "2\t305\t")).toMatchObject({ elapsed: 305, reason: "" });
  expect(read(job + "3\t10\t")).toBeUndefined();
  expect(read(job + "1\t-3\t")).toBeUndefined();
  expect(read(job + "1\t\t")).toBeUndefined();
  expect(read(job + "1\t3\t\tmore")).toBeUndefined();
  expect(admissionReader("c".repeat(32), 2)(job + "1\t0\t")).toBeUndefined();
});
