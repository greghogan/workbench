import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitBytes } from "../git/git-snapshot.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { cacheAmount } from "../storage/cache-size.js";
import { sameToolPin, toolPinIdentity, type ToolPin } from "../toolchains/tool-pin.js";
import { cachedNpmWorkbenches } from "../toolchains/npm-cache.js";
import { localNpmCache } from "./launcher-acquisition.js";
import { executingToolPin, readToolPin } from "./launcher-identity.js";
import { readDistributionSource } from "./distribution-identity.js";
import { initialToolPin } from "./project-tool-pin.js";
import { managedWorkbench } from "./managed-workbench.js";

export interface WorkbenchPinMetadata {
  packageVersion?: string | undefined;
  committedAt?: string | undefined;
  installation?: { path: string; bytes: number | undefined } | undefined;
}

export function checkoutWorkbenchPin(root: string, distribution: string): ToolPin | undefined {
  if (realpathSync(root) === realpathSync(distribution) && existsSync(join(root, ".git"))) return initialToolPin(root);
  return readToolPin(root);
}

function optionalDate(value: unknown): string | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
}

function packageMetadata(bytes: Buffer) {
  const value = JSON.parse(bytes.toString("utf8")) as { version?: unknown; workbenchSourceCommittedAt?: unknown };
  return {
    packageVersion: typeof value.version === "string" ? value.version : undefined,
    committedAt: optionalDate(value.workbenchSourceCommittedAt),
  };
}

const offlineGit = { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };

/** Resolve local package candidates once for the whole report. */
export async function workbenchPinMetadata(distribution: string, pins: ToolPin[], signal: AbortSignal) {
  const result = new Map<string, WorkbenchPinMetadata>();
  if (pins.length === 0) return result;
  let source: ToolPin | undefined, executing: ToolPin | undefined;
  try {
    if (readDistributionSource(distribution)) executing = executingToolPin(distribution);
    if (existsSync(join(distribution, ".git"))) source = initialToolPin(distribution);
  } catch {
    // Source and package information can be unavailable independently of the cached installations.
  }
  const managed = new Map<string, NonNullable<ReturnType<typeof managedWorkbench>>>();
  for (const pin of pins) {
    try {
      const installed = managedWorkbench(pin);
      if (installed) managed.set(toolPinIdentity(pin), installed);
    } catch {
      // Incomplete local installations can be inspected through the cache inventory.
    }
  }
  const unresolved = pins.filter(
    (pin) => !managed.has(toolPinIdentity(pin)) && (!executing || !sameToolPin(executing, pin)),
  );
  let cached: Map<string, string> | undefined;
  if (unresolved.length) {
    try {
      const cache = await localNpmCache(undefined, process.env, signal);
      if (cache) cached = await cachedNpmWorkbenches(cache, unresolved, signal);
    } catch {
      // Local npm metadata is optional.
    }
  }
  for (const pin of pins) {
    const key = toolPinIdentity(pin);
    const installation = managed.get(key);
    const launcher =
      installation?.entry ??
      (executing && sameToolPin(executing, pin) ? join(distribution, "bin/workbench.mjs") : cached?.get(key));
    const local: WorkbenchPinMetadata = {};
    if (source && sameToolPin({ ...source, revision: pin.revision }, pin)) {
      try {
        const date = gitBytes(distribution, ["show", "-s", "--format=%cI", pin.revision], undefined, offlineGit);
        local.committedAt = optionalDate(date.toString().trim());
        if (!launcher) {
          const manifest = gitBytes(distribution, ["show", `${pin.revision}:package.json`], undefined, offlineGit);
          local.packageVersion = packageMetadata(manifest).packageVersion;
        }
      } catch {
        // This checkout may lack the pinned commit or its package manifest.
      }
    }
    if (launcher) {
      try {
        const path = realpathSync(join(dirname(launcher), ".."));
        const pkg = packageMetadata(readBoundedFile(join(path, "package.json"), 1024 * 1024));
        local.packageVersion = pkg.packageVersion ?? local.packageVersion;
        local.committedAt = pkg.committedAt ?? local.committedAt;
        local.installation = { path, bytes: installation?.bytes ?? cacheAmount(path).bytes };
      } catch {
        // An npm installation may disappear while a report is running.
      }
    }
    result.set(key, local);
  }
  return result;
}
