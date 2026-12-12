import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { assetFor, toolDirectory } from "../toolchains/native/native-assets.js";
import { withToolCacheUseAsync } from "../toolchains/tool-cache-lock.js";
import { installAsset } from "../toolchains/tool-downloads.js";
import { toolRequirement } from "../toolchains/tool-requirements.js";
import { exactVersion } from "../toolchains/toolchains.js";
import { launchProcess, ownsStartupRuntime, withDirenvCacheDeadline } from "./launcher-runtime.js";

/** Restart before command planning, fingerprints, or worker creation can use the bootstrap Node. */
export async function restartWithStartupRuntime(distribution: string, direnv = false): Promise<boolean> {
  if (!ownsStartupRuntime()) return false;
  const pin = join(distribution, ".node-version");
  const tool = { name: "node", version: exactVersion(readFileSync(pin, "utf8").trim(), pin), source: pin };
  const asset = assetFor(distribution, tool);
  if (!asset) throw new Error(`no verified Workbench startup Node ${tool.version} artifact`);
  const name = process.platform === "win32" ? "node.exe" : "node";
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
  const directory = toolDirectory(tool, asset);
  const executable = join(directory, asset.bin, name);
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
