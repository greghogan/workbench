import { randomUUID } from "node:crypto";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { builderCPUArguments } from "./resources.mjs";
import { mountFields } from "./docker-mount.mjs";

// The Go flake selects Apptainer independently of the application's Guix channel.
export function runApptainer(
  artifact: string,
  source: string,
  image: string | undefined,
  project: string,
  distribution: string,
  args: string[],
  capture = false,
) {
  if (!image || !/@sha256:[0-9a-f]{64}$/.test(image)) throw new Error("Apptainer requires a digest-pinned Nix image");
  const context = mkdtempSync(join(tmpdir(), "workbench-apptainer-"));
  const tag = `workbench-apptainer:${randomUUID()}`;
  const docker = process.env.WORKBENCH_CI_DOCKER ?? "docker";
  function run(command: string, argv: string[], capture = false) {
    const result = spawnSync(command, argv, {
      cwd: project,
      env: { ...process.env, WORKBENCH_PROJECT_ROOT: project, WORKBENCH_DISTRIBUTION_ROOT: distribution },
      encoding: "utf8",
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });
    if (result.error || result.status !== 0)
      throw new Error(`${command} failed: ${String(result.error ?? result.status)}`);
    return capture ? result.stdout.trim() : undefined;
  }
  try {
    for (const file of ["flake.nix", "flake.lock"]) copyFileSync(join(source, file), join(context, file));
    copyFileSync(join(source, "scripts/apptainer.Dockerfile"), join(context, "Dockerfile"));
    run(process.execPath, [
      join(distribution, "bin/workbench.mjs"),
      "buildkit-build",
      "--",
      "--build-arg",
      `NIX_IMAGE=${image}`,
      "--build-arg",
      `NIX_RESOURCES=${builderCPUArguments("nix").join(" ")}`,
      "--tag",
      tag,
      context,
    ]);
    try {
      return run(
        docker,
        [
          "run",
          "--rm",
          "--network=none",
          "--user=65534:65534",
          `--security-opt=apparmor=${process.env.WORKBENCH_APPTAINER_APPARMOR_PROFILE ?? "unconfined"}`,
          "--security-opt=seccomp=unconfined",
          "--security-opt=systempaths=unconfined",
          "--env",
          "APPTAINER_USERNS=true",
          "--mount",
          mountFields(
            "type=bind",
            `src=${resolve(artifact, "count.squashfs")}`,
            "dst=/artifacts/count.squashfs",
            "readonly",
          ),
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
          tag,
          "/opt/apptainer/bin/apptainer",
          ...args,
        ],
        capture,
      );
    } finally {
      run(docker, ["image", "rm", tag]);
    }
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}
