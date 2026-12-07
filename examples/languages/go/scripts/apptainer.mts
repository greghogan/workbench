import { mkdtempSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { EngineeringRun } from "../../../../app/src/core/artifacts/engineering-run.mjs";
import { builderCPUArguments } from "./resources.mjs";
import { mountFields } from "./docker-mount.mjs";

// The Go flake selects Apptainer independently of the application's Guix channel.
export async function runApptainer(
  job: EngineeringRun,
  artifact: string,
  source: string,
  image: string | undefined,
  project: string,
  distribution: string,
  args: string[],
) {
  if (!image || !/@sha256:[0-9a-f]{64}$/.test(image)) throw new Error("Apptainer requires a digest-pinned Nix image");
  const context = mkdtempSync(join(job.directory, "apptainer-"));
  const docker = process.env.WORKBENCH_CI_DOCKER ?? "docker";
  const env = { ...process.env, WORKBENCH_PROJECT_ROOT: project, WORKBENCH_DISTRIBUTION_ROOT: distribution };
  for (const file of ["flake.nix", "flake.lock"]) copyFileSync(join(source, file), join(context, file));
  copyFileSync(join(source, "scripts/apptainer.Dockerfile"), join(context, "Dockerfile"));
  const prepared = (
    await job.run(
      process.execPath,
      [
        join(distribution, "bin/workbench.mjs"),
        "buildkit-verifier-image",
        "--",
        context,
        image,
        builderCPUArguments("nix").join(" "),
      ],
      { cwd: project, env, capture: true },
    )
  ).trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(prepared)) throw new Error("Invalid prepared verifier image ID");
  return (
    await job.run(
      docker,
      [
        "run",
        "--rm",
        "--network=none",
        "--pull=never",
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
        prepared,
        "/opt/apptainer/bin/apptainer",
        ...args,
      ],
      { cwd: project, env, capture: true },
    )
  ).trim();
}
