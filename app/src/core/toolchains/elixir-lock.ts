import { join } from "node:path";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { records, string } from "../runtime/values.mjs";
import { executeOwnedTool } from "./tool-execution.js";

const bootstrap = {
  hex: {
    version: "2.8.0",
    url: "https://builds.hex.pm/installs/1.19.0/hex-2.8.0-otp-28.ez",
    sha256: "fe57c8600fd26410233bfe5fc23b94208362cf3958d1461cd026c594eace67b2",
  },
  rebar: {
    url: "https://github.com/erlang/rebar3/releases/download/3.27.0/rebar3",
    sha256: "af85aab41f9fd74bdd6341ebdf6fe9c88077aab9f8eac82371583fa02f2b0bdf",
  },
};

export const hexBootstrap = bootstrap.hex;
export const rebarBootstrap = bootstrap.rebar;

const integrity = (sha256: string) => `sha256-${Buffer.from(sha256, "hex").toString("base64")}`;

export async function inspectMixLock(
  directory: string,
  elixir: string,
  script: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const output = await executeOwnedTool(elixir, [script, "inspect"], {
    cwd: directory,
    env,
    signal,
    captureLimit: 4 * 1024 ** 2,
  });
  return records(JSON.parse(output), "Invalid Mix lock packages").map((entry) => {
    const name = string(entry.name, "Missing Hex application");
    const packageName = string(entry.package, "Missing Hex package name");
    const version = string(entry.version, "Missing Hex package version");
    const inner = string(entry.inner, "Missing Hex inner checksum");
    const outer = string(entry.outer, "Missing Hex outer checksum");
    const managers = Array.isArray(entry.managers) ? entry.managers : [];
    if (
      !/^[a-z][a-z0-9_]*$/.test(name) ||
      !/^[a-z][a-z0-9_]*$/.test(packageName) ||
      !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)*$/.test(version) ||
      ![inner, outer].every((value) => /^[a-f0-9]{64}$/.test(value)) ||
      !managers.every((manager: unknown) => manager === "mix" || manager === "rebar3" || manager === "make")
    )
      throw new Error(`Unsupported locked Hex package: ${packageName} ${version}`);
    return { name, package: packageName, version, inner, outer, managers };
  });
}

export function managedMixInputs(directory: string, packages: Awaited<ReturnType<typeof inspectMixLock>>) {
  const repository = managedInputRepository(directory);
  if (!repository) return;
  const source = (asset: { url: string; sha256: string }) =>
    managedInputSource(repository, asset.url, integrity(asset.sha256));
  return {
    hex: source(bootstrap.hex),
    rebar: packages.some(({ managers }) => managers.includes("rebar3")) ? source(bootstrap.rebar) : undefined,
    packages: packages.map((entry) => ({
      ...entry,
      archive: source({
        url: `https://repo.hex.pm/tarballs/${entry.package}-${entry.version}.tar`,
        sha256: entry.outer,
      }),
    })),
  };
}

export const hexLibrary = (prefix: string) => {
  const directory = `hex-${bootstrap.hex.version}`;
  return join(prefix, "mix", "archives", directory, directory, "ebin");
};
