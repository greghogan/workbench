import { writeDiagnosticText } from "../diagnostics/diagnostics.mjs";
import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import { npmCommand, npmRuntimeEnvironment } from "../toolchains/npm-command.js";
import { sameToolPin, specificationPin } from "../toolchains/tool-pin.js";
import { launchProcess } from "./launcher-runtime.js";
import { archiveInstallationEnvironment, readDistributionSource } from "./distribution-identity.js";
import { executingToolPin } from "./launcher-identity.js";
import { isAbsolute, join } from "node:path";
import { withToolCacheUseAsync } from "../toolchains/tool-cache-lock.js";
import { installManagedWorkbench, managedWorkbench, workbenchInstallation } from "./managed-workbench.js";
import { findWorkbenchArchive } from "./workbench-pin-acquisition.js";
import { keptCacheAssets, keepCacheAsset } from "../projects/project-registry.js";

/** Only exact, verified installations can satisfy new launcher handoffs. */
export async function dispatchWorkbench(
  specification: string,
  args: string[],
  cwd?: string,
  environment: NodeJS.ProcessEnv = process.env,
  distribution?: string,
  {
    keepDefault = false,
    installedOnly = false,
    cacheWaitMs,
  }: {
    keepDefault?: boolean;
    installedOnly?: boolean;
    cacheWaitMs?: number;
  } = {},
): Promise<void> {
  const pin = specificationPin(specification);
  if (!pin) throw new Error("Invalid pinned Workbench specification");
  const cancellation = processCancellation();
  const { directory } = workbenchInstallation(pin);
  const env: NodeJS.ProcessEnv = {
    ...environment,
    WORKBENCH_EXECUTING_SPEC: specification,
    WORKBENCH_DISTRIBUTION_ROOT: undefined,
    [archiveInstallationEnvironment]: undefined,
  };
  try {
    const own = distribution && readDistributionSource(distribution) ? executingToolPin(distribution) : undefined;
    if (distribution && own && sameToolPin(own, pin)) {
      await launchProcess(process.execPath, [join(distribution, "bin/workbench.mjs"), ...args], {
        env: { ...env, WORKBENCH_DISTRIBUTION_ROOT: distribution },
        ...(cwd ? { cwd } : {}),
      });
      return;
    }
    if (environment.WORKBENCH_LAUNCH_CHAIN === specification)
      throw new Error(
        `Workbench launcher handoff did not converge for revision ${pin.revision} from ${pin.repository}`,
      );
    env.WORKBENCH_LAUNCH_CHAIN = specification;
    await withToolCacheUseAsync(
      async () => {
        let installed = managedWorkbench(pin);
        if (!installed && installedOnly)
          throw new Error(
            "Pinned Workbench " +
              pin.revision +
              " is not installed. Run workbench install --pin --archive FILE or workbench install --pin --build before inspection.",
          );
        if (!installed) {
          writeDiagnosticText(`workbench: acquiring signed Workbench revision ${pin.revision}`);
          installed = await installManagedWorkbench(
            pin,
            (scratch) => findWorkbenchArchive(pin, scratch, cancellation.signal),
            cancellation.signal,
          );
        }
        if (keepDefault && !installedOnly && !keptCacheAssets().has(directory)) keepCacheAsset(directory, true);
        await launchProcess(process.execPath, [installed.entry, ...args], { env, ...(cwd ? { cwd } : {}) });
      },
      [{ tool: "workbench", version: pin.revision, directory }],
      cacheWaitMs,
    );
  } finally {
    cancellation.close();
  }
}

export async function localNpmCache(
  cwd: string | undefined,
  environment: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string | undefined> {
  const env = npmRuntimeEnvironment(environment);
  let cache = Object.entries(env).find(([name]) => name.toLowerCase() === "npm_config_cache")?.[1];
  if (!cache) {
    const { command, prefix } = npmCommand({ environment });
    const queried = await captureOwnedChild(
      command,
      [...prefix, "config", "get", "cache"],
      { env, cwd: cwd ?? process.cwd(), signal },
      65536,
    );
    if (queried.status === 0 && !queried.error) {
      const directory = queried.stdout.replace(/\r?\n$/, "");
      if (isAbsolute(directory) && !/[\r\n\0]/.test(directory)) cache = directory;
    }
  }
  signal.throwIfAborted();
  return cache;
}
