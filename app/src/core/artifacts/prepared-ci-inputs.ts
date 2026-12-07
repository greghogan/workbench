import { randomUUID } from "node:crypto";
import { constants, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { clearCIDependencies, markCIDependencies } from "../execution/ci/ci-workspace.js";
import { executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { removeOwnedTreeAsync } from "../runtime/owned-scratch.mjs";
import { withCacheLock } from "../storage/cache-lock.js";
import { recordCIPhase, type CIPhaseTiming } from "../execution/ci/support/ci-results.mjs";
import {
  buildStorageRoots,
  buildStorageSettings,
  prepareBuildDependencies,
  withBuildUse,
  type BuildIdentity,
} from "./builds.js";
import { recoverCacheAssetLock, recoverCacheDestination, withCacheInstallation } from "../storage/cache-operations.js";
import { recordResultTools } from "../toolchains/tool-references.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { ownedPath } from "../runtime/paths.js";
import { preparedDependencyPaths } from "./dependency-inventory.js";

export function nativeCISeed(checkout: string, root: string, image: string, fingerprint: string) {
  const storageRoot = buildStorageSettings(checkout).root;
  const identity: BuildIdentity = {
    checkout,
    root,
    environment: "native",
    fingerprint,
    localCI: { image, target: "dependency preparation" },
  };
  const dependencies = join(buildStorageRoots(storageRoot, identity).dependencyRoots, `native-${fingerprint}`);
  return { storageRoot, identity, dependencies };
}

export interface NativeDependencyMount {
  type: "bind" | "volume";
  source: string;
  guest: string;
  readOnly?: true;
}

const vcpkgToolchainPath = "toolchains/vcpkg";
const nativeDependencyPaths = preparedDependencyPaths(false);

function bindNativeDependencies(directory: string, retained?: string): NativeDependencyMount[] {
  return dependencyMounts(directory, nativeDependencyPaths, (path) =>
    retained !== undefined && path === vcpkgToolchainPath ? retained : undefined,
  );
}

function dependencyMounts(
  directory: string,
  paths: readonly string[],
  readOnlyDirectory: (path: string) => string | undefined,
): NativeDependencyMount[] {
  return paths.map((path) => {
    const sourceRoot = readOnlyDirectory(path);
    const source = ownedPath(sourceRoot ?? directory, path);
    const readOnly = sourceRoot !== undefined;
    if (!readOnly) mkdirSync(source, { recursive: true });
    else if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory())
      throw new InvalidInput(`Host dependency cache is missing ${path}; run workbench prepare for this profile`);
    return { type: "bind", source, guest: `/opt/workbench/cache/${path}`, ...(readOnly ? { readOnly: true } : {}) };
  });
}

export function devcontainerDependencyMounts(directory: string, readOnly: boolean, managed: boolean) {
  return dependencyMounts(directory, preparedDependencyPaths(managed), () => (readOnly ? directory : undefined));
}

/** Share the verified vcpkg checkout and give each consumer private writable package caches. */
export async function withNativeCIInputs(
  root: string,
  scratch: string,
  options: {
    sharesHostIdentity: boolean;
    seed: string | undefined;
    retained?: ReturnType<typeof nativeCISeed> | undefined;
    timings?: CIPhaseTiming[] | undefined;
  },
  acquire: (mounts: NativeDependencyMount[]) => Promise<void>,
  use: (mounts: NativeDependencyMount[]) => Promise<void>,
): Promise<void> {
  const privateInputs = join(scratch, "inputs");
  const { seed, sharesHostIdentity, retained, timings = [] } = options;
  const materialize = (source: string, sharedToolchain?: string) => {
    const started = performance.now();
    try {
      // This runs in the CI job process. Synchronous traversal avoids a thread-pool handoff per file.
      cpSync(source, privateInputs, {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        verbatimSymlinks: true,
        ...(sharedToolchain && { filter: (path: string) => path !== sharedToolchain }),
      });
    } finally {
      recordCIPhase(timings, "materialize native dependency cache", started);
    }
  };
  if (retained) {
    await withBuildUse(retained, async () => {
      const { dependencies, identity, storageRoot } = retained;
      const prepared = join(dependencies, "inputs");
      recoverCacheAssetLock(dependencies);
      await withCacheLock(dependencies, async () => {
        prepareBuildDependencies(retained);
        await recoverCacheDestination(prepared);
        const entry = lstatSync(prepared, { throwIfNoEntry: false });
        if (entry && !entry.isDirectory()) throw new InvalidInput("Invalid retained native dependency cache");
        if (!entry) {
          await withCacheInstallation(prepared, true, async (staging) => {
            await acquire(bindNativeDependencies(staging));
            renameSync(staging, prepared);
          });
        }
        materialize(prepared, join(prepared, vcpkgToolchainPath));
        recordResultTools({
          directory: dependencies,
          storageRoot,
          identity,
          kind: "dependencies",
          tools: [],
          verifiedAt: new Date().toISOString(),
        });
      });
      // Keep the shared checkout protected from pruning until the container has closed.
      await use(bindNativeDependencies(privateInputs, prepared));
    });
    return;
  }
  if (seed) {
    const parent = dirname(seed);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    await withCacheLock(seed, async () => {
      if (existsSync(seed)) return;
      const stage = mkdtempSync(join(parent, "inputs-"));
      try {
        await acquire(bindNativeDependencies(stage));
        renameSync(stage, seed);
      } finally {
        await removeOwnedTreeAsync(stage);
      }
    });
    materialize(seed);
    await use(bindNativeDependencies(privateInputs));
    return;
  }
  if (sharesHostIdentity) {
    const mounts = bindNativeDependencies(privateInputs);
    await acquire(mounts);
    await use(mounts);
    return;
  }

  const label = markCIDependencies(root);
  const mounts: NativeDependencyMount[] = [];
  let failure: unknown;
  try {
    for (const path of nativeDependencyPaths) {
      const source = `workbench-ci-dependencies-${randomUUID()}`;
      await executeCI("docker", ["volume", "create", ...(label ? ["--label", label] : []), source], { capture: true });
      mounts.push({ type: "volume", source, guest: `/opt/workbench/cache/${path}` });
    }
    await acquire(mounts);
    await use(mounts);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup(
      mounts.map(({ source }) => async () => {
        await executeCI("docker", ["volume", "rm", source]);
      }),
      failure,
    );
    clearCIDependencies(root);
  }
}
