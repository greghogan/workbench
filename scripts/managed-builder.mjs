// Generated from managed-builder.mts; edit the TypeScript source.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { guixBootstrapContract, guixBootstrapDockerfile, guixBootstrapProgram } from "./managed-files.mjs";
import { record, records } from "../app/src/core/runtime/values.mjs";
import {
  managedBuilderPermissions,
  imageOperationLabel,
  mountFields
} from "../app/src/core/execution/environments/managed/managed-contract.mjs";
const distribution = resolve(import.meta.dirname, "..");
const platform = `linux/${process.arch === "x64" ? "amd64" : "arm64"}`;
function guixBootstrapContext(root, channels, context) {
  const dockerfilePath = join(root, guixBootstrapDockerfile), bootstrapPath = join(root, guixBootstrapProgram);
  if (!existsSync(dockerfilePath) || !existsSync(bootstrapPath)) return;
  const dockerfile = readFileSync(dockerfilePath);
  const bootstrap = readFileSync(bootstrapPath);
  const contract = guixBootstrapContract(dockerfile, bootstrap);
  if (contract !== "ff2aadfbb952e1942a81ae77b244810a930fef26d207a22baa5c282bb04131dc") return;
  const definition = readFileSync(channels);
  mkdirSync(join(context, "scripts"), { recursive: true });
  writeFileSync(join(context, "Dockerfile"), dockerfile);
  writeFileSync(join(context, "channels.scm"), definition);
  writeFileSync(join(context, guixBootstrapProgram), bootstrap);
  const channelDigest = createHash("sha256").update(definition).digest("hex");
  const recipe = createHash("sha256").update(JSON.stringify([platform, contract, channelDigest])).digest("hex");
  return { recipe, channelDigest };
}
async function managedBuilder(scope, builder, root, channels, temporary) {
  const bootstrap = `workbench-builder:${randomUUID()}`;
  const container = `workbench-builder-${randomUUID()}`;
  const run = (args, capture = false, cleanup = false, executable = "docker") => executable === "docker" && args[0] === "build" ? scope.run(
    process.execPath,
    [join(distribution, "bin/workbench.mjs"), "buildkit-build", "--", ...args.slice(1)],
    { capture, cleanup }
  ) : scope.run(executable, args, { capture, cleanup });
  const context = join(temporary, "guix-bootstrap");
  const standard = channels ? guixBootstrapContext(root, channels, context) : void 0;
  const recipe = standard?.recipe;
  const resolveStore = async (identity) => JSON.parse(
    await run(
      [
        join(distribution, "bin/workbench.mjs"),
        "managed-builder-store",
        builder,
        ...identity ? [identity] : [],
        ...recipe ? ["--recipe", recipe] : []
      ],
      true,
      false,
      process.execPath
    )
  );
  const reused = recipe && process.env.WORKBENCH_REFRESH_GUIX_BOOTSTRAP !== "1" ? await resolveStore() : null;
  let bootstrapImage = bootstrap;
  let selected = reused;
  if (reused !== null) {
    const reusedStore = record(reused, "Invalid reused Guix bootstrap");
    if (typeof reusedStore.image !== "string" || !/^sha256:[a-f0-9]{64}$/.test(reusedStore.image))
      throw new Error("Managed Guix reuse requires an immutable bootstrap image");
    bootstrapImage = reusedStore.image;
    console.log(`Reusing the verified Guix bootstrap ${bootstrapImage}`);
  } else {
    scope.defer(async () => {
      if (await run(["image", "ls", "--quiet", "--filter", `reference=${bootstrap}`], true, true))
        await run(["image", "rm", bootstrap], false, true);
    });
    await run([
      "build",
      ...builder === "guix" ? ["--no-cache-filter", "base"] : [],
      "--platform",
      platform,
      "--network=host",
      "--ulimit=nofile=65536:65536",
      "--target",
      "base",
      "--file",
      recipe ? join(context, "Dockerfile") : join(root, ".devcontainer", builder, "Dockerfile"),
      "--tag",
      bootstrap,
      ...recipe ? ["--label", `org.workbench.guix-bootstrap=${recipe}`] : [],
      ...channels && !recipe ? ["--build-arg", `WORKBENCH_GUIX_CHANNELS=${relative(root, channels).replaceAll("\\", "/")}`] : [],
      recipe ? context : root
    ]);
    selected = await resolveStore(await run(["image", "inspect", "--format", "{{.Id}}", bootstrap], true));
  }
  const managed = record(selected, "Invalid managed builder store");
  const { key, directory } = managed;
  if (typeof key !== "string" || typeof directory !== "string") throw new Error("Invalid managed builder identity");
  const volumes = records(managed.volumes, "Invalid managed builder volumes");
  const mounts = volumes.flatMap(({ name, destination }) => {
    if (typeof name !== "string" || typeof destination !== "string") throw new Error("Invalid managed builder mount");
    return ["--mount", mountFields("type=volume", `src=${name}`, `dst=${destination}`)];
  });
  scope.defer(async () => {
    if (await run(["container", "ls", "--all", "--quiet", "--filter", `name=^/${container}$`], true, true))
      await run(["rm", container], false, true);
  });
  scope.defer(async () => {
    if (await run(["container", "ls", "--all", "--quiet", "--filter", `name=^/${container}$`], true, true))
      await run(["stop", container], false, true);
  }, "shutdown");
  return {
    key,
    directory,
    container,
    channelDigest: standard?.channelDigest,
    async execute(args, command) {
      await run([
        "create",
        "--platform",
        platform,
        "--name",
        container,
        ...process.env.WORKBENCH_PREPARATION_OPERATION ? ["--label", `${imageOperationLabel}=${process.env.WORKBENCH_PREPARATION_OPERATION}`] : [],
        ...managedBuilderPermissions(builder),
        ...mounts,
        ...args,
        "--entrypoint",
        "/bin/sh",
        bootstrapImage,
        ...command
      ]);
      await run(["start", "--attach", container]);
      const status = await run(["inspect", "--format", "{{.State.ExitCode}}", container], true);
      if (status !== "0") throw new Error(`${builder} preparation failed: exit ${status}`);
    }
  };
}
export {
  managedBuilder
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtYnVpbGRlci5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgY3JlYXRlSGFzaCwgcmFuZG9tVVVJRCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCByZWFkRmlsZVN5bmMsIHdyaXRlRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBndWl4Qm9vdHN0cmFwQ29udHJhY3QsIGd1aXhCb290c3RyYXBEb2NrZXJmaWxlLCBndWl4Qm9vdHN0cmFwUHJvZ3JhbSB9IGZyb20gXCIuL21hbmFnZWQtZmlsZXMubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHJlY29yZHMgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHtcbiAgbWFuYWdlZEJ1aWxkZXJQZXJtaXNzaW9ucyxcbiAgaW1hZ2VPcGVyYXRpb25MYWJlbCxcbiAgbW91bnRGaWVsZHMsXG4gIHR5cGUgU3RvcmVNYW5hZ2VyLFxufSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHR5cGUgeyBNYW5hZ2VkUHJvY2Vzc1Njb3BlIH0gZnJvbSBcIi4vbWFuYWdlZC1wcm9jZXNzLm1qc1wiO1xuXG5jb25zdCBkaXN0cmlidXRpb24gPSByZXNvbHZlKGltcG9ydC5tZXRhLmRpcm5hbWUsIFwiLi5cIik7XG5jb25zdCBwbGF0Zm9ybSA9IGBsaW51eC8ke3Byb2Nlc3MuYXJjaCA9PT0gXCJ4NjRcIiA/IFwiYW1kNjRcIiA6IFwiYXJtNjRcIn1gO1xuZGVjbGFyZSBjb25zdCBfX3dvcmtiZW5jaEd1aXhCb290c3RyYXBDb250cmFjdDogc3RyaW5nO1xuXG5mdW5jdGlvbiBndWl4Qm9vdHN0cmFwQ29udGV4dChyb290OiBzdHJpbmcsIGNoYW5uZWxzOiBzdHJpbmcsIGNvbnRleHQ6IHN0cmluZykge1xuICBjb25zdCBkb2NrZXJmaWxlUGF0aCA9IGpvaW4ocm9vdCwgZ3VpeEJvb3RzdHJhcERvY2tlcmZpbGUpLFxuICAgIGJvb3RzdHJhcFBhdGggPSBqb2luKHJvb3QsIGd1aXhCb290c3RyYXBQcm9ncmFtKTtcbiAgaWYgKCFleGlzdHNTeW5jKGRvY2tlcmZpbGVQYXRoKSB8fCAhZXhpc3RzU3luYyhib290c3RyYXBQYXRoKSkgcmV0dXJuO1xuICBjb25zdCBkb2NrZXJmaWxlID0gcmVhZEZpbGVTeW5jKGRvY2tlcmZpbGVQYXRoKTtcbiAgY29uc3QgYm9vdHN0cmFwID0gcmVhZEZpbGVTeW5jKGJvb3RzdHJhcFBhdGgpO1xuICBjb25zdCBjb250cmFjdCA9IGd1aXhCb290c3RyYXBDb250cmFjdChkb2NrZXJmaWxlLCBib290c3RyYXApO1xuICAvLyBPbmx5IHRoZSBzdGFuZGFyZCwgcmV2aWV3ZWQgcmVjaXBlIGNhbiBidWlsZCBmcm9tIHRoZXNlIHRocmVlIGZpbGVzLiBDdXN0b20gcmVjaXBlcyBrZWVwIHRoZSBmdWxsIGJ1aWxkIGNvbnRleHQuXG4gIGlmICh0eXBlb2YgX193b3JrYmVuY2hHdWl4Qm9vdHN0cmFwQ29udHJhY3QgIT09IFwic3RyaW5nXCIgfHwgY29udHJhY3QgIT09IF9fd29ya2JlbmNoR3VpeEJvb3RzdHJhcENvbnRyYWN0KSByZXR1cm47XG4gIGNvbnN0IGRlZmluaXRpb24gPSByZWFkRmlsZVN5bmMoY2hhbm5lbHMpO1xuICBta2RpclN5bmMoam9pbihjb250ZXh0LCBcInNjcmlwdHNcIiksIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICB3cml0ZUZpbGVTeW5jKGpvaW4oY29udGV4dCwgXCJEb2NrZXJmaWxlXCIpLCBkb2NrZXJmaWxlKTtcbiAgd3JpdGVGaWxlU3luYyhqb2luKGNvbnRleHQsIFwiY2hhbm5lbHMuc2NtXCIpLCBkZWZpbml0aW9uKTtcbiAgd3JpdGVGaWxlU3luYyhqb2luKGNvbnRleHQsIGd1aXhCb290c3RyYXBQcm9ncmFtKSwgYm9vdHN0cmFwKTtcbiAgY29uc3QgY2hhbm5lbERpZ2VzdCA9IGNyZWF0ZUhhc2goXCJzaGEyNTZcIikudXBkYXRlKGRlZmluaXRpb24pLmRpZ2VzdChcImhleFwiKTtcbiAgY29uc3QgcmVjaXBlID0gY3JlYXRlSGFzaChcInNoYTI1NlwiKVxuICAgIC51cGRhdGUoSlNPTi5zdHJpbmdpZnkoW3BsYXRmb3JtLCBjb250cmFjdCwgY2hhbm5lbERpZ2VzdF0pKVxuICAgIC5kaWdlc3QoXCJoZXhcIik7XG4gIHJldHVybiB7IHJlY2lwZSwgY2hhbm5lbERpZ2VzdCB9O1xufVxuXG4vKiogSW1hZ2UgcHJlcGFyYXRpb24gYW5kIHJlbGVhc2UgcGFja2FnaW5nIHNoYXJlIHRoZSBzYW1lIGxvY2tlZCBzdG9yZSBhbmQgYm9vdHN0cmFwLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIG1hbmFnZWRCdWlsZGVyKFxuICBzY29wZTogTWFuYWdlZFByb2Nlc3NTY29wZSxcbiAgYnVpbGRlcjogU3RvcmVNYW5hZ2VyLFxuICByb290OiBzdHJpbmcsXG4gIGNoYW5uZWxzOiBzdHJpbmcgfCB1bmRlZmluZWQsXG4gIHRlbXBvcmFyeTogc3RyaW5nLFxuKSB7XG4gIGNvbnN0IGJvb3RzdHJhcCA9IGB3b3JrYmVuY2gtYnVpbGRlcjoke3JhbmRvbVVVSUQoKX1gO1xuICBjb25zdCBjb250YWluZXIgPSBgd29ya2JlbmNoLWJ1aWxkZXItJHtyYW5kb21VVUlEKCl9YDtcbiAgY29uc3QgcnVuID0gKGFyZ3M6IHN0cmluZ1tdLCBjYXB0dXJlID0gZmFsc2UsIGNsZWFudXAgPSBmYWxzZSwgZXhlY3V0YWJsZSA9IFwiZG9ja2VyXCIpID0+XG4gICAgZXhlY3V0YWJsZSA9PT0gXCJkb2NrZXJcIiAmJiBhcmdzWzBdID09PSBcImJ1aWxkXCJcbiAgICAgID8gc2NvcGUucnVuKFxuICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcImJ1aWxka2l0LWJ1aWxkXCIsIFwiLS1cIiwgLi4uYXJncy5zbGljZSgxKV0sXG4gICAgICAgICAgeyBjYXB0dXJlLCBjbGVhbnVwIH0sXG4gICAgICAgIClcbiAgICAgIDogc2NvcGUucnVuKGV4ZWN1dGFibGUsIGFyZ3MsIHsgY2FwdHVyZSwgY2xlYW51cCB9KTtcbiAgY29uc3QgY29udGV4dCA9IGpvaW4odGVtcG9yYXJ5LCBcImd1aXgtYm9vdHN0cmFwXCIpO1xuICBjb25zdCBzdGFuZGFyZCA9IGNoYW5uZWxzID8gZ3VpeEJvb3RzdHJhcENvbnRleHQocm9vdCwgY2hhbm5lbHMsIGNvbnRleHQpIDogdW5kZWZpbmVkO1xuICBjb25zdCByZWNpcGUgPSBzdGFuZGFyZD8ucmVjaXBlO1xuICBjb25zdCByZXNvbHZlU3RvcmUgPSBhc3luYyAoaWRlbnRpdHk/OiBzdHJpbmcpOiBQcm9taXNlPHVua25vd24+ID0+XG4gICAgSlNPTi5wYXJzZShcbiAgICAgIGF3YWl0IHJ1bihcbiAgICAgICAgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwibWFuYWdlZC1idWlsZGVyLXN0b3JlXCIsXG4gICAgICAgICAgYnVpbGRlcixcbiAgICAgICAgICAuLi4oaWRlbnRpdHkgPyBbaWRlbnRpdHldIDogW10pLFxuICAgICAgICAgIC4uLihyZWNpcGUgPyBbXCItLXJlY2lwZVwiLCByZWNpcGVdIDogW10pLFxuICAgICAgICBdLFxuICAgICAgICB0cnVlLFxuICAgICAgICBmYWxzZSxcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICksXG4gICAgKTtcbiAgY29uc3QgcmV1c2VkID0gcmVjaXBlICYmIHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUZSRVNIX0dVSVhfQk9PVFNUUkFQICE9PSBcIjFcIiA/IGF3YWl0IHJlc29sdmVTdG9yZSgpIDogbnVsbDtcbiAgbGV0IGJvb3RzdHJhcEltYWdlID0gYm9vdHN0cmFwO1xuICBsZXQgc2VsZWN0ZWQgPSByZXVzZWQ7XG4gIGlmIChyZXVzZWQgIT09IG51bGwpIHtcbiAgICBjb25zdCByZXVzZWRTdG9yZSA9IHJlY29yZChyZXVzZWQsIFwiSW52YWxpZCByZXVzZWQgR3VpeCBib290c3RyYXBcIik7XG4gICAgaWYgKHR5cGVvZiByZXVzZWRTdG9yZS5pbWFnZSAhPT0gXCJzdHJpbmdcIiB8fCAhL15zaGEyNTY6W2EtZjAtOV17NjR9JC8udGVzdChyZXVzZWRTdG9yZS5pbWFnZSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJNYW5hZ2VkIEd1aXggcmV1c2UgcmVxdWlyZXMgYW4gaW1tdXRhYmxlIGJvb3RzdHJhcCBpbWFnZVwiKTtcbiAgICBib290c3RyYXBJbWFnZSA9IHJldXNlZFN0b3JlLmltYWdlO1xuICAgIGNvbnNvbGUubG9nKGBSZXVzaW5nIHRoZSB2ZXJpZmllZCBHdWl4IGJvb3RzdHJhcCAke2Jvb3RzdHJhcEltYWdlfWApO1xuICB9IGVsc2Uge1xuICAgIHNjb3BlLmRlZmVyKGFzeW5jICgpID0+IHtcbiAgICAgIGlmIChhd2FpdCBydW4oW1wiaW1hZ2VcIiwgXCJsc1wiLCBcIi0tcXVpZXRcIiwgXCItLWZpbHRlclwiLCBgcmVmZXJlbmNlPSR7Ym9vdHN0cmFwfWBdLCB0cnVlLCB0cnVlKSlcbiAgICAgICAgYXdhaXQgcnVuKFtcImltYWdlXCIsIFwicm1cIiwgYm9vdHN0cmFwXSwgZmFsc2UsIHRydWUpO1xuICAgIH0pO1xuICAgIGF3YWl0IHJ1bihbXG4gICAgICBcImJ1aWxkXCIsXG4gICAgICAuLi4oYnVpbGRlciA9PT0gXCJndWl4XCIgPyBbXCItLW5vLWNhY2hlLWZpbHRlclwiLCBcImJhc2VcIl0gOiBbXSksXG4gICAgICBcIi0tcGxhdGZvcm1cIixcbiAgICAgIHBsYXRmb3JtLFxuICAgICAgXCItLW5ldHdvcms9aG9zdFwiLFxuICAgICAgXCItLXVsaW1pdD1ub2ZpbGU9NjU1MzY6NjU1MzZcIixcbiAgICAgIFwiLS10YXJnZXRcIixcbiAgICAgIFwiYmFzZVwiLFxuICAgICAgXCItLWZpbGVcIixcbiAgICAgIHJlY2lwZSA/IGpvaW4oY29udGV4dCwgXCJEb2NrZXJmaWxlXCIpIDogam9pbihyb290LCBcIi5kZXZjb250YWluZXJcIiwgYnVpbGRlciwgXCJEb2NrZXJmaWxlXCIpLFxuICAgICAgXCItLXRhZ1wiLFxuICAgICAgYm9vdHN0cmFwLFxuICAgICAgLi4uKHJlY2lwZSA/IFtcIi0tbGFiZWxcIiwgYG9yZy53b3JrYmVuY2guZ3VpeC1ib290c3RyYXA9JHtyZWNpcGV9YF0gOiBbXSksXG4gICAgICAuLi4oY2hhbm5lbHMgJiYgIXJlY2lwZVxuICAgICAgICA/IFtcIi0tYnVpbGQtYXJnXCIsIGBXT1JLQkVOQ0hfR1VJWF9DSEFOTkVMUz0ke3JlbGF0aXZlKHJvb3QsIGNoYW5uZWxzKS5yZXBsYWNlQWxsKFwiXFxcXFwiLCBcIi9cIil9YF1cbiAgICAgICAgOiBbXSksXG4gICAgICByZWNpcGUgPyBjb250ZXh0IDogcm9vdCxcbiAgICBdKTtcbiAgICBzZWxlY3RlZCA9IGF3YWl0IHJlc29sdmVTdG9yZShhd2FpdCBydW4oW1wiaW1hZ2VcIiwgXCJpbnNwZWN0XCIsIFwiLS1mb3JtYXRcIiwgXCJ7ey5JZH19XCIsIGJvb3RzdHJhcF0sIHRydWUpKTtcbiAgfVxuICBjb25zdCBtYW5hZ2VkID0gcmVjb3JkKHNlbGVjdGVkLCBcIkludmFsaWQgbWFuYWdlZCBidWlsZGVyIHN0b3JlXCIpO1xuICBjb25zdCB7IGtleSwgZGlyZWN0b3J5IH0gPSBtYW5hZ2VkO1xuICBpZiAodHlwZW9mIGtleSAhPT0gXCJzdHJpbmdcIiB8fCB0eXBlb2YgZGlyZWN0b3J5ICE9PSBcInN0cmluZ1wiKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG1hbmFnZWQgYnVpbGRlciBpZGVudGl0eVwiKTtcbiAgY29uc3Qgdm9sdW1lcyA9IHJlY29yZHMobWFuYWdlZC52b2x1bWVzLCBcIkludmFsaWQgbWFuYWdlZCBidWlsZGVyIHZvbHVtZXNcIik7XG4gIGNvbnN0IG1vdW50cyA9IHZvbHVtZXMuZmxhdE1hcCgoeyBuYW1lLCBkZXN0aW5hdGlvbiB9KSA9PiB7XG4gICAgaWYgKHR5cGVvZiBuYW1lICE9PSBcInN0cmluZ1wiIHx8IHR5cGVvZiBkZXN0aW5hdGlvbiAhPT0gXCJzdHJpbmdcIikgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBtYW5hZ2VkIGJ1aWxkZXIgbW91bnRcIik7XG4gICAgcmV0dXJuIFtcIi0tbW91bnRcIiwgbW91bnRGaWVsZHMoXCJ0eXBlPXZvbHVtZVwiLCBgc3JjPSR7bmFtZX1gLCBgZHN0PSR7ZGVzdGluYXRpb259YCldO1xuICB9KTtcbiAgc2NvcGUuZGVmZXIoYXN5bmMgKCkgPT4ge1xuICAgIGlmIChhd2FpdCBydW4oW1wiY29udGFpbmVyXCIsIFwibHNcIiwgXCItLWFsbFwiLCBcIi0tcXVpZXRcIiwgXCItLWZpbHRlclwiLCBgbmFtZT1eLyR7Y29udGFpbmVyfSRgXSwgdHJ1ZSwgdHJ1ZSkpXG4gICAgICBhd2FpdCBydW4oW1wicm1cIiwgY29udGFpbmVyXSwgZmFsc2UsIHRydWUpO1xuICB9KTtcbiAgc2NvcGUuZGVmZXIoYXN5bmMgKCkgPT4ge1xuICAgIGlmIChhd2FpdCBydW4oW1wiY29udGFpbmVyXCIsIFwibHNcIiwgXCItLWFsbFwiLCBcIi0tcXVpZXRcIiwgXCItLWZpbHRlclwiLCBgbmFtZT1eLyR7Y29udGFpbmVyfSRgXSwgdHJ1ZSwgdHJ1ZSkpXG4gICAgICBhd2FpdCBydW4oW1wic3RvcFwiLCBjb250YWluZXJdLCBmYWxzZSwgdHJ1ZSk7XG4gIH0sIFwic2h1dGRvd25cIik7XG5cbiAgcmV0dXJuIHtcbiAgICBrZXksXG4gICAgZGlyZWN0b3J5LFxuICAgIGNvbnRhaW5lcixcbiAgICBjaGFubmVsRGlnZXN0OiBzdGFuZGFyZD8uY2hhbm5lbERpZ2VzdCxcbiAgICBhc3luYyBleGVjdXRlKGFyZ3M6IHN0cmluZ1tdLCBjb21tYW5kOiBzdHJpbmdbXSkge1xuICAgICAgYXdhaXQgcnVuKFtcbiAgICAgICAgXCJjcmVhdGVcIixcbiAgICAgICAgXCItLXBsYXRmb3JtXCIsXG4gICAgICAgIHBsYXRmb3JtLFxuICAgICAgICBcIi0tbmFtZVwiLFxuICAgICAgICBjb250YWluZXIsXG4gICAgICAgIC4uLihwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUFJFUEFSQVRJT05fT1BFUkFUSU9OXG4gICAgICAgICAgPyBbXCItLWxhYmVsXCIsIGAke2ltYWdlT3BlcmF0aW9uTGFiZWx9PSR7cHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BSRVBBUkFUSU9OX09QRVJBVElPTn1gXVxuICAgICAgICAgIDogW10pLFxuICAgICAgICAuLi5tYW5hZ2VkQnVpbGRlclBlcm1pc3Npb25zKGJ1aWxkZXIpLFxuICAgICAgICAuLi5tb3VudHMsXG4gICAgICAgIC4uLmFyZ3MsXG4gICAgICAgIFwiLS1lbnRyeXBvaW50XCIsXG4gICAgICAgIFwiL2Jpbi9zaFwiLFxuICAgICAgICBib290c3RyYXBJbWFnZSxcbiAgICAgICAgLi4uY29tbWFuZCxcbiAgICAgIF0pO1xuICAgICAgYXdhaXQgcnVuKFtcInN0YXJ0XCIsIFwiLS1hdHRhY2hcIiwgY29udGFpbmVyXSk7XG4gICAgICBjb25zdCBzdGF0dXMgPSBhd2FpdCBydW4oW1wiaW5zcGVjdFwiLCBcIi0tZm9ybWF0XCIsIFwie3suU3RhdGUuRXhpdENvZGV9fVwiLCBjb250YWluZXJdLCB0cnVlKTtcbiAgICAgIGlmIChzdGF0dXMgIT09IFwiMFwiKSB0aHJvdyBuZXcgRXJyb3IoYCR7YnVpbGRlcn0gcHJlcGFyYXRpb24gZmFpbGVkOiBleGl0ICR7c3RhdHVzfWApO1xuICAgIH0sXG4gIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFlBQVksa0JBQWtCO0FBQ3ZDLFNBQVMsWUFBWSxXQUFXLGNBQWMscUJBQXFCO0FBQ25FLFNBQVMsTUFBTSxVQUFVLGVBQWU7QUFDeEMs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LENBQUMsRUFBRSxNQUFNLFlBQVksTUFBTTtBQUN4RCxRQUFJLE9BQU8sU0FBUyxZQUFZLE9BQU8sZ0JBQWdCLFNBQVUsT0FBTSxJQUFJLE1BQU0sK0JBQStCO0FBQ2hILFdBQU8sQ0FBQyxXQUFXLFlBQVksZUFBZSxPQUFPLElBQUksSUFBSSxPQUFPLFdBQVcsRUFBRSxDQUFDO0FBQUEsRUFDcEYsQ0FBQztBQUNELFFBQU0sTUFBTSxZQUFZO0FBQ3RCLFFBQUksTUFBTSxJQUFJLENBQUMsYUFBYSxNQUFNLFNBQVMsV0FBVyxZQUFZLFVBQVUsU0FBUyxHQUFHLEdBQUcsTUFBTSxJQUFJO0FBQ25HLFlBQU0sSUFBSSxDQUFDLE1BQU0sU0FBUyxHQUFHLE9BQU8sSUFBSTtBQUFBLEVBQzVDLENBQUM7QUFDRCxRQUFNLE1BQU0sWUFBWTtBQUN0QixRQUFJLE1BQU0sSUFBSSxDQUFDLGFBQWEsTUFBTSxTQUFTLFdBQVcsWUFBWSxVQUFVLFNBQVMsR0FBRyxHQUFHLE1BQU0sSUFBSTtBQUNuRyxZQUFNLElBQUksQ0FBQyxRQUFRLFNBQVMsR0FBRyxPQUFPLElBQUk7QUFBQSxFQUM5QyxHQUFHLFVBQVU7QUFFYixTQUFPO0FBQUEsSUFDTDtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQSxlQUFlLFVBQVU7QUFBQSxJQUN6QixNQUFNLFFBQVEsTUFBZ0IsU0FBbUI7QUFDL0MsWUFBTSxJQUFJO0FBQUEsUUFDUjtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBLEdBQUksUUFBUSxJQUFJLGtDQUNaLENBQUMsV0FBVyxHQUFHLG1CQUFtQixJQUFJLFFBQVEsSUFBSSwrQkFBK0IsRUFBRSxJQUNuRixDQUFDO0FBQUEsUUFDTCxHQUFHLDBCQUEwQixPQUFPO0FBQUEsUUFDcEMsR0FBRztBQUFBLFFBQ0gsR0FBRztBQUFBLFFBQ0g7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0EsR0FBRztBQUFBLE1BQ0wsQ0FBQztBQUNELFlBQU0sSUFBSSxDQUFDLFNBQVMsWUFBWSxTQUFTLENBQUM7QUFDMUMsWUFBTSxTQUFTLE1BQU0sSUFBSSxDQUFDLFdBQVcsWUFBWSx1QkFBdUIsU0FBUyxHQUFHLElBQUk7QUFDeEYsVUFBSSxXQUFXLElBQUssT0FBTSxJQUFJLE1BQU0sR0FBRyxPQUFPLDZCQUE2QixNQUFNLEVBQUU7QUFBQSxJQUNyRjtBQUFBLEVBQ0Y7QUFDRjsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL21hbmFnZWQtYnVpbGRlci5tanMifQ==
