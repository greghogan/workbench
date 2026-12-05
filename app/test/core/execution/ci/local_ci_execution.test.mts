import { required } from "../../../../src/core/runtime/invariants.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import * as targets from "../../../../src/core/execution/ci/ci-targets.ts";
import { runLocalCI } from "../../../../src/core/execution/ci/local-ci.ts";
import { targetPhases } from "../../../../src/core/execution/ci/support/ci-contract.mjs";
import { CIWorkspace } from "../../../../src/core/execution/ci/ci-workspace.ts";
import { readLogFile } from "../../../../src/core/storage/logs/log-storage.ts";
import type { RunReport } from "../../../../src/core/execution/ci/support/ci-results.mjs";
import { localCIFixture } from "../../../fixtures/local-ci-execution.mjs";

const { fixture } = localCIFixture();

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "real adapters exchange manifests and fresh reports while preserving the checkout and cleaning owned resources",
  async () => {
    const f = await fixture();
    const cache = join(f.slot, "test-cache");
    const buildStorage = join(f.slot, "test-storage");
    vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
    vi.stubEnv("WORKBENCH_STORAGE_ROOT", buildStorage);
    vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
    const selected = targets.ciTargets(f.root);
    const gcc: import("../../../../src/core/execution/ci/ci-targets.ts").CITarget = {
      ...required(selected[0], "First target"),
      id: "gcc",
      kind: "compatibility",
      runtime: "gcc",
      version: "16.2.0",
      roles: ["test", "sanitizers", "lto"],
      environment: "native",
      release: false,
    };
    vi.mocked(targets.ciTargets).mockReturnValue([...selected, { ...gcc, phases: targetPhases(gcc) }]);
    const before = readFileSync(join(f.root, ".git/index"));
    try {
      await runLocalCI(f.root);
    } catch (error) {
      const report = JSON.parse(readFileSync(join(f.reports(), "results.json"), "utf8")) as RunReport;
      for (const target of report.targets.filter(({ success }) => !success)) {
        const log = join(dirname(target.report), "job.log.stderr.zst");
        if (existsSync(log)) await readLogFile(log, process.stderr, true);
      }
      throw error;
    }
    expect(readFileSync(join(f.root, ".git/index"))).toEqual(before);
    expect(readFileSync(join(f.root, "draft"), "utf8")).toBe("pending input");
    expect(existsSync(join(f.slot, "active"))).toBe(false);
    const reports = f.reports();
    expect(existsSync(resolve(reports, "../checkout"))).toBe(false);
    const run = JSON.parse(
      readFileSync(join(reports, "results.json"), "utf8"),
    ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
    expect(run.errors).toEqual([]);
    expect(run.targets.map(({ success }) => success)).toEqual([true, true, true, true]);
    for (const target of run.targets) {
      const observed = JSON.parse(readFileSync(join(target.report, "coverage/fixture.json"), "utf8")) as {
        target: string;
        checkout: string;
        localCIImage: string;
        cache: string;
        buildStorage: string;
      };
      expect(observed.target).toBe(target.id);
      expect(observed.checkout).toBe(f.root);
      expect(observed.localCIImage).toContain("ubuntu:26.04@sha256:");
      expect(observed.cache).toBe(cache);
      expect(observed.buildStorage).toBe(buildStorage);
    }
    expect(f.events()).toContainEqual({ cleaned: "owned-container" });
    const compilerSteps = f
      .events()
      .filter(
        (event): event is { target: string; command: string } =>
          typeof event === "object" &&
          event !== null &&
          "target" in event &&
          event.target === "gcc" &&
          "command" in event &&
          typeof event.command === "string",
      );
    expect(
      compilerSteps
        .map(({ command }) => command)
        .filter((command) => ["tools", "image-tool-probe", "check"].includes(command)),
    ).toEqual(["tools", "image-tool-probe", "check", "check", "check"]);
    expect(existsSync(resolve(reports, "../image"))).toBe(false);
  },
);

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "job admission creates at most the configured workspace count and releases completed jobs before admitting another",
  async () => {
    const f = await fixture();
    mkdirSync(join(f.root, "workbench"));
    writeFileSync(
      join(f.root, "workbench/config.toml"),
      "schema_version = 1\n[markdown]\nwrap_width = 120\n[compatibility]\nrequired = false\n",
    );
    writeFileSync(join(f.root, "workbench/local.toml"), "[execution]\ncpus_per_job=1\nmax_jobs=1\n");
    const original = required(Object.getOwnPropertyDescriptor(CIWorkspace.prototype, "fork"), "Workspace method")
      .value as CIWorkspace["fork"];
    const seen: string[] = [];
    writeFileSync(join(f.root, "job-input"), "shared input");
    vi.spyOn(CIWorkspace.prototype, "fork").mockImplementation(async function (this: CIWorkspace, id, shareGit) {
      const directory = await original.call(this, id, shareGit);
      const input = join(directory, "job-input");
      expect(readFileSync(input, "utf8")).toBe("shared input");
      writeFileSync(input, id);
      expect(readFileSync(join(this.workspace, "job-input"), "utf8")).toBe("shared input");
      const jobs = resolve(directory, "..");
      const { readdirSync } = await import("node:fs");
      expect(readdirSync(jobs)).toHaveLength(1);
      seen.push(directory);
      return directory;
    });
    await runLocalCI(f.root);
    expect(readFileSync(join(f.root, "job-input"), "utf8")).toBe("shared input");
    expect(seen).toHaveLength(3);
    expect(seen.every((path) => !existsSync(path))).toBe(true);
    const reports = f.reports();
    const run = JSON.parse(
      readFileSync(join(reports, "results.json"), "utf8"),
    ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
    expect(
      run.targets.every((target) => target.success && existsSync(join(target.report, "coverage/fixture.json"))),
    ).toBe(true);
    expect(existsSync(join(f.slot, "active"))).toBe(false);
  },
);

test.skipIf(process.platform !== "linux" || process.arch !== "x64").each([false, true])(
  "local CI preserves independent operation results when checks fail: %s",
  async (failChecks) => {
    const f = await fixture();
    const base = required(targets.ciTargets(f.root)[0], "Fixture native target");
    const foreignCandidate = join(f.root, "unrelated-hosted-candidate");
    const foreignStore = join(f.root, "unrelated-pnpm-store");
    vi.stubEnv("WORKBENCH_CI_CANDIDATE", foreignCandidate);
    vi.stubEnv("PNPM_CONFIG_VIRTUAL_STORE_DIR", foreignStore);
    if (base.kind !== "native") throw new Error("Expected native fixture");
    const target = { ...base, release: true, integration: true };
    if (failChecks) vi.stubEnv("FIXTURE_BEHAVIOR", "checks-failure");
    vi.mocked(targets.ciTargets).mockReturnValue([{ ...target, phases: targetPhases(target) }]);
    if (failChecks) await expect(runLocalCI(f.root, { release: true })).rejects.toThrow(/Local CI failed/);
    else await runLocalCI(f.root, { release: true });
    const reports = f.reports();
    const run = JSON.parse(
      readFileSync(join(reports, "results.json"), "utf8"),
    ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
    expect(run.errors).toEqual([]);
    expect(run.targets).toHaveLength(1);
    expect(run.targets[0]?.success).toBe(!failChecks);
    const report = required(run.targets[0], "Target report").report;
    for (const operation of ["checks", "integration", "release"]) {
      const result = JSON.parse(
        readFileSync(join(report, "operations", operation, "job-results.json"), "utf8"),
      ) as import("../../../../src/core/execution/ci/support/ci-results.mjs").RunReport;
      expect(result.targets[0]?.success).toBe(operation !== "checks" || !failChecks);
    }
    const plan = JSON.parse(readFileSync(join(reports, "plan.json"), "utf8")) as {
      operations: { operation: string }[];
    };
    expect(plan.operations.map((job) => job.operation).sort()).toEqual(["checks", "integration", "release"]);
    expect(process.env.WORKBENCH_CI_CANDIDATE).toBe(foreignCandidate);
    expect(process.env.PNPM_CONFIG_VIRTUAL_STORE_DIR).toBe(foreignStore);
    expect(f.events()).not.toContainEqual(expect.objectContaining({ virtualStore: foreignStore }));
    expect(existsSync(resolve(reports, "../checkout"))).toBe(false);
    expect(
      f
        .events()
        .filter(
          (event) => typeof event === "object" && event !== null && "command" in event && event.command === "ci-checks",
        ),
    ).toHaveLength(1);
  },
);
