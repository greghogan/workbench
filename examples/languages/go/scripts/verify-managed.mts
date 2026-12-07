import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mountFields } from "./docker-mount.mjs";
import { runApptainer } from "./apptainer.mjs";
import { withEngineeringRun } from "../../../../app/src/core/artifacts/engineering-run.mjs";
import { processFailure } from "../../../../app/src/core/runtime/process-outcome.mjs";
import { settleCleanup } from "../../../../app/src/core/diagnostics/diagnostic-errors.mjs";

const [artifact, builder, format, nixImage, containerDockerfile, source, project, distribution] = process.argv.slice(2);
if (!artifact || !builder || !format || !containerDockerfile || !source || !project || !distribution)
  throw new Error("Specify the artifact, builder, format, image, Dockerfile, and source");
const env = { ...process.env };
delete env.GUIX_BUILD_OPTIONS;
await withEngineeringRun(process.env.WORKBENCH_BUILD_DIR ?? tmpdir(), "go-verify", async (job) => {
  const run = async (args: string[], capture = false) => (await job.run("docker", args, { env, capture })).trim();
  const mount = mountFields("type=bind", `src=${resolve(artifact)}`, "dst=/artifacts", "readonly");
  if (format === "docker") {
    const image = `workbench-count-${builder}:${builder === "guix" ? "latest" : "local"}`;
    const previous = await job.command("docker", ["image", "inspect", image], { env, capture: true });
    const inspectionFailure = processFailure("Inspect verification image", previous, previous);
    // Avoid retagging a user's existing image. An identical image can be verified with a separately selected profile.
    if (!inspectionFailure)
      throw new Error(`${image}: existing image must be preserved; remove it explicitly before this verification`);
    if (previous.error || previous.signal || !/no such image/i.test(previous.stderr)) throw inspectionFailure;
    let loaded = false;
    let failure: unknown;
    try {
      await run(["load", "--input", join(artifact, "docker.tar.gz")]);
      loaded = true;
      assert.equal(await run(["run", "--rm", "--pull=never", "--network=none", image, "a", "banana"], true), "3");
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if (loaded)
        await settleCleanup(
          [() => job.run("docker", ["image", "rm", image], { env, signal: AbortSignal.timeout(30_000) })],
          failure,
        );
    }
  } else if (format === "closure") {
    if (!nixImage || !/@sha256:[0-9a-f]{64}$/.test(nixImage))
      throw new Error("closure verification requires a digest-pinned Nix image");
    assert.equal(
      await run(
        [
          "run",
          "--rm",
          "--network=none",
          "--mount",
          mount,
          nixImage,
          "sh",
          "-eu",
          "-c",
          'result=$(nix-store --import < /artifacts/closure.nar | tail -n1); "$result/bin/count" a banana',
        ],
        true,
      ),
      "3",
    );
  } else if (format === "squashfs") {
    if (builder !== "guix") throw new Error("the reference Apptainer workflow uses a Guix Squashfs pack");
    const args = [
      "exec",
      "--unsquash",
      "--cleanenv",
      "--containall",
      "--no-home",
      "/artifacts/count.squashfs",
      "/bin/count",
      "a",
      "banana",
    ];
    assert.equal(await runApptainer(job, artifact, resolve(source), nixImage, project, distribution, args), "3");
  } else {
    const base = /^FROM (\S+@sha256:[0-9a-f]{64}) AS base$/m.exec(readFileSync(containerDockerfile, "utf8"))?.[1];
    if (!base) throw new Error("Verification needs the digest-pinned Linux base stage");
    // No Nix/Guix store or source mount enters this container. Verification is offline after image acquisition.
    const script =
      "mkdir /tmp/package; tar -xzf /artifacts/count.tar.gz -C /tmp/package; /tmp/package/bin/count a banana";
    assert.equal(
      await run(
        [
          "run",
          "--rm",
          "--network=none",
          "--mount",
          mount,
          ...(builder === "guix" && format === "relocatable"
            ? ["--cap-add=SYS_ADMIN", "--security-opt=seccomp=unconfined", "--security-opt=apparmor=unconfined"]
            : []),
          ...(builder === "guix" && format === "portable" ? ["--env", "GUIX_EXECUTION_ENGINE=proot"] : []),
          base,
          "sh",
          "-eu",
          "-c",
          script,
        ],
        true,
      ),
      "3",
    );
  }
  console.log(`Verified ${builder} ${format} package outside the source and builder stores.`);
});
