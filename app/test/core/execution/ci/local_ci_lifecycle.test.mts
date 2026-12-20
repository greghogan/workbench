import { acquireProcessLock } from "../../../../src/core/storage/process-lock.js";
import { required } from "../../../../src/core/runtime/invariants.ts";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { hostname, tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { runLocalCI } from "../../../../src/core/execution/ci/local-ci.ts";
import {
  CIWorkspace,
  withCIJobOwner,
  linkedCIJobGitDirectory,
  markCIDependencies,
  privateCIJobObjects,
} from "../../../../src/core/execution/ci/ci-workspace.ts";
import { localCIFixture } from "../../../fixtures/local-ci-execution.mjs";
import {
  CILifecycle,
  ciProcessOwner,
  withCIProcessOwner,
} from "../../../../src/core/execution/ci/support/ci-lifecycle.mjs";
import { nativeCISeed, withNativeCIInputs } from "../../../../src/core/artifacts/prepared-ci-inputs.ts";

const { fixture } = localCIFixture();

test("local CI releases a prepared job while another job is starting", async () => {
  const { root } = await fixture();
  // Local Docker rehearsals require POSIX ownership. On Windows exercise the
  // same per-job lock and async owner handoff with a disposable job directory.
  if (process.platform === "win32") {
    const parent = required(acquireProcessLock(join(root, "parent"), true), "Missing parent lock");
    const workspace = join(root, "checkout", "jobs", "candidate");
    mkdirSync(workspace, { recursive: true });
    vi.stubEnv("WORKBENCH_LOCAL_CI_WORKSPACE", workspace);
    try {
      parent.beforeSpawn();
      await withCIProcessOwner(parent, () =>
        withCIJobOwner(workspace, () => {
          expect(ciProcessOwner()).toBeDefined();
          expect(ciProcessOwner()).not.toBe(parent);
          return Promise.resolve();
        }),
      );
      expect(existsSync(join(root, "owners", "candidate"))).toBe(false);
      expect(() => {
        parent.assertIdle();
      }).toThrow(/owned processes may still be active/i);
    } finally {
      parent.spawned(undefined, false);
      parent.release();
    }
    return;
  }
  const lifecycle = new CILifecycle();
  const run = new CIWorkspace(root);
  try {
    await run.snapshot(lifecycle);
    run.owner.beforeSpawn();
    try {
      const candidate = await withCIProcessOwner(run.owner, () =>
        run.prepareJob("candidate", (workspace) => {
          expect(ciProcessOwner()).toBeDefined();
          expect(ciProcessOwner()).not.toBe(run.owner);
          expect(existsSync(workspace)).toBe(true);
          return Promise.resolve(workspace);
        }),
      );
      expect(existsSync(candidate)).toBe(false);
      expect(() => {
        run.owner.assertIdle();
      }).toThrow(/owned processes may still be active/i);
    } finally {
      run.owner.spawned(undefined, false);
    }
  } finally {
    lifecycle.close();
    expect(await run.close()).toEqual([]);
  }
});

test("local CI shares verified vcpkg tools read-only and gives each job a private download cache", async () => {
  const { root } = await fixture();
  const storage = join(root, "storage");
  vi.stubEnv("WORKBENCH_STORAGE_ROOT", storage);
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
  const image = `sha256:${"a".repeat(64)}`;
  const retained = nativeCISeed(root, ".", image, "b".repeat(24));
  const mount = (mounts: { source: string; guest: string; readOnly?: true }[], suffix: string) =>
    required(
      mounts.find(({ guest }) => guest.endsWith(suffix)),
      `Dependency mount ${suffix}`,
    );
  let acquisitions = 0;
  const run = (scratch: string, selection = retained) =>
    withNativeCIInputs(
      root,
      join(root, scratch),
      { sharesHostIdentity: true, seed: undefined, retained: selection },
      (mounts) => {
        acquisitions++;
        writeFileSync(join(mount(mounts, "/toolchains/kotlin-native").source, ".prepared"), "verified");
        expect(mount(mounts, "/toolchains/vcpkg").readOnly).toBeUndefined();
        writeFileSync(join(mount(mounts, "/toolchains/vcpkg").source, "port"), "verified tool");
        writeFileSync(join(mount(mounts, "/downloads").source, "package"), "verified");
        return Promise.resolve();
      },
      (mounts) => {
        expect(readFileSync(join(mount(mounts, "/toolchains/kotlin-native").source, ".prepared"), "utf8")).toBe(
          "verified",
        );
        const toolchain = mount(mounts, "/toolchains/vcpkg");
        expect(toolchain).toMatchObject({
          source: join(selection.dependencies, "inputs/toolchains/vcpkg"),
          readOnly: true,
        });
        expect(existsSync(join(root, scratch, "inputs/toolchains/vcpkg"))).toBe(false);
        expect(readFileSync(join(toolchain.source, "port"), "utf8")).toBe("verified tool");
        const payload = join(mount(mounts, "/downloads").source, "package");
        expect(readFileSync(payload, "utf8")).toBe("verified");
        writeFileSync(payload, "private edit");
        return Promise.resolve();
      },
    );
  await run("first");
  await run("second");
  expect(acquisitions).toBe(1);
  await run("third", nativeCISeed(root, ".", image, "c".repeat(24)));
  expect(acquisitions).toBe(2);
});

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "linked local CI jobs share a scratch repository and keep independent indexes",
  async () => {
    vi.stubEnv("WORKBENCH_CI_GIT_LAYOUT", "linked");
    const f = await fixture();
    const storage = mkdtempSync(join(tmpdir(), "workbench-ci-storage-"));
    vi.stubEnv("WORKBENCH_STORAGE_ROOT", storage);
    vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
    const lifecycle = new CILifecycle();
    const run = new CIWorkspace(f.root);
    const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    try {
      expect(run.temporary.startsWith(join(storage, "local-ci") + "/")).toBe(true);
      await run.snapshot(lifecycle);
      const first = await run.fork("first", "linked");
      const second = await run.fork("second", "linked");
      vi.stubEnv("WORKBENCH_LOCAL_CI_WORKSPACE", second);
      expect(required(run.sharedGitDirectory(first), "Missing shared Git directory")).toBe(
        git(second, "rev-parse", "--path-format=absolute", "--git-common-dir"),
      );
      expect(linkedCIJobGitDirectory(second)).toBe(run.sharedGitDirectory(first));
      expect(privateCIJobObjects(second)).toBeUndefined();
      expect(linkedCIJobGitDirectory(first)).toBeUndefined();
      writeFileSync(join(first, "draft"), "first job");
      git(first, "add", "draft");
      expect(git(second, "show", ":draft")).toBe("pending input");
      expect(await run.release("first")).toEqual([]);
      expect(git(second, "show", "HEAD:draft")).toBe("pending input");
    } finally {
      try {
        expect(await run.close()).toEqual([]);
      } finally {
        lifecycle.close();
        rmSync(storage, { recursive: true, force: true });
      }
    }
  },
);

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
      lifecycle.interrupt();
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
      lifecycle.interrupt();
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
    await abandoned.recordDockerDaemon();
    const retained = join(abandoned.reports, "keep.txt");
    writeFileSync(retained, "retained results");
    const job = join(abandoned.temporary, "checkout/jobs", "a".repeat(24));
    mkdirSync(join(job, ".."), { recursive: true });
    const modules = join(abandoned.temporary, "checkout/prepared-inputs/go-mod");
    mkdirSync(modules, { recursive: true });
    writeFileSync(join(modules, "prepared"), "retained dependency");
    chmodSync(modules, 0o500);
    vi.stubEnv("WORKBENCH_LOCAL_CI_WORKSPACE", job);
    vi.stubEnv("FIXTURE_ABANDONED_JOB", job);
    markCIDependencies(job);
    vi.stubEnv("WORKBENCH_LOCAL_CI_WORKSPACE", undefined);
    abandoned.owner.release();
    // Recovery must continue to find persistent scratch when a new invocation uses a different TMPDIR.
    vi.stubEnv("TMPDIR", f.root);
    const mismatched = new CIWorkspace(f.root);
    vi.stubEnv("FIXTURE_DOCKER_DAEMON", "other-daemon");
    try {
      await expect(mismatched.recover()).rejects.toThrow(/Could not recover local CI scratch/);
      expect(f.events()).toEqual([]);
    } finally {
      vi.stubEnv("FIXTURE_DOCKER_DAEMON", undefined);
      await mismatched.close();
      rmSync(mismatched.temporary, { recursive: true, force: true });
    }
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
      expect(f.events()).toContainEqual({ cleaned: `workbench-offline:ci-dependencies-${"c".repeat(36)}` });
      expect(f.events()).toContainEqual({ cleaned: `workbench-ci-dependencies-${"c".repeat(36)}` });
      expect(existsSync(join(unowned, "checkout"))).toBe(true);
      expect(readFileSync(unownedReceipt, "utf8")).toBe("malformed receipt");
    } finally {
      rmSync(unowned, { recursive: true, force: true });
      rmSync(abandoned.temporary, { recursive: true, force: true });
    }
  },
);
