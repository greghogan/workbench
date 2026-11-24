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
    options: {
      dependencies: { type: "string" },
      "build-only": { type: "boolean" },
      "reuse-prepared": { type: "boolean" },
      "verify-prepared": { type: "boolean" }
    }
  });
  if (values["verify-prepared"] || process.env.WORKBENCH_CHECK_SCOPED === "1") {
    if (!preparedDependenciesMatch(root)) throw new Error("Prepare the locked dependencies before running checks");
    return;
  }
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
  const configuredVirtualStore = process.env.PNPM_CONFIG_VIRTUAL_STORE_DIR;
  const localVirtualStore = join(root, "node_modules/.pnpm");
  try {
    if (provider && !existsSync(join(root, "node_modules"))) {
      const metadata = (directory) => record(
        JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
        `${directory}: invalid package metadata`
      );
      const from = metadata(provider), to = metadata(root);
      const matching = readFileSync(join(provider, "pnpm-lock.yaml")).equals(readFileSync(join(root, "pnpm-lock.yaml"))) && [
        "dependencies",
        "devDependencies",
        "optionalDependencies",
        "peerDependencies",
        "overrides",
        "resolutions",
        "pnpm",
        "packageManager"
      ].every((key) => isDeepStrictEqual(from[key], to[key])) && readFileSync(join(provider, "pnpm-workspace.yaml")).equals(readFileSync(join(root, "pnpm-workspace.yaml")));
      if (matching) {
        if (!preparedDependenciesMatch(provider))
          throw new Error("The dependency provider does not match its source pins; run source setup in that checkout");
        const { linkDependencies } = await import("./link-dependencies.mts");
        linkDependencies(join(provider, "node_modules"), join(root, "node_modules"));
      } else {
        try {
          await run(
            process.execPath,
            [
              join(provider, "bin/workbench.mjs"),
              "package-manager-exec",
              "--",
              "install",
              "--offline",
              "--frozen-lockfile",
              "--ignore-scripts"
            ],
            root,
            {
              ...environment,
              WORKBENCH_DISTRIBUTION_ROOT: provider,
              WORKBENCH_LOCAL_CONFIG_ROOT: provider,
              WORKBENCH_OFFLINE: "1",
              WORKBENCH_STORAGE_PROJECT: void 0,
              PNPM_CONFIG_STORE_DIR: void 0,
              PNPM_CONFIG_VIRTUAL_STORE_DIR: void 0
            }
          );
        } catch (cause) {
          cancellation.signal.throwIfAborted();
          throw new Error("The staged dependency inputs are unavailable. Run 'workbench prepare --staged'.", { cause });
        }
      }
    }
    const prepared = preparedDependenciesMatch(root);
    if (!prepared && ["node_modules", "node_modules/.modules.yaml"].some(
      (path) => lstatSync(join(root, path), { throwIfNoEntry: false })?.isSymbolicLink()
    ))
      throw new Error(
        "The linked dependency provider no longer matches its source pins; repair the provider before running source setup"
      );
    const offline = process.env.WORKBENCH_OFFLINE === "1";
    const distribution = resolve(process.env.WORKBENCH_DISTRIBUTION_ROOT ?? root);
    const bundledInstaller = !lifecycle && !values["build-only"] && existsSync(join(distribution, "bundle/main.cjs"));
    const managed = offline && !prepared && bundledInstaller && (await import("../app/src/core/execution/environments/managed-inputs.ts")).managedInputRepository(root)?.declaration.registry;
    const cachedStore = process.env.WORKBENCH_CACHE_HOME && join(process.env.WORKBENCH_CACHE_HOME, "downloads/pnpm");
    const nativeStore = offline && !prepared && bundledInstaller && !managed && values["reuse-prepared"] && cachedStore && existsSync(cachedStore) ? cachedStore : void 0;
    if (offline && !prepared && !managed && !nativeStore)
      throw new Error(
        "Source dependencies are not prepared; run source setup online or supply matching prepared dependencies"
      );
    if ((!offline || managed || nativeStore) && bundledInstaller && !(values["reuse-prepared"] && prepared)) {
      await run(
        process.execPath,
        [
          join(distribution, "bin/workbench.mjs"),
          "package-manager-exec",
          "--",
          "install",
          "--frozen-lockfile",
          "--ignore-scripts",
          ...nativeStore ? ["--offline", "--store-dir", nativeStore] : []
        ],
        root,
        {
          ...environment,
          WORKBENCH_DISTRIBUTION_ROOT: distribution,
          ...nativeStore ? { WORKBENCH_PREPARED: "1" } : {}
        }
      );
    } else if (!prepared) {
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
      initialLocalStore = !configuredVirtualStore && !existsSync(localVirtualStore);
      await run(process.execPath, [
        join(manager, "node_modules/pnpm/bin/pnpm.mjs"),
        "install",
        "--frozen-lockfile",
        "--ignore-scripts",
        ...replace ? ["--force"] : [],
        "--store-dir",
        process.env.PNPM_CONFIG_STORE_DIR ?? join(temporary, "store"),
        "--virtual-store-dir",
        configuredVirtualStore ?? localVirtualStore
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
    if (temporary && !configuredVirtualStore && !values["build-only"] && !lifecycle) {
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
      if (initialLocalStore && modules.virtualStoreDir && resolve(realpathSync.native(join(root, "node_modules")), modules.virtualStoreDir) !== localVirtualStore && existsSync(localVirtualStore) && !lstatSync(localVirtualStore).isSymbolicLink())
        rmSync(localVirtualStore, { recursive: true });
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInNldHVwLWRldmVsb3BtZW50Lm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXNvbHZlLCBqb2luLCBkaXJuYW1lIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgZmlsZVVSTFRvUGF0aCB9IGZyb20gXCJub2RlOnVybFwiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jLCBta2R0ZW1wU3luYywgcm1TeW5jLCBsc3RhdFN5bmMsIHJlYWxwYXRoU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgaXNEZWVwU3RyaWN0RXF1YWwsIHBhcnNlQXJncyB9IGZyb20gXCJub2RlOnV0aWxcIjtcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IHBhcnNlQWxsRG9jdW1lbnRzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHJ1bk93bmVkQ2hpbGQsIHByb2Nlc3NDYW5jZWxsYXRpb24gfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvb3duZWQtY2hpbGQubWpzXCI7XG5pbXBvcnQgeyBwcm9jZXNzRmFpbHVyZSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS9wcm9jZXNzLW91dGNvbWUubWpzXCI7XG5pbXBvcnQgeyBpc01haW5TY3JpcHQgfSBmcm9tIFwiLi9zY3JpcHQtZW50cnkubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHN0cmluZyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5cbmZ1bmN0aW9uIHBucG1Eb2N1bWVudChwYXRoOiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIGNvbnN0IGRvY3VtZW50cyA9IHBhcnNlQWxsRG9jdW1lbnRzKHJlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikpO1xuICBmb3IgKGNvbnN0IGRvY3VtZW50IG9mIGRvY3VtZW50cykge1xuICAgIGNvbnN0IFtlcnJvcl0gPSBkb2N1bWVudC5lcnJvcnM7XG4gICAgaWYgKGVycm9yKSB0aHJvdyBlcnJvcjtcbiAgfVxuICByZXR1cm4gcmVjb3JkKGRvY3VtZW50cy5hdCgtMSk/LnRvSlNPTigpLCBgJHtwYXRofTogaW52YWxpZCBwbnBtIG1ldGFkYXRhYCk7XG59XG5cbi8qKiBBIHByZXBhcmVkIHRyZWUgbXVzdCBtYXRjaCB0aGUgcHJvamVjdCBsb2NrLCBub3QganVzdCBjb250YWluIHRoZSBidWlsZCB0b29sLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGNvbnN0IG1ldGFkYXRhID0gam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ubW9kdWxlcy55YW1sXCIpO1xuICBpZiAoIWV4aXN0c1N5bmMobWV0YWRhdGEpIHx8ICFleGlzdHNTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXMvZXNidWlsZFwiKSkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgbWFuaWZlc3QgPSByZWNvcmQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihyb290LCBcInBhY2thZ2UuanNvblwiKSwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIHBhY2thZ2UgbWV0YWRhdGFcIik7XG4gIGNvbnN0IG1vZHVsZXMgPSBwbnBtRG9jdW1lbnQobWV0YWRhdGEpO1xuICBpZiAobW9kdWxlcy5wYWNrYWdlTWFuYWdlciAhPT0gbWFuaWZlc3QucGFja2FnZU1hbmFnZXIgfHwgdHlwZW9mIG1vZHVsZXMudmlydHVhbFN0b3JlRGlyICE9PSBcInN0cmluZ1wiKSByZXR1cm4gZmFsc2U7XG4gIGNvbnN0IGluc3RhbGxlZCA9IGpvaW4ocmVzb2x2ZShkaXJuYW1lKHJlYWxwYXRoU3luYy5uYXRpdmUobWV0YWRhdGEpKSwgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIpLCBcImxvY2sueWFtbFwiKTtcbiAgaWYgKCFleGlzdHNTeW5jKGluc3RhbGxlZCkpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgZXhwZWN0ZWQgPSBwbnBtRG9jdW1lbnQoam9pbihyb290LCBcInBucG0tbG9jay55YW1sXCIpKTtcbiAgaWYgKCFpc0RlZXBTdHJpY3RFcXVhbChleHBlY3RlZCwgcG5wbURvY3VtZW50KGluc3RhbGxlZCkpKSByZXR1cm4gZmFsc2U7XG4gIGNvbnN0IGhvb2sgPSBqb2luKHJvb3QsIFwiLnBucG1maWxlLmNqc1wiKTtcbiAgY29uc3QgY2hlY2tzdW0gPSBleGlzdHNTeW5jKGhvb2spXG4gICAgPyBgc2hhMjU2LSR7Y3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUocmVhZEZpbGVTeW5jKGhvb2spKS5kaWdlc3QoXCJiYXNlNjRcIil9YFxuICAgIDogdW5kZWZpbmVkO1xuICBpZiAoZXhwZWN0ZWQucG5wbWZpbGVDaGVja3N1bSAhPT0gY2hlY2tzdW0pIHJldHVybiBmYWxzZTtcbiAgY29uc3QgaW1wb3J0ZXIgPSByZWNvcmQocmVjb3JkKGV4cGVjdGVkLmltcG9ydGVycywgXCJNaXNzaW5nIHBucG0gaW1wb3J0ZXJzXCIpW1wiLlwiXSwgXCJNaXNzaW5nIHByb2plY3QgaW1wb3J0ZXJcIik7XG4gIGZvciAoY29uc3Qga2luZCBvZiBbXCJkZXBlbmRlbmNpZXNcIiwgXCJkZXZEZXBlbmRlbmNpZXNcIiwgXCJvcHRpb25hbERlcGVuZGVuY2llc1wiXSkge1xuICAgIGNvbnN0IGRlY2xhcmVkID0gcmVjb3JkKG1hbmlmZXN0W2tpbmRdID8/IHt9LCBcIkludmFsaWQgZGVjbGFyZWQgZGVwZW5kZW5jaWVzXCIpO1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcmVjb3JkKGltcG9ydGVyW2tpbmRdID8/IHt9LCBcIkludmFsaWQgaW5zdGFsbGVkIGRlcGVuZGVuY2llc1wiKTtcbiAgICBpZiAoIWlzRGVlcFN0cmljdEVxdWFsKE9iamVjdC5rZXlzKGRlY2xhcmVkKS5zb3J0KCksIE9iamVjdC5rZXlzKHNlbGVjdGVkKS5zb3J0KCkpKSByZXR1cm4gZmFsc2U7XG4gICAgZm9yIChjb25zdCBbbmFtZSwgc3BlY2lmaWVyXSBvZiBPYmplY3QuZW50cmllcyhkZWNsYXJlZCkpXG4gICAgICBpZiAocmVjb3JkKHNlbGVjdGVkW25hbWVdLCBcIkludmFsaWQgaW5zdGFsbGVkIGRlcGVuZGVuY3lcIikuc3BlY2lmaWVyICE9PSBzcGVjaWZpZXIpIHJldHVybiBmYWxzZTtcbiAgfVxuICByZXR1cm4gdHJ1ZTtcbn1cblxuLyoqIFNvdXJjZSBpbnN0YWxsYXRpb24gYnVpbGRzIGRpc3Bvc2FibGUgYnVuZGxlcyBiZWZvcmUgaW52b2tpbmcgdGhlIFdvcmtiZW5jaCBDTEkuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2V0dXBEZXZlbG9wbWVudChyb290OiBzdHJpbmcsIGFyZ3MgPSBwcm9jZXNzLmFyZ3Yuc2xpY2UoMikpOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9TT1VSQ0VfU0VUVVAgPT09IFwiMVwiKSByZXR1cm47XG4gIGNvbnN0IHsgdmFsdWVzIH0gPSBwYXJzZUFyZ3Moe1xuICAgIGFyZ3MsXG4gICAgc3RyaWN0OiB0cnVlLFxuICAgIG9wdGlvbnM6IHtcbiAgICAgIGRlcGVuZGVuY2llczogeyB0eXBlOiBcInN0cmluZ1wiIH0sXG4gICAgICBcImJ1aWxkLW9ubHlcIjogeyB0eXBlOiBcImJvb2xlYW5cIiB9LFxuICAgICAgXCJyZXVzZS1wcmVwYXJlZFwiOiB7IHR5cGU6IFwiYm9vbGVhblwiIH0sXG4gICAgICBcInZlcmlmeS1wcmVwYXJlZFwiOiB7IHR5cGU6IFwiYm9vbGVhblwiIH0sXG4gICAgfSxcbiAgfSk7XG4gIGlmICh2YWx1ZXNbXCJ2ZXJpZnktcHJlcGFyZWRcIl0gfHwgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NIRUNLX1NDT1BFRCA9PT0gXCIxXCIpIHtcbiAgICBpZiAoIXByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdCkpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmUgdGhlIGxvY2tlZCBkZXBlbmRlbmNpZXMgYmVmb3JlIHJ1bm5pbmcgY2hlY2tzXCIpO1xuICAgIHJldHVybjtcbiAgfVxuICBjb25zdCBsaWZlY3ljbGUgPSBwcm9jZXNzLmVudi5ucG1fbGlmZWN5Y2xlX2V2ZW50ID09PSBcInByZXBhcmVcIjtcbiAgY29uc3QgcGluID0gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCIubm9kZS12ZXJzaW9uXCIpLCBcInV0ZjhcIikudHJpbSgpO1xuICBpZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1RPT0xDSEFJTiAmJiBwcm9jZXNzLnZlcnNpb25zLm5vZGUgIT09IHBpbiAmJiAhcHJlcGFyZWREZXBlbmRlbmNpZXNNYXRjaChyb290KSkge1xuICAgIC8vIFNvdXJjZSBkZXBlbmRlbmNpZXMgY2FuIHJlcXVpcmUgYSBuZXdlciBOb2RlIHRoYW4gdGhlIHJ1bnRpbWUgdW5kZXIgdGVzdC5cbiAgICBjb25zdCBkaXN0cmlidXRpb24gPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVCA/PyByb290KTtcbiAgICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gICAgY29uc3QgbGF1bmNoZXIgPSBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKTtcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgY3dkOiByb290LFxuICAgICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfVE9PTENIQUlOOiB1bmRlZmluZWQsIFdPUktCRU5DSF9UT09MQ0hBSU5fUk9PVDogdW5kZWZpbmVkIH0sXG4gICAgICBzaWduYWw6IGNhbmNlbGxhdGlvbi5zaWduYWwsXG4gICAgfTtcbiAgICB0cnkge1xuICAgICAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9PRkZMSU5FICE9PSBcIjFcIikge1xuICAgICAgICBjb25zdCBpbnN0YWxsYXRpb24gPSBhd2FpdCBydW5Pd25lZENoaWxkKFxuICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgW2xhdW5jaGVyLCBcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCBcIi5cIiwgXCItLXRvb2xcIiwgXCJub2RlXCJdLFxuICAgICAgICAgIG9wdGlvbnMsXG4gICAgICAgICk7XG4gICAgICAgIGNvbnN0IGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcIkluc3RhbGwgdGhlIHBpbm5lZCBkZXZlbG9wbWVudCBOb2RlXCIsIGluc3RhbGxhdGlvbik7XG4gICAgICAgIGlmIChmYWlsdXJlKSB0aHJvdyBmYWlsdXJlO1xuICAgICAgfVxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgcnVuT3duZWRDaGlsZChcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgW2xhdW5jaGVyLCBcIm5hdGl2ZS1leGVjXCIsIHJvb3QsIFwiLS1cIiwgXCJub2RlXCIsIGZpbGVVUkxUb1BhdGgoaW1wb3J0Lm1ldGEudXJsKSwgLi4uYXJnc10sXG4gICAgICAgIG9wdGlvbnMsXG4gICAgICApO1xuICAgICAgY29uc3QgZmFpbHVyZSA9IHByb2Nlc3NGYWlsdXJlKFwiUHJlcGFyZSBzb3VyY2UgZGVwZW5kZW5jaWVzIHdpdGggZGV2ZWxvcG1lbnQgTm9kZVwiLCByZXN1bHQpO1xuICAgICAgaWYgKGZhaWx1cmUpIHRocm93IGZhaWx1cmU7XG4gICAgICByZXR1cm47XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGNhbmNlbGxhdGlvbi5jbG9zZSgpO1xuICAgIH1cbiAgfVxuICBpZiAoIXByb2Nlc3MuZmVhdHVyZXMudHlwZXNjcmlwdClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYFNvdXJjZSBzZXR1cCByZXF1aXJlcyBuYXRpdmUgVHlwZVNjcmlwdCBzdXBwb3J0OyB1c2UgdGhlIGRldmVsb3BtZW50IE5vZGUuanMgJHtwaW59YCk7XG4gIGNvbnN0IHsgbWluaW11bUNsaU5vZGUgfSA9IGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9kaXN0cmlidXRpb24vbm9kZS1ydW50aW1lcy5tdHNcIik7XG4gIGNvbnN0IHJ1bm5pbmcgPSBwcm9jZXNzLnZlcnNpb25zLm5vZGUuc3BsaXQoXCIuXCIpLm1hcChOdW1iZXIpLFxuICAgIG1pbmltdW0gPSBtaW5pbXVtQ2xpTm9kZS5zcGxpdChcIi5cIikubWFwKE51bWJlcik7XG4gIGZvciAobGV0IGluZGV4ID0gMDsgaW5kZXggPCAzOyBpbmRleCsrKSB7XG4gICAgaWYgKChydW5uaW5nW2luZGV4XSA/PyAwKSA+IChtaW5pbXVtW2luZGV4XSA/PyAwKSkgYnJlYWs7XG4gICAgaWYgKChydW5uaW5nW2luZGV4XSA/PyAwKSA8IChtaW5pbXVtW2luZGV4XSA/PyAwKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgU291cmNlIHNldHVwIHJlcXVpcmVzIE5vZGUuanMgJHttaW5pbXVtQ2xpTm9kZX0gb3IgbmV3ZXI7IHVzZSBkZXZlbG9wbWVudCBOb2RlLmpzICR7cGlufWApO1xuICB9XG4gIGlmICh2YWx1ZXNbXCJidWlsZC1vbmx5XCJdIHx8IGxpZmVjeWNsZSkge1xuICAgIGNvbnN0IHsgcmV1c2VCdW5kbGVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2J1bmRsZS1jYWNoZS5tdHNcIik7XG4gICAgaWYgKHJldXNlQnVuZGxlcyhyb290KSkgcmV0dXJuO1xuICAgIGlmICh2YWx1ZXMuZGVwZW5kZW5jaWVzICYmIHJldXNlQnVuZGxlcyhyZXNvbHZlKHZhbHVlcy5kZXBlbmRlbmNpZXMpLCByb290KSkgcmV0dXJuO1xuICB9XG4gIGNvbnN0IHByb3ZpZGVyID0gdmFsdWVzLmRlcGVuZGVuY2llcyA/IHJlc29sdmUodmFsdWVzLmRlcGVuZGVuY2llcykgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IGNhbmNlbGxhdGlvbiA9IHByb2Nlc3NDYW5jZWxsYXRpb24oKTtcbiAgY29uc3QgeyBucG1Db21tYW5kLCBucG1SdW50aW1lRW52aXJvbm1lbnQgfSA9IGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS90b29sY2hhaW5zL25wbS1jb21tYW5kLnRzXCIpO1xuICBjb25zdCBlbnZpcm9ubWVudDogTm9kZUpTLlByb2Nlc3NFbnYgPSB7XG4gICAgLi4ubnBtUnVudGltZUVudmlyb25tZW50KCksXG4gICAgV09SS0JFTkNIX1NPVVJDRV9TRVRVUDogXCIxXCIsXG4gICAgQ09SRVBBQ0tfRU5BQkxFX05FVFdPUks6IFwiMFwiLFxuICAgIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IHJvb3QsXG4gICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiByb290LFxuICAgIFdPUktCRU5DSF9FUEhFTUVSQUxfQ0hFQ0tPVVQ6IFwiMVwiLFxuICAgIFdPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVDogcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0xPQ0FMX0NPTkZJR19ST09UID8/IHJvb3QsXG4gIH07XG4gIGZvciAoY29uc3Qga2V5IG9mIFtcIldPUktCRU5DSF9FWEVDVVRJTkdfU1BFQ1wiLCBcIldPUktCRU5DSF9MQVVOQ0hfQ0hBSU5cIl0pIFJlZmxlY3QuZGVsZXRlUHJvcGVydHkoZW52aXJvbm1lbnQsIGtleSk7XG4gIGNvbnN0IHJ1biA9IGFzeW5jIChjb21tYW5kOiBzdHJpbmcsIHBhcmFtZXRlcnM6IHN0cmluZ1tdLCBjd2QgPSByb290LCBlbnYgPSBlbnZpcm9ubWVudCkgPT4ge1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoY29tbWFuZCwgcGFyYW1ldGVycywgeyBjd2QsIGVudiwgc2lnbmFsOiBjYW5jZWxsYXRpb24uc2lnbmFsIH0pO1xuICAgIGNvbnN0IGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcImRldmVsb3BtZW50IHNldHVwXCIsIHJlc3VsdCk7XG4gICAgaWYgKGZhaWx1cmUpIHRocm93IGZhaWx1cmU7XG4gIH07XG4gIGxldCB0ZW1wb3Jhcnk6IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgbGV0IGluaXRpYWxMb2NhbFN0b3JlID0gZmFsc2U7XG4gIGNvbnN0IGNvbmZpZ3VyZWRWaXJ0dWFsU3RvcmUgPSBwcm9jZXNzLmVudi5QTlBNX0NPTkZJR19WSVJUVUFMX1NUT1JFX0RJUjtcbiAgY29uc3QgbG9jYWxWaXJ0dWFsU3RvcmUgPSBqb2luKHJvb3QsIFwibm9kZV9tb2R1bGVzLy5wbnBtXCIpO1xuICB0cnkge1xuICAgIGlmIChwcm92aWRlciAmJiAhZXhpc3RzU3luYyhqb2luKHJvb3QsIFwibm9kZV9tb2R1bGVzXCIpKSkge1xuICAgICAgY29uc3QgbWV0YWRhdGEgPSAoZGlyZWN0b3J5OiBzdHJpbmcpID0+XG4gICAgICAgIHJlY29yZChcbiAgICAgICAgICBKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqb2luKGRpcmVjdG9yeSwgXCJwYWNrYWdlLmpzb25cIiksIFwidXRmOFwiKSksXG4gICAgICAgICAgYCR7ZGlyZWN0b3J5fTogaW52YWxpZCBwYWNrYWdlIG1ldGFkYXRhYCxcbiAgICAgICAgKTtcbiAgICAgIGNvbnN0IGZyb20gPSBtZXRhZGF0YShwcm92aWRlciksXG4gICAgICAgIHRvID0gbWV0YWRhdGEocm9vdCk7XG4gICAgICBjb25zdCBtYXRjaGluZyA9XG4gICAgICAgIHJlYWRGaWxlU3luYyhqb2luKHByb3ZpZGVyLCBcInBucG0tbG9jay55YW1sXCIpKS5lcXVhbHMocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSkpICYmXG4gICAgICAgIFtcbiAgICAgICAgICBcImRlcGVuZGVuY2llc1wiLFxuICAgICAgICAgIFwiZGV2RGVwZW5kZW5jaWVzXCIsXG4gICAgICAgICAgXCJvcHRpb25hbERlcGVuZGVuY2llc1wiLFxuICAgICAgICAgIFwicGVlckRlcGVuZGVuY2llc1wiLFxuICAgICAgICAgIFwib3ZlcnJpZGVzXCIsXG4gICAgICAgICAgXCJyZXNvbHV0aW9uc1wiLFxuICAgICAgICAgIFwicG5wbVwiLFxuICAgICAgICAgIFwicGFja2FnZU1hbmFnZXJcIixcbiAgICAgICAgXS5ldmVyeSgoa2V5KSA9PiBpc0RlZXBTdHJpY3RFcXVhbChmcm9tW2tleV0sIHRvW2tleV0pKSAmJlxuICAgICAgICByZWFkRmlsZVN5bmMoam9pbihwcm92aWRlciwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIpKS5lcXVhbHMocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIpKSk7XG4gICAgICBpZiAobWF0Y2hpbmcpIHtcbiAgICAgICAgaWYgKCFwcmVwYXJlZERlcGVuZGVuY2llc01hdGNoKHByb3ZpZGVyKSlcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgZGVwZW5kZW5jeSBwcm92aWRlciBkb2VzIG5vdCBtYXRjaCBpdHMgc291cmNlIHBpbnM7IHJ1biBzb3VyY2Ugc2V0dXAgaW4gdGhhdCBjaGVja291dFwiKTtcbiAgICAgICAgY29uc3QgeyBsaW5rRGVwZW5kZW5jaWVzIH0gPSBhd2FpdCBpbXBvcnQoXCIuL2xpbmstZGVwZW5kZW5jaWVzLm10c1wiKTtcbiAgICAgICAgbGlua0RlcGVuZGVuY2llcyhqb2luKHByb3ZpZGVyLCBcIm5vZGVfbW9kdWxlc1wiKSwgam9pbihyb290LCBcIm5vZGVfbW9kdWxlc1wiKSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIGF3YWl0IHJ1bihcbiAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIGpvaW4ocHJvdmlkZXIsIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgICAgICAgIFwicGFja2FnZS1tYW5hZ2VyLWV4ZWNcIixcbiAgICAgICAgICAgICAgXCItLVwiLFxuICAgICAgICAgICAgICBcImluc3RhbGxcIixcbiAgICAgICAgICAgICAgXCItLW9mZmxpbmVcIixcbiAgICAgICAgICAgICAgXCItLWZyb3plbi1sb2NrZmlsZVwiLFxuICAgICAgICAgICAgICBcIi0taWdub3JlLXNjcmlwdHNcIixcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICByb290LFxuICAgICAgICAgICAge1xuICAgICAgICAgICAgICAuLi5lbnZpcm9ubWVudCxcbiAgICAgICAgICAgICAgV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UOiBwcm92aWRlcixcbiAgICAgICAgICAgICAgV09SS0JFTkNIX0xPQ0FMX0NPTkZJR19ST09UOiBwcm92aWRlcixcbiAgICAgICAgICAgICAgV09SS0JFTkNIX09GRkxJTkU6IFwiMVwiLFxuICAgICAgICAgICAgICBXT1JLQkVOQ0hfU1RPUkFHRV9QUk9KRUNUOiB1bmRlZmluZWQsXG4gICAgICAgICAgICAgIFBOUE1fQ09ORklHX1NUT1JFX0RJUjogdW5kZWZpbmVkLFxuICAgICAgICAgICAgICBQTlBNX0NPTkZJR19WSVJUVUFMX1NUT1JFX0RJUjogdW5kZWZpbmVkLFxuICAgICAgICAgICAgfSxcbiAgICAgICAgICApO1xuICAgICAgICB9IGNhdGNoIChjYXVzZSkge1xuICAgICAgICAgIGNhbmNlbGxhdGlvbi5zaWduYWwudGhyb3dJZkFib3J0ZWQoKTtcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgc3RhZ2VkIGRlcGVuZGVuY3kgaW5wdXRzIGFyZSB1bmF2YWlsYWJsZS4gUnVuICd3b3JrYmVuY2ggcHJlcGFyZSAtLXN0YWdlZCcuXCIsIHsgY2F1c2UgfSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgY29uc3QgcHJlcGFyZWQgPSBwcmVwYXJlZERlcGVuZGVuY2llc01hdGNoKHJvb3QpO1xuICAgIGlmIChcbiAgICAgICFwcmVwYXJlZCAmJlxuICAgICAgW1wibm9kZV9tb2R1bGVzXCIsIFwibm9kZV9tb2R1bGVzLy5tb2R1bGVzLnlhbWxcIl0uc29tZSgocGF0aCkgPT5cbiAgICAgICAgbHN0YXRTeW5jKGpvaW4ocm9vdCwgcGF0aCksIHsgdGhyb3dJZk5vRW50cnk6IGZhbHNlIH0pPy5pc1N5bWJvbGljTGluaygpLFxuICAgICAgKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgXCJUaGUgbGlua2VkIGRlcGVuZGVuY3kgcHJvdmlkZXIgbm8gbG9uZ2VyIG1hdGNoZXMgaXRzIHNvdXJjZSBwaW5zOyByZXBhaXIgdGhlIHByb3ZpZGVyIGJlZm9yZSBydW5uaW5nIHNvdXJjZSBzZXR1cFwiLFxuICAgICAgKTtcbiAgICBjb25zdCBvZmZsaW5lID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX09GRkxJTkUgPT09IFwiMVwiO1xuICAgIGNvbnN0IGRpc3RyaWJ1dGlvbiA9IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RSSUJVVElPTl9ST09UID8/IHJvb3QpO1xuICAgIGNvbnN0IGJ1bmRsZWRJbnN0YWxsZXIgPSAhbGlmZWN5Y2xlICYmICF2YWx1ZXNbXCJidWlsZC1vbmx5XCJdICYmIGV4aXN0c1N5bmMoam9pbihkaXN0cmlidXRpb24sIFwiYnVuZGxlL21haW4uY2pzXCIpKTtcbiAgICBjb25zdCBtYW5hZ2VkID1cbiAgICAgIG9mZmxpbmUgJiZcbiAgICAgICFwcmVwYXJlZCAmJlxuICAgICAgYnVuZGxlZEluc3RhbGxlciAmJlxuICAgICAgKGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQtaW5wdXRzLnRzXCIpKS5tYW5hZ2VkSW5wdXRSZXBvc2l0b3J5KHJvb3QpXG4gICAgICAgID8uZGVjbGFyYXRpb24ucmVnaXN0cnk7XG4gICAgY29uc3QgY2FjaGVkU3RvcmUgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0FDSEVfSE9NRSAmJiBqb2luKHByb2Nlc3MuZW52LldPUktCRU5DSF9DQUNIRV9IT01FLCBcImRvd25sb2Fkcy9wbnBtXCIpO1xuICAgIC8vIFJlY3JlYXRlIGEgZnJlc2ggY2hlY2tvdXQncyBsaW5rcyBmcm9tIHRoZSBsb2NrZWQgcGFja2FnZSBzdG9yZSB0cmFuc2ZlcnJlZCBieSBwcmVwYXJhdGlvbi5cbiAgICBjb25zdCBuYXRpdmVTdG9yZSA9XG4gICAgICBvZmZsaW5lICYmXG4gICAgICAhcHJlcGFyZWQgJiZcbiAgICAgIGJ1bmRsZWRJbnN0YWxsZXIgJiZcbiAgICAgICFtYW5hZ2VkICYmXG4gICAgICB2YWx1ZXNbXCJyZXVzZS1wcmVwYXJlZFwiXSAmJlxuICAgICAgY2FjaGVkU3RvcmUgJiZcbiAgICAgIGV4aXN0c1N5bmMoY2FjaGVkU3RvcmUpXG4gICAgICAgID8gY2FjaGVkU3RvcmVcbiAgICAgICAgOiB1bmRlZmluZWQ7XG4gICAgaWYgKG9mZmxpbmUgJiYgIXByZXBhcmVkICYmICFtYW5hZ2VkICYmICFuYXRpdmVTdG9yZSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgXCJTb3VyY2UgZGVwZW5kZW5jaWVzIGFyZSBub3QgcHJlcGFyZWQ7IHJ1biBzb3VyY2Ugc2V0dXAgb25saW5lIG9yIHN1cHBseSBtYXRjaGluZyBwcmVwYXJlZCBkZXBlbmRlbmNpZXNcIixcbiAgICAgICk7XG4gICAgaWYgKCghb2ZmbGluZSB8fCBtYW5hZ2VkIHx8IG5hdGl2ZVN0b3JlKSAmJiBidW5kbGVkSW5zdGFsbGVyICYmICEodmFsdWVzW1wicmV1c2UtcHJlcGFyZWRcIl0gJiYgcHJlcGFyZWQpKSB7XG4gICAgICBhd2FpdCBydW4oXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtcbiAgICAgICAgICBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKSxcbiAgICAgICAgICBcInBhY2thZ2UtbWFuYWdlci1leGVjXCIsXG4gICAgICAgICAgXCItLVwiLFxuICAgICAgICAgIFwiaW5zdGFsbFwiLFxuICAgICAgICAgIFwiLS1mcm96ZW4tbG9ja2ZpbGVcIixcbiAgICAgICAgICBcIi0taWdub3JlLXNjcmlwdHNcIixcbiAgICAgICAgICAuLi4obmF0aXZlU3RvcmUgPyBbXCItLW9mZmxpbmVcIiwgXCItLXN0b3JlLWRpclwiLCBuYXRpdmVTdG9yZV0gOiBbXSksXG4gICAgICAgIF0sXG4gICAgICAgIHJvb3QsXG4gICAgICAgIHtcbiAgICAgICAgICAuLi5lbnZpcm9ubWVudCxcbiAgICAgICAgICBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGRpc3RyaWJ1dGlvbixcbiAgICAgICAgICAuLi4obmF0aXZlU3RvcmUgPyB7IFdPUktCRU5DSF9QUkVQQVJFRDogXCIxXCIgfSA6IHt9KSxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgfSBlbHNlIGlmICghcHJlcGFyZWQpIHtcbiAgICAgIGNvbnN0IG5wbSA9IG5wbUNvbW1hbmQoKTtcbiAgICAgIGNvbnN0IG1hbmFnZXIgPSBqb2luKHJvb3QsIFwic2NyaXB0cy9wYWNrYWdlLW1hbmFnZXJcIik7XG4gICAgICBjb25zdCBtYW5pZmVzdCA9IHJlY29yZChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwicGFja2FnZS5qc29uXCIpLCBcInV0ZjhcIikpLCBcIkludmFsaWQgcGFja2FnZSBtZXRhZGF0YVwiKTtcbiAgICAgIGNvbnN0IGxvY2sgPSByZWNvcmQoXG4gICAgICAgIEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4obWFuYWdlciwgXCJwYWNrYWdlLWxvY2suanNvblwiKSwgXCJ1dGY4XCIpKSxcbiAgICAgICAgXCJJbnZhbGlkIHBhY2thZ2UtbWFuYWdlciBsb2NrXCIsXG4gICAgICApO1xuICAgICAgY29uc3QgcGFja2FnZXMgPSByZWNvcmQobG9jay5wYWNrYWdlcywgXCJNaXNzaW5nIGJvb3RzdHJhcCBwYWNrYWdlc1wiKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcmVjb3JkKHBhY2thZ2VzW1wibm9kZV9tb2R1bGVzL3BucG1cIl0sIFwiTWlzc2luZyBsb2NrZWQgcGFja2FnZSBtYW5hZ2VyXCIpO1xuICAgICAgaWYgKFxuICAgICAgICBsb2NrLmxvY2tmaWxlVmVyc2lvbiAhPT0gMyB8fFxuICAgICAgICBgcG5wbUAke3N0cmluZyhzZWxlY3RlZC52ZXJzaW9uLCBcIk1pc3NpbmcgcGFja2FnZS1tYW5hZ2VyIHZlcnNpb25cIil9YCAhPT0gbWFuaWZlc3QucGFja2FnZU1hbmFnZXJcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIHBhY2thZ2UtbWFuYWdlciBib290c3RyYXAgbG9jayBtdXN0IG1hdGNoIHBhY2thZ2UuanNvblwiKTtcbiAgICAgIGZvciAoY29uc3QgW3BhdGgsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhwYWNrYWdlcykpIHtcbiAgICAgICAgaWYgKCFwYXRoKSBjb250aW51ZTtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIGBJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlICR7cGF0aH1gKTtcbiAgICAgICAgaWYgKFxuICAgICAgICAgIHR5cGVvZiBlbnRyeS5yZXNvbHZlZCAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgICAgICFlbnRyeS5yZXNvbHZlZC5zdGFydHNXaXRoKFwiaHR0cHM6Ly9cIikgfHxcbiAgICAgICAgICB0eXBlb2YgZW50cnkuaW50ZWdyaXR5ICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICAgIS9ec2hhKD86MjU2fDM4NHw1MTIpLVtBLVphLXowLTkrL10rPXswLDJ9JC8udGVzdChlbnRyeS5pbnRlZ3JpdHkpXG4gICAgICAgIClcbiAgICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJCb290c3RyYXAgcGFja2FnZXMgcmVxdWlyZSBIVFRQUyBhbmQgc3Ryb25nIGludGVncml0eSBoYXNoZXNcIik7XG4gICAgICB9XG4gICAgICBhd2FpdCBydW4obnBtLmNvbW1hbmQsIFtcbiAgICAgICAgLi4ubnBtLnByZWZpeCxcbiAgICAgICAgXCJjaVwiLFxuICAgICAgICBcIi0tcHJlZml4XCIsXG4gICAgICAgIG1hbmFnZXIsXG4gICAgICAgIFwiLS1pZ25vcmUtc2NyaXB0c1wiLFxuICAgICAgICBcIi0taW5jbHVkZT1vcHRpb25hbFwiLFxuICAgICAgICBcIi0tbm8tYXVkaXRcIixcbiAgICAgICAgXCItLW5vLWZ1bmRcIixcbiAgICAgIF0pO1xuICAgICAgYXdhaXQgcnVuKG5wbS5jb21tYW5kLCBbLi4ubnBtLnByZWZpeCwgXCJhdWRpdFwiLCBcInNpZ25hdHVyZXNcIiwgXCItLXByZWZpeFwiLCBtYW5hZ2VyXSk7XG4gICAgICB0ZW1wb3JhcnkgPSBta2R0ZW1wU3luYyhqb2luKHRtcGRpcigpLCBcIndvcmtiZW5jaC1zb3VyY2Utc2V0dXAtXCIpKTtcbiAgICAgIGNvbnN0IHJlcGxhY2UgPSBleGlzdHNTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpO1xuICAgICAgaWYgKHJlcGxhY2UgJiYgbHN0YXRTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpLmlzU3ltYm9saWNMaW5rKCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICBcIlByZXNlcnZpbmcgYSBub2RlX21vZHVsZXMgbGluayB3aXRob3V0IHBucG0gbWV0YWRhdGE7IHByZXBhcmUgbWF0Y2hpbmcgZGVwZW5kZW5jaWVzIGJlZm9yZSBzb3VyY2Ugc2V0dXBcIixcbiAgICAgICAgKTtcbiAgICAgIGluaXRpYWxMb2NhbFN0b3JlID0gIWNvbmZpZ3VyZWRWaXJ0dWFsU3RvcmUgJiYgIWV4aXN0c1N5bmMobG9jYWxWaXJ0dWFsU3RvcmUpO1xuICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgam9pbihtYW5hZ2VyLCBcIm5vZGVfbW9kdWxlcy9wbnBtL2Jpbi9wbnBtLm1qc1wiKSxcbiAgICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAgIFwiLS1mcm96ZW4tbG9ja2ZpbGVcIixcbiAgICAgICAgXCItLWlnbm9yZS1zY3JpcHRzXCIsXG4gICAgICAgIC4uLihyZXBsYWNlID8gW1wiLS1mb3JjZVwiXSA6IFtdKSxcbiAgICAgICAgXCItLXN0b3JlLWRpclwiLFxuICAgICAgICBwcm9jZXNzLmVudi5QTlBNX0NPTkZJR19TVE9SRV9ESVIgPz8gam9pbih0ZW1wb3JhcnksIFwic3RvcmVcIiksXG4gICAgICAgIFwiLS12aXJ0dWFsLXN0b3JlLWRpclwiLFxuICAgICAgICBjb25maWd1cmVkVmlydHVhbFN0b3JlID8/IGxvY2FsVmlydHVhbFN0b3JlLFxuICAgICAgXSk7XG4gICAgfVxuICAgIGlmICghcHJlcGFyZWQgJiYgIXByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdCkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBzb3VyY2UgZGVwZW5kZW5jaWVzIGRvIG5vdCBtYXRjaCB0aGUgZGVjbGFyZWQgcGluc1wiKTtcbiAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4ocm9vdCwgXCJzY3JpcHRzL2J1aWxkLXRvb2xpbmcubXRzXCIpLCBcIi0tbWFpbnRhaW5lcnMtb25seVwiXSk7XG4gICAgY29uc3QgeyByZXVzZUJ1bmRsZXMgfSA9IGF3YWl0IGltcG9ydChcIi4vYnVuZGxlLWNhY2hlLm10c1wiKTtcbiAgICBpZiAoIXJldXNlQnVuZGxlcyhyb290KSkge1xuICAgICAgY29uc3QgeyBjb21waWxlQnVuZGxlcywgcHVibGlzaEJ1bmRsZXMgfSA9IGF3YWl0IGltcG9ydChcIi4vYnVuZGxlLWJ1aWxkLm1qc1wiKTtcbiAgICAgIGNvbnN0IHsgY29sbGVjdFRvb2xpbmdBcnRpZmFjdHMgfSA9IGF3YWl0IGltcG9ydChcIi4vYnVpbGQtdG9vbGluZy5tdHNcIik7XG4gICAgICBjb25zdCB7IHZlcmlmeVJ1bnRpbWVEZXBlbmRlbmNpZXMgfSA9IGF3YWl0IGltcG9ydChcIi4vcnVudGltZS1kZXBlbmRlbmNpZXMubWpzXCIpO1xuICAgICAgY2FuY2VsbGF0aW9uLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICAgICAgY29uc29sZS5lcnJvcihcIkJ1aWxkaW5nIGxvY2FsIFdvcmtiZW5jaCBidW5kbGVz4oCmXCIpO1xuICAgICAgY29uc3QgYnVuZGxlcyA9IGF3YWl0IGNvbXBpbGVCdW5kbGVzKHJvb3QsIGNhbmNlbGxhdGlvbi5zaWduYWwpO1xuICAgICAgdmVyaWZ5UnVudGltZURlcGVuZGVuY2llcyh7IHJvb3QsIGFydGlmYWN0czogY29sbGVjdFRvb2xpbmdBcnRpZmFjdHMocm9vdCksIC4uLmJ1bmRsZXMgfSk7XG4gICAgICBwdWJsaXNoQnVuZGxlcyhyb290LCBidW5kbGVzKTtcbiAgICB9XG4gICAgaWYgKHRlbXBvcmFyeSAmJiAhY29uZmlndXJlZFZpcnR1YWxTdG9yZSAmJiAhdmFsdWVzW1wiYnVpbGQtb25seVwiXSAmJiAhbGlmZWN5Y2xlKSB7XG4gICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICBqb2luKHJvb3QsIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgIFwicGFja2FnZS1tYW5hZ2VyLWV4ZWNcIixcbiAgICAgICAgXCItLVwiLFxuICAgICAgICBcImluc3RhbGxcIixcbiAgICAgICAgXCItLWZyb3plbi1sb2NrZmlsZVwiLFxuICAgICAgICBcIi0taWdub3JlLXNjcmlwdHNcIixcbiAgICAgIF0pO1xuICAgICAgY29uc3QgeyBwYXJzZSB9ID0gYXdhaXQgaW1wb3J0KFwieWFtbFwiKTtcbiAgICAgIGNvbnN0IG1vZHVsZXMgPSBwYXJzZShyZWFkRmlsZVN5bmMoam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ubW9kdWxlcy55YW1sXCIpLCBcInV0ZjhcIikpIGFzIHtcbiAgICAgICAgdmlydHVhbFN0b3JlRGlyPzogc3RyaW5nO1xuICAgICAgfTtcbiAgICAgIGlmIChcbiAgICAgICAgaW5pdGlhbExvY2FsU3RvcmUgJiZcbiAgICAgICAgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIgJiZcbiAgICAgICAgcmVzb2x2ZShyZWFscGF0aFN5bmMubmF0aXZlKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpLCBtb2R1bGVzLnZpcnR1YWxTdG9yZURpcikgIT09IGxvY2FsVmlydHVhbFN0b3JlICYmXG4gICAgICAgIGV4aXN0c1N5bmMobG9jYWxWaXJ0dWFsU3RvcmUpICYmXG4gICAgICAgICFsc3RhdFN5bmMobG9jYWxWaXJ0dWFsU3RvcmUpLmlzU3ltYm9saWNMaW5rKClcbiAgICAgIClcbiAgICAgICAgcm1TeW5jKGxvY2FsVmlydHVhbFN0b3JlLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICB9XG4gIH0gZmluYWxseSB7XG4gICAgY2FuY2VsbGF0aW9uLmNsb3NlKCk7XG4gICAgaWYgKHRlbXBvcmFyeSkgcm1TeW5jKHRlbXBvcmFyeSwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICB9XG59XG5cbmlmIChpc01haW5TY3JpcHQoaW1wb3J0Lm1ldGEudXJsKSkge1xuICBjb25zdCByb290ID0gcmVzb2x2ZShkaXJuYW1lKGZpbGVVUkxUb1BhdGgoaW1wb3J0Lm1ldGEudXJsKSksIFwiLi5cIik7XG4gIGF3YWl0IHNldHVwRGV2ZWxvcG1lbnQocm9vdCkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgY29uc29sZS5lcnJvcihgd29ya2JlbmNoOiAke2Vycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvci5tZXNzYWdlIDogU3RyaW5nKGVycm9yKX1gKTtcbiAgICBwcm9jZXNzLmV4aXRDb2RlID0gMTtcbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFNBQVMsTUFBTSxlQUFlO0FBQ3ZDLFNBQVMscUJBQXFCO0FBQzlCLFNBQVMsWUFBWSxjQUFjLGFBQWEsUUFBUSxXQUFXLG9CQUFvQjtBQUN2RixTQUFTLGNBQWM7QUFDdkIsU0FBUyxtQkFBbUIsaUJBQWlCO0FBQzdDLFNBQVMsa0JBQWtCO0FBQzNCLFNBQVMseUJBQXlCO0FBQ2xDLFNBQVMsZUFBZSwyQkFBMkI7QUFDbkQsU0FBUyxzQkFBc0I7QUFDL0IsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxRQUFRLGNBQWM7QUFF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QUFHcEYsVUFDRSxxQkFDQSxRQUFRLG1CQUNSLFFBQVEsYUFBYSxPQUFPLEtBQUssTUFBTSxjQUFjLENBQUMsR0FBRyxRQUFRLGVBQWUsTUFBTSxxQkFDdEYsV0FBVyxpQkFBaUIsS0FDNUIsQ0FBQyxVQUFVLGlCQUFpQixFQUFFLGVBQWU7QUFFN0MsZUFBTyxtQkFBbUIsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUFBLElBQ2pEO0FBQUEsRUFDRixVQUFFO0FBQ0EsaUJBQWEsTUFBTTtBQUNuQixRQUFJLFVBQVcsUUFBTyxXQUFXLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsRUFDbkU7QUFDRjtBQUVBLElBQUksYUFBYSxZQUFZLEdBQUcsR0FBRztBQUNqQyxRQUFNLE9BQU8sUUFBUSxRQUFRLGNBQWMsWUFBWSxHQUFHLENBQUMsR0FBRyxJQUFJO0FBQ2xFLFFBQU0saUJBQWlCLElBQUksRUFBRSxNQUFNLENBQUMsVUFBbUI7QUFDckQsWUFBUSxNQUFNLGNBQWMsaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFDcEYsWUFBUSxXQUFXO0FBQUEsRUFDckIsQ0FBQztBQUNIOyIsIm5hbWVzIjpbImNhbmNlbGxhdGlvbiIsImZhaWx1cmUiXSwiZmlsZSI6InNjcmlwdHMvc2V0dXAtZGV2ZWxvcG1lbnQubWpzIn0=
