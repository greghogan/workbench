import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { readChecks } from "../../../../src/core/execution/checks/check-configuration.ts";
import {
  boundedWorkerCommand,
  nativeWorkerLimit,
  workerTool,
} from "../../../../src/core/execution/checks/native-worker-tools.ts";
import { unixWorkerFifoSupported } from "../../../../src/core/execution/checks/unix-jobserver-protocol.ts";
import { stageFixtures } from "../../../fixtures/check-stages.mjs";

const fixture = stageFixtures();

test.runIf(unixWorkerFifoSupported)("explicit GNU Make parallelism keeps command-only admission", async () => {
  const { root, config, save } = fixture();
  config.check.push({ name: "Make build", role: "build", path: ".", command: ["make", "-kj2", "all"] });
  save();
  const configured = readChecks(root).find(({ name }) => name === "Make build");
  if (!configured) throw new Error("Missing Make build fixture");
  expect(workerTool(configured)).toBeUndefined();

  const bin = mkdtempSync(join(tmpdir(), "workbench-worker-tools-"));
  try {
    writeFileSync(join(bin, "make"), '#!/bin/sh\nprintf "GNU Make 4.4\\n"\n', { mode: 0o700 });
    const env = { PATH: bin, WORKBENCH_CPU_BUDGET: "1" };
    expect(await nativeWorkerLimit("make", env, root)).toBe(1);
    expect(await nativeWorkerLimit("make", { ...env, GNUMAKEFLAGS: "--jobs=2" }, root)).toBeUndefined();
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

test.each(["make", "ninja"])("direct %s uses the worker ceiling when running without a jobserver", (tool) => {
  const { root, config, save } = fixture();
  config.check = [
    { name: "Bounded build", role: "build", path: ".", command: [tool, "all"], max_workers: 2 },
    { name: "Conflicting build", role: "build", path: ".", command: [tool, "-j8", "all"], max_workers: 2 },
  ];
  save();
  const [bounded, conflicting] = readChecks(root);
  if (!bounded || !conflicting) throw new Error("Missing build fixtures");
  expect(workerTool(bounded)).toBe(tool);
  expect(boundedWorkerCommand(bounded, [`/toolchain/bin/${tool}`, "all"], 2, {})).toEqual([
    `/toolchain/bin/${tool}`,
    "-j",
    "2",
    "all",
  ]);
  expect(boundedWorkerCommand(bounded, bounded.command, 2, { MAKEFLAGS: "-j --jobserver-auth=fifo:/pool" })).toEqual(
    bounded.command,
  );
  expect(workerTool(conflicting)).toBeUndefined();
  expect(() => boundedWorkerCommand(conflicting, conflicting.command, 2, {})).toThrow("passes a parallelism flag");
});
