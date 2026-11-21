// Generated from setup-development.mts; edit the TypeScript source.
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync, mkdtempSync, rmSync, lstatSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { parseAllDocuments } from "../app/src/core/configuration/runtime-parsers.mjs";
import { runOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { isMainScript } from "./script-entry.mjs";
import { record, string } from "../app/src/core/runtime/values.mjs";
function pnpmDocument(path) {
  const documents = parseAllDocuments(readFileSync(path, "utf8"));
  for (const document of documents) {
    const [error] = document.errors;
    if (error) throw error;
  }
  return record(documents.at(-1)?.toJSON(), `${path}: invalid pnpm metadata`);
}
function preparedDependenciesMatch(root) {
  const metadata = join(root, "node_modules/.modules.yaml");
  if (!existsSync(metadata) || !existsSync(join(root, "node_modules/esbuild"))) return false;
  const manifest = record(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), "Invalid package metadata");
  const modules = pnpmDocument(metadata);
  if (modules.packageManager !== manifest.packageManager || typeof modules.virtualStoreDir !== "string") return false;
  const installed = join(resolve(dirname(realpathSync.native(metadata)), modules.virtualStoreDir), "lock.yaml");
  if (!existsSync(installed)) return false;
  const expected = pnpmDocument(join(root, "pnpm-lock.yaml"));
  if (!isDeepStrictEqual(expected, pnpmDocument(installed))) return false;
  const hook = join(root, ".pnpmfile.cjs");
  const checksum = existsSync(hook) ? `sha256-${createHash("sha256").update(readFileSync(hook)).digest("base64")}` : void 0;
  if (expected.pnpmfileChecksum !== checksum) return false;
  const importer = record(record(expected.importers, "Missing pnpm importers")["."], "Missing project importer");
  for (const kind of ["dependencies", "devDependencies", "optionalDependencies"]) {
    const declared = record(manifest[kind] ?? {}, "Invalid declared dependencies");
    const selected = record(importer[kind] ?? {}, "Invalid installed dependencies");
    if (!isDeepStrictEqual(Object.keys(declared).sort(), Object.keys(selected).sort())) return false;
    for (const [name, specifier] of Object.entries(declared))
      if (record(selected[name], "Invalid installed dependency").specifier !== specifier) return false;
  }
  return true;
}
async function setupDevelopment(root, args = process.argv.slice(2)) {
  if (process.env.WORKBENCH_SOURCE_SETUP === "1") return;
  const { values } = parseArgs({
    args,
    strict: true,
    options: { dependencies: { type: "string" }, "build-only": { type: "boolean" } }
  });
  const lifecycle = process.env.npm_lifecycle_event === "prepare";
  const pin = readFileSync(join(root, ".node-version"), "utf8").trim();
  if (process.env.WORKBENCH_TOOLCHAIN && process.versions.node !== pin && !preparedDependenciesMatch(root)) {
    const distribution = resolve(process.env.WORKBENCH_DISTRIBUTION_ROOT ?? root);
    const cancellation2 = processCancellation();
    const launcher = join(distribution, "bin/workbench.mjs");
    const options = {
      cwd: root,
      env: { ...process.env, WORKBENCH_TOOLCHAIN: void 0, WORKBENCH_TOOLCHAIN_ROOT: void 0 },
      signal: cancellation2.signal
    };
    try {
      if (process.env.WORKBENCH_OFFLINE !== "1") {
        const installation = await runOwnedChild(
          process.execPath,
          [launcher, "tools", "install", "--path", ".", "--tool", "node"],
          options
        );
        const failure2 = processFailure("Install the pinned development Node", installation);
        if (failure2) throw failure2;
      }
      const result = await runOwnedChild(
        process.execPath,
        [launcher, "native-exec", root, "--", "node", fileURLToPath(import.meta.url), ...args],
        options
      );
      const failure = processFailure("Prepare source dependencies with development Node", result);
      if (failure) throw failure;
      return;
    } finally {
      cancellation2.close();
    }
  }
  if (!process.features.typescript)
    throw new Error(`Source setup requires native TypeScript support; use the development Node.js ${pin}`);
  const { minimumCliNode } = await import("../app/src/core/distribution/node-runtimes.mts");
  const running = process.versions.node.split(".").map(Number), minimum = minimumCliNode.split(".").map(Number);
  for (let index = 0; index < 3; index++) {
    if ((running[index] ?? 0) > (minimum[index] ?? 0)) break;
    if ((running[index] ?? 0) < (minimum[index] ?? 0))
      throw new Error(`Source setup requires Node.js ${minimumCliNode} or newer; use development Node.js ${pin}`);
  }
  if (values["build-only"] || lifecycle) {
    const { reuseBundles } = await import("./bundle-cache.mts");
    if (reuseBundles(root)) return;
    if (values.dependencies && reuseBundles(resolve(values.dependencies), root)) return;
  }
  const provider = values.dependencies ? resolve(values.dependencies) : void 0;
  const cancellation = processCancellation();
  const { npmCommand, npmRuntimeEnvironment } = await import("../app/src/core/toolchains/npm-command.ts");
  const environment = {
    ...npmRuntimeEnvironment(),
    WORKBENCH_SOURCE_SETUP: "1",
    COREPACK_ENABLE_NETWORK: "0",
    WORKBENCH_PROJECT_ROOT: root,
    WORKBENCH_DISTRIBUTION_ROOT: root,
    WORKBENCH_EPHEMERAL_CHECKOUT: "1",
    WORKBENCH_LOCAL_CONFIG_ROOT: process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? root
  };
  for (const key of ["WORKBENCH_EXECUTING_SPEC", "WORKBENCH_LAUNCH_CHAIN"]) Reflect.deleteProperty(environment, key);
  const run = async (command, parameters, cwd = root, env = environment) => {
    const result = await runOwnedChild(command, parameters, { cwd, env, signal: cancellation.signal });
    const failure = processFailure("development setup", result);
    if (failure) throw failure;
  };
  let temporary;
  let initialLocalStore = false;
  try {
    if (provider && !existsSync(join(root, "node_modules"))) {
      const metadata = (directory) => record(
        JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
        `${directory}: invalid package metadata`
      );
      const from = metadata(provider), to = metadata(root);
      if (!readFileSync(join(provider, "pnpm-lock.yaml")).equals(readFileSync(join(root, "pnpm-lock.yaml"))) || ![
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
        "overrides",
        "resolutions",
        "pnpm",
        "packageManager"
      ].every((key) => isDeepStrictEqual(from[key], to[key])) || !readFileSync(join(provider, "pnpm-workspace.yaml")).equals(readFileSync(join(root, "pnpm-workspace.yaml"))))
        throw new Error(
          "The staged dependency pins differ from the prepared checkout; prepare their locked dependencies before checking this snapshot"
        );
      if (!preparedDependenciesMatch(provider))
        throw new Error("The dependency provider does not match its source pins; run source setup in that checkout");
      const { linkDependencies } = await import("./link-dependencies.mts");
      linkDependencies(join(provider, "node_modules"), join(root, "node_modules"));
    }
    const prepared = preparedDependenciesMatch(root);
    if (!prepared && ["node_modules", "node_modules/.modules.yaml"].some(
      (path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink()
    ))
      throw new Error(
        "The linked dependency provider no longer matches its source pins; repair the provider before running source setup"
      );
    if (!lifecycle && !values["build-only"] && existsSync(join(root, "bundle/main.cjs"))) {
      await run(process.execPath, [
        join(root, "bin/workbench.mjs"),
        "package-manager-exec",
        "--",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts"
      ]);
    } else if (!prepared) {
      if (process.env.WORKBENCH_OFFLINE === "1")
        throw new Error(
          "Source dependencies are not prepared; run source setup online or supply matching prepared dependencies"
        );
      const npm = npmCommand();
      const manager = join(root, "scripts/package-manager");
      const manifest = record(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), "Invalid package metadata");
      const lock = record(
        JSON.parse(readFileSync(join(manager, "package-lock.json"), "utf8")),
        "Invalid package-manager lock"
      );
      const packages = record(lock.packages, "Missing bootstrap packages");
      const selected = record(packages["node_modules/pnpm"], "Missing locked package manager");
      if (lock.lockfileVersion !== 3 || `pnpm@${string(selected.version, "Missing package-manager version")}` !== manifest.packageManager)
        throw new Error("The package-manager bootstrap lock must match package.json");
      for (const [path, value] of Object.entries(packages)) {
        if (!path) continue;
        const entry = record(value, `Invalid bootstrap package ${path}`);
        if (typeof entry.resolved !== "string" || !entry.resolved.startsWith("https://") || typeof entry.integrity !== "string" || !/^sha(?:256|384|512)-[A-Za-z0-9+/]+={0,2}$/.test(entry.integrity))
          throw new Error("Bootstrap packages require HTTPS and strong integrity hashes");
      }
      await run(npm.command, [
        ...npm.prefix,
        "ci",
        "--prefix",
        manager,
        "--ignore-scripts",
        "--include=optional",
        "--no-audit",
        "--no-fund"
      ]);
      await run(npm.command, [...npm.prefix, "audit", "signatures", "--prefix", manager]);
      temporary = mkdtempSync(join(tmpdir(), "workbench-source-setup-"));
      const replace = existsSync(join(root, "node_modules"));
      if (replace && lstatSync(join(root, "node_modules")).isSymbolicLink())
        throw new Error(
          "Preserving a node_modules link without pnpm metadata; prepare matching dependencies before source setup"
        );
      initialLocalStore = !existsSync(join(root, "node_modules/.pnpm"));
      await run(process.execPath, [
        join(manager, "node_modules/pnpm/bin/pnpm.mjs"),
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        ...replace ? ["--force"] : [],
        "--store-dir",
        process.env.PNPM_CONFIG_STORE_DIR ?? join(temporary, "store"),
        "--virtual-store-dir",
        join(root, "node_modules/.pnpm")
      ]);
    }
    if (!prepared && !preparedDependenciesMatch(root))
      throw new Error("Prepared source dependencies do not match the declared pins");
    await run(process.execPath, [join(root, "scripts/build-tooling.mts"), "--maintainers-only"]);
    const { reuseBundles } = await import("./bundle-cache.mts");
    if (!reuseBundles(root)) {
      const { compileBundles, publishBundles } = await import("./bundle-build.mjs");
      const { collectToolingArtifacts } = await import("./build-tooling.mts");
      const { verifyRuntimeDependencies } = await import("./runtime-dependencies.mjs");
      cancellation.signal.throwIfAborted();
      console.error("Building local Workbench bundles\u2026");
      const bundles = await compileBundles(root, cancellation.signal);
      verifyRuntimeDependencies({ root, artifacts: collectToolingArtifacts(root), ...bundles });
      publishBundles(root, bundles);
    }
    if (temporary && !values["build-only"] && !lifecycle) {
      await run(process.execPath, [
        join(root, "bin/workbench.mjs"),
        "package-manager-exec",
        "--",
        "install",
        "--frozen-lockfile",
        "--ignore-scripts"
      ]);
      const { parse } = await import("yaml");
      const modules = parse(readFileSync(join(root, "node_modules/.modules.yaml"), "utf8"));
      const local = join(root, "node_modules/.pnpm");
      if (initialLocalStore && modules.virtualStoreDir && resolve(realpathSync.native(join(root, "node_modules")), modules.virtualStoreDir) !== local && existsSync(local) && !lstatSync(local).isSymbolicLink())
        rmSync(local, { recursive: true });
    }
  } finally {
    cancellation.close();
    if (temporary) rmSync(temporary, { recursive: true, force: true });
  }
}
if (isMainScript(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  await setupDevelopment(root).catch((error) => {
    console.error(`workbench: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
export {
  preparedDependenciesMatch,
  setupDevelopment
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInNldHVwLWRldmVsb3BtZW50Lm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXNvbHZlLCBqb2luLCBkaXJuYW1lIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgZmlsZVVSTFRvUGF0aCB9IGZyb20gXCJub2RlOnVybFwiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jLCBta2R0ZW1wU3luYywgcm1TeW5jLCBsc3RhdFN5bmMsIHJlYWxwYXRoU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgaXNEZWVwU3RyaWN0RXF1YWwsIHBhcnNlQXJncyB9IGZyb20gXCJub2RlOnV0aWxcIjtcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IHBhcnNlQWxsRG9jdW1lbnRzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHJ1bk93bmVkQ2hpbGQsIHByb2Nlc3NDYW5jZWxsYXRpb24gfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvb3duZWQtY2hpbGQubWpzXCI7XG5pbXBvcnQgeyBwcm9jZXNzRmFpbHVyZSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS9wcm9jZXNzLW91dGNvbWUubWpzXCI7XG5pbXBvcnQgeyBpc01haW5TY3JpcHQgfSBmcm9tIFwiLi9zY3JpcHQtZW50cnkubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHN0cmluZyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5cbmZ1bmN0aW9uIHBucG1Eb2N1bWVudChwYXRoOiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIGNvbnN0IGRvY3VtZW50cyA9IHBhcnNlQWxsRG9jdW1lbnRzKHJlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikpO1xuICBmb3IgKGNvbnN0IGRvY3VtZW50IG9mIGRvY3VtZW50cykge1xuICAgIGNvbnN0IFtlcnJvcl0gPSBkb2N1bWVudC5lcnJvcnM7XG4gICAgaWYgKGVycm9yKSB0aHJvdyBlcnJvcjtcbiAgfVxuICByZXR1cm4gcmVjb3JkKGRvY3VtZW50cy5hdCgtMSk/LnRvSlNPTigpLCBgJHtwYXRofTogaW52YWxpZCBwbnBtIG1ldGFkYXRhYCk7XG59XG5cbi8qKiBBIHByZXBhcmVkIHRyZWUgbXVzdCBtYXRjaCB0aGUgcHJvamVjdCBsb2NrLCBub3QganVzdCBjb250YWluIHRoZSBidWlsZCB0b29sLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGNvbnN0IG1ldGFkYXRhID0gam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ubW9kdWxlcy55YW1sXCIpO1xuICBpZiAoIWV4aXN0c1N5bmMobWV0YWRhdGEpIHx8ICFleGlzdHNTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXMvZXNidWlsZFwiKSkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgbWFuaWZlc3QgPSByZWNvcmQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihyb290LCBcInBhY2thZ2UuanNvblwiKSwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIHBhY2thZ2UgbWV0YWRhdGFcIik7XG4gIGNvbnN0IG1vZHVsZXMgPSBwbnBtRG9jdW1lbnQobWV0YWRhdGEpO1xuICBpZiAobW9kdWxlcy5wYWNrYWdlTWFuYWdlciAhPT0gbWFuaWZlc3QucGFja2FnZU1hbmFnZXIgfHwgdHlwZW9mIG1vZHVsZXMudmlydHVhbFN0b3JlRGlyICE9PSBcInN0cmluZ1wiKSByZXR1cm4gZmFsc2U7XG4gIGNvbnN0IGluc3RhbGxlZCA9IGpvaW4ocmVzb2x2ZShkaXJuYW1lKHJlYWxwYXRoU3luYy5uYXRpdmUobWV0YWRhdGEpKSwgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIpLCBcImxvY2sueWFtbFwiKTtcbiAgaWYgKCFleGlzdHNTeW5jKGluc3RhbGxlZCkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgZXhwZWN0ZWQgPSBwbnBtRG9jdW1lbnQoam9pbihyb290LCBcInBucG0tbG9jay55YW1sXCIpKTtcbiAgaWYgKCFpc0RlZXBTdHJpY3RFcXVhbChleHBlY3RlZCwgcG5wbURvY3VtZW50KGluc3RhbGxlZCkpKSByZXR1cm4gZmFsc2U7XG4gIGNvbnN0IGhvb2sgPSBqb2luKHJvb3QsIFwiLnBucG1maWxlLmNqc1wiKTtcbiAgY29uc3QgY2hlY2tzdW0gPSBleGlzdHNTeW5jKGhvb2spXG4gICAgPyBgc2hhMjU2LSR7Y3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUocmVhZEZpbGVTeW5jKGhvb2spKS5kaWdlc3QoXCJiYXNlNjRcIil9YFxuICAgIDogdW5kZWZpbmVkO1xuICBpZiAoZXhwZWN0ZWQucG5wbWZpbGVDaGVja3N1bSAhPT0gY2hlY2tzdW0pIHJldHVybiBmYWxzZTtcbiAgY29uc3QgaW1wb3J0ZXIgPSByZWNvcmQocmVjb3JkKGV4cGVjdGVkLmltcG9ydGVycywgXCJNaXNzaW5nIHBucG0gaW1wb3J0ZXJzXCIpW1wiLlwiXSwgXCJNaXNzaW5nIHByb2plY3QgaW1wb3J0ZXJcIik7XG4gIGZvciAoY29uc3Qga2luZCBvZiBbXCJkZXBlbmRlbmNpZXNcIiwgXCJkZXZEZXBlbmRlbmNpZXNcIiwgXCJvcHRpb25hbERlcGVuZGVuY2llc1wiXSkge1xuICAgIGNvbnN0IGRlY2xhcmVkID0gcmVjb3JkKG1hbmlmZXN0W2tpbmRdID8/IHt9LCBcIkludmFsaWQgZGVjbGFyZWQgZGVwZW5kZW5jaWVzXCIpO1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcmVjb3JkKGltcG9ydGVyW2tpbmRdID8/IHt9LCBcIkludmFsaWQgaW5zdGFsbGVkIGRlcGVuZGVuY2llc1wiKTtcbiAgICBpZiAoIWlzRGVlcFN0cmljdEVxdWFsKE9iamVjdC5rZXlzKGRlY2xhcmVkKS5zb3J0KCksIE9iamVjdC5rZXlzKHNlbGVjdGVkKS5zb3J0KCkpKSByZXR1cm4gZmFsc2U7XG4gICAgZm9yIChjb25zdCBbbmFtZSwgc3BlY2lmaWVyXSBvZiBPYmplY3QuZW50cmllcyhkZWNsYXJlZCkpXG4gICAgICBpZiAocmVjb3JkKHNlbGVjdGVkW25hbWVdLCBcIkludmFsaWQgaW5zdGFsbGVkIGRlcGVuZGVuY3lcIikuc3BlY2lmaWVyICE9PSBzcGVjaWZpZXIpIHJldHVybiBmYWxzZTtcbiAgfVxuICByZXR1cm4gdHJ1ZTtcbn1cblxuLyoqIFNvdXJjZSBpbnN0YWxsYXRpb24gYnVpbGRzIGRpc3Bvc2FibGUgYnVuZGxlcyBiZWZvcmUgaW52b2tpbmcgdGhlIFdvcmtiZW5jaCBDTEkuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2V0dXBEZXZlbG9wbWVudChyb290OiBzdHJpbmcsIGFyZ3MgPSBwcm9jZXNzLmFyZ3Yuc2xpY2UoMikpOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9TT1VSQ0VfU0VUVVAgPT09IFwiMVwiKSByZXR1cm47XG4gIGNvbnN0IHsgdmFsdWVzIH0gPSBwYXJzZUFyZ3Moe1xuICAgIGFyZ3MsXG4gICAgc3RyaWN0OiB0cnVlLFxuICAgIG9wdGlvbnM6IHsgZGVwZW5kZW5jaWVzOiB7IHR5cGU6IFwic3RyaW5nXCIgfSwgXCJidWlsZC1vbmx5XCI6IHsgdHlwZTogXCJib29sZWFuXCIgfSB9LFxuICB9KTtcbiAgY29uc3QgbGlmZWN5Y2xlID0gcHJvY2Vzcy5lbnYubnBtX2xpZmVjeWNsZV9ldmVudCA9PT0gXCJwcmVwYXJlXCI7XG4gIGNvbnN0IHBpbiA9IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwiLm5vZGUtdmVyc2lvblwiKSwgXCJ1dGY4XCIpLnRyaW0oKTtcbiAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9UT09MQ0hBSU4gJiYgcHJvY2Vzcy52ZXJzaW9ucy5ub2RlICE9PSBwaW4gJiYgIXByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdCkpIHtcbiAgICAvLyBTb3VyY2UgZGVwZW5kZW5jaWVzIGNhbiByZXF1aXJlIGEgbmV3ZXIgTm9kZSB0aGFuIHRoZSBydW50aW1lIHVuZGVyIHRlc3QuXG4gICAgY29uc3QgZGlzdHJpYnV0aW9uID0gcmVzb2x2ZShwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1QgPz8gcm9vdCk7XG4gICAgY29uc3QgY2FuY2VsbGF0aW9uID0gcHJvY2Vzc0NhbmNlbGxhdGlvbigpO1xuICAgIGNvbnN0IGxhdW5jaGVyID0gam9pbihkaXN0cmlidXRpb24sIFwiYmluL3dvcmtiZW5jaC5tanNcIik7XG4gICAgY29uc3Qgb3B0aW9ucyA9IHtcbiAgICAgIGN3ZDogcm9vdCxcbiAgICAgIGVudjogeyAuLi5wcm9jZXNzLmVudiwgV09SS0JFTkNIX1RPT0xDSEFJTjogdW5kZWZpbmVkLCBXT1JLQkVOQ0hfVE9PTENIQUlOX1JPT1Q6IHVuZGVmaW5lZCB9LFxuICAgICAgc2lnbmFsOiBjYW5jZWxsYXRpb24uc2lnbmFsLFxuICAgIH07XG4gICAgdHJ5IHtcbiAgICAgIGlmIChwcm9jZXNzLmVudi5XT1JLQkVOQ0hfT0ZGTElORSAhPT0gXCIxXCIpIHtcbiAgICAgICAgY29uc3QgaW5zdGFsbGF0aW9uID0gYXdhaXQgcnVuT3duZWRDaGlsZChcbiAgICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICAgIFtsYXVuY2hlciwgXCJ0b29sc1wiLCBcImluc3RhbGxcIiwgXCItLXBhdGhcIiwgXCIuXCIsIFwiLS10b29sXCIsIFwibm9kZVwiXSxcbiAgICAgICAgICBvcHRpb25zLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJJbnN0YWxsIHRoZSBwaW5uZWQgZGV2ZWxvcG1lbnQgTm9kZVwiLCBpbnN0YWxsYXRpb24pO1xuICAgICAgICBpZiAoZmFpbHVyZSkgdGhyb3cgZmFpbHVyZTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtsYXVuY2hlciwgXCJuYXRpdmUtZXhlY1wiLCByb290LCBcIi0tXCIsIFwibm9kZVwiLCBmaWxlVVJMVG9QYXRoKGltcG9ydC5tZXRhLnVybCksIC4uLmFyZ3NdLFxuICAgICAgICBvcHRpb25zLFxuICAgICAgKTtcbiAgICAgIGNvbnN0IGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcIlByZXBhcmUgc291cmNlIGRlcGVuZGVuY2llcyB3aXRoIGRldmVsb3BtZW50IE5vZGVcIiwgcmVzdWx0KTtcbiAgICAgIGlmIChmYWlsdXJlKSB0aHJvdyBmYWlsdXJlO1xuICAgICAgcmV0dXJuO1xuICAgIH0gZmluYWxseSB7XG4gICAgICBjYW5jZWxsYXRpb24uY2xvc2UoKTtcbiAgICB9XG4gIH1cbiAgaWYgKCFwcm9jZXNzLmZlYXR1cmVzLnR5cGVzY3JpcHQpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBTb3VyY2Ugc2V0dXAgcmVxdWlyZXMgbmF0aXZlIFR5cGVTY3JpcHQgc3VwcG9ydDsgdXNlIHRoZSBkZXZlbG9wbWVudCBOb2RlLmpzICR7cGlufWApO1xuICBjb25zdCB7IG1pbmltdW1DbGlOb2RlIH0gPSBhd2FpdCBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvZGlzdHJpYnV0aW9uL25vZGUtcnVudGltZXMubXRzXCIpO1xuICBjb25zdCBydW5uaW5nID0gcHJvY2Vzcy52ZXJzaW9ucy5ub2RlLnNwbGl0KFwiLlwiKS5tYXAoTnVtYmVyKSxcbiAgICBtaW5pbXVtID0gbWluaW11bUNsaU5vZGUuc3BsaXQoXCIuXCIpLm1hcChOdW1iZXIpO1xuICBmb3IgKGxldCBpbmRleCA9IDA7IGluZGV4IDwgMzsgaW5kZXgrKykge1xuICAgIGlmICgocnVubmluZ1tpbmRleF0gPz8gMCkgPiAobWluaW11bVtpbmRleF0gPz8gMCkpIGJyZWFrO1xuICAgIGlmICgocnVubmluZ1tpbmRleF0gPz8gMCkgPCAobWluaW11bVtpbmRleF0gPz8gMCkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFNvdXJjZSBzZXR1cCByZXF1aXJlcyBOb2RlLmpzICR7bWluaW11bUNsaU5vZGV9IG9yIG5ld2VyOyB1c2UgZGV2ZWxvcG1lbnQgTm9kZS5qcyAke3Bpbn1gKTtcbiAgfVxuICBpZiAodmFsdWVzW1wiYnVpbGQtb25seVwiXSB8fCBsaWZlY3ljbGUpIHtcbiAgICBjb25zdCB7IHJldXNlQnVuZGxlcyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9idW5kbGUtY2FjaGUubXRzXCIpO1xuICAgIGlmIChyZXVzZUJ1bmRsZXMocm9vdCkpIHJldHVybjtcbiAgICBpZiAodmFsdWVzLmRlcGVuZGVuY2llcyAmJiByZXVzZUJ1bmRsZXMocmVzb2x2ZSh2YWx1ZXMuZGVwZW5kZW5jaWVzKSwgcm9vdCkpIHJldHVybjtcbiAgfVxuICBjb25zdCBwcm92aWRlciA9IHZhbHVlcy5kZXBlbmRlbmNpZXMgPyByZXNvbHZlKHZhbHVlcy5kZXBlbmRlbmNpZXMpIDogdW5kZWZpbmVkO1xuICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gIGNvbnN0IHsgbnBtQ29tbWFuZCwgbnBtUnVudGltZUVudmlyb25tZW50IH0gPSBhd2FpdCBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9ucG0tY29tbWFuZC50c1wiKTtcbiAgY29uc3QgZW52aXJvbm1lbnQ6IE5vZGVKUy5Qcm9jZXNzRW52ID0ge1xuICAgIC4uLm5wbVJ1bnRpbWVFbnZpcm9ubWVudCgpLFxuICAgIFdPUktCRU5DSF9TT1VSQ0VfU0VUVVA6IFwiMVwiLFxuICAgIENPUkVQQUNLX0VOQUJMRV9ORVRXT1JLOiBcIjBcIixcbiAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiByb290LFxuICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogcm9vdCxcbiAgICBXT1JLQkVOQ0hfRVBIRU1FUkFMX0NIRUNLT1VUOiBcIjFcIixcbiAgICBXT1JLQkVOQ0hfTE9DQUxfQ09ORklHX1JPT1Q6IHByb2Nlc3MuZW52LldPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVCA/PyByb290LFxuICB9O1xuICBmb3IgKGNvbnN0IGtleSBvZiBbXCJXT1JLQkVOQ0hfRVhFQ1VUSU5HX1NQRUNcIiwgXCJXT1JLQkVOQ0hfTEFVTkNIX0NIQUlOXCJdKSBSZWZsZWN0LmRlbGV0ZVByb3BlcnR5KGVudmlyb25tZW50LCBrZXkpO1xuICBjb25zdCBydW4gPSBhc3luYyAoY29tbWFuZDogc3RyaW5nLCBwYXJhbWV0ZXJzOiBzdHJpbmdbXSwgY3dkID0gcm9vdCwgZW52ID0gZW52aXJvbm1lbnQpID0+IHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBydW5Pd25lZENoaWxkKGNvbW1hbmQsIHBhcmFtZXRlcnMsIHsgY3dkLCBlbnYsIHNpZ25hbDogY2FuY2VsbGF0aW9uLnNpZ25hbCB9KTtcbiAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJkZXZlbG9wbWVudCBzZXR1cFwiLCByZXN1bHQpO1xuICAgIGlmIChmYWlsdXJlKSB0aHJvdyBmYWlsdXJlO1xuICB9O1xuICBsZXQgdGVtcG9yYXJ5OiBzdHJpbmcgfCB1bmRlZmluZWQ7XG4gIGxldCBpbml0aWFsTG9jYWxTdG9yZSA9IGZhbHNlO1xuICB0cnkge1xuICAgIGlmIChwcm92aWRlciAmJiAhZXhpc3RzU3luYyhqb2luKHJvb3QsIFwibm9kZV9tb2R1bGVzXCIpKSkge1xuICAgICAgY29uc3QgbWV0YWRhdGEgPSAoZGlyZWN0b3J5OiBzdHJpbmcpID0+XG4gICAgICAgIHJlY29yZChcbiAgICAgICAgICBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqb2luKGRpcmVjdG9yeSwgXCJwYWNrYWdlLmpzb25cIiksIFwidXRmOFwiKSksXG4gICAgICAgICAgYCR7ZGlyZWN0b3J5fTogaW52YWxpZCBwYWNrYWdlIG1ldGFkYXRhYCxcbiAgICAgICAgKTtcbiAgICAgIGNvbnN0IGZyb20gPSBtZXRhZGF0YShwcm92aWRlciksXG4gICAgICAgIHRvID0gbWV0YWRhdGEocm9vdCk7XG4gICAgICBpZiAoXG4gICAgICAgICFyZWFkRmlsZVN5bmMoam9pbihwcm92aWRlciwgXCJwbnBtLWxvY2sueWFtbFwiKSkuZXF1YWxzKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwicG5wbS1sb2NrLnlhbWxcIikpKSB8fFxuICAgICAgICAhW1xuICAgICAgICAgIFwiZGVwZW5kZW5jaWVzXCIsXG4gICAgICAgICAgXCJkZXZEZXBlbmRlbmNpZXNcIixcbiAgICAgICAgICBcIm9wdGlvbmFsRGVwZW5kZW5jaWVzXCIsXG4gICAgICAgICAgXCJwZWVyRGVwZW5kZW5jaWVzXCIsXG4gICAgICAgICAgXCJvdmVycmlkZXNcIixcbiAgICAgICAgICBcInJlc29sdXRpb25zXCIsXG4gICAgICAgICAgXCJwbnBtXCIsXG4gICAgICAgICAgXCJwYWNrYWdlTWFuYWdlclwiLFxuICAgICAgICBdLmV2ZXJ5KChrZXkpID0+IGlzRGVlcFN0cmljdEVxdWFsKGZyb21ba2V5XSwgdG9ba2V5XSkpIHx8XG4gICAgICAgICFyZWFkRmlsZVN5bmMoam9pbihwcm92aWRlciwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIpKS5lcXVhbHMocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIpKSlcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAgIFwiVGhlIHN0YWdlZCBkZXBlbmRlbmN5IHBpbnMgZGlmZmVyIGZyb20gdGhlIHByZXBhcmVkIGNoZWNrb3V0OyBwcmVwYXJlIHRoZWlyIGxvY2tlZCBkZXBlbmRlbmNpZXMgYmVmb3JlIGNoZWNraW5nIHRoaXMgc25hcHNob3RcIixcbiAgICAgICAgKTtcbiAgICAgIGlmICghcHJlcGFyZWREZXBlbmRlbmNpZXNNYXRjaChwcm92aWRlcikpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcIlRoZSBkZXBlbmRlbmN5IHByb3ZpZGVyIGRvZXMgbm90IG1hdGNoIGl0cyBzb3VyY2UgcGluczsgcnVuIHNvdXJjZSBzZXR1cCBpbiB0aGF0IGNoZWNrb3V0XCIpO1xuICAgICAgY29uc3QgeyBsaW5rRGVwZW5kZW5jaWVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2xpbmstZGVwZW5kZW5jaWVzLm10c1wiKTtcbiAgICAgIGxpbmtEZXBlbmRlbmNpZXMoam9pbihwcm92aWRlciwgXCJub2RlX21vZHVsZXNcIiksIGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpO1xuICAgIH1cbiAgICBjb25zdCBwcmVwYXJlZCA9IHByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdCk7XG4gICAgaWYgKFxuICAgICAgIXByZXBhcmVkICYmXG4gICAgICBbXCJub2RlX21vZHVsZXNcIiwgXCJub2RlX21vZHVsZXMvLm1vZHVsZXMueWFtbFwiXS5zb21lKChwYXRoKSA9PlxuICAgICAgICBsc3RhdFN5bmMoam9pbihyb290LCBwYXRoKSwgeyB0aHJvd0lmTm9FbnRyeTogZmFsc2UgfSk/LmlzU3ltYm9saWNMaW5rKCksXG4gICAgICApXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICBcIlRoZSBsaW5rZWQgZGVwZW5kZW5jeSBwcm92aWRlciBubyBsb25nZXIgbWF0Y2hlcyBpdHMgc291cmNlIHBpbnM7IHJlcGFpciB0aGUgcHJvdmlkZXIgYmVmb3JlIHJ1bm5pbmcgc291cmNlIHNldHVwXCIsXG4gICAgICApO1xuICAgIGlmICghbGlmZWN5Y2xlICYmICF2YWx1ZXNbXCJidWlsZC1vbmx5XCJdICYmIGV4aXN0c1N5bmMoam9pbihyb290LCBcImJ1bmRsZS9tYWluLmNqc1wiKSkpIHtcbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgIGpvaW4ocm9vdCwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgXCJwYWNrYWdlLW1hbmFnZXItZXhlY1wiLFxuICAgICAgICBcIi0tXCIsXG4gICAgICAgIFwiaW5zdGFsbFwiLFxuICAgICAgICBcIi0tZnJvemVuLWxvY2tmaWxlXCIsXG4gICAgICAgIFwiLS1pZ25vcmUtc2NyaXB0c1wiLFxuICAgICAgXSk7XG4gICAgfSBlbHNlIGlmICghcHJlcGFyZWQpIHtcbiAgICAgIGlmIChwcm9jZXNzLmVudi5XT1JLQkVOQ0hfT0ZGTElORSA9PT0gXCIxXCIpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICBcIlNvdXJjZSBkZXBlbmRlbmNpZXMgYXJlIG5vdCBwcmVwYXJlZDsgcnVuIHNvdXJjZSBzZXR1cCBvbmxpbmUgb3Igc3VwcGx5IG1hdGNoaW5nIHByZXBhcmVkIGRlcGVuZGVuY2llc1wiLFxuICAgICAgICApO1xuICAgICAgY29uc3QgbnBtID0gbnBtQ29tbWFuZCgpO1xuICAgICAgY29uc3QgbWFuYWdlciA9IGpvaW4ocm9vdCwgXCJzY3JpcHRzL3BhY2thZ2UtbWFuYWdlclwiKTtcbiAgICAgIGNvbnN0IG1hbmlmZXN0ID0gcmVjb3JkKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwYWNrYWdlLmpzb25cIiksIFwidXRmOFwiKSksIFwiSW52YWxpZCBwYWNrYWdlIG1ldGFkYXRhXCIpO1xuICAgICAgY29uc3QgbG9jayA9IHJlY29yZChcbiAgICAgICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihtYW5hZ2VyLCBcInBhY2thZ2UtbG9jay5qc29uXCIpLCBcInV0ZjhcIikpLFxuICAgICAgICBcIkludmFsaWQgcGFja2FnZS1tYW5hZ2VyIGxvY2tcIixcbiAgICAgICk7XG4gICAgICBjb25zdCBwYWNrYWdlcyA9IHJlY29yZChsb2NrLnBhY2thZ2VzLCBcIk1pc3NpbmcgYm9vdHN0cmFwIHBhY2thZ2VzXCIpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPSByZWNvcmQocGFja2FnZXNbXCJub2RlX21vZHVsZXMvcG5wbVwiXSwgXCJNaXNzaW5nIGxvY2tlZCBwYWNrYWdlIG1hbmFnZXJcIik7XG4gICAgICBpZiAoXG4gICAgICAgIGxvY2subG9ja2ZpbGVWZXJzaW9uICE9PSAzIHx8XG4gICAgICAgIGBwbnBtQCR7c3RyaW5nKHNlbGVjdGVkLnZlcnNpb24sIFwiTWlzc2luZyBwYWNrYWdlLW1hbmFnZXIgdmVyc2lvblwiKX1gICE9PSBtYW5pZmVzdC5wYWNrYWdlTWFuYWdlclxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgcGFja2FnZS1tYW5hZ2VyIGJvb3RzdHJhcCBsb2NrIG11c3QgbWF0Y2ggcGFja2FnZS5qc29uXCIpO1xuICAgICAgZm9yIChjb25zdCBbcGF0aCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKHBhY2thZ2VzKSkge1xuICAgICAgICBpZiAoIXBhdGgpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBlbnRyeSA9IHJlY29yZCh2YWx1ZSwgYEludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2UgJHtwYXRofWApO1xuICAgICAgICBpZiAoXG4gICAgICAgICAgdHlwZW9mIGVudHJ5LnJlc29sdmVkICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICAgIWVudHJ5LnJlc29sdmVkLnN0YXJ0c1dpdGgoXCJodHRwczovL1wiKSB8fFxuICAgICAgICAgIHR5cGVvZiBlbnRyeS5pbnRlZ3JpdHkgIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICAgICAhL15zaGEoPzoyNTZ8Mzg0fDUxMiktW0EtWmEtejAtOSsvXSs9ezAsMn0kLy50ZXN0KGVudHJ5LmludGVncml0eSlcbiAgICAgICAgKVxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIkJvb3RzdHJhcCBwYWNrYWdlcyByZXF1aXJlIEhUVFBTIGFuZCBzdHJvbmcgaW50ZWdyaXR5IGhhc2hlc1wiKTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IHJ1bihucG0uY29tbWFuZCwgW1xuICAgICAgICAuLi5ucG0ucHJlZml4LFxuICAgICAgICBcImNpXCIsXG4gICAgICAgIFwiLS1wcmVmaXhcIixcbiAgICAgICAgbWFuYWdlcixcbiAgICAgICAgXCItLWlnbm9yZS1zY3JpcHRzXCIsXG4gICAgICAgIFwiLS1pbmNsdWRlPW9wdGlvbmFsXCIsXG4gICAgICAgIFwiLS1uby1hdWRpdFwiLFxuICAgICAgICBcIi0tbm8tZnVuZFwiLFxuICAgICAgXSk7XG4gICAgICBhd2FpdCBydW4obnBtLmNvbW1hbmQsIFsuLi5ucG0ucHJlZml4LCBcImF1ZGl0XCIsIFwic2lnbmF0dXJlc1wiLCBcIi0tcHJlZml4XCIsIG1hbmFnZXJdKTtcbiAgICAgIHRlbXBvcmFyeSA9IG1rZHRlbXBTeW5jKGpvaW4odG1wZGlyKCksIFwid29ya2JlbmNoLXNvdXJjZS1zZXR1cC1cIikpO1xuICAgICAgY29uc3QgcmVwbGFjZSA9IGV4aXN0c1N5bmMoam9pbihyb290LCBcIm5vZGVfbW9kdWxlc1wiKSk7XG4gICAgICBpZiAocmVwbGFjZSAmJiBsc3RhdFN5bmMoam9pbihyb290LCBcIm5vZGVfbW9kdWxlc1wiKSkuaXNTeW1ib2xpY0xpbmsoKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAgIFwiUHJlc2VydmluZyBhIG5vZGVfbW9kdWxlcyBsaW5rIHdpdGhvdXQgcG5wbSBtZXRhZGF0YTsgcHJlcGFyZSBtYXRjaGluZyBkZXBlbmRlbmNpZXMgYmVmb3JlIHNvdXJjZSBzZXR1cFwiLFxuICAgICAgICApO1xuICAgICAgaW5pdGlhbExvY2FsU3RvcmUgPSAhZXhpc3RzU3luYyhqb2luKHJvb3QsIFwibm9kZV9tb2R1bGVzLy5wbnBtXCIpKTtcbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbXG4gICAgICAgIGpvaW4obWFuYWdlciwgXCJub2RlX21vZHVsZXMvcG5wbS9iaW4vcG5wbS5tanNcIiksXG4gICAgICAgIFwiaW5zdGFsbFwiLFxuICAgICAgICBcIi0tZnJvemVuLWxvY2tmaWxlXCIsXG4gICAgICAgIFwiLS1pZ25vcmUtc2NyaXB0c1wiLFxuICAgICAgICAuLi4ocmVwbGFjZSA/IFtcIi0tZm9yY2VcIl0gOiBbXSksXG4gICAgICAgIFwiLS1zdG9yZS1kaXJcIixcbiAgICAgICAgcHJvY2Vzcy5lbnYuUE5QTV9DT05GSUdfU1RPUkVfRElSID8/IGpvaW4odGVtcG9yYXJ5LCBcInN0b3JlXCIpLFxuICAgICAgICBcIi0tdmlydHVhbC1zdG9yZS1kaXJcIixcbiAgICAgICAgam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ucG5wbVwiKSxcbiAgICAgIF0pO1xuICAgIH1cbiAgICBpZiAoIXByZXBhcmVkICYmICFwcmVwYXJlZERlcGVuZGVuY2llc01hdGNoKHJvb3QpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiUHJlcGFyZWQgc291cmNlIGRlcGVuZGVuY2llcyBkbyBub3QgbWF0Y2ggdGhlIGRlY2xhcmVkIHBpbnNcIik7XG4gICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKHJvb3QsIFwic2NyaXB0cy9idWlsZC10b29saW5nLm10c1wiKSwgXCItLW1haW50YWluZXJzLW9ubHlcIl0pO1xuICAgIGNvbnN0IHsgcmV1c2VCdW5kbGVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2J1bmRsZS1jYWNoZS5tdHNcIik7XG4gICAgaWYgKCFyZXVzZUJ1bmRsZXMocm9vdCkpIHtcbiAgICAgIGNvbnN0IHsgY29tcGlsZUJ1bmRsZXMsIHB1Ymxpc2hCdW5kbGVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2J1bmRsZS1idWlsZC5tanNcIik7XG4gICAgICBjb25zdCB7IGNvbGxlY3RUb29saW5nQXJ0aWZhY3RzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2J1aWxkLXRvb2xpbmcubXRzXCIpO1xuICAgICAgY29uc3QgeyB2ZXJpZnlSdW50aW1lRGVwZW5kZW5jaWVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL3J1bnRpbWUtZGVwZW5kZW5jaWVzLm1qc1wiKTtcbiAgICAgIGNhbmNlbGxhdGlvbi5zaWduYWwudGhyb3dJZkFib3J0ZWQoKTtcbiAgICAgIGNvbnNvbGUuZXJyb3IoXCJCdWlsZGluZyBsb2NhbCBXb3JrYmVuY2ggYnVuZGxlc+KAplwiKTtcbiAgICAgIGNvbnN0IGJ1bmRsZXMgPSBhd2FpdCBjb21waWxlQnVuZGxlcyhyb290LCBjYW5jZWxsYXRpb24uc2lnbmFsKTtcbiAgICAgIHZlcmlmeVJ1bnRpbWVEZXBlbmRlbmNpZXMoeyByb290LCBhcnRpZmFjdHM6IGNvbGxlY3RUb29saW5nQXJ0aWZhY3RzKHJvb3QpLCAuLi5idW5kbGVzIH0pO1xuICAgICAgcHVibGlzaEJ1bmRsZXMocm9vdCwgYnVuZGxlcyk7XG4gICAgfVxuICAgIGlmICh0ZW1wb3JhcnkgJiYgIXZhbHVlc1tcImJ1aWxkLW9ubHlcIl0gJiYgIWxpZmVjeWNsZSkge1xuICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgam9pbihyb290LCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICBcInBhY2thZ2UtbWFuYWdlci1leGVjXCIsXG4gICAgICAgIFwiLS1cIixcbiAgICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAgIFwiLS1mcm96ZW4tbG9ja2ZpbGVcIixcbiAgICAgICAgXCItLWlnbm9yZS1zY3JpcHRzXCIsXG4gICAgICBdKTtcbiAgICAgIGNvbnN0IHsgcGFyc2UgfSA9IGF3YWl0IGltcG9ydChcInlhbWxcIik7XG4gICAgICBjb25zdCBtb2R1bGVzID0gcGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXMvLm1vZHVsZXMueWFtbFwiKSwgXCJ1dGY4XCIpKSBhcyB7XG4gICAgICAgIHZpcnR1YWxTdG9yZURpcj86IHN0cmluZztcbiAgICAgIH07XG4gICAgICBjb25zdCBsb2NhbCA9IGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXMvLnBucG1cIik7XG4gICAgICBpZiAoXG4gICAgICAgIGluaXRpYWxMb2NhbFN0b3JlICYmXG4gICAgICAgIG1vZHVsZXMudmlydHVhbFN0b3JlRGlyICYmXG4gICAgICAgIHJlc29sdmUocmVhbHBhdGhTeW5jLm5hdGl2ZShqb2luKHJvb3QsIFwibm9kZV9tb2R1bGVzXCIpKSwgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIpICE9PSBsb2NhbCAmJlxuICAgICAgICBleGlzdHNTeW5jKGxvY2FsKSAmJlxuICAgICAgICAhbHN0YXRTeW5jKGxvY2FsKS5pc1N5bWJvbGljTGluaygpXG4gICAgICApXG4gICAgICAgIHJtU3luYyhsb2NhbCwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgfVxuICB9IGZpbmFsbHkge1xuICAgIGNhbmNlbGxhdGlvbi5jbG9zZSgpO1xuICAgIGlmICh0ZW1wb3JhcnkpIHJtU3luYyh0ZW1wb3JhcnksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgfVxufVxuXG5pZiAoaXNNYWluU2NyaXB0KGltcG9ydC5tZXRhLnVybCkpIHtcbiAgY29uc3Qgcm9vdCA9IHJlc29sdmUoZGlybmFtZShmaWxlVVJMVG9QYXRoKGltcG9ydC5tZXRhLnVybCkpLCBcIi4uXCIpO1xuICBhd2FpdCBzZXR1cERldmVsb3BtZW50KHJvb3QpLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgIGNvbnNvbGUuZXJyb3IoYHdvcmtiZW5jaDogJHtlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IubWVzc2FnZSA6IFN0cmluZyhlcnJvcil9YCk7XG4gICAgcHJvY2Vzcy5leGl0Q29kZSA9IDE7XG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxTQUFTLE1BQU0sZUFBZTtBQUN2QyxTQUFTLHFCQUFxQjtBQUM5QixTQUFTLFlBQVksY0FBYyxhQUFhLFFBQVEsV0FBVyxvQkFBb0I7QUFDdkYsU0FBUyxjQUFjO0FBQ3ZCLFNBQVMsbUJBQW1CLGlCQUFpQjtBQUM3QyxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLHlCQUF5QjtBQUNsQyxTQUFTLGVBQWUsMkJBQTJCO0FBQ25ELFNBQVMsc0JBQXNCO0FBQy9CLFNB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LENBQUMsYUFBYSxJQUFJLEdBQUc7QUFDdkIsWUFBTSxFQUFFLGdCQUFnQixlQUFlLElBQUksTUFBTSxPQUFPLG9CQUFvQjtBQUM1RSxZQUFNLEVBQUUsd0JBQXdCLElBQUksTUFBTSxPQUFPLHFCQUFxQjtBQUN0RSxZQUFNLEVBQUUsMEJBQTBCLElBQUksTUFBTSxPQUFPLDRCQUE0QjtBQUMvRSxtQkFBYSxPQUFPLGVBQWU7QUFDbkMsY0FBUSxNQUFNLHdDQUFtQztBQUNqRCxZQUFNLFVBQVUsTUFBTSxlQUFlLE1BQU0sYUFBYSxNQUFNO0FBQzlELGdDQUEwQixFQUFFLE1BQU0sV0FBVyx3QkFBd0IsSUFBSSxHQUFHLEdBQUcsUUFBUSxDQUFDO0FBQ3hGLHFCQUFlLE1BQU0sT0FBTztBQUFBLElBQzlCO0FBQ0EsUUFBSSxhQUFhLENBQUMsT0FBTyxZQUFZLEtBQUssQ0FBQyxXQUFXO0FBQ3BELFlBQU0sSUFBSSxRQUFRLFVBQVU7QUFBQSxRQUMxQixLQUFLLE1BQU0sbUJBQW1CO0FBQUEsUUFDOUI7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsTUFDRixDQUFDO0FBQ0QsWUFBTSxFQUFFLE1BQU0sSUFBSSxNQUFNLE9BQU8sTUFBTTtBQUNyQyxZQUFNLFVBQVUsTUFBTSxhQUFhLEtBQUssTUFBTSw0QkFBNEIsR0FBRyxNQUFNLENBQUM7QUFHcEYsWUFBTSxRQUFRLEtBQUssTUFBTSxvQkFBb0I7QUFDN0MsVUFDRSxxQkFDQSxRQUFRLG1CQUNSLFFBQVEsYUFBYSxPQUFPLEtBQUssTUFBTSxjQUFjLENBQUMsR0FBRyxRQUFRLGVBQWUsTUFBTSxTQUN0RixXQUFXLEtBQUssS0FDaEIsQ0FBQyxVQUFVLEtBQUssRUFBRSxlQUFlO0FBRWpDLGVBQU8sT0FBTyxFQUFFLFdBQVcsS0FBSyxDQUFDO0FBQUEsSUFDckM7QUFBQSxFQUNGLFVBQUU7QUFDQSxpQkFBYSxNQUFNO0FBQ25CLFFBQUksVUFBVyxRQUFPLFdBQVcsRUFBRSxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFBQSxFQUNuRTtBQUNGO0FBRUEsSUFBSSxhQUFhLFlBQVksR0FBRyxHQUFHO0FBQ2pDLFFBQU0sT0FBTyxRQUFRLFFBQVEsY0FBYyxZQUFZLEdBQUcsQ0FBQyxHQUFHLElBQUk7QUFDbEUsUUFBTSxpQkFBaUIsSUFBSSxFQUFFLE1BQU0sQ0FBQyxVQUFtQjtBQUNyRCxZQUFRLE1BQU0sY0FBYyxpQkFBaUIsUUFBUSxNQUFNLFVBQVUsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUNwRixZQUFRLFdBQVc7QUFBQSxFQUNyQixDQUFDO0FBQ0g7IiwibmFtZXMiOlsiY2FuY2VsbGF0aW9uIiwiZmFpbHVyZSJdLCJmaWxlIjoic2NyaXB0cy9zZXR1cC1kZXZlbG9wbWVudC5tanMifQ==
