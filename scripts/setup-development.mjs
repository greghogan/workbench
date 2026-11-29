// Generated from setup-development.mts; edit the TypeScript source.
import { resolve, join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  mkdtempSync,
  rmSync,
  lstatSync,
  realpathSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { parseAllDocuments } from "../app/src/core/configuration/runtime-parsers.mjs";
import { runOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { isMainScript } from "./script-entry.mjs";
import { record, string } from "../app/src/core/runtime/values.mjs";
function pnpmDocument(path, contents = readFileSync(path)) {
  const documents = parseAllDocuments(contents.toString("utf8"));
  for (const document of documents) {
    const [error] = document.errors;
    if (error) throw error;
  }
  return record(documents.at(-1)?.toJSON(), `${path}: invalid pnpm metadata`);
}
function preparedGraph(root) {
  const metadata = join(root, "node_modules/.modules.yaml");
  const compiler = join(root, "node_modules/esbuild");
  if (!existsSync(metadata) || !existsSync(compiler)) return;
  const manifestPath = join(root, "package.json");
  const lock = join(root, "pnpm-lock.yaml");
  const hook = join(root, ".pnpmfile.cjs");
  const metadataBytes = readFileSync(metadata);
  const modules = pnpmDocument(metadata, metadataBytes);
  if (typeof modules.virtualStoreDir !== "string") return;
  const installed = join(resolve(dirname(realpathSync.native(metadata)), modules.virtualStoreDir), "lock.yaml");
  if (!existsSync(installed)) return;
  const manifestBytes = readFileSync(manifestPath);
  const expectedLock = readFileSync(lock);
  const preparedLock = readFileSync(installed);
  const hookBytes = existsSync(hook) ? readFileSync(hook) : void 0;
  const identity = createHash("sha256").update(JSON.stringify([installed, realpathSync.native(compiler)]));
  for (const bytes of [metadataBytes, manifestBytes, expectedLock, preparedLock, hookBytes])
    if (bytes) identity.update(String(bytes.length) + "\0").update(bytes);
    else identity.update("absent\0");
  return {
    identity: identity.digest("hex"),
    modules,
    manifestBytes,
    lock,
    installed,
    expectedLock,
    preparedLock,
    hookBytes
  };
}
function matchesPreparedGraph(graph) {
  if (!graph) return false;
  const { modules, manifestBytes, lock, installed, expectedLock, preparedLock, hookBytes } = graph;
  const manifest = record(JSON.parse(manifestBytes.toString("utf8")), "Invalid package metadata");
  if (modules.packageManager !== manifest.packageManager) return false;
  const expected = pnpmDocument(lock, expectedLock);
  if (!expectedLock.equals(preparedLock) && !isDeepStrictEqual(expected, pnpmDocument(installed, preparedLock)))
    return false;
  const checksum = hookBytes ? `sha256-${createHash("sha256").update(hookBytes).digest("base64")}` : void 0;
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
function preparedDependenciesMatch(root) {
  return matchesPreparedGraph(preparedGraph(root));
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
      "verify-prepared": { type: "boolean" },
      "prepared-proof": { type: "string" },
      "prepared-proof-output": { type: "string" }
    }
  });
  if (values["verify-prepared"] || process.env.WORKBENCH_CHECK_SCOPED === "1") {
    const graph = preparedGraph(root);
    if (!(values["prepared-proof"] && graph?.identity === values["prepared-proof"]) && !matchesPreparedGraph(graph))
      throw new Error("Prepare the locked dependencies before running checks");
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
  const provider = values.dependencies ? resolve(values.dependencies) : void 0;
  const { bundleInputDigest, reuseBundles } = await import("./bundle-cache.mts");
  let observedInputs;
  const destinationInputs = () => {
    observedInputs ??= bundleInputDigest(root);
    return observedInputs;
  };
  const bundleInputs = { destinationInputs };
  const { WORKBENCH_PUSH_TIP: tip, WORKBENCH_PUSH_REMOTE: remote } = process.env;
  if (values["build-only"] && provider && tip && remote && (reuseBundles(root, root, bundleInputs) || reuseBundles(provider, root, bundleInputs))) {
    const cancellation2 = processCancellation();
    try {
      const result = await runOwnedChild(
        process.execPath,
        [join(root, "bin/workbench.mjs"), "review", "check-push", provider, tip, remote],
        {
          cwd: provider,
          signal: cancellation2.signal,
          env: {
            ...process.env,
            WORKBENCH_EPHEMERAL_CHECKOUT: "1",
            WORKBENCH_PROJECT_ROOT: root,
            WORKBENCH_LOCAL_CONFIG_ROOT: provider
          }
        }
      );
      const failure = processFailure("outgoing review assessment", result);
      if (failure) throw failure;
    } finally {
      cancellation2.close();
    }
  }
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
    let graph = preparedGraph(root);
    const prepared = matchesPreparedGraph(graph);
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
      const managerInputs = join(root, "scripts/package-manager");
      const manifest = record(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), "Invalid package metadata");
      const lockText = readFileSync(join(managerInputs, "package-lock.json"), "utf8");
      const lock = record(JSON.parse(lockText), "Invalid package-manager lock");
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
      temporary = mkdtempSync(join(tmpdir(), "workbench-source-setup-"));
      const manager = join(realpathSync(temporary), "manager");
      mkdirSync(manager);
      copyFileSync(join(managerInputs, "package.json"), join(manager, "package.json"));
      writeFileSync(join(manager, "package-lock.json"), lockText);
      await run(
        npm.command,
        [...npm.prefix, "ci", "--ignore-scripts", "--include=optional", "--no-audit", "--no-fund"],
        manager
      );
      await run(npm.command, [...npm.prefix, "audit", "signatures"], manager);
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
    if (!prepared) {
      graph = preparedGraph(root);
      if (!matchesPreparedGraph(graph)) throw new Error("Prepared source dependencies do not match the declared pins");
    }
    if (temporary && !configuredVirtualStore && !values["build-only"] && !lifecycle) {
      await run(process.execPath, [join(root, "scripts/setup-development.mjs"), "--build-only"], root, {
        ...environment,
        WORKBENCH_SOURCE_SETUP: void 0
      });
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
    } else {
      const { buildTooling, checkGeneratedDevelopmentSources, collectToolingArtifacts } = await import("./build-tooling.mts");
      if (values["reuse-prepared"]) checkGeneratedDevelopmentSources(root);
      const sourceInputs = destinationInputs();
      cancellation.signal.throwIfAborted();
      await buildTooling({ root, operation: "prepare-development", signal: cancellation.signal });
      cancellation.signal.throwIfAborted();
      if (!reuseBundles(root, root, bundleInputs) && !((values["build-only"] || lifecycle) && provider && reuseBundles(provider, root, bundleInputs))) {
        const { compileBundles, publishBundles } = await import("./bundle-build.mjs");
        const { verifyRuntimeDependencies } = await import("./runtime-dependencies.mjs");
        cancellation.signal.throwIfAborted();
        console.error("Building local Workbench bundles\u2026");
        const bundles = await compileBundles(root, cancellation.signal, sourceInputs);
        verifyRuntimeDependencies({ root, artifacts: collectToolingArtifacts(root), ...bundles });
        publishBundles(root, bundles);
      }
    }
    if (values["prepared-proof-output"] && graph) {
      const current = preparedGraph(root);
      if (current?.identity !== graph.identity)
        throw new Error("Prepared dependencies changed during source setup; retry");
      writeFileSync(values["prepared-proof-output"], graph.identity, { flag: "wx", mode: 384 });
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInNldHVwLWRldmVsb3BtZW50Lm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXNvbHZlLCBqb2luLCBkaXJuYW1lIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgZmlsZVVSTFRvUGF0aCB9IGZyb20gXCJub2RlOnVybFwiO1xuaW1wb3J0IHtcbiAgY29weUZpbGVTeW5jLFxuICBleGlzdHNTeW5jLFxuICBta2RpclN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgbWtkdGVtcFN5bmMsXG4gIHJtU3luYyxcbiAgbHN0YXRTeW5jLFxuICByZWFscGF0aFN5bmMsXG4gIHdyaXRlRmlsZVN5bmMsXG59IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgaXNEZWVwU3RyaWN0RXF1YWwsIHBhcnNlQXJncyB9IGZyb20gXCJub2RlOnV0aWxcIjtcbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IHBhcnNlQWxsRG9jdW1lbnRzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHJ1bk93bmVkQ2hpbGQsIHByb2Nlc3NDYW5jZWxsYXRpb24gfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvb3duZWQtY2hpbGQubWpzXCI7XG5pbXBvcnQgeyBwcm9jZXNzRmFpbHVyZSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS9wcm9jZXNzLW91dGNvbWUubWpzXCI7XG5pbXBvcnQgeyBpc01haW5TY3JpcHQgfSBmcm9tIFwiLi9zY3JpcHQtZW50cnkubWpzXCI7XG5pbXBvcnQgeyByZWNvcmQsIHN0cmluZyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5cbmZ1bmN0aW9uIHBucG1Eb2N1bWVudChwYXRoOiBzdHJpbmcsIGNvbnRlbnRzID0gcmVhZEZpbGVTeW5jKHBhdGgpKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICBjb25zdCBkb2N1bWVudHMgPSBwYXJzZUFsbERvY3VtZW50cyhjb250ZW50cy50b1N0cmluZyhcInV0ZjhcIikpO1xuICBmb3IgKGNvbnN0IGRvY3VtZW50IG9mIGRvY3VtZW50cykge1xuICAgIGNvbnN0IFtlcnJvcl0gPSBkb2N1bWVudC5lcnJvcnM7XG4gICAgaWYgKGVycm9yKSB0aHJvdyBlcnJvcjtcbiAgfVxuICByZXR1cm4gcmVjb3JkKGRvY3VtZW50cy5hdCgtMSk/LnRvSlNPTigpLCBgJHtwYXRofTogaW52YWxpZCBwbnBtIG1ldGFkYXRhYCk7XG59XG5cbmZ1bmN0aW9uIHByZXBhcmVkR3JhcGgocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IG1ldGFkYXRhID0gam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ubW9kdWxlcy55YW1sXCIpO1xuICBjb25zdCBjb21waWxlciA9IGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXMvZXNidWlsZFwiKTtcbiAgaWYgKCFleGlzdHNTeW5jKG1ldGFkYXRhKSB8fCAhZXhpc3RzU3luYyhjb21waWxlcikpIHJldHVybjtcbiAgY29uc3QgbWFuaWZlc3RQYXRoID0gam9pbihyb290LCBcInBhY2thZ2UuanNvblwiKTtcbiAgY29uc3QgbG9jayA9IGpvaW4ocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKTtcbiAgY29uc3QgaG9vayA9IGpvaW4ocm9vdCwgXCIucG5wbWZpbGUuY2pzXCIpO1xuICBjb25zdCBtZXRhZGF0YUJ5dGVzID0gcmVhZEZpbGVTeW5jKG1ldGFkYXRhKTtcbiAgY29uc3QgbW9kdWxlcyA9IHBucG1Eb2N1bWVudChtZXRhZGF0YSwgbWV0YWRhdGFCeXRlcyk7XG4gIGlmICh0eXBlb2YgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIgIT09IFwic3RyaW5nXCIpIHJldHVybjtcbiAgY29uc3QgaW5zdGFsbGVkID0gam9pbihyZXNvbHZlKGRpcm5hbWUocmVhbHBhdGhTeW5jLm5hdGl2ZShtZXRhZGF0YSkpLCBtb2R1bGVzLnZpcnR1YWxTdG9yZURpciksIFwibG9jay55YW1sXCIpO1xuICBpZiAoIWV4aXN0c1N5bmMoaW5zdGFsbGVkKSkgcmV0dXJuO1xuICBjb25zdCBtYW5pZmVzdEJ5dGVzID0gcmVhZEZpbGVTeW5jKG1hbmlmZXN0UGF0aCk7XG4gIGNvbnN0IGV4cGVjdGVkTG9jayA9IHJlYWRGaWxlU3luYyhsb2NrKTtcbiAgY29uc3QgcHJlcGFyZWRMb2NrID0gcmVhZEZpbGVTeW5jKGluc3RhbGxlZCk7XG4gIGNvbnN0IGhvb2tCeXRlcyA9IGV4aXN0c1N5bmMoaG9vaykgPyByZWFkRmlsZVN5bmMoaG9vaykgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IGlkZW50aXR5ID0gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoSlNPTi5zdHJpbmdpZnkoW2luc3RhbGxlZCwgcmVhbHBhdGhTeW5jLm5hdGl2ZShjb21waWxlcildKSk7XG4gIGZvciAoY29uc3QgYnl0ZXMgb2YgW21ldGFkYXRhQnl0ZXMsIG1hbmlmZXN0Qnl0ZXMsIGV4cGVjdGVkTG9jaywgcHJlcGFyZWRMb2NrLCBob29rQnl0ZXNdKVxuICAgIGlmIChieXRlcykgaWRlbnRpdHkudXBkYXRlKFN0cmluZyhieXRlcy5sZW5ndGgpICsgXCJcXDBcIikudXBkYXRlKGJ5dGVzKTtcbiAgICBlbHNlIGlkZW50aXR5LnVwZGF0ZShcImFic2VudFxcMFwiKTtcbiAgcmV0dXJuIHtcbiAgICBpZGVudGl0eTogaWRlbnRpdHkuZGlnZXN0KFwiaGV4XCIpLFxuICAgIG1vZHVsZXMsXG4gICAgbWFuaWZlc3RCeXRlcyxcbiAgICBsb2NrLFxuICAgIGluc3RhbGxlZCxcbiAgICBleHBlY3RlZExvY2ssXG4gICAgcHJlcGFyZWRMb2NrLFxuICAgIGhvb2tCeXRlcyxcbiAgfTtcbn1cblxuZnVuY3Rpb24gbWF0Y2hlc1ByZXBhcmVkR3JhcGgoZ3JhcGg6IFJldHVyblR5cGU8dHlwZW9mIHByZXBhcmVkR3JhcGg+KTogYm9vbGVhbiB7XG4gIGlmICghZ3JhcGgpIHJldHVybiBmYWxzZTtcbiAgY29uc3QgeyBtb2R1bGVzLCBtYW5pZmVzdEJ5dGVzLCBsb2NrLCBpbnN0YWxsZWQsIGV4cGVjdGVkTG9jaywgcHJlcGFyZWRMb2NrLCBob29rQnl0ZXMgfSA9IGdyYXBoO1xuICBjb25zdCBtYW5pZmVzdCA9IHJlY29yZChKU09OLnBhcnNlKG1hbmlmZXN0Qnl0ZXMudG9TdHJpbmcoXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIHBhY2thZ2UgbWV0YWRhdGFcIik7XG4gIGlmIChtb2R1bGVzLnBhY2thZ2VNYW5hZ2VyICE9PSBtYW5pZmVzdC5wYWNrYWdlTWFuYWdlcikgcmV0dXJuIGZhbHNlO1xuICBjb25zdCBleHBlY3RlZCA9IHBucG1Eb2N1bWVudChsb2NrLCBleHBlY3RlZExvY2spO1xuICBpZiAoIWV4cGVjdGVkTG9jay5lcXVhbHMocHJlcGFyZWRMb2NrKSAmJiAhaXNEZWVwU3RyaWN0RXF1YWwoZXhwZWN0ZWQsIHBucG1Eb2N1bWVudChpbnN0YWxsZWQsIHByZXBhcmVkTG9jaykpKVxuICAgIHJldHVybiBmYWxzZTtcbiAgY29uc3QgY2hlY2tzdW0gPSBob29rQnl0ZXMgPyBgc2hhMjU2LSR7Y3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoaG9va0J5dGVzKS5kaWdlc3QoXCJiYXNlNjRcIil9YCA6IHVuZGVmaW5lZDtcbiAgaWYgKGV4cGVjdGVkLnBucG1maWxlQ2hlY2tzdW0gIT09IGNoZWNrc3VtKSByZXR1cm4gZmFsc2U7XG4gIGNvbnN0IGltcG9ydGVyID0gcmVjb3JkKHJlY29yZChleHBlY3RlZC5pbXBvcnRlcnMsIFwiTWlzc2luZyBwbnBtIGltcG9ydGVyc1wiKVtcIi5cIl0sIFwiTWlzc2luZyBwcm9qZWN0IGltcG9ydGVyXCIpO1xuICBmb3IgKGNvbnN0IGtpbmQgb2YgW1wiZGVwZW5kZW5jaWVzXCIsIFwiZGV2RGVwZW5kZW5jaWVzXCIsIFwib3B0aW9uYWxEZXBlbmRlbmNpZXNcIl0pIHtcbiAgICBjb25zdCBkZWNsYXJlZCA9IHJlY29yZChtYW5pZmVzdFtraW5kXSA/PyB7fSwgXCJJbnZhbGlkIGRlY2xhcmVkIGRlcGVuZGVuY2llc1wiKTtcbiAgICBjb25zdCBzZWxlY3RlZCA9IHJlY29yZChpbXBvcnRlcltraW5kXSA/PyB7fSwgXCJJbnZhbGlkIGluc3RhbGxlZCBkZXBlbmRlbmNpZXNcIik7XG4gICAgaWYgKCFpc0RlZXBTdHJpY3RFcXVhbChPYmplY3Qua2V5cyhkZWNsYXJlZCkuc29ydCgpLCBPYmplY3Qua2V5cyhzZWxlY3RlZCkuc29ydCgpKSkgcmV0dXJuIGZhbHNlO1xuICAgIGZvciAoY29uc3QgW25hbWUsIHNwZWNpZmllcl0gb2YgT2JqZWN0LmVudHJpZXMoZGVjbGFyZWQpKVxuICAgICAgaWYgKHJlY29yZChzZWxlY3RlZFtuYW1lXSwgXCJJbnZhbGlkIGluc3RhbGxlZCBkZXBlbmRlbmN5XCIpLnNwZWNpZmllciAhPT0gc3BlY2lmaWVyKSByZXR1cm4gZmFsc2U7XG4gIH1cbiAgcmV0dXJuIHRydWU7XG59XG5cbi8qKiBBIHByZXBhcmVkIHRyZWUgbXVzdCBtYXRjaCB0aGUgcHJvamVjdCBsb2NrLCBub3QganVzdCBjb250YWluIHRoZSBidWlsZCB0b29sLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHByZXBhcmVkRGVwZW5kZW5jaWVzTWF0Y2gocm9vdDogc3RyaW5nKTogYm9vbGVhbiB7XG4gIHJldHVybiBtYXRjaGVzUHJlcGFyZWRHcmFwaChwcmVwYXJlZEdyYXBoKHJvb3QpKTtcbn1cblxuLyoqIFNvdXJjZSBpbnN0YWxsYXRpb24gYnVpbGRzIGRpc3Bvc2FibGUgYnVuZGxlcyBiZWZvcmUgaW52b2tpbmcgdGhlIFdvcmtiZW5jaCBDTEkuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gc2V0dXBEZXZlbG9wbWVudChyb290OiBzdHJpbmcsIGFyZ3MgPSBwcm9jZXNzLmFyZ3Yuc2xpY2UoMikpOiBQcm9taXNlPHZvaWQ+IHtcbiAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9TT1VSQ0VfU0VUVVAgPT09IFwiMVwiKSByZXR1cm47XG4gIGNvbnN0IHsgdmFsdWVzIH0gPSBwYXJzZUFyZ3Moe1xuICAgIGFyZ3MsXG4gICAgc3RyaWN0OiB0cnVlLFxuICAgIG9wdGlvbnM6IHtcbiAgICAgIGRlcGVuZGVuY2llczogeyB0eXBlOiBcInN0cmluZ1wiIH0sXG4gICAgICBcImJ1aWxkLW9ubHlcIjogeyB0eXBlOiBcImJvb2xlYW5cIiB9LFxuICAgICAgXCJyZXVzZS1wcmVwYXJlZFwiOiB7IHR5cGU6IFwiYm9vbGVhblwiIH0sXG4gICAgICBcInZlcmlmeS1wcmVwYXJlZFwiOiB7IHR5cGU6IFwiYm9vbGVhblwiIH0sXG4gICAgICBcInByZXBhcmVkLXByb29mXCI6IHsgdHlwZTogXCJzdHJpbmdcIiB9LFxuICAgICAgXCJwcmVwYXJlZC1wcm9vZi1vdXRwdXRcIjogeyB0eXBlOiBcInN0cmluZ1wiIH0sXG4gICAgfSxcbiAgfSk7XG4gIGlmICh2YWx1ZXNbXCJ2ZXJpZnktcHJlcGFyZWRcIl0gfHwgcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NIRUNLX1NDT1BFRCA9PT0gXCIxXCIpIHtcbiAgICBjb25zdCBncmFwaCA9IHByZXBhcmVkR3JhcGgocm9vdCk7XG4gICAgaWYgKCEodmFsdWVzW1wicHJlcGFyZWQtcHJvb2ZcIl0gJiYgZ3JhcGg/LmlkZW50aXR5ID09PSB2YWx1ZXNbXCJwcmVwYXJlZC1wcm9vZlwiXSkgJiYgIW1hdGNoZXNQcmVwYXJlZEdyYXBoKGdyYXBoKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmUgdGhlIGxvY2tlZCBkZXBlbmRlbmNpZXMgYmVmb3JlIHJ1bm5pbmcgY2hlY2tzXCIpO1xuICAgIHJldHVybjtcbiAgfVxuICBjb25zdCBsaWZlY3ljbGUgPSBwcm9jZXNzLmVudi5ucG1fbGlmZWN5Y2xlX2V2ZW50ID09PSBcInByZXBhcmVcIjtcbiAgY29uc3QgcGluID0gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCIubm9kZS12ZXJzaW9uXCIpLCBcInV0ZjhcIikudHJpbSgpO1xuICBpZiAocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1RPT0xDSEFJTiAmJiBwcm9jZXNzLnZlcnNpb25zLm5vZGUgIT09IHBpbiAmJiAhcHJlcGFyZWREZXBlbmRlbmNpZXNNYXRjaChyb290KSkge1xuICAgIC8vIFNvdXJjZSBkZXBlbmRlbmNpZXMgY2FuIHJlcXVpcmUgYSBuZXdlciBOb2RlIHRoYW4gdGhlIHJ1bnRpbWUgdW5kZXIgdGVzdC5cbiAgICBjb25zdCBkaXN0cmlidXRpb24gPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVCA/PyByb290KTtcbiAgICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gICAgY29uc3QgbGF1bmNoZXIgPSBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKTtcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgY3dkOiByb290LFxuICAgICAgZW52OiB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfVE9PTENIQUlOOiB1bmRlZmluZWQsIFdPUktCRU5DSF9UT09MQ0hBSU5fUk9PVDogdW5kZWZpbmVkIH0sXG4gICAgICBzaWduYWw6IGNhbmNlbGxhdGlvbi5zaWduYWwsXG4gICAgfTtcbiAgICB0cnkge1xuICAgICAgaWYgKHByb2Nlc3MuZW52LldPUktCRU5DSF9PRkZMSU5FICE9PSBcIjFcIikge1xuICAgICAgICBjb25zdCBpbnN0YWxsYXRpb24gPSBhd2FpdCBydW5Pd25lZENoaWxkKFxuICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgW2xhdW5jaGVyLCBcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCBcIi5cIiwgXCItLXRvb2xcIiwgXCJub2RlXCJdLFxuICAgICAgICAgIG9wdGlvbnMsXG4gICAgICAgICk7XG4gICAgICAgIGNvbnN0IGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcIkluc3RhbGwgdGhlIHBpbm5lZCBkZXZlbG9wbWVudCBOb2RlXCIsIGluc3RhbGxhdGlvbik7XG4gICAgICAgIGlmIChmYWlsdXJlKSB0aHJvdyBmYWlsdXJlO1xuICAgICAgfVxuICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgcnVuT3duZWRDaGlsZChcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgW2xhdW5jaGVyLCBcIm5hdGl2ZS1leGVjXCIsIHJvb3QsIFwiLS1cIiwgXCJub2RlXCIsIGZpbGVVUkxUb1BhdGgoaW1wb3J0Lm1ldGEudXJsKSwgLi4uYXJnc10sXG4gICAgICAgIG9wdGlvbnMsXG4gICAgICApO1xuICAgICAgY29uc3QgZmFpbHVyZSA9IHByb2Nlc3NGYWlsdXJlKFwiUHJlcGFyZSBzb3VyY2UgZGVwZW5kZW5jaWVzIHdpdGggZGV2ZWxvcG1lbnQgTm9kZVwiLCByZXN1bHQpO1xuICAgICAgaWYgKGZhaWx1cmUpIHRocm93IGZhaWx1cmU7XG4gICAgICByZXR1cm47XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGNhbmNlbGxhdGlvbi5jbG9zZSgpO1xuICAgIH1cbiAgfVxuICBpZiAoIXByb2Nlc3MuZmVhdHVyZXMudHlwZXNjcmlwdClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYFNvdXJjZSBzZXR1cCByZXF1aXJlcyBuYXRpdmUgVHlwZVNjcmlwdCBzdXBwb3J0OyB1c2UgdGhlIGRldmVsb3BtZW50IE5vZGUuanMgJHtwaW59YCk7XG4gIGNvbnN0IHsgbWluaW11bUNsaU5vZGUgfSA9IGF3YWl0IGltcG9ydChcIi4uL2FwcC9zcmMvY29yZS9kaXN0cmlidXRpb24vbm9kZS1ydW50aW1lcy5tdHNcIik7XG4gIGNvbnN0IHJ1bm5pbmcgPSBwcm9jZXNzLnZlcnNpb25zLm5vZGUuc3BsaXQoXCIuXCIpLm1hcChOdW1iZXIpLFxuICAgIG1pbmltdW0gPSBtaW5pbXVtQ2xpTm9kZS5zcGxpdChcIi5cIikubWFwKE51bWJlcik7XG4gIGZvciAobGV0IGluZGV4ID0gMDsgaW5kZXggPCAzOyBpbmRleCsrKSB7XG4gICAgaWYgKChydW5uaW5nW2luZGV4XSA/PyAwKSA+IChtaW5pbXVtW2luZGV4XSA/PyAwKSkgYnJlYWs7XG4gICAgaWYgKChydW5uaW5nW2luZGV4XSA/PyAwKSA8IChtaW5pbXVtW2luZGV4XSA/PyAwKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgU291cmNlIHNldHVwIHJlcXVpcmVzIE5vZGUuanMgJHttaW5pbXVtQ2xpTm9kZX0gb3IgbmV3ZXI7IHVzZSBkZXZlbG9wbWVudCBOb2RlLmpzICR7cGlufWApO1xuICB9XG4gIGNvbnN0IHByb3ZpZGVyID0gdmFsdWVzLmRlcGVuZGVuY2llcyA/IHJlc29sdmUodmFsdWVzLmRlcGVuZGVuY2llcykgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IHsgYnVuZGxlSW5wdXREaWdlc3QsIHJldXNlQnVuZGxlcyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9idW5kbGUtY2FjaGUubXRzXCIpO1xuICBsZXQgb2JzZXJ2ZWRJbnB1dHM6IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgY29uc3QgZGVzdGluYXRpb25JbnB1dHMgPSAoKSA9PiB7XG4gICAgb2JzZXJ2ZWRJbnB1dHMgPz89IGJ1bmRsZUlucHV0RGlnZXN0KHJvb3QpO1xuICAgIHJldHVybiBvYnNlcnZlZElucHV0cztcbiAgfTtcbiAgY29uc3QgYnVuZGxlSW5wdXRzID0geyBkZXN0aW5hdGlvbklucHV0cyB9O1xuICBjb25zdCB7IFdPUktCRU5DSF9QVVNIX1RJUDogdGlwLCBXT1JLQkVOQ0hfUFVTSF9SRU1PVEU6IHJlbW90ZSB9ID0gcHJvY2Vzcy5lbnY7XG4gIGlmIChcbiAgICB2YWx1ZXNbXCJidWlsZC1vbmx5XCJdICYmXG4gICAgcHJvdmlkZXIgJiZcbiAgICB0aXAgJiZcbiAgICByZW1vdGUgJiZcbiAgICAocmV1c2VCdW5kbGVzKHJvb3QsIHJvb3QsIGJ1bmRsZUlucHV0cykgfHwgcmV1c2VCdW5kbGVzKHByb3ZpZGVyLCByb290LCBidW5kbGVJbnB1dHMpKVxuICApIHtcbiAgICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoXG4gICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgIFtqb2luKHJvb3QsIFwiYmluL3dvcmtiZW5jaC5tanNcIiksIFwicmV2aWV3XCIsIFwiY2hlY2stcHVzaFwiLCBwcm92aWRlciwgdGlwLCByZW1vdGVdLFxuICAgICAgICB7XG4gICAgICAgICAgY3dkOiBwcm92aWRlcixcbiAgICAgICAgICBzaWduYWw6IGNhbmNlbGxhdGlvbi5zaWduYWwsXG4gICAgICAgICAgZW52OiB7XG4gICAgICAgICAgICAuLi5wcm9jZXNzLmVudixcbiAgICAgICAgICAgIFdPUktCRU5DSF9FUEhFTUVSQUxfQ0hFQ0tPVVQ6IFwiMVwiLFxuICAgICAgICAgICAgV09SS0JFTkNIX1BST0pFQ1RfUk9PVDogcm9vdCxcbiAgICAgICAgICAgIFdPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVDogcHJvdmlkZXIsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSxcbiAgICAgICk7XG4gICAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJvdXRnb2luZyByZXZpZXcgYXNzZXNzbWVudFwiLCByZXN1bHQpO1xuICAgICAgaWYgKGZhaWx1cmUpIHRocm93IGZhaWx1cmU7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGNhbmNlbGxhdGlvbi5jbG9zZSgpO1xuICAgIH1cbiAgfVxuICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gIGNvbnN0IHsgbnBtQ29tbWFuZCwgbnBtUnVudGltZUVudmlyb25tZW50IH0gPSBhd2FpdCBpbXBvcnQoXCIuLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9ucG0tY29tbWFuZC50c1wiKTtcbiAgY29uc3QgZW52aXJvbm1lbnQ6IE5vZGVKUy5Qcm9jZXNzRW52ID0ge1xuICAgIC4uLm5wbVJ1bnRpbWVFbnZpcm9ubWVudCgpLFxuICAgIFdPUktCRU5DSF9TT1VSQ0VfU0VUVVA6IFwiMVwiLFxuICAgIENPUkVQQUNLX0VOQUJMRV9ORVRXT1JLOiBcIjBcIixcbiAgICBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiByb290LFxuICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogcm9vdCxcbiAgICBXT1JLQkVOQ0hfRVBIRU1FUkFMX0NIRUNLT1VUOiBcIjFcIixcbiAgICBXT1JLQkVOQ0hfTE9DQUxfQ09ORklHX1JPT1Q6IHByb2Nlc3MuZW52LldPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVCA/PyByb290LFxuICB9O1xuICBmb3IgKGNvbnN0IGtleSBvZiBbXCJXT1JLQkVOQ0hfRVhFQ1VUSU5HX1NQRUNcIiwgXCJXT1JLQkVOQ0hfTEFVTkNIX0NIQUlOXCJdKSBSZWZsZWN0LmRlbGV0ZVByb3BlcnR5KGVudmlyb25tZW50LCBrZXkpO1xuICBjb25zdCBydW4gPSBhc3luYyAoY29tbWFuZDogc3RyaW5nLCBwYXJhbWV0ZXJzOiBzdHJpbmdbXSwgY3dkID0gcm9vdCwgZW52ID0gZW52aXJvbm1lbnQpID0+IHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBydW5Pd25lZENoaWxkKGNvbW1hbmQsIHBhcmFtZXRlcnMsIHsgY3dkLCBlbnYsIHNpZ25hbDogY2FuY2VsbGF0aW9uLnNpZ25hbCB9KTtcbiAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJkZXZlbG9wbWVudCBzZXR1cFwiLCByZXN1bHQpO1xuICAgIGlmIChmYWlsdXJlKSB0aHJvdyBmYWlsdXJlO1xuICB9O1xuICBsZXQgdGVtcG9yYXJ5OiBzdHJpbmcgfCB1bmRlZmluZWQ7XG4gIGxldCBpbml0aWFsTG9jYWxTdG9yZSA9IGZhbHNlO1xuICBjb25zdCBjb25maWd1cmVkVmlydHVhbFN0b3JlID0gcHJvY2Vzcy5lbnYuUE5QTV9DT05GSUdfVklSVFVBTF9TVE9SRV9ESVI7XG4gIGNvbnN0IGxvY2FsVmlydHVhbFN0b3JlID0gam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ucG5wbVwiKTtcbiAgdHJ5IHtcbiAgICBpZiAocHJvdmlkZXIgJiYgIWV4aXN0c1N5bmMoam9pbihyb290LCBcIm5vZGVfbW9kdWxlc1wiKSkpIHtcbiAgICAgIGNvbnN0IG1ldGFkYXRhID0gKGRpcmVjdG9yeTogc3RyaW5nKSA9PlxuICAgICAgICByZWNvcmQoXG4gICAgICAgICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihkaXJlY3RvcnksIFwicGFja2FnZS5qc29uXCIpLCBcInV0ZjhcIikpLFxuICAgICAgICAgIGAke2RpcmVjdG9yeX06IGludmFsaWQgcGFja2FnZSBtZXRhZGF0YWAsXG4gICAgICAgICk7XG4gICAgICBjb25zdCBmcm9tID0gbWV0YWRhdGEocHJvdmlkZXIpLFxuICAgICAgICB0byA9IG1ldGFkYXRhKHJvb3QpO1xuICAgICAgY29uc3QgbWF0Y2hpbmcgPVxuICAgICAgICByZWFkRmlsZVN5bmMoam9pbihwcm92aWRlciwgXCJwbnBtLWxvY2sueWFtbFwiKSkuZXF1YWxzKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwicG5wbS1sb2NrLnlhbWxcIikpKSAmJlxuICAgICAgICBbXG4gICAgICAgICAgXCJkZXBlbmRlbmNpZXNcIixcbiAgICAgICAgICBcImRldkRlcGVuZGVuY2llc1wiLFxuICAgICAgICAgIFwib3B0aW9uYWxEZXBlbmRlbmNpZXNcIixcbiAgICAgICAgICBcInBlZXJEZXBlbmRlbmNpZXNcIixcbiAgICAgICAgICBcIm92ZXJyaWRlc1wiLFxuICAgICAgICAgIFwicmVzb2x1dGlvbnNcIixcbiAgICAgICAgICBcInBucG1cIixcbiAgICAgICAgICBcInBhY2thZ2VNYW5hZ2VyXCIsXG4gICAgICAgIF0uZXZlcnkoKGtleSkgPT4gaXNEZWVwU3RyaWN0RXF1YWwoZnJvbVtrZXldLCB0b1trZXldKSkgJiZcbiAgICAgICAgcmVhZEZpbGVTeW5jKGpvaW4ocHJvdmlkZXIsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiKSkuZXF1YWxzKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiKSkpO1xuICAgICAgaWYgKG1hdGNoaW5nKSB7XG4gICAgICAgIGlmICghcHJlcGFyZWREZXBlbmRlbmNpZXNNYXRjaChwcm92aWRlcikpXG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIGRlcGVuZGVuY3kgcHJvdmlkZXIgZG9lcyBub3QgbWF0Y2ggaXRzIHNvdXJjZSBwaW5zOyBydW4gc291cmNlIHNldHVwIGluIHRoYXQgY2hlY2tvdXRcIik7XG4gICAgICAgIGNvbnN0IHsgbGlua0RlcGVuZGVuY2llcyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9saW5rLWRlcGVuZGVuY2llcy5tdHNcIik7XG4gICAgICAgIGxpbmtEZXBlbmRlbmNpZXMoam9pbihwcm92aWRlciwgXCJub2RlX21vZHVsZXNcIiksIGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBhd2FpdCBydW4oXG4gICAgICAgICAgICBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICAgICAgW1xuICAgICAgICAgICAgICBqb2luKHByb3ZpZGVyLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgICAgICBcInBhY2thZ2UtbWFuYWdlci1leGVjXCIsXG4gICAgICAgICAgICAgIFwiLS1cIixcbiAgICAgICAgICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAgICAgICAgIFwiLS1vZmZsaW5lXCIsXG4gICAgICAgICAgICAgIFwiLS1mcm96ZW4tbG9ja2ZpbGVcIixcbiAgICAgICAgICAgICAgXCItLWlnbm9yZS1zY3JpcHRzXCIsXG4gICAgICAgICAgICBdLFxuICAgICAgICAgICAgcm9vdCxcbiAgICAgICAgICAgIHtcbiAgICAgICAgICAgICAgLi4uZW52aXJvbm1lbnQsXG4gICAgICAgICAgICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogcHJvdmlkZXIsXG4gICAgICAgICAgICAgIFdPUktCRU5DSF9MT0NBTF9DT05GSUdfUk9PVDogcHJvdmlkZXIsXG4gICAgICAgICAgICAgIFdPUktCRU5DSF9PRkZMSU5FOiBcIjFcIixcbiAgICAgICAgICAgICAgV09SS0JFTkNIX1NUT1JBR0VfUFJPSkVDVDogdW5kZWZpbmVkLFxuICAgICAgICAgICAgICBQTlBNX0NPTkZJR19TVE9SRV9ESVI6IHVuZGVmaW5lZCxcbiAgICAgICAgICAgICAgUE5QTV9DT05GSUdfVklSVFVBTF9TVE9SRV9ESVI6IHVuZGVmaW5lZCxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgKTtcbiAgICAgICAgfSBjYXRjaCAoY2F1c2UpIHtcbiAgICAgICAgICBjYW5jZWxsYXRpb24uc2lnbmFsLnRocm93SWZBYm9ydGVkKCk7XG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIHN0YWdlZCBkZXBlbmRlbmN5IGlucHV0cyBhcmUgdW5hdmFpbGFibGUuIFJ1biAnd29ya2JlbmNoIHByZXBhcmUgLS1zdGFnZWQnLlwiLCB7IGNhdXNlIH0pO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuICAgIGxldCBncmFwaCA9IHByZXBhcmVkR3JhcGgocm9vdCk7XG4gICAgY29uc3QgcHJlcGFyZWQgPSBtYXRjaGVzUHJlcGFyZWRHcmFwaChncmFwaCk7XG4gICAgaWYgKFxuICAgICAgIXByZXBhcmVkICYmXG4gICAgICBbXCJub2RlX21vZHVsZXNcIiwgXCJub2RlX21vZHVsZXMvLm1vZHVsZXMueWFtbFwiXS5zb21lKChwYXRoKSA9PlxuICAgICAgICBsc3RhdFN5bmMoam9pbihyb290LCBwYXRoKSwgeyB0aHJvd0lmTm9FbnRyeTogZmFsc2UgfSk/LmlzU3ltYm9saWNMaW5rKCksXG4gICAgICApXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICBcIlRoZSBsaW5rZWQgZGVwZW5kZW5jeSBwcm92aWRlciBubyBsb25nZXIgbWF0Y2hlcyBpdHMgc291cmNlIHBpbnM7IHJlcGFpciB0aGUgcHJvdmlkZXIgYmVmb3JlIHJ1bm5pbmcgc291cmNlIHNldHVwXCIsXG4gICAgICApO1xuICAgIGNvbnN0IG9mZmxpbmUgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfT0ZGTElORSA9PT0gXCIxXCI7XG4gICAgY29uc3QgZGlzdHJpYnV0aW9uID0gcmVzb2x2ZShwcm9jZXNzLmVudi5XT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1QgPz8gcm9vdCk7XG4gICAgY29uc3QgYnVuZGxlZEluc3RhbGxlciA9ICFsaWZlY3ljbGUgJiYgIXZhbHVlc1tcImJ1aWxkLW9ubHlcIl0gJiYgZXhpc3RzU3luYyhqb2luKGRpc3RyaWJ1dGlvbiwgXCJidW5kbGUvbWFpbi5janNcIikpO1xuICAgIGNvbnN0IG1hbmFnZWQgPVxuICAgICAgb2ZmbGluZSAmJlxuICAgICAgIXByZXBhcmVkICYmXG4gICAgICBidW5kbGVkSW5zdGFsbGVyICYmXG4gICAgICAoYXdhaXQgaW1wb3J0KFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC1pbnB1dHMudHNcIikpLm1hbmFnZWRJbnB1dFJlcG9zaXRvcnkocm9vdClcbiAgICAgICAgPy5kZWNsYXJhdGlvbi5yZWdpc3RyeTtcbiAgICBjb25zdCBjYWNoZWRTdG9yZSA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9DQUNIRV9IT01FICYmIGpvaW4ocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0NBQ0hFX0hPTUUsIFwiZG93bmxvYWRzL3BucG1cIik7XG4gICAgLy8gUmVjcmVhdGUgYSBmcmVzaCBjaGVja291dCdzIGxpbmtzIGZyb20gdGhlIGxvY2tlZCBwYWNrYWdlIHN0b3JlIHRyYW5zZmVycmVkIGJ5IHByZXBhcmF0aW9uLlxuICAgIGNvbnN0IG5hdGl2ZVN0b3JlID1cbiAgICAgIG9mZmxpbmUgJiZcbiAgICAgICFwcmVwYXJlZCAmJlxuICAgICAgYnVuZGxlZEluc3RhbGxlciAmJlxuICAgICAgIW1hbmFnZWQgJiZcbiAgICAgIHZhbHVlc1tcInJldXNlLXByZXBhcmVkXCJdICYmXG4gICAgICBjYWNoZWRTdG9yZSAmJlxuICAgICAgZXhpc3RzU3luYyhjYWNoZWRTdG9yZSlcbiAgICAgICAgPyBjYWNoZWRTdG9yZVxuICAgICAgICA6IHVuZGVmaW5lZDtcbiAgICBpZiAob2ZmbGluZSAmJiAhcHJlcGFyZWQgJiYgIW1hbmFnZWQgJiYgIW5hdGl2ZVN0b3JlKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICBcIlNvdXJjZSBkZXBlbmRlbmNpZXMgYXJlIG5vdCBwcmVwYXJlZDsgcnVuIHNvdXJjZSBzZXR1cCBvbmxpbmUgb3Igc3VwcGx5IG1hdGNoaW5nIHByZXBhcmVkIGRlcGVuZGVuY2llc1wiLFxuICAgICAgKTtcbiAgICBpZiAoKCFvZmZsaW5lIHx8IG1hbmFnZWQgfHwgbmF0aXZlU3RvcmUpICYmIGJ1bmRsZWRJbnN0YWxsZXIgJiYgISh2YWx1ZXNbXCJyZXVzZS1wcmVwYXJlZFwiXSAmJiBwcmVwYXJlZCkpIHtcbiAgICAgIGF3YWl0IHJ1bihcbiAgICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgICAgW1xuICAgICAgICAgIGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpLFxuICAgICAgICAgIFwicGFja2FnZS1tYW5hZ2VyLWV4ZWNcIixcbiAgICAgICAgICBcIi0tXCIsXG4gICAgICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAgICAgXCItLWZyb3plbi1sb2NrZmlsZVwiLFxuICAgICAgICAgIFwiLS1pZ25vcmUtc2NyaXB0c1wiLFxuICAgICAgICAgIC4uLihuYXRpdmVTdG9yZSA/IFtcIi0tb2ZmbGluZVwiLCBcIi0tc3RvcmUtZGlyXCIsIG5hdGl2ZVN0b3JlXSA6IFtdKSxcbiAgICAgICAgXSxcbiAgICAgICAgcm9vdCxcbiAgICAgICAge1xuICAgICAgICAgIC4uLmVudmlyb25tZW50LFxuICAgICAgICAgIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogZGlzdHJpYnV0aW9uLFxuICAgICAgICAgIC4uLihuYXRpdmVTdG9yZSA/IHsgV09SS0JFTkNIX1BSRVBBUkVEOiBcIjFcIiB9IDoge30pLFxuICAgICAgICB9LFxuICAgICAgKTtcbiAgICB9IGVsc2UgaWYgKCFwcmVwYXJlZCkge1xuICAgICAgY29uc3QgbnBtID0gbnBtQ29tbWFuZCgpO1xuICAgICAgY29uc3QgbWFuYWdlcklucHV0cyA9IGpvaW4ocm9vdCwgXCJzY3JpcHRzL3BhY2thZ2UtbWFuYWdlclwiKTtcbiAgICAgIGNvbnN0IG1hbmlmZXN0ID0gcmVjb3JkKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgXCJwYWNrYWdlLmpzb25cIiksIFwidXRmOFwiKSksIFwiSW52YWxpZCBwYWNrYWdlIG1ldGFkYXRhXCIpO1xuICAgICAgY29uc3QgbG9ja1RleHQgPSByZWFkRmlsZVN5bmMoam9pbihtYW5hZ2VySW5wdXRzLCBcInBhY2thZ2UtbG9jay5qc29uXCIpLCBcInV0ZjhcIik7XG4gICAgICBjb25zdCBsb2NrID0gcmVjb3JkKEpTT04ucGFyc2UobG9ja1RleHQpLCBcIkludmFsaWQgcGFja2FnZS1tYW5hZ2VyIGxvY2tcIik7XG4gICAgICBjb25zdCBwYWNrYWdlcyA9IHJlY29yZChsb2NrLnBhY2thZ2VzLCBcIk1pc3NpbmcgYm9vdHN0cmFwIHBhY2thZ2VzXCIpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPSByZWNvcmQocGFja2FnZXNbXCJub2RlX21vZHVsZXMvcG5wbVwiXSwgXCJNaXNzaW5nIGxvY2tlZCBwYWNrYWdlIG1hbmFnZXJcIik7XG4gICAgICBpZiAoXG4gICAgICAgIGxvY2subG9ja2ZpbGVWZXJzaW9uICE9PSAzIHx8XG4gICAgICAgIGBwbnBtQCR7c3RyaW5nKHNlbGVjdGVkLnZlcnNpb24sIFwiTWlzc2luZyBwYWNrYWdlLW1hbmFnZXIgdmVyc2lvblwiKX1gICE9PSBtYW5pZmVzdC5wYWNrYWdlTWFuYWdlclxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgcGFja2FnZS1tYW5hZ2VyIGJvb3RzdHJhcCBsb2NrIG11c3QgbWF0Y2ggcGFja2FnZS5qc29uXCIpO1xuICAgICAgZm9yIChjb25zdCBbcGF0aCwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKHBhY2thZ2VzKSkge1xuICAgICAgICBpZiAoIXBhdGgpIGNvbnRpbnVlO1xuICAgICAgICBjb25zdCBlbnRyeSA9IHJlY29yZCh2YWx1ZSwgYEludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2UgJHtwYXRofWApO1xuICAgICAgICBpZiAoXG4gICAgICAgICAgdHlwZW9mIGVudHJ5LnJlc29sdmVkICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICAgIWVudHJ5LnJlc29sdmVkLnN0YXJ0c1dpdGgoXCJodHRwczovL1wiKSB8fFxuICAgICAgICAgIHR5cGVvZiBlbnRyeS5pbnRlZ3JpdHkgIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICAgICAhL15zaGEoPzoyNTZ8Mzg0fDUxMiktW0EtWmEtejAtOSsvXSs9ezAsMn0kLy50ZXN0KGVudHJ5LmludGVncml0eSlcbiAgICAgICAgKVxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihcIkJvb3RzdHJhcCBwYWNrYWdlcyByZXF1aXJlIEhUVFBTIGFuZCBzdHJvbmcgaW50ZWdyaXR5IGhhc2hlc1wiKTtcbiAgICAgIH1cbiAgICAgIHRlbXBvcmFyeSA9IG1rZHRlbXBTeW5jKGpvaW4odG1wZGlyKCksIFwid29ya2JlbmNoLXNvdXJjZS1zZXR1cC1cIikpO1xuICAgICAgY29uc3QgbWFuYWdlciA9IGpvaW4ocmVhbHBhdGhTeW5jKHRlbXBvcmFyeSksIFwibWFuYWdlclwiKTtcbiAgICAgIG1rZGlyU3luYyhtYW5hZ2VyKTtcbiAgICAgIGNvcHlGaWxlU3luYyhqb2luKG1hbmFnZXJJbnB1dHMsIFwicGFja2FnZS5qc29uXCIpLCBqb2luKG1hbmFnZXIsIFwicGFja2FnZS5qc29uXCIpKTtcbiAgICAgIHdyaXRlRmlsZVN5bmMoam9pbihtYW5hZ2VyLCBcInBhY2thZ2UtbG9jay5qc29uXCIpLCBsb2NrVGV4dCk7XG4gICAgICBhd2FpdCBydW4oXG4gICAgICAgIG5wbS5jb21tYW5kLFxuICAgICAgICBbLi4ubnBtLnByZWZpeCwgXCJjaVwiLCBcIi0taWdub3JlLXNjcmlwdHNcIiwgXCItLWluY2x1ZGU9b3B0aW9uYWxcIiwgXCItLW5vLWF1ZGl0XCIsIFwiLS1uby1mdW5kXCJdLFxuICAgICAgICBtYW5hZ2VyLFxuICAgICAgKTtcbiAgICAgIGF3YWl0IHJ1bihucG0uY29tbWFuZCwgWy4uLm5wbS5wcmVmaXgsIFwiYXVkaXRcIiwgXCJzaWduYXR1cmVzXCJdLCBtYW5hZ2VyKTtcbiAgICAgIGNvbnN0IHJlcGxhY2UgPSBleGlzdHNTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpO1xuICAgICAgaWYgKHJlcGxhY2UgJiYgbHN0YXRTeW5jKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpLmlzU3ltYm9saWNMaW5rKCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgICAgICBcIlByZXNlcnZpbmcgYSBub2RlX21vZHVsZXMgbGluayB3aXRob3V0IHBucG0gbWV0YWRhdGE7IHByZXBhcmUgbWF0Y2hpbmcgZGVwZW5kZW5jaWVzIGJlZm9yZSBzb3VyY2Ugc2V0dXBcIixcbiAgICAgICAgKTtcbiAgICAgIGluaXRpYWxMb2NhbFN0b3JlID0gIWNvbmZpZ3VyZWRWaXJ0dWFsU3RvcmUgJiYgIWV4aXN0c1N5bmMobG9jYWxWaXJ0dWFsU3RvcmUpO1xuICAgICAgYXdhaXQgcnVuKHByb2Nlc3MuZXhlY1BhdGgsIFtcbiAgICAgICAgam9pbihtYW5hZ2VyLCBcIm5vZGVfbW9kdWxlcy9wbnBtL2Jpbi9wbnBtLm1qc1wiKSxcbiAgICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAgIFwiLS1mcm96ZW4tbG9ja2ZpbGVcIixcbiAgICAgICAgXCItLWlnbm9yZS1zY3JpcHRzXCIsXG4gICAgICAgIC4uLihyZXBsYWNlID8gW1wiLS1mb3JjZVwiXSA6IFtdKSxcbiAgICAgICAgXCItLXN0b3JlLWRpclwiLFxuICAgICAgICBwcm9jZXNzLmVudi5QTlBNX0NPTkZJR19TVE9SRV9ESVIgPz8gam9pbih0ZW1wb3JhcnksIFwic3RvcmVcIiksXG4gICAgICAgIFwiLS12aXJ0dWFsLXN0b3JlLWRpclwiLFxuICAgICAgICBjb25maWd1cmVkVmlydHVhbFN0b3JlID8/IGxvY2FsVmlydHVhbFN0b3JlLFxuICAgICAgXSk7XG4gICAgfVxuICAgIGlmICghcHJlcGFyZWQpIHtcbiAgICAgIGdyYXBoID0gcHJlcGFyZWRHcmFwaChyb290KTtcbiAgICAgIGlmICghbWF0Y2hlc1ByZXBhcmVkR3JhcGgoZ3JhcGgpKSB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBzb3VyY2UgZGVwZW5kZW5jaWVzIGRvIG5vdCBtYXRjaCB0aGUgZGVjbGFyZWQgcGluc1wiKTtcbiAgICB9XG4gICAgaWYgKHRlbXBvcmFyeSAmJiAhY29uZmlndXJlZFZpcnR1YWxTdG9yZSAmJiAhdmFsdWVzW1wiYnVpbGQtb25seVwiXSAmJiAhbGlmZWN5Y2xlKSB7XG4gICAgICAvLyBUaGUgY29tcGlsZXIncyBjaGlsZCBwcm9jZXNzIG11c3QgcmVsZWFzZSB0aGUgYm9vdHN0cmFwIGV4ZWN1dGFibGUgYmVmb3JlIHBucG0gY2FuIHJlcGxhY2UgaXQgb24gV2luZG93cy5cbiAgICAgIGF3YWl0IHJ1bihwcm9jZXNzLmV4ZWNQYXRoLCBbam9pbihyb290LCBcInNjcmlwdHMvc2V0dXAtZGV2ZWxvcG1lbnQubWpzXCIpLCBcIi0tYnVpbGQtb25seVwiXSwgcm9vdCwge1xuICAgICAgICAuLi5lbnZpcm9ubWVudCxcbiAgICAgICAgV09SS0JFTkNIX1NPVVJDRV9TRVRVUDogdW5kZWZpbmVkLFxuICAgICAgfSk7XG4gICAgICBhd2FpdCBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1xuICAgICAgICBqb2luKHJvb3QsIFwiYmluL3dvcmtiZW5jaC5tanNcIiksXG4gICAgICAgIFwicGFja2FnZS1tYW5hZ2VyLWV4ZWNcIixcbiAgICAgICAgXCItLVwiLFxuICAgICAgICBcImluc3RhbGxcIixcbiAgICAgICAgXCItLWZyb3plbi1sb2NrZmlsZVwiLFxuICAgICAgICBcIi0taWdub3JlLXNjcmlwdHNcIixcbiAgICAgIF0pO1xuICAgICAgY29uc3QgeyBwYXJzZSB9ID0gYXdhaXQgaW1wb3J0KFwieWFtbFwiKTtcbiAgICAgIGNvbnN0IG1vZHVsZXMgPSBwYXJzZShyZWFkRmlsZVN5bmMoam9pbihyb290LCBcIm5vZGVfbW9kdWxlcy8ubW9kdWxlcy55YW1sXCIpLCBcInV0ZjhcIikpIGFzIHtcbiAgICAgICAgdmlydHVhbFN0b3JlRGlyPzogc3RyaW5nO1xuICAgICAgfTtcbiAgICAgIGlmIChcbiAgICAgICAgaW5pdGlhbExvY2FsU3RvcmUgJiZcbiAgICAgICAgbW9kdWxlcy52aXJ0dWFsU3RvcmVEaXIgJiZcbiAgICAgICAgcmVzb2x2ZShyZWFscGF0aFN5bmMubmF0aXZlKGpvaW4ocm9vdCwgXCJub2RlX21vZHVsZXNcIikpLCBtb2R1bGVzLnZpcnR1YWxTdG9yZURpcikgIT09IGxvY2FsVmlydHVhbFN0b3JlICYmXG4gICAgICAgIGV4aXN0c1N5bmMobG9jYWxWaXJ0dWFsU3RvcmUpICYmXG4gICAgICAgICFsc3RhdFN5bmMobG9jYWxWaXJ0dWFsU3RvcmUpLmlzU3ltYm9saWNMaW5rKClcbiAgICAgIClcbiAgICAgICAgcm1TeW5jKGxvY2FsVmlydHVhbFN0b3JlLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICB9IGVsc2Uge1xuICAgICAgY29uc3QgeyBidWlsZFRvb2xpbmcsIGNoZWNrR2VuZXJhdGVkRGV2ZWxvcG1lbnRTb3VyY2VzLCBjb2xsZWN0VG9vbGluZ0FydGlmYWN0cyB9ID1cbiAgICAgICAgYXdhaXQgaW1wb3J0KFwiLi9idWlsZC10b29saW5nLm10c1wiKTtcbiAgICAgIGlmICh2YWx1ZXNbXCJyZXVzZS1wcmVwYXJlZFwiXSkgY2hlY2tHZW5lcmF0ZWREZXZlbG9wbWVudFNvdXJjZXMocm9vdCk7XG4gICAgICBjb25zdCBzb3VyY2VJbnB1dHMgPSBkZXN0aW5hdGlvbklucHV0cygpO1xuICAgICAgY2FuY2VsbGF0aW9uLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICAgICAgYXdhaXQgYnVpbGRUb29saW5nKHsgcm9vdCwgb3BlcmF0aW9uOiBcInByZXBhcmUtZGV2ZWxvcG1lbnRcIiwgc2lnbmFsOiBjYW5jZWxsYXRpb24uc2lnbmFsIH0pO1xuICAgICAgY2FuY2VsbGF0aW9uLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICAgICAgaWYgKFxuICAgICAgICAhcmV1c2VCdW5kbGVzKHJvb3QsIHJvb3QsIGJ1bmRsZUlucHV0cykgJiZcbiAgICAgICAgISgodmFsdWVzW1wiYnVpbGQtb25seVwiXSB8fCBsaWZlY3ljbGUpICYmIHByb3ZpZGVyICYmIHJldXNlQnVuZGxlcyhwcm92aWRlciwgcm9vdCwgYnVuZGxlSW5wdXRzKSlcbiAgICAgICkge1xuICAgICAgICBjb25zdCB7IGNvbXBpbGVCdW5kbGVzLCBwdWJsaXNoQnVuZGxlcyB9ID0gYXdhaXQgaW1wb3J0KFwiLi9idW5kbGUtYnVpbGQubWpzXCIpO1xuICAgICAgICBjb25zdCB7IHZlcmlmeVJ1bnRpbWVEZXBlbmRlbmNpZXMgfSA9IGF3YWl0IGltcG9ydChcIi4vcnVudGltZS1kZXBlbmRlbmNpZXMubWpzXCIpO1xuICAgICAgICBjYW5jZWxsYXRpb24uc2lnbmFsLnRocm93SWZBYm9ydGVkKCk7XG4gICAgICAgIGNvbnNvbGUuZXJyb3IoXCJCdWlsZGluZyBsb2NhbCBXb3JrYmVuY2ggYnVuZGxlc+KAplwiKTtcbiAgICAgICAgY29uc3QgYnVuZGxlcyA9IGF3YWl0IGNvbXBpbGVCdW5kbGVzKHJvb3QsIGNhbmNlbGxhdGlvbi5zaWduYWwsIHNvdXJjZUlucHV0cyk7XG4gICAgICAgIHZlcmlmeVJ1bnRpbWVEZXBlbmRlbmNpZXMoeyByb290LCBhcnRpZmFjdHM6IGNvbGxlY3RUb29saW5nQXJ0aWZhY3RzKHJvb3QpLCAuLi5idW5kbGVzIH0pO1xuICAgICAgICBwdWJsaXNoQnVuZGxlcyhyb290LCBidW5kbGVzKTtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKHZhbHVlc1tcInByZXBhcmVkLXByb29mLW91dHB1dFwiXSAmJiBncmFwaCkge1xuICAgICAgY29uc3QgY3VycmVudCA9IHByZXBhcmVkR3JhcGgocm9vdCk7XG4gICAgICBpZiAoY3VycmVudD8uaWRlbnRpdHkgIT09IGdyYXBoLmlkZW50aXR5KVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBkZXBlbmRlbmNpZXMgY2hhbmdlZCBkdXJpbmcgc291cmNlIHNldHVwOyByZXRyeVwiKTtcbiAgICAgIHdyaXRlRmlsZVN5bmModmFsdWVzW1wicHJlcGFyZWQtcHJvb2Ytb3V0cHV0XCJdLCBncmFwaC5pZGVudGl0eSwgeyBmbGFnOiBcInd4XCIsIG1vZGU6IDBvNjAwIH0pO1xuICAgIH1cbiAgfSBmaW5hbGx5IHtcbiAgICBjYW5jZWxsYXRpb24uY2xvc2UoKTtcbiAgICBpZiAodGVtcG9yYXJ5KSBybVN5bmModGVtcG9yYXJ5LCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gIH1cbn1cblxuaWYgKGlzTWFpblNjcmlwdChpbXBvcnQubWV0YS51cmwpKSB7XG4gIGNvbnN0IHJvb3QgPSByZXNvbHZlKGRpcm5hbWUoZmlsZVVSTFRvUGF0aChpbXBvcnQubWV0YS51cmwpKSwgXCIuLlwiKTtcbiAgYXdhaXQgc2V0dXBEZXZlbG9wbWVudChyb290KS5jYXRjaCgoZXJyb3I6IHVua25vd24pID0+IHtcbiAgICBjb25zb2xlLmVycm9yKGB3b3JrYmVuY2g6ICR7ZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yLm1lc3NhZ2UgOiBTdHJpbmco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LGVBQU8sbUJBQW1CLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFBQSxJQUNqRCxPQUFPO0FBQ0wsWUFBTSxFQUFFLGNBQWMsa0NBQWtDLHdCQUF3QixJQUM5RSxNQUFNLE9BQU8scUJBQXFCO0FBQ3BDLFVBQUksT0FBTyxnQkFBZ0IsRUFBRyxrQ0FBaUMsSUFBSTtBQUNuRSxZQUFNLGVBQWUsa0JBQWtCO0FBQ3ZDLG1CQUFhLE9BQU8sZUFBZTtBQUNuQyxZQUFNLGFBQWEsRUFBRSxNQUFNLFdBQVcsdUJBQXVCLFFBQVEsYUFBYSxPQUFPLENBQUM7QUFDMUYsbUJBQWEsT0FBTyxlQUFlO0FBQ25DLFVBQ0UsQ0FBQyxhQUFhLE1BQU0sTUFBTSxZQUFZLEtBQ3RDLEdBQUcsT0FBTyxZQUFZLEtBQUssY0FBYyxZQUFZLGFBQWEsVUFBVSxNQUFNLFlBQVksSUFDOUY7QUFDQSxjQUFNLEVBQUUsZ0JBQWdCLGVBQWUsSUFBSSxNQUFNLE9BQU8sb0JBQW9CO0FBQzVFLGNBQU0sRUFBRSwwQkFBMEIsSUFBSSxNQUFNLE9BQU8sNEJBQTRCO0FBQy9FLHFCQUFhLE9BQU8sZUFBZTtBQUNuQyxnQkFBUSxNQUFNLHdDQUFtQztBQUNqRCxjQUFNLFVBQVUsTUFBTSxlQUFlLE1BQU0sYUFBYSxRQUFRLFlBQVk7QUFDNUUsa0NBQTBCLEVBQUUsTUFBTSxXQUFXLHdCQUF3QixJQUFJLEdBQUcsR0FBRyxRQUFRLENBQUM7QUFDeEYsdUJBQWUsTUFBTSxPQUFPO0FBQUEsTUFDOUI7QUFBQSxJQUNGO0FBQ0EsUUFBSSxPQUFPLHVCQUF1QixLQUFLLE9BQU87QUFDNUMsWUFBTSxVQUFVLGNBQWMsSUFBSTtBQUNsQyxVQUFJLFNBQVMsYUFBYSxNQUFNO0FBQzlCLGNBQU0sSUFBSSxNQUFNLDBEQUEwRDtBQUM1RSxvQkFBYyxPQUFPLHVCQUF1QixHQUFHLE1BQU0sVUFBVSxFQUFFLE1BQU0sTUFBTSxNQUFNLElBQU0sQ0FBQztBQUFBLElBQzVGO0FBQUEsRUFDRixVQUFFO0FBQ0EsaUJBQWEsTUFBTTtBQUNuQixRQUFJLFVBQVcsUUFBTyxXQUFXLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsRUFDbkU7QUFDRjtBQUVBLElBQUksYUFBYSxZQUFZLEdBQUcsR0FBRztBQUNqQyxRQUFNLE9BQU8sUUFBUSxRQUFRLGNBQWMsWUFBWSxHQUFHLENBQUMsR0FBRyxJQUFJO0FBQ2xFLFFBQU0saUJBQWlCLElBQUksRUFBRSxNQUFNLENBQUMsVUFBbUI7QUFDckQsWUFBUSxNQUFNLGNBQWMsaUJBQWlCLFFBQVEsTUFBTSxVQUFVLE9BQU8sS0FBSyxDQUFDLEVBQUU7QUFDcEYsWUFBUSxXQUFXO0FBQUEsRUFDckIsQ0FBQztBQUNIOyIsIm5hbWVzIjpbImNhbmNlbGxhdGlvbiIsImZhaWx1cmUiXSwiZmlsZSI6InNjcmlwdHMvc2V0dXAtZGV2ZWxvcG1lbnQubWpzIn0=
