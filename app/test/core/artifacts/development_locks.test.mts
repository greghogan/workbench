import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir, hostname } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import {
  inspectDevelopmentLocks,
  recoverAbandonedPreparation,
  recoverDevelopmentLock,
  DevelopmentLock,
} from "../../../src/core/artifacts/development-locks.ts";
import { inspectCacheMetadataLock, CacheLockState } from "../../../src/core/storage/cache-lock.ts";
import { imageProfileLock, imageTagLock } from "../../../src/core/artifacts/image-contract.ts";
import {
  managedStoreCleanupActivity,
  managedStoreDirectory,
} from "../../../src/core/execution/environments/managed/managed-contract.mjs";
import { prepareManagedBuilderStore } from "../../../src/core/storage/managed-builder-store.ts";
const state = vi.hoisted(() => ({ directory: "", containers: "", ownedContainers: "", builder: "native", mounts: "" }));
vi.mock("../../../src/core/artifacts/buildkit.js", () => ({
  projectBuildkitResources: () => ({ lock: join(state.directory, "buildkit"), container: "buildx_buildkit_fixture" }),
}));
vi.mock("../../../src/core/artifacts/offline-profiles.js", () => ({
  offlineProfile: () => ({ builder: state.builder }),
}));
vi.mock("../../../src/core/projects/project-configuration.js", () => ({
  readConfig: () => ({ development: { profiles: [{ name: "native", builder: state.builder, offline: {} }] } }),
}));
vi.mock("../../../src/core/artifacts/image-process.js", () => ({
  imageQuery: (_command: string, args: string[]) => {
    if (args[0] === "info") return "fixture-docker";
    if (args[0] === "container") return state.mounts;
    if (args.includes("--no-trunc")) return state.mounts ? "a".repeat(64) : "";
    if (
      args.some(
        (arg) =>
          arg.startsWith("label=org.workbench.preparation-operation=") || arg.startsWith("name=^/workbench-finalize-"),
      )
    )
      return state.ownedContainers;
    return state.containers;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  if (state.directory) rmSync(state.directory, { recursive: true, force: true });
});
function fixture(architecture: string = process.arch) {
  state.directory = mkdtempSync(join(tmpdir(), "workbench-lock-recovery-"));
  state.containers = "";
  state.ownedContainers = "";
  state.builder = "native";
  state.mounts = "";
  vi.stubEnv("WORKBENCH_CACHE_HOME", state.directory);
  const target = imageProfileLock("/fixture", "native", architecture),
    lock = `${target}.lock`,
    activity = `${target}.activity`;
  mkdirSync(lock, { recursive: true });
  const owner = { pid: 12345, host: hostname(), token: randomUUID(), started: "2026-01-01T00:00:00Z", activity };
  writeFileSync(join(lock, "owner.json"), JSON.stringify(owner));
  vi.spyOn(process, "kill").mockImplementation((pid) => {
    if (pid === 12345) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    return true;
  });
  return { target, lock, activity, owner };
}
test("inspected dead preparation ownership can recover only its exact reviewed lock", () => {
  const f = fixture();
  const inspected = inspectDevelopmentLocks("/fixture", "native")[0];
  expect(inspected?.recoverable).toBe(true);
  if (!inspected?.digest) throw new Error("Missing lock digest");
  expect(() => {
    recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, "a".repeat(64));
  }).toThrow(/changed since inspection/);
  expect(existsSync(f.lock)).toBe(true);
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, inspected.digest);
  expect(inspectCacheMetadataLock(f.target).state).toBe(CacheLockState.Unlocked);
});

test("recovering a profile releases only tag locks abandoned by the same operation", () => {
  const f = fixture();
  const first = imageTagLock("fixture:owned");
  const other = imageTagLock("fixture:other");
  for (const [path, owner] of [
    [first, f.owner],
    [other, { ...f.owner, activity: `${f.activity}-other` }],
  ] as const) {
    mkdirSync(`${path}.lock`, { recursive: true });
    writeFileSync(join(`${path}.lock`, "owner.json"), JSON.stringify(owner));
  }
  const lock = inspectDevelopmentLocks("/fixture", "native")[0];
  if (!lock?.digest) throw new Error("Missing lock digest");
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, lock.digest);
  expect(existsSync(`${first}.lock`)).toBe(false);
  expect(existsSync(`${other}.lock`)).toBe(true);
});

test("an emulated build is recovered through its own operation lock", () => {
  const architecture = process.arch === "arm64" ? "x64" : "arm64";
  const f = fixture(architecture);
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.state).toBe(CacheLockState.Unlocked);
  const lock = inspectDevelopmentLocks("/fixture", "native", architecture)[0];
  expect(lock?.recoverable).toBe(true);
  if (!lock?.digest) throw new Error("Missing emulated build lock digest");
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, lock.digest, architecture);
  expect(inspectCacheMetadataLock(f.target).state).toBe(CacheLockState.Unlocked);
});

test("a drained labeled preparation can recover while another checkout has running containers", () => {
  const { activity, owner } = fixture();
  mkdirSync(activity);
  writeFileSync(
    join(activity, "owner.json"),
    JSON.stringify({
      version: 1,
      pid: 12345,
      host: hostname(),
      token: randomUUID(),
      launching: false,
      children: [],
      dockerPreparation: true,
    }),
  );
  state.containers = "workbench-builder-for-another-checkout";
  state.ownedContainers = "the-interrupted-build";
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.recoverable).toBe(false);
  state.ownedContainers = "";
  const buildkit = join(state.directory, "buildkit.lock");
  mkdirSync(buildkit);
  writeFileSync(join(buildkit, "owner.json"), JSON.stringify(owner));
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.reason).toMatch(/BuildKit is still locked/);
  rmSync(buildkit, { recursive: true });
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.recoverable).toBe(true);
});
test("surviving children, containers, foreign hosts and incomplete ownership prevent recovery", () => {
  const f = fixture();
  const check = () => {
    const inspected = inspectDevelopmentLocks("/fixture", "native")[0];
    expect(inspected?.recoverable).toBe(false);
    const digest = inspected?.digest;
    if (digest)
      expect(() => {
        recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, digest);
      }).toThrow();
    expect(existsSync(f.lock)).toBe(true);
  };
  state.containers = "workbench-builder-active";
  check();
  state.containers = "";
  mkdirSync(f.activity);
  writeFileSync(
    join(f.activity, "owner.json"),
    JSON.stringify({
      version: 1,
      pid: 12345,
      host: hostname(),
      token: randomUUID(),
      launching: false,
      children: [{ pid: 23456, group: false }],
    }),
  );
  check();
  rmSync(f.activity, { recursive: true });
  writeFileSync(join(f.lock, "owner.json"), JSON.stringify({ ...f.owner, host: "another-host" }));
  check();
  writeFileSync(join(f.lock, "owner.json"), JSON.stringify({ ...f.owner, activity: undefined }));
  check();
  expect(readFileSync(join(f.lock, "owner.json"), "utf8")).not.toContain("activity");
});

test("an unlabeled dead preparation stops automatic recovery and permits inspected recovery once containers drain", () => {
  const f = fixture();
  mkdirSync(f.activity);
  writeFileSync(
    join(f.activity, "owner.json"),
    JSON.stringify({ ...f.owner, version: 1, launching: false, children: [] }),
  );
  state.containers = "workbench-offline-interrupted";
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.recoverable).toBe(false);
  state.containers = "";
  const inspected = inspectDevelopmentLocks("/fixture", "native")[0];
  expect(inspected?.recoverable).toBe(true);
  if (!inspected?.digest) throw new Error("Missing lock digest");
  const digest = inspected.digest;
  expect(() => {
    recoverAbandonedPreparation("/fixture", "native", process.arch, digest);
  }).toThrow(/inspect 'workbench development locks/);
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, digest);
  expect(existsSync(f.lock)).toBe(false);
});

test("BuildKit recovery resolves its engine-bound lock without touching the managed-builder lock", () => {
  const f = fixture();
  const buildkit = join(state.directory, "buildkit.lock");
  mkdirSync(buildkit);
  writeFileSync(join(buildkit, "owner.json"), JSON.stringify(f.owner));
  const lock = inspectDevelopmentLocks("/fixture", "native").find((entry) => entry.kind === DevelopmentLock.Buildkit);
  const digest = lock?.digest;
  if (!digest) throw new Error("Missing inspected BuildKit digest");
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Buildkit, digest);
  expect(existsSync(buildkit)).toBe(false);
  expect(existsSync(f.lock)).toBe(true);
});

test("managed preparation recovery preserves a mounted store and ignores unrelated Docker builders", () => {
  const f = fixture();
  state.builder = "nix";
  const store = managedStoreDirectory(state.directory, "nix");
  mkdirSync(`${store}.lock`, { recursive: true });
  writeFileSync(join(`${store}.lock`, "owner.json"), JSON.stringify(f.owner));
  mkdirSync(f.activity);
  writeFileSync(
    join(f.activity, "owner.json"),
    JSON.stringify({ ...f.owner, version: 1, launching: false, children: [] }),
  );
  state.mounts = JSON.stringify([{ Name: "workbench-managed-nix-key-store" }]);
  const inspection = () =>
    inspectDevelopmentLocks("/fixture", "native").find((entry) => entry.kind === DevelopmentLock.Store);
  const digest = inspection()?.digest;
  if (!digest) throw new Error("Missing managed store lock digest");
  expect(inspection()).toMatchObject({ recoverable: false, reason: /still mounted/ });
  expect(() => {
    recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Store, digest);
  }).toThrow(/still mounted/);
  state.mounts = JSON.stringify([{ Name: "buildx_buildkit_separate_state" }]);
  const key = "f".repeat(24);
  const generation = join(store, key);
  mkdirSync(generation, { recursive: true });
  const owner = join(generation, ".workbench-store.json");
  writeFileSync(owner, JSON.stringify({ version: 1, builder: "nix", key, engine: "old-docker" }));
  expect(inspection()).toMatchObject({ recoverable: false, reason: /could not be established/ });
  writeFileSync(owner, JSON.stringify({ version: 1, builder: "nix", key, engine: "fixture-docker" }));
  expect(inspection()?.recoverable).toBe(true);
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Store, digest);
  expect(inspectCacheMetadataLock(store).state).toBe(CacheLockState.Unlocked);
  expect(existsSync(f.activity)).toBe(true);
});

test("abandoned cleanup locks require both drained owned processes and absent Docker containers", async () => {
  const f = fixture();
  const activity = managedStoreCleanupActivity(state.directory, "nix");
  writeFileSync(join(f.lock, "owner.json"), JSON.stringify({ ...f.owner, activity }));
  mkdirSync(activity, { recursive: true });
  const processReceipt = {
    version: 1,
    pid: f.owner.pid,
    host: f.owner.host,
    token: f.owner.token,
    launching: false,
    children: [{ pid: 23456, group: false }],
  };
  const activityFile = join(activity, "owner.json");
  writeFileSync(activityFile, JSON.stringify(processReceipt));
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.recoverable).toBe(false);
  await expect(prepareManagedBuilderStore("nix", `sha256:${"a".repeat(64)}`)).rejects.toThrow(
    /cleanup is active or needs recovery/,
  );
  writeFileSync(activityFile, JSON.stringify({ ...processReceipt, children: [] }));
  state.containers = "cleanup-container";
  expect(inspectDevelopmentLocks("/fixture", "native")[0]?.recoverable).toBe(false);
  state.containers = "";
  const lock = inspectDevelopmentLocks("/fixture", "native")[0];
  if (!lock?.digest) throw new Error("Missing inspected profile digest");
  expect(lock.recoverable).toBe(true);
  recoverDevelopmentLock("/fixture", "native", DevelopmentLock.Profile, lock.digest);
  expect(inspectCacheMetadataLock(f.target).state).toBe(CacheLockState.Unlocked);
});
