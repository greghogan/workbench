import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { gitBytes } from "../git/git-snapshot.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { cacheAmount } from "../storage/cache-size.js";
import { sameToolPin, toolSpecification, type ToolPin } from "../toolchains/tool-pin.js";
import { findCachedWorkbench } from "./launcher-acquisition.js";
import { executingToolPin, readToolPin } from "./launcher-identity.js";
import { initialToolPin } from "./project-tool-pin.js";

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

/** Read local metadata for the exact pin without installing any Workbench release. */
export async function readWorkbenchPinMetadata(
  distribution: string,
  pin: ToolPin,
  signal: AbortSignal,
): Promise<WorkbenchPinMetadata> {
  let local: WorkbenchPinMetadata = {};
  if (existsSync(join(distribution, ".git"))) {
    try {
      const source = initialToolPin(distribution);
      if (sameToolPin({ ...source, revision: pin.revision }, pin)) {
        const manifest = gitBytes(distribution, ["show", `${pin.revision}:package.json`], undefined, offlineGit);
        const date = gitBytes(distribution, ["show", "-s", "--format=%cI", pin.revision], undefined, offlineGit);
        local = {
          packageVersion: packageMetadata(manifest).packageVersion,
          committedAt: optionalDate(date.toString().trim()),
        };
      }
    } catch {
      // This checkout may lack the pinned commit or its package manifest.
    }
  }
  try {
    const executing = executingToolPin(distribution);
    const launcher =
      executing && sameToolPin(executing, pin)
        ? join(distribution, "bin/workbench.mjs")
        : await findCachedWorkbench(toolSpecification(pin), undefined, process.env, signal);
    if (!launcher) return local;
    const path = realpathSync(join(dirname(launcher), ".."));
    const { packageVersion, committedAt } = packageMetadata(readBoundedFile(join(path, "package.json"), 1024 * 1024));
    return {
      packageVersion: packageVersion ?? local.packageVersion,
      committedAt: committedAt ?? local.committedAt,
      installation: { path, bytes: cacheAmount(path).bytes },
    };
  } catch {
    return local;
  }
}
