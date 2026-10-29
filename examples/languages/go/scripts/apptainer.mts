import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { builderCPUArguments } from "./resources.mjs";

// The application's Guix channel need not contain Apptainer. Its runtime comes from the existing locked Nix input.
export function runApptainer(
  artifact: string,
  source: string,
  image: string | undefined,
  args: string[],
  capture = false,
) {
  if (!image || !/@sha256:[0-9a-f]{64}$/.test(image)) throw new Error("Apptainer requires a digest-pinned Nix image");
  if ([source, artifact].some((path) => path.includes(","))) throw new Error("Docker mounts cannot contain commas");
  const store = `type=volume,src=workbench-nix-${image.slice(image.indexOf("@sha256:") + 8, image.indexOf("@sha256:") + 24)},dst=/nix`;
  const acquire = spawnSync(
    process.env.WORKBENCH_CI_DOCKER ?? "docker",
    [
      "run",
      "--rm",
      "--mount",
      store,
      "--mount",
      `type=bind,src=${resolve(source)},dst=/source,readonly`,
      image,
      "nix",
      ...builderCPUArguments("nix"),
      "--extra-experimental-features",
      "nix-command flakes",
      "build",
      "--no-update-lock-file",
      "--no-link",
      "--print-out-paths",
      "path:/source#apptainer",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  if (acquire.error || acquire.status !== 0)
    throw new Error(`Apptainer acquisition failed: ${String(acquire.error ?? acquire.status)}`);
  const tool = acquire.stdout.trim().split("\n").at(-1);
  if (!tool?.startsWith("/nix/store/")) throw new Error("Nix did not return the Apptainer runtime");
  const result: import("node:child_process").SpawnSyncReturns<string | null> = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--network=none",
      "--user=65534:65534",
      "--security-opt=apparmor=unconfined",
      "--security-opt=seccomp=unconfined",
      "--security-opt=systempaths=unconfined",
      "--env",
      "APPTAINER_USERNS=true",
      "--mount",
      store,
      "--mount",
      `type=bind,src=${resolve(artifact, "count.squashfs")},dst=/artifacts/count.squashfs,readonly`,
      // The nested extractor binds this path even with a clean environment.
      "--mount",
      "type=bind,src=/dev/null,dst=/etc/localtime,readonly",
      "--workdir",
      "/tmp",
      "--env",
      "APPTAINER_CACHEDIR=/tmp/cache",
      "--env",
      "APPTAINER_CONFIGDIR=/tmp/config",
      "--env",
      "HOME=/tmp",
      image,
      `${tool}/bin/apptainer`,
      ...args,
    ],
    { encoding: "utf8", stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit" },
  );
  if (result.error || result.status !== 0)
    throw new Error(`Apptainer failed: ${String(result.error ?? result.status)}`);
  return result.stdout?.trim();
}
