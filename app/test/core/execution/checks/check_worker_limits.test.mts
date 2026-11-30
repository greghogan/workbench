import { availableParallelism } from "node:os";
import { join, resolve } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { expect, test, vi } from "vitest";
import { stageFixtures } from "../../../fixtures/check-stages.mjs";
import { inspectChecks } from "../../../../src/core/execution/checks/checks.ts";

const fixture = stageFixtures();

test.runIf(availableParallelism() >= 2)(
  "named checks keep setup and use temporary, local, then project worker limits",
  () => {
    const { root, config, save, events } = fixture();
    const distribution = resolve(import.meta.dirname, "../../../../..");
    config.check = [
      { name: "Setup", role: "setup", path: ".", command: [process.execPath, "step.cjs", "setup"] },
      {
        name: "Fixture lint",
        role: "lint",
        path: ".",
        command: [process.execPath, "sample.cjs"],
        requires_setup: true,
        max_workers: 1,
      },
    ];
    save();
    writeFileSync(
      join(root, "sample.cjs"),
      `const fs = require("node:fs");
       if (fs.readFileSync("dependency", "utf8") !== "ready") process.exit(9);
       if ([process.env.GOFLAGS, process.env.NIX_CONFIG].some(v => v?.includes("tske-sentinel"))) process.exit(8);
       fs.appendFileSync("events", process.env.WORKBENCH_CPU_BUDGET + "\\n");`,
    );
    const git = spawnSync("git", ["init", "-q"], { cwd: root, encoding: "utf8" });
    expect(git.status, git.stderr).toBe(0);
    vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", root);
    vi.stubEnv("WORKBENCH_CPUS", "2");
    vi.stubEnv("WORKBENCH_CPU_BUDGET", "2");
    vi.stubEnv("GOFLAGS", "-tags=tske-sentinel");
    vi.stubEnv("NIX_CONFIG", "# tske-sentinel");
    const selection = { checkName: "Fixture lint" };
    expect(inspectChecks(root, selection).selected).toMatchObject([
      { name: "Setup" },
      { name: "Fixture lint", maxWorkers: 1, workerLimitSource: "project" },
    ]);
    writeFileSync(join(root, "workbench/local.toml"), '[execution.check_workers]\n"Fixture lint" = 2\n');
    expect(inspectChecks(root, selection).selected).toMatchObject([
      { name: "Setup" },
      { name: "Fixture lint", maxWorkers: 2, workerLimitSource: "checkout" },
    ]);
    expect(inspectChecks(root, { ...selection, maxWorkers: 32 }).selected).toMatchObject([
      { name: "Setup" },
      { name: "Fixture lint", maxWorkers: 2, workerLimitSource: "invocation" },
    ]);
    const report = join(root, "measurement.json");
    const outcome = spawnSync(
      process.execPath,
      [
        join(distribution, "bin/workbench.mjs"),
        "check",
        root,
        "--check",
        "Fixture lint",
        "--max-workers",
        "1",
        "--measure",
        "--report",
        report,
      ],
      { cwd: root, encoding: "utf8", timeout: 15_000, env: process.env },
    );
    expect(outcome.status, outcome.error?.message ?? outcome.stdout + outcome.stderr).toBe(0);
    expect(events()).toEqual(["setup", "1"]);
    expect(JSON.parse(readFileSync(report, "utf8"))).toMatchObject({
      success: true,
      runs: [
        {
          checks: [
            { name: "Setup" },
            { name: "Fixture lint", details: [{ kind: "measurement", workerCeiling: 1, cpuBudget: 2 }] },
          ],
        },
      ],
    });
    const measured = JSON.parse(readFileSync(report, "utf8")) as { phases: { name: string }[] };
    expect(measured.phases.map((phase) => phase.name)).not.toContain("Cache maintenance");
  },
  20_000,
);
