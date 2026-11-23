import { required, isStringArray } from "../app/src/core/runtime/values.mjs";
import { guixImageDefinition } from "./pack-guix-image.mjs";
import { withManagedProcesses } from "./managed-process.mjs";
import { importManagedImage } from "./managed-image-import.mjs";
import { managedBuilder } from "./managed-builder.mjs";
import {
  PreparationStore,
  builderOwner,
  guixChannelFile,
  managedStorePin,
  mountFields,
  type ManagedStorePin,
} from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { managedProfileArchive } from "../app/src/core/execution/environments/managed/profile-transfer.mjs";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

// Builder recipes assemble only declared closures. Verification is a separate fresh-source invocation.
const exporting = process.env.WORKBENCH_MANAGED_PROFILE_EXPORT === "1";
const [builder, destination] = process.argv.slice(2);
if ((builder !== "nix" && builder !== "guix") || !destination)
  throw new Error("Use prepare-managed-development.mjs nix|guix DESTINATION");
const root = process.cwd();
const inputs = process.env.WORKBENCH_IMAGE_INPUTS;
if (!/^[a-f0-9]{64}$/.test(inputs ?? ""))
  throw new Error("Use workbench development prepare to select the image inputs");
const store = process.env.WORKBENCH_PREPARATION_STORE;
if (store !== PreparationStore.System && store !== PreparationStore.Managed)
  throw new Error("Use workbench development prepare to select the preparation store");
if (builder === "nix" && store === PreparationStore.System) process.env.NIX_REMOTE = "daemon";
const distribution = resolve(import.meta.dirname, "..");
const architecture = process.env.WORKBENCH_IMAGE_ARCHITECTURE ?? process.arch;
if (!["x64", "arm64"].includes(architecture)) throw new Error("Unsupported managed image architecture");
await withManagedProcesses(async (scope) => {
  const roots: unknown = JSON.parse(
    await scope.run(process.execPath, [join(distribution, "bin/workbench.mjs"), "image-roots"], {
      capture: true,
      cwd: root,
    }),
  );
  if (!isStringArray(roots) || !roots.length) throw new Error("Prepared managed images need configured language roots");
  const temporary = mkdtempSync(join(exporting ? dirname(resolve(destination)) : tmpdir(), ".workbench-managed-"));
  scope.defer(() => {
    rmSync(temporary, { recursive: true, force: true });
  });
  const result = process.env.WORKBENCH_PREPARATION_RESULT;
  let pin: ManagedStorePin | undefined;
  writeFileSync(join(temporary, "roots.json"), JSON.stringify(roots));
  mkdirSync(join(temporary, "profiles"));
  if (store === PreparationStore.System) {
    console.log(
      `Preparing ${builder} ${exporting ? "profile archive" : "image"} using the host store at ${builder === "nix" ? "/nix/store" : "/gnu/store"}`,
    );
    await scope.run(process.execPath, [
      join(distribution, "bin/workbench.mjs"),
      "managed-image-prepare",
      builder,
      destination,
      join(temporary, "roots.json"),
      temporary,
    ]);
  } else {
    const channels =
      builder === "guix" ? guixChannelFile(root, join(root, required(roots[0], "Missing managed root"))) : undefined;
    const session = await managedBuilder(scope, builder, root, channels, temporary);
    const { key, directory, container, channelDigest } = session;
    console.log(
      `Preparing ${builder} ${exporting ? "profile archive" : "image"} using the managed Docker store at ${directory}`,
    );
    await session.execute(
      [
        "--mount",
        mountFields("type=bind", `src=${root}`, "dst=/preparation", "readonly"),
        "--mount",
        mountFields("type=bind", `src=${temporary}`, "dst=/output"),
        "--mount",
        mountFields("type=bind", `src=${distribution}`, "dst=/workbench", "readonly"),
        "--env",
        "WORKBENCH_PREPARATION_DISTRIBUTION=/workbench",
        "--env",
        `WORKBENCH_MANAGED_CORES=${String(process.env.WORKBENCH_MANAGED_CORES ?? 1)}`,
        "--env",
        `WORKBENCH_MANAGED_JOBS=${String(process.env.WORKBENCH_MANAGED_JOBS ?? 1)}`,
        "--env",
        "WORKBENCH_ROOTS_FILE=/output/roots.json",
        "--env",
        `WORKBENCH_IMAGE_INPUTS=${String(inputs)}`,
        "--env",
        `WORKBENCH_IMAGE_ARCHITECTURE=${architecture}`,
        "--env",
        `WORKBENCH_ARTIFACT_KIND=${process.env.WORKBENCH_ARTIFACT_KIND ?? "development"}`,
        ...(exporting ? ["--env", "WORKBENCH_MANAGED_PROFILE_EXPORT=1"] : []),
        "--env",
        `WORKBENCH_PRIVATE_BUILDER=${key}`,
        ...(channelDigest ? ["--env", `WORKBENCH_GUIX_BOOTSTRAP_CHANNELS=${channelDigest}`] : []),
        "--env",
        `WORKBENCH_PREPARATION_OWNER=${process.env.WORKBENCH_PREPARATION_OWNER ?? builderOwner(root)}`,
        "--workdir",
        "/preparation",
      ],
      ["/preparation/.devcontainer/managed-build.sh", builder],
    );
    if (!exporting) {
      // The builder produces a Docker archive; Docker owns importing its layers and metadata.
      const archive = readFileSync(join(temporary, "image-path"), "utf8").trim();
      if (!archive.startsWith(builder === "guix" ? "/gnu/store/" : "/nix/store/"))
        throw new Error("Builder returned an invalid image store path");
      if (result) {
        pin = managedStorePin(JSON.parse(readFileSync(join(temporary, "store-pin.json"), "utf8")));
        if (pin.builder !== builder || pin.key !== key) throw new Error("Builder reported a different store pin");
      }
      await importManagedImage(scope, archive, destination, container);
    }
  }
  if (exporting) {
    linkSync(join(temporary, managedProfileArchive), destination);
    return;
  }
  if (builder === "guix") {
    const { materialize } = guixImageDefinition(root);
    await scope.run(process.execPath, [
      join(distribution, "bin/workbench.mjs"),
      "image-finalize",
      destination,
      destination,
      ...(materialize.length ? ["--materialize", ...materialize] : []),
    ]);
  }
  if (result && pin) writeAtomic(result, JSON.stringify(pin) + "\n", 0o600);
});
