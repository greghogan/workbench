import { existsSync, readFileSync, realpathSync } from "node:fs";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { assetFor, toolDirectory } from "../toolchains/native/native-assets.js";
import { withToolCacheUseAsync } from "../toolchains/tool-cache-lock.js";
import { installAsset } from "../toolchains/tool-downloads.js";
import { toolRequirement } from "../toolchains/tool-requirements.js";
import { exactVersion } from "../toolchains/toolchains.js";
import { launchProcess, ownsStartupRuntime, withDirenvCacheDeadline } from "./launcher-runtime.js";

function nodePin(distribution: string) {
  const pin = join(distribution, ".node-version");
  const version = exactVersion(readFileSync(pin, "utf8").trim().replace(/^v/, ""), pin);
  return { name: "node", version, source: pin };
}

function nodeRuntime(distribution: string, tool: ReturnType<typeof nodePin>, purpose: "startup" | "build") {
  const asset = assetFor(distribution, tool);
  if (!asset) throw new Error(`no verified Workbench ${purpose} Node ${tool.version} artifact`);
  const name = process.platform === "win32" ? "node.exe" : "node";
  const directory = toolDirectory(tool, asset);
  return { asset, name, directory, executable: join(directory, asset.bin, name) };
}

/** Lifecycle scripts can resolve Node by name. Only the build children inherit this selection. */
export function buildNodeEnvironment(node: string, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...source };
  const key =
    process.platform === "win32" ? (Object.keys(env).find((name) => name.toUpperCase() === "PATH") ?? "PATH") : "PATH";
  env[key] = [dirname(node), env[key]].filter(Boolean).join(delimiter);
  return env;
}

/** Keep the checkout's SDK leased while setup and packaging run. */
export async function withBuildNode<T>(
  checkout: string,
  signal: AbortSignal,
  build: (node: string) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const tool = nodePin(checkout);
  if (process.versions.node === tool.version) return build(process.execPath);

  const { asset, directory, executable } = nodeRuntime(checkout, tool, "build");
  return withToolCacheUseAsync(async () => {
    signal.throwIfAborted();
    await installAsset(directory, asset, signal);
    signal.throwIfAborted();
    return build(executable);
  }, [toolRequirement(tool, directory)]);
}

/** Restart before command planning, fingerprints, or worker creation can use the bootstrap Node. */
export async function restartWithStartupRuntime(distribution: string, direnv = false): Promise<boolean> {
  if (!ownsStartupRuntime()) return false;
  const tool = nodePin(distribution);
  const { asset, name, directory, executable } = nodeRuntime(distribution, tool, "startup");
  const current = realpathSync(process.execPath);
  const installation = resolve(dirname(current), asset.bin === "." ? "." : "..");
  const matchesReceipt = (directory: string) => {
    const receipt = join(directory, ".workbench-artifact");
    return existsSync(receipt) && readFileSync(receipt, "utf8").trim() === asset.sha256;
  };
  // A verified running SDK remains usable with isolated cache preferences (including test sandboxes).
  if (
    process.versions.node === tool.version &&
    relative(current, join(installation, asset.bin, name)) === "" &&
    matchesReceipt(installation)
  )
    return false;
  if (relative(current, executable) === "")
    throw new Error(`${directory}: invalid Workbench startup Node installation`);
  const entry = process.argv[1];
  if (!entry) throw new Error("Workbench startup requires an executable entry point");
  await withDirenvCacheDeadline(direnv, (waitMs) =>
    withToolCacheUseAsync(
      async () => {
        if (direnv) {
          if (!matchesReceipt(directory) || !existsSync(executable))
            throw new Error(
              "Prepare the pinned Workbench Node by running 'workbench --version', then run 'direnv reload'.",
            );
        } else await installAsset(directory, asset);
        await launchProcess(executable, [...process.execArgv, resolve(entry), ...process.argv.slice(2)]);
      },
      [toolRequirement(tool, directory)],
      waitMs,
    ),
  );
  return true;
}
