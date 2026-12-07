import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { guixBootstrapContract, guixBootstrapDockerfile, guixBootstrapProgram } from "./managed-files.mjs";
import { record, records } from "../app/src/core/runtime/values.mjs";
import {
  managedBuilderPermissions,
  imageOperationLabel,
  mountFields,
  type StoreManager,
} from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import type { ManagedProcessScope } from "./managed-process.mjs";

const distribution = resolve(import.meta.dirname, "..");
const platform = `linux/${process.arch === "x64" ? "amd64" : "arm64"}`;
declare const __workbenchGuixBootstrapContract: string;

function guixBootstrapContext(root: string, channels: string, context: string) {
  const dockerfilePath = join(root, guixBootstrapDockerfile),
    bootstrapPath = join(root, guixBootstrapProgram);
  if (!existsSync(dockerfilePath) || !existsSync(bootstrapPath)) return;
  const dockerfile = readFileSync(dockerfilePath);
  const bootstrap = readFileSync(bootstrapPath);
  const contract = guixBootstrapContract(dockerfile, bootstrap);
  // Only the standard, reviewed recipe can build from these three files. Custom recipes keep the full build context.
  if (typeof __workbenchGuixBootstrapContract !== "string" || contract !== __workbenchGuixBootstrapContract) return;
  const definition = readFileSync(channels);
  mkdirSync(join(context, "scripts"), { recursive: true });
  writeFileSync(join(context, "Dockerfile"), dockerfile);
  writeFileSync(join(context, "channels.scm"), definition);
  writeFileSync(join(context, guixBootstrapProgram), bootstrap);
  const channelDigest = createHash("sha256").update(definition).digest("hex");
  const recipe = createHash("sha256")
    .update(JSON.stringify([platform, contract, channelDigest]))
    .digest("hex");
  return { recipe, channelDigest };
}

/** Image preparation and release packaging share the same locked store and bootstrap. */
export async function managedBuilder(
  scope: ManagedProcessScope,
  builder: StoreManager,
  root: string,
  channels: string | undefined,
  temporary: string,
) {
  const bootstrap = `workbench-builder:${randomUUID()}`;
  const container = `workbench-builder-${randomUUID()}`;
  const run = (args: string[], capture = false, cleanup = false, executable = "docker") =>
    executable === "docker" && args[0] === "build"
      ? scope.run(
          process.execPath,
          [join(distribution, "bin/workbench.mjs"), "buildkit-build", "--", ...args.slice(1)],
          { capture, cleanup },
        )
      : scope.run(executable, args, { capture, cleanup });
  const context = join(temporary, "guix-bootstrap");
  const standard = channels ? guixBootstrapContext(root, channels, context) : undefined;
  const recipe = standard?.recipe;
  const resolveStore = async (identity?: string): Promise<unknown> =>
    JSON.parse(
      await run(
        [
          join(distribution, "bin/workbench.mjs"),
          "managed-builder-store",
          builder,
          ...(identity ? [identity] : []),
          ...(recipe ? ["--recipe", recipe] : []),
        ],
        true,
        false,
        process.execPath,
      ),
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
      ...(builder === "guix" ? ["--no-cache-filter", "base"] : []),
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
      ...(recipe ? ["--label", `org.workbench.guix-bootstrap=${recipe}`] : []),
      ...(channels && !recipe
        ? ["--build-arg", `WORKBENCH_GUIX_CHANNELS=${relative(root, channels).replaceAll("\\", "/")}`]
        : []),
      recipe ? context : root,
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
    async execute(args: string[], command: string[]) {
      await run([
        "create",
        "--platform",
        platform,
        "--name",
        container,
        ...(process.env.WORKBENCH_PREPARATION_OPERATION
          ? ["--label", `${imageOperationLabel}=${process.env.WORKBENCH_PREPARATION_OPERATION}`]
          : []),
        ...managedBuilderPermissions(builder),
        ...mounts,
        ...args,
        "--entrypoint",
        "/bin/sh",
        bootstrapImage,
        ...command,
      ]);
      await run(["start", "--attach", container]);
      const status = await run(["inspect", "--format", "{{.State.ExitCode}}", container], true);
      if (status !== "0") throw new Error(`${builder} preparation failed: exit ${status}`);
    },
  };
}
