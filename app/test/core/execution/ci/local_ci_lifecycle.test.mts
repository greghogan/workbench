import { required } from "../../../../src/core/runtime/invariants.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { runLocalCI } from "../../../../src/core/execution/ci/local-ci.ts";
import { CIWorkspace } from "../../../../src/core/execution/ci/ci-workspace.ts";
import { localCIFixture } from "../../../fixtures/local-ci-execution.mjs";
import type { CILifecycle } from "../../../../src/core/execution/ci/support/ci-lifecycle.mjs";

const { fixture } = localCIFixture();

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "interruption during preparation cleans the partial run without admitting jobs and restores signal handlers",
  async () => {
    const f = await fixture();
    const counts = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const snapshot = required(Object.getOwnPropertyDescriptor(CIWorkspace.prototype, "snapshot"), "Workspace method")
      .value as CIWorkspace["snapshot"];
    vi.spyOn(CIWorkspace.prototype, "snapshot").mockImplementation(async function (this: CIWorkspace, lifecycle) {
      expect(process.listenerCount("SIGINT")).toBe(required(counts[0], "Expected fixture value: counts[0]") + 1);
      const trees = await snapshot.call(this, lifecycle);
      lifecycle.interrupted = true;
      return trees;
    });
    await expect(runLocalCI(f.root)).rejects.toThrow(/Local CI failed/);
    const reports = f.reports();
    const run = JSON.parse(
      readFileSync(join(reports, "results.json"), "utf8"),
    ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
    expect(run.targets.every((target) => target.started === undefined)).toBe(true);
    expect(run.errors).toEqual([
      { phase: "interruption", message: expect.stringContaining("active mutations") as unknown },
    ]);
    expect(existsSync(resolve(reports, "../checkout"))).toBe(false);
    expect(existsSync(join(f.slot, "active"))).toBe(false);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(counts);
  },
);

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "active and abandoned workspaces are preserved",
  async () => {
    const f = await fixture();
    mkdirSync(join(f.slot, "active"), { recursive: true, mode: 0o700 });
    await expect(runLocalCI(f.root)).rejects.toThrow(/busy or needs recovery/);
    expect(existsSync(join(f.slot, "active"))).toBe(true);
    rmSync(join(f.slot, "active"), { recursive: true });
    const previous = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
    expect(previous.status).toBe(0);
    mkdirSync(join(f.slot, "active"));
    writeFileSync(
      join(f.slot, "active/owner.json"),
      JSON.stringify({
        version: 1,
        host: hostname(),
        pid: previous.pid,
        token: "old-owner",
        launching: false,
        children: [],
      }),
    );
    mkdirSync(join(f.slot, "workspace"));
    writeFileSync(join(f.slot, "workspace/user-data"), "preserve");
    const recovered = new CIWorkspace(f.root);
    const temporary = recovered.temporary;
    await expect(runLocalCI(f.root)).rejects.toThrow(/busy or needs recovery/);
    expect(await recovered.close()).toEqual([]);
    rmSync(temporary, { recursive: true });
    expect(readFileSync(join(f.slot, "workspace/user-data"), "utf8")).toBe("preserve");
    expect(existsSync(join(f.slot, "active"))).toBe(false);
  },
);

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "the shutdown scope remains active through final cleanup and records an interruption without losing completed outcomes",
  async () => {
    const f = await fixture();
    const counts = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    let lifecycle: CILifecycle;
    const snapshot = required(Object.getOwnPropertyDescriptor(CIWorkspace.prototype, "snapshot"), "Workspace method")
      .value as CIWorkspace["snapshot"];
    const close = required(Object.getOwnPropertyDescriptor(CIWorkspace.prototype, "close"), "Workspace method")
      .value as CIWorkspace["close"];
    vi.spyOn(CIWorkspace.prototype, "snapshot").mockImplementation(async function (this: CIWorkspace, scope) {
      lifecycle = scope;
      return snapshot.call(this, scope);
    });
    vi.spyOn(CIWorkspace.prototype, "close").mockImplementation(async function (this: CIWorkspace) {
      expect(process.listenerCount("SIGTERM")).toBe(required(counts[1], "Expected fixture value: counts[1]") + 1);
      lifecycle.interrupted = true;
      return close.call(this);
    });
    await expect(runLocalCI(f.root)).rejects.toThrow(/Local CI failed/);
    const run = JSON.parse(
      readFileSync(join(f.reports(), "results.json"), "utf8"),
    ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
    expect(run.targets.every((target) => target.success)).toBe(true);
    expect(run.errors).toEqual([
      { phase: "interruption", message: expect.stringContaining("active mutations") as unknown },
    ]);
    expect(existsSync(join(f.slot, "active"))).toBe(false);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(counts);
  },
);

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "recovery cleans receipted workspaces and their containers while preserving reports and unowned paths",
  async () => {
    const f = await fixture();
    const abandoned = new CIWorkspace(f.root);
    const retained = join(abandoned.reports, "keep.txt");
    writeFileSync(retained, "retained results");
    mkdirSync(join(abandoned.temporary, "checkout/jobs", "a".repeat(24)), { recursive: true });
    abandoned.owner.release();
    const unowned = mkdtempSync(join(tmpdir(), "workbench-ci-reports-"));
    const unownedReceipt = join(f.slot, "runs", basename(unowned));
    mkdirSync(join(unowned, "checkout"));
    writeFileSync(unownedReceipt, "malformed receipt");
    try {
      await runLocalCI(f.root);
      f.reports();
      expect(existsSync(join(abandoned.temporary, "checkout"))).toBe(false);
      expect(readFileSync(retained, "utf8")).toBe("retained results");
      expect(existsSync(join(f.slot, "runs", basename(abandoned.temporary)))).toBe(false);
      expect(f.events()).toContainEqual({ cleaned: "owned-container" });
      expect(existsSync(join(unowned, "checkout"))).toBe(true);
      expect(readFileSync(unownedReceipt, "utf8")).toBe("malformed receipt");
    } finally {
      rmSync(unowned, { recursive: true, force: true });
      rmSync(abandoned.temporary, { recursive: true, force: true });
    }
  },
);
