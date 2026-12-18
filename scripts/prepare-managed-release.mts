import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { guixChannelFile, mountFields } from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { withManagedProcesses } from "./managed-process.mjs";
import { managedBuilder } from "./managed-builder.mjs";

const [builder, root, directory, output, ...command] = process.argv.slice(2);
if ((builder !== "nix" && builder !== "guix") || !root || !directory || !output || !command.length)
  throw new Error("Managed release packaging requires a builder, project, source directory, output, and command");
await withManagedProcesses(async (scope) => {
  const temporary = mkdtempSync(join(tmpdir(), "workbench-managed-release-"));
  scope.defer(() => {
    rmSync(temporary, { recursive: true, force: true });
  });
  const channels = builder === "guix" ? guixChannelFile(root, join(root, directory)) : undefined;
  const session = await managedBuilder(scope, builder, root, channels, temporary);
  const distribution = resolve(import.meta.dirname, "..");
  await session.execute(
    [
      "--mount",
      mountFields("type=bind", `src=${root}`, "dst=/preparation", "readonly"),
      "--mount",
      mountFields("type=bind", `src=${distribution}`, "dst=/workbench", "readonly"),
      "--mount",
      mountFields("type=bind", `src=${output}`, "dst=/output"),
      "--env",
      "WORKBENCH_PROJECT_ROOT=/preparation",
      "--env",
      "WORKBENCH_RELEASE_OUTPUT=/output",
      // Select the built-in runtime only for the reviewed bootstrap bound to these channels.
      ...(session.channelDigest ? ["--env", "WORKBENCH_RELEASE_GUIX=/opt/workbench-guix/bin/guix"] : []),
      "--env",
      "WORKBENCH_CPUS",
      "--env",
      "WORKBENCH_CPU_BUDGET",
      "--env",
      `WORKBENCH_IMAGE_ARCHITECTURE=${process.arch}`,
      "--workdir",
      join("/preparation", directory),
    ],
    ["/workbench/scripts/managed-builder-daemon.sh", builder, "release", ...command],
  );
});
