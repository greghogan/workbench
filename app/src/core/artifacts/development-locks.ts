import { projectBuildkitResources } from "./buildkit.js";
import { existsSync, readdirSync } from "node:fs";
import {
  CacheBusy,
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
} from "../storage/cache-lock.js";
import { inspectProcessLock } from "../storage/process-lock.js";
import { offlineProfile } from "./offline-profiles.js";
import { imageOperationLabel, imageProfileLock, imageTagLockDirectory } from "./image-contract.js";
import {
  builderDirectory,
  managedStoreCleanupActivity,
  managedReleaseActivity,
  managedStoreCleanupLabel,
  imageFinalizationPrefix,
  managedStoreDirectory,
  type StoreManager,
} from "../execution/environments/managed/managed-contract.mjs";
import { userDirectory } from "../storage/storage.js";
import { readConfig } from "../projects/project-configuration.js";
import { imageQuery } from "./image-process.js";
import { records } from "../runtime/values.mjs";
import { join, sep } from "node:path";
import { ownedPath } from "../runtime/paths.js";
import { assertManagedStoreEngine } from "../storage/managed-builder-store.js";

export enum DevelopmentLock {
  Profile = "profile",
  Builder = "builder",
  Store = "store",
  Buildkit = "buildkit",
}
function directory(root: string, name: string, kind: DevelopmentLock, architecture: string): string {
  const profile = offlineProfile(root, name);
  if (kind === DevelopmentLock.Buildkit)
    return projectBuildkitResources(root, imageQuery("docker", ["info", "--format", "{{.ID}}"]).trim()).lock;
  if (kind === DevelopmentLock.Store) return managedStoreDirectory(userDirectory("cache"), profile.builder);
  return kind === DevelopmentLock.Profile
    ? imageProfileLock(root, name, architecture)
    : builderDirectory(userDirectory("cache"), root, profile.builder);
}
function storeInUse(store: StoreManager): boolean {
  assertManagedStoreEngine(store, imageQuery("docker", ["info", "--format", "{{.ID}}"]));
  const containers = imageQuery("docker", ["ps", "--all", "--quiet", "--no-trunc"]);
  if (!containers) return false;
  const ids = containers.split("\n");
  if (ids.some((id) => !/^[a-f0-9]{64}$/.test(id))) throw new Error("Invalid container inventory");
  const mounts = imageQuery("docker", ["container", "inspect", "--format", "{{json .Mounts}}", ...ids]).split("\n");
  if (mounts.length !== ids.length) throw new Error("Incomplete container mount inventory");
  const backing = managedStoreDirectory(userDirectory("cache"), store);
  const volumePrefix = `workbench-managed-${store}-`;
  return mounts.some((line) =>
    records(JSON.parse(line) ?? [], "Invalid container mount inventory").some(
      ({ Name, Source }) =>
        (typeof Name === "string" && Name.startsWith(volumePrefix)) ||
        (typeof Source === "string" && (Source === backing || Source.startsWith(backing + sep))),
    ),
  );
}

/** Recovery proves local process scopes have drained and refuses potentially active engine work. */
function recoveryBlocker(
  root: string,
  lock: ReturnType<typeof inspectCacheMetadataLock>,
  kind: DevelopmentLock,
  store?: StoreManager,
): string | undefined {
  if (lock.state !== CacheLockState.Abandoned) return `Lock ownership is ${lock.state}`;
  const activity = lock.owner.activity;
  const manager = (["nix", "guix"] as const).find(
    (builder) => activity === managedStoreCleanupActivity(userDirectory("cache"), builder),
  );
  if (activity && manager) {
    if (existsSync(activity) && !inspectProcessLock(activity).abandoned)
      return "Store cleanup processes are active or uncertain";
    try {
      if (imageQuery("docker", ["ps", "--all", "--quiet", "--filter", `label=${managedStoreCleanupLabel}=${manager}`]))
        return "Managed store cleanup container is still present";
    } catch {
      return "Store cleanup container activity could not be established";
    }
    return undefined;
  }
  const known = (readConfig(root).development?.profiles ?? [])
    .filter((profile) => profile.offline && (!store || profile.builder === store))
    .flatMap((profile) =>
      ["x64", "arm64"].map((architecture) => ({
        builder: profile.builder,
        activity: `${imageProfileLock(root, profile.name, architecture)}.activity`,
      })),
    );
  if (store) known.push({ builder: store, activity: managedReleaseActivity(userDirectory("cache"), store) });
  const preparation = known.find((entry) => entry.activity === activity);
  if (!activity || !preparation) return "Preparation has no recognized child-process ownership evidence";
  if (store) {
    if (existsSync(activity)) {
      const process = inspectProcessLock(activity);
      if (!process.abandoned || process.pid !== lock.owner.pid) return "Owned child processes are active or uncertain";
    }
    try {
      return storeInUse(store) ? `Managed ${store} store is still mounted by a Docker container` : undefined;
    } catch {
      return "Managed store container activity could not be established";
    }
  }
  if (existsSync(activity)) {
    const process = inspectProcessLock(activity);
    if (!process.abandoned || process.pid !== lock.owner.pid) return "Owned child processes are active or uncertain";
    try {
      if (preparation.builder === "native" || kind === DevelopmentLock.Buildkit || !process.resourceToken) {
        const engine = imageQuery("docker", ["info", "--format", "{{.ID}}"]).trim();
        const builder = projectBuildkitResources(root, engine);
        if (
          kind === DevelopmentLock.Profile &&
          inspectCacheMetadataLock(builder.lock).state !== CacheLockState.Unlocked
        )
          return "The checkout's BuildKit is still locked";
        if (
          kind === DevelopmentLock.Buildkit &&
          imageQuery("docker", ["ps", "--quiet", "--filter", `name=^/${builder.container}$`])
        )
          return "Stop the checkout's BuildKit container before recovering its lock";
      }
      if (!process.resourceToken) {
        const names = imageQuery("docker", ["ps", "--all", "--format", "{{.Names}}"]);
        return names.split(/\s+/).some((name) => name.startsWith("workbench-"))
          ? "Drain Workbench preparation containers before recovering this older lock"
          : undefined;
      }
      const containers = imageQuery("docker", [
        "ps",
        "--all",
        "--quiet",
        "--filter",
        `label=${imageOperationLabel}=${process.resourceToken}`,
      ]);
      const finalizers = imageQuery("docker", [
        "ps",
        "--all",
        "--quiet",
        "--filter",
        `name=^/${imageFinalizationPrefix(process.resourceToken)}`,
      ]);
      return containers || finalizers
        ? "An owned preparation container remains; remove it before retrying recovery"
        : undefined;
    } catch {
      return "Owned container activity could not be established";
    }
  }
  try {
    const names = imageQuery("docker", ["ps", "--format", "{{.Names}}"]);
    if (names.split(/\s+/).some((name) => /^(?:workbench-|buildx_buildkit_workbench-)/.test(name)))
      return "Workbench containers are running; drain and stop them before recovery";
  } catch {
    return "Container activity could not be established";
  }
  return undefined;
}
export function inspectDevelopmentLocks(root: string, name: string, architecture: string = process.arch) {
  const manager = offlineProfile(root, name).builder;
  return Object.values(DevelopmentLock)
    .filter((kind) => kind !== DevelopmentLock.Store || manager === "nix" || manager === "guix")
    .map((kind) => {
      let target: string;
      try {
        target = directory(root, name, kind, architecture);
      } catch (error) {
        if (kind !== DevelopmentLock.Buildkit) throw error;
        return {
          kind,
          path: undefined,
          digest: undefined,
          owner: undefined,
          state: CacheLockState.Uncertain,
          recoverable: false,
          reason: error instanceof Error ? error.message : "BuildKit ownership is unavailable",
        };
      }
      const lock = inspectCacheMetadataLock(target);
      const blocker = recoveryBlocker(root, lock, kind, storeManager(kind, manager));
      return { kind, ...lock, recoverable: blocker === undefined, ...(blocker ? { reason: blocker } : {}) };
    });
}

function storeManager(kind: DevelopmentLock, builder: string): StoreManager | undefined {
  return kind === DevelopmentLock.Store && (builder === "nix" || builder === "guix") ? builder : undefined;
}
/** A single profile operation may own several checkout and engine tag locks during pruning. */
function recoverNestedImageLocks(target: string, pid: number, activity: string) {
  const tags = imageTagLockDirectory();
  const profiles = join(userDirectory("cache"), "offline-profiles");
  const directories = [tags];
  if (existsSync(profiles))
    for (const name of readdirSync(profiles))
      if (/^[a-f0-9]{64}$/.test(name)) directories.push(ownedPath(profiles, name));
  for (const directory of directories) {
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory)) {
      const valid =
        directory === tags ? /^[a-f0-9]{64}\.lock$/ : /^[a-z][a-z0-9_-]*\.(?:(?:x64|arm64)\.operation|json)\.lock$/;
      if (!valid.test(file)) continue;
      const child = ownedPath(directory, file).slice(0, -".lock".length);
      if (child === target) continue;
      const lock = inspectCacheMetadataLock(child);
      if (lock.state === CacheLockState.Abandoned && lock.owner.pid === pid && lock.owner.activity === activity)
        recoverCacheMetadataLock(child, { expected: lock.digest });
    }
  }
}
export function recoverDevelopmentLock(
  root: string,
  name: string,
  kind: DevelopmentLock,
  expected: string,
  architecture: string = process.arch,
): void {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("Select the digest returned by development locks");
  const target = directory(root, name, kind, architecture);
  const store = storeManager(kind, offlineProfile(root, name).builder);
  recoverCacheMetadataLock(target, {
    expected,
    guard: () => {
      const lock = inspectCacheMetadataLock(target);
      const blocker = recoveryBlocker(root, lock, kind, store);
      if (blocker) throw new CacheBusy(blocker);
      if (
        kind === DevelopmentLock.Profile &&
        lock.state === CacheLockState.Abandoned &&
        lock.owner.activity === `${target}.activity`
      )
        recoverNestedImageLocks(target, lock.owner.pid, lock.owner.activity);
    },
  });
}

/** A new operation may recover a drained preparation with exact Docker ownership evidence. */
export function recoverAbandonedPreparation(root: string, name: string, architecture: string, digest: string) {
  const activity = `${imageProfileLock(root, name, architecture)}.activity`;
  if (!inspectProcessLock(activity).resourceToken)
    throw new CacheBusy(
      `Abandoned preparation for ${name} (${architecture}); inspect 'workbench development locks ${name} --architecture ${architecture}'.`,
    );
  recoverDevelopmentLock(root, name, DevelopmentLock.Profile, digest, architecture);
}
