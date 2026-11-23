// Generated from prepare-managed-development.mts; edit the TypeScript source.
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
  mountFields
} from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { managedProfileArchive } from "../app/src/core/execution/environments/managed/profile-transfer.mjs";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
const exporting = process.env.WORKBENCH_MANAGED_PROFILE_EXPORT === "1";
const [builder, destination] = process.argv.slice(2);
if (builder !== "nix" && builder !== "guix" || !destination)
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
  const roots = JSON.parse(
    await scope.run(process.execPath, [join(distribution, "bin/workbench.mjs"), "image-roots"], {
      capture: true,
      cwd: root
    })
  );
  if (!isStringArray(roots) || !roots.length) throw new Error("Prepared managed images need configured language roots");
  const temporary = mkdtempSync(join(exporting ? dirname(resolve(destination)) : tmpdir(), ".workbench-managed-"));
  scope.defer(() => {
    rmSync(temporary, { recursive: true, force: true });
  });
  const result = process.env.WORKBENCH_PREPARATION_RESULT;
  let pin;
  writeFileSync(join(temporary, "roots.json"), JSON.stringify(roots));
  mkdirSync(join(temporary, "profiles"));
  if (store === PreparationStore.System) {
    console.log(
      `Preparing ${builder} ${exporting ? "profile archive" : "image"} using the host store at ${builder === "nix" ? "/nix/store" : "/gnu/store"}`
    );
    await scope.run(process.execPath, [
      join(distribution, "bin/workbench.mjs"),
      "managed-image-prepare",
      builder,
      destination,
      join(temporary, "roots.json"),
      temporary
    ]);
  } else {
    const channels = builder === "guix" ? guixChannelFile(root, join(root, required(roots[0], "Missing managed root"))) : void 0;
    const session = await managedBuilder(scope, builder, root, channels, temporary);
    const { key, directory, container, channelDigest } = session;
    console.log(
      `Preparing ${builder} ${exporting ? "profile archive" : "image"} using the managed Docker store at ${directory}`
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
        ...exporting ? ["--env", "WORKBENCH_MANAGED_PROFILE_EXPORT=1"] : [],
        "--env",
        `WORKBENCH_PRIVATE_BUILDER=${key}`,
        ...channelDigest ? ["--env", `WORKBENCH_GUIX_BOOTSTRAP_CHANNELS=${channelDigest}`] : [],
        "--env",
        `WORKBENCH_PREPARATION_OWNER=${process.env.WORKBENCH_PREPARATION_OWNER ?? builderOwner(root)}`,
        "--workdir",
        "/preparation"
      ],
      ["/preparation/.devcontainer/managed-build.sh", builder]
    );
    if (!exporting) {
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
      ...materialize.length ? ["--materialize", ...materialize] : []
    ]);
  }
  if (result && pin) writeAtomic(result, JSON.stringify(pin) + "\n", 384);
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtbWFuYWdlZC1kZXZlbG9wbWVudC5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgcmVxdWlyZWQsIGlzU3RyaW5nQXJyYXkgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgZ3VpeEltYWdlRGVmaW5pdGlvbiB9IGZyb20gXCIuL3BhY2stZ3VpeC1pbWFnZS5tanNcIjtcbmltcG9ydCB7IHdpdGhNYW5hZ2VkUHJvY2Vzc2VzIH0gZnJvbSBcIi4vbWFuYWdlZC1wcm9jZXNzLm1qc1wiO1xuaW1wb3J0IHsgaW1wb3J0TWFuYWdlZEltYWdlIH0gZnJvbSBcIi4vbWFuYWdlZC1pbWFnZS1pbXBvcnQubWpzXCI7XG5pbXBvcnQgeyBtYW5hZ2VkQnVpbGRlciB9IGZyb20gXCIuL21hbmFnZWQtYnVpbGRlci5tanNcIjtcbmltcG9ydCB7XG4gIFByZXBhcmF0aW9uU3RvcmUsXG4gIGJ1aWxkZXJPd25lcixcbiAgZ3VpeENoYW5uZWxGaWxlLFxuICBtYW5hZ2VkU3RvcmVQaW4sXG4gIG1vdW50RmllbGRzLFxuICB0eXBlIE1hbmFnZWRTdG9yZVBpbixcbn0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvbWFuYWdlZC1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IHdyaXRlQXRvbWljIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL2ZpbGUtcHVibGljYXRpb24ubWpzXCI7XG5pbXBvcnQgeyBtYW5hZ2VkUHJvZmlsZUFyY2hpdmUgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9wcm9maWxlLXRyYW5zZmVyLm1qc1wiO1xuaW1wb3J0IHsgbGlua1N5bmMsIG1rZGlyU3luYywgbWtkdGVtcFN5bmMsIHJlYWRGaWxlU3luYywgcm1TeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luLCByZXNvbHZlIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuXG4vLyBCdWlsZGVyIHJlY2lwZXMgYXNzZW1ibGUgb25seSBkZWNsYXJlZCBjbG9zdXJlcy4gVmVyaWZpY2F0aW9uIGlzIGEgc2VwYXJhdGUgZnJlc2gtc291cmNlIGludm9jYXRpb24uXG5jb25zdCBleHBvcnRpbmcgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTUFOQUdFRF9QUk9GSUxFX0VYUE9SVCA9PT0gXCIxXCI7XG5jb25zdCBbYnVpbGRlciwgZGVzdGluYXRpb25dID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDIpO1xuaWYgKChidWlsZGVyICE9PSBcIm5peFwiICYmIGJ1aWxkZXIgIT09IFwiZ3VpeFwiKSB8fCAhZGVzdGluYXRpb24pXG4gIHRocm93IG5ldyBFcnJvcihcIlVzZSBwcmVwYXJlLW1hbmFnZWQtZGV2ZWxvcG1lbnQubWpzIG5peHxndWl4IERFU1RJTkFUSU9OXCIpO1xuY29uc3Qgcm9vdCA9IHByb2Nlc3MuY3dkKCk7XG5jb25zdCBpbnB1dHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfSU1BR0VfSU5QVVRTO1xuaWYgKCEvXlthLWYwLTldezY0fSQvLnRlc3QoaW5wdXRzID8/IFwiXCIpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJVc2Ugd29ya2JlbmNoIGRldmVsb3BtZW50IHByZXBhcmUgdG8gc2VsZWN0IHRoZSBpbWFnZSBpbnB1dHNcIik7XG5jb25zdCBzdG9yZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9QUkVQQVJBVElPTl9TVE9SRTtcbmlmIChzdG9yZSAhPT0gUHJlcGFyYXRpb25TdG9yZS5TeXN0ZW0gJiYgc3RvcmUgIT09IFByZXBhcmF0aW9uU3RvcmUuTWFuYWdlZClcbiAgdGhyb3cgbmV3IEVycm9yKFwiVXNlIHdvcmtiZW5jaCBkZXZlbG9wbWVudCBwcmVwYXJlIHRvIHNlbGVjdCB0aGUgcHJlcGFyYXRpb24gc3RvcmVcIik7XG5pZiAoYnVpbGRlciA9PT0gXCJuaXhcIiAmJiBzdG9yZSA9PT0gUHJlcGFyYXRpb25TdG9yZS5TeXN0ZW0pIHByb2Nlc3MuZW52Lk5JWF9SRU1PVEUgPSBcImRhZW1vblwiO1xuY29uc3QgZGlzdHJpYnV0aW9uID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uXCIpO1xuY29uc3QgYXJjaGl0ZWN0dXJlID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0lNQUdFX0FSQ0hJVEVDVFVSRSA/PyBwcm9jZXNzLmFyY2g7XG5pZiAoIVtcIng2NFwiLCBcImFybTY0XCJdLmluY2x1ZGVzKGFyY2hpdGVjdHVyZSkpIHRocm93IG5ldyBFcnJvcihcIlVuc3VwcG9ydGVkIG1hbmFnZWQgaW1hZ2UgYXJjaGl0ZWN0dXJlXCIpO1xuYXdhaXQgd2l0aE1hbmFnZWRQcm9jZXNzZXMoYXN5bmMgKHNjb3BlKSA9PiB7XG4gIGNvbnN0IHJvb3RzOiB1bmtub3duID0gSlNPTi5wYXJzZShcbiAgICBhd2FpdCBzY29wZS5ydW4ocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLCBcImltYWdlLXJvb3RzXCJdLCB7XG4gICAgICBjYXB0dXJlOiB0cnVlLFxuICAgICAgY3dkOiByb290LFxuICAgIH0pLFxuICApO1xuICBpZiAoIWlzU3RyaW5nQXJyYXkocm9vdHMpIHx8ICFyb290cy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIG1hbmFnZWQgaW1hZ2VzIG5lZWQgY29uZmlndXJlZCBsYW5ndWFnZSByb290c1wiKTtcbiAgY29uc3QgdGVtcG9yYXJ5ID0gbWtkdGVtcFN5bmMoam9pbihleHBvcnRpbmcgPyBkaXJuYW1lKHJlc29sdmUoZGVzdGluYXRpb24pKSA6IHRtcGRpcigpLCBcIi53b3JrYmVuY2gtbWFuYWdlZC1cIikpO1xuICBzY29wZS5kZWZlcigoKSA9PiB7XG4gICAgcm1TeW5jKHRlbXBvcmFyeSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICB9KTtcbiAgY29uc3QgcmVzdWx0ID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BSRVBBUkFUSU9OX1JFU1VMVDtcbiAgbGV0IHBpbjogTWFuYWdlZFN0b3JlUGluIHwgdW5kZWZpbmVkO1xuICB3cml0ZUZpbGVTeW5jKGpvaW4odGVtcG9yYXJ5LCBcInJvb3RzLmpzb25cIiksIEpTT04uc3RyaW5naWZ5KHJvb3RzKSk7XG4gIG1rZGlyU3luYyhqb2luKHRlbXBvcmFyeSwgXCJwcm9maWxlc1wiKSk7XG4gIGlmIChzdG9yZSA9PT0gUHJlcGFyYXRpb25TdG9yZS5TeXN0ZW0pIHtcbiAgICBjb25zb2xlLmxvZyhcbiAgICAgIGBQcmVwYXJpbmcgJHtidWlsZGVyfSAke2V4cG9ydGluZyA/IFwicHJvZmlsZSBhcmNoaXZlXCIgOiBcImltYWdlXCJ9IHVzaW5nIHRoZSBob3N0IHN0b3JlIGF0ICR7YnVpbGRlciA9PT0gXCJuaXhcIiA/IFwiL25peC9zdG9yZVwiIDogXCIvZ251L3N0b3JlXCJ9YCxcbiAgICApO1xuICAgIGF3YWl0IHNjb3BlLnJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgIFwibWFuYWdlZC1pbWFnZS1wcmVwYXJlXCIsXG4gICAgICBidWlsZGVyLFxuICAgICAgZGVzdGluYXRpb24sXG4gICAgICBqb2luKHRlbXBvcmFyeSwgXCJyb290cy5qc29uXCIpLFxuICAgICAgdGVtcG9yYXJ5LFxuICAgIF0pO1xuICB9IGVsc2Uge1xuICAgIGNvbnN0IGNoYW5uZWxzID1cbiAgICAgIGJ1aWxkZXIgPT09IFwiZ3VpeFwiID8gZ3VpeENoYW5uZWxGaWxlKHJvb3QsIGpvaW4ocm9vdCwgcmVxdWlyZWQocm9vdHNbMF0sIFwiTWlzc2luZyBtYW5hZ2VkIHJvb3RcIikpKSA6IHVuZGVmaW5lZDtcbiAgICBjb25zdCBzZXNzaW9uID0gYXdhaXQgbWFuYWdlZEJ1aWxkZXIoc2NvcGUsIGJ1aWxkZXIsIHJvb3QsIGNoYW5uZWxzLCB0ZW1wb3JhcnkpO1xuICAgIGNvbnN0IHsga2V5LCBkaXJlY3RvcnksIGNvbnRhaW5lciwgY2hhbm5lbERpZ2VzdCB9ID0gc2Vzc2lvbjtcbiAgICBjb25zb2xlLmxvZyhcbiAgICAgIGBQcmVwYXJpbmcgJHtidWlsZGVyfSAke2V4cG9ydGluZyA/IFwicHJvZmlsZSBhcmNoaXZlXCIgOiBcImltYWdlXCJ9IHVzaW5nIHRoZSBtYW5hZ2VkIERvY2tlciBzdG9yZSBhdCAke2RpcmVjdG9yeX1gLFxuICAgICk7XG4gICAgYXdhaXQgc2Vzc2lvbi5leGVjdXRlKFxuICAgICAgW1xuICAgICAgICBcIi0tbW91bnRcIixcbiAgICAgICAgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke3Jvb3R9YCwgXCJkc3Q9L3ByZXBhcmF0aW9uXCIsIFwicmVhZG9ubHlcIiksXG4gICAgICAgIFwiLS1tb3VudFwiLFxuICAgICAgICBtb3VudEZpZWxkcyhcInR5cGU9YmluZFwiLCBgc3JjPSR7dGVtcG9yYXJ5fWAsIFwiZHN0PS9vdXRwdXRcIiksXG4gICAgICAgIFwiLS1tb3VudFwiLFxuICAgICAgICBtb3VudEZpZWxkcyhcInR5cGU9YmluZFwiLCBgc3JjPSR7ZGlzdHJpYnV0aW9ufWAsIFwiZHN0PS93b3JrYmVuY2hcIiwgXCJyZWFkb25seVwiKSxcbiAgICAgICAgXCItLWVudlwiLFxuICAgICAgICBcIldPUktCRU5DSF9QUkVQQVJBVElPTl9ESVNUUklCVVRJT049L3dvcmtiZW5jaFwiLFxuICAgICAgICBcIi0tZW52XCIsXG4gICAgICAgIGBXT1JLQkVOQ0hfTUFOQUdFRF9DT1JFUz0ke1N0cmluZyhwcm9jZXNzLmVudi5XT1JLQkVOQ0hfTUFOQUdFRF9DT1JFUyA/PyAxKX1gLFxuICAgICAgICBcIi0tZW52XCIsXG4gICAgICAgIGBXT1JLQkVOQ0hfTUFOQUdFRF9KT0JTPSR7U3RyaW5nKHByb2Nlc3MuZW52LldPUktCRU5DSF9NQU5BR0VEX0pPQlMgPz8gMSl9YCxcbiAgICAgICAgXCItLWVudlwiLFxuICAgICAgICBcIldPUktCRU5DSF9ST09UU19GSUxFPS9vdXRwdXQvcm9vdHMuanNvblwiLFxuICAgICAgICBcIi0tZW52XCIsXG4gICAgICAgIGBXT1JLQkVOQ0hfSU1BR0VfSU5QVVRTPSR7U3RyaW5nKGlucHV0cyl9YCxcbiAgICAgICAgXCItLWVudlwiLFxuICAgICAgICBgV09SS0JFTkNIX0lNQUdFX0FSQ0hJVEVDVFVSRT0ke2FyY2hpdGVjdHVyZX1gLFxuICAgICAgICBcIi0tZW52XCIsXG4gICAgICAgIGBXT1JLQkVOQ0hfQVJUSUZBQ1RfS0lORD0ke3Byb2Nlc3MuZW52LldPUktCRU5DSF9BUlRJRkFDVF9LSU5EID8/IFwiZGV2ZWxvcG1lbnRcIn1gLFxuICAgICAgICAuLi4oZXhwb3J0aW5nID8gW1wiLS1lbnZcIiwgXCJXT1JLQkVOQ0hfTUFOQUdFRF9QUk9GSUxFX0VYUE9SVD0xXCJdIDogW10pLFxuICAgICAgICBcIi0tZW52XCIsXG4gICAgICAgIGBXT1JLQkVOQ0hfUFJJVkFURV9CVUlMREVSPSR7a2V5fWAsXG4gICAgICAgIC4uLihjaGFubmVsRGlnZXN0ID8gW1wiLS1lbnZcIiwgYFdPUktCRU5DSF9HVUlYX0JPT1RTVFJBUF9DSEFOTkVMUz0ke2NoYW5uZWxEaWdlc3R9YF0gOiBbXSksXG4gICAgICAgIFwiLS1lbnZcIixcbiAgICAgICAgYFdPUktCRU5DSF9QUkVQQVJBVElPTl9PV05FUj0ke3Byb2Nlc3MuZW52LldPUktCRU5DSF9QUkVQQVJBVElPTl9PV05FUiA/PyBidWlsZGVyT3duZXIocm9vdCl9YCxcbiAgICAgICAgXCItLXdvcmtkaXJcIixcbiAgICAgICAgXCIvcHJlcGFyYXRpb25cIixcbiAgICAgIF0sXG4gICAgICBbXCIvcHJlcGFyYXRpb24vLmRldmNvbnRhaW5lci9tYW5hZ2VkLWJ1aWxkLnNoXCIsIGJ1aWxkZXJdLFxuICAgICk7XG4gICAgaWYgKCFleHBvcnRpbmcpIHtcbiAgICAgIC8vIFRoZSBidWlsZGVyIHByb2R1Y2VzIGEgRG9ja2VyIGFyY2hpdmU7IERvY2tlciBvd25zIGltcG9ydGluZyBpdHMgbGF5ZXJzIGFuZCBtZXRhZGF0YS5cbiAgICAgIGNvbnN0IGFyY2hpdmUgPSByZWFkRmlsZVN5bmMoam9pbih0ZW1wb3JhcnksIFwiaW1hZ2UtcGF0aFwiKSwgXCJ1dGY4XCIpLnRyaW0oKTtcbiAgICAgIGlmICghYXJjaGl2ZS5zdGFydHNXaXRoKGJ1aWxkZXIgPT09IFwiZ3VpeFwiID8gXCIvZ251L3N0b3JlL1wiIDogXCIvbml4L3N0b3JlL1wiKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiQnVpbGRlciByZXR1cm5lZCBhbiBpbnZhbGlkIGltYWdlIHN0b3JlIHBhdGhcIik7XG4gICAgICBpZiAocmVzdWx0KSB7XG4gICAgICAgIHBpbiA9IG1hbmFnZWRTdG9yZVBpbihKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqb2luKHRlbXBvcmFyeSwgXCJzdG9yZS1waW4uanNvblwiKSwgXCJ1dGY4XCIpKSk7XG4gICAgICAgIGlmIChwaW4uYnVpbGRlciAhPT0gYnVpbGRlciB8fCBwaW4ua2V5ICE9PSBrZXkpIHRocm93IG5ldyBFcnJvcihcIkJ1aWxkZXIgcmVwb3J0ZWQgYSBkaWZmZXJlbnQgc3RvcmUgcGluXCIpO1xuICAgICAgfVxuICAgICAgYXdhaXQgaW1wb3J0TWFuYWdlZEltYWdlKHNjb3BlLCBhcmNoaXZlLCBkZXN0aW5hdGlvbiwgY29udGFpbmVyKTtcbiAgICB9XG4gIH1cbiAgaWYgKGV4cG9ydGluZykge1xuICAgIGxpbmtTeW5jKGpvaW4odGVtcG9yYXJ5LCBtYW5hZ2VkUHJvZmlsZUFyY2hpdmUpLCBkZXN0aW5hdGlvbik7XG4gICAgcmV0dXJuO1xuICB9XG4gIGlmIChidWlsZGVyID09PSBcImd1aXhcIikge1xuICAgIGNvbnN0IHsgbWF0ZXJpYWxpemUgfSA9IGd1aXhJbWFnZURlZmluaXRpb24ocm9vdCk7XG4gICAgYXdhaXQgc2NvcGUucnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgXCJpbWFnZS1maW5hbGl6ZVwiLFxuICAgICAgZGVzdGluYXRpb24sXG4gICAgICBkZXN0aW5hdGlvbixcbiAgICAgIC4uLihtYXRlcmlhbGl6ZS5sZW5ndGggPyBbXCItLW1hdGVyaWFsaXplXCIsIC4uLm1hdGVyaWFsaXplXSA6IFtdKSxcbiAgICBdKTtcbiAgfVxuICBpZiAocmVzdWx0ICYmIHBpbikgd3JpdGVBdG9taWMocmVzdWx0LCBKU09OLnN0cmluZ2lmeShwaW4pICsgXCJcXG5cIiwgMG82MDApO1xufSk7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFVBQVUscUJBQXFCO0FBQ3hDLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQVMsNEJBQTRCO0FBQ3JDLFNBQVMsMEJBQTBCO0FBQ25DLFNBQVMsc0JBQXNCO0FBQy9CO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUVLO0FBQ1AsU0FBUyxtQkFBbUI7QUFDNUIsU0FBUyw2QkFBNkI7QUFDdEMsU0FBUyxVQUFVLFdBQVcsYUFBYSxjQUFjLFFBQVEscUJBQXFCO0FBQ3RGLFNBQVMsY0FBYztBQUN2QixTQUFTLFNBQVMsTUFBTSxlQUFlO0FBR3ZDLE1BQU0sWUFBWSxRQUFRLElBQUkscUNBQXFDO0FBQ25FLE1BQU0sQ0FBQyxTQUFTLFdBQVcsSUFBSSxRQUFRLEtBQUssTUFBTSxDQUFDO0FBQ25ELElBQUssWUFBWSxTQUFTLFlBQVksVUFBVyxDQUFDO0FBQ2hELFFBQU0sSUFBSSxNQUFNLDBEQUEwRDtBQUM1RSxNQUFNLE9BQU8sUUFBUSxJQUFJO0FBQ3pCLE1BQU0sU0FBUyxRQUFRLElBQUk7QUFDM0IsSUFBSSxDQUFDLGlCQUFpQixLQUFLLFVBQVUsRUFBRTtBQUNyQyxRQUFNLElBQUksTUFBTSw4REFBOEQ7QUFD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QixRQUFRLElBQUksMkJBQTJCLGFBQWE7QUFBQSxRQUMvRSxHQUFJLFlBQVksQ0FBQyxTQUFTLG9DQUFvQyxJQUFJLENBQUM7QUFBQSxRQUNuRTtBQUFBLFFBQ0EsNkJBQTZCLEdBQUc7QUFBQSxRQUNoQyxHQUFJLGdCQUFnQixDQUFDLFNBQVMscUNBQXFDLGFBQWEsRUFBRSxJQUFJLENBQUM7QUFBQSxRQUN2RjtBQUFBLFFBQ0EsK0JBQStCLFFBQVEsSUFBSSwrQkFBK0IsYUFBYSxJQUFJLENBQUM7QUFBQSxRQUM1RjtBQUFBLFFBQ0E7QUFBQSxNQUNGO0FBQUEsTUFDQSxDQUFDLCtDQUErQyxPQUFPO0FBQUEsSUFDekQ7QUFDQSxRQUFJLENBQUMsV0FBVztBQUVkLFlBQU0sVUFBVSxhQUFhLEtBQUssV0FBVyxZQUFZLEdBQUcsTUFBTSxFQUFFLEtBQUs7QUFDekUsVUFBSSxDQUFDLFFBQVEsV0FBVyxZQUFZLFNBQVMsZ0JBQWdCLGFBQWE7QUFDeEUsY0FBTSxJQUFJLE1BQU0sOENBQThDO0FBQ2hFLFVBQUksUUFBUTtBQUNWLGNBQU0sZ0JBQWdCLEtBQUssTUFBTSxhQUFhLEtBQUssV0FBVyxnQkFBZ0IsR0FBRyxNQUFNLENBQUMsQ0FBQztBQUN6RixZQUFJLElBQUksWUFBWSxXQUFXLElBQUksUUFBUSxJQUFLLE9BQU0sSUFBSSxNQUFNLHdDQUF3QztBQUFBLE1BQzFHO0FBQ0EsWUFBTSxtQkFBbUIsT0FBTyxTQUFTLGFBQWEsU0FBUztBQUFBLElBQ2pFO0FBQUEsRUFDRjtBQUNBLE1BQUksV0FBVztBQUNiLGFBQVMsS0FBSyxXQUFXLHFCQUFxQixHQUFHLFdBQVc7QUFDNUQ7QUFBQSxFQUNGO0FBQ0EsTUFBSSxZQUFZLFFBQVE7QUFDdEIsVUFBTSxFQUFFLFlBQVksSUFBSSxvQkFBb0IsSUFBSTtBQUNoRCxVQUFNLE1BQU0sSUFBSSxRQUFRLFVBQVU7QUFBQSxNQUNoQyxLQUFLLGNBQWMsbUJBQW1CO0FBQUEsTUFDdEM7QUFBQSxNQUNBO0FBQUEsTUFDQTtBQUFBLE1BQ0EsR0FBSSxZQUFZLFNBQVMsQ0FBQyxpQkFBaUIsR0FBRyxXQUFXLElBQUksQ0FBQztBQUFBLElBQ2hFLENBQUM7QUFBQSxFQUNIO0FBQ0EsTUFBSSxVQUFVLElBQUssYUFBWSxRQUFRLEtBQUssVUFBVSxHQUFHLElBQUksTUFBTSxHQUFLO0FBQzFFLENBQUM7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9wcmVwYXJlLW1hbmFnZWQtZGV2ZWxvcG1lbnQubWpzIn0=
