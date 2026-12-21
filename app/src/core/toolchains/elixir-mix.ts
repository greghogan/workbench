import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { packageOutputAsync } from "../artifacts/package-output.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { required } from "../runtime/invariants.js";
import { ownedPath } from "../runtime/paths.js";
import { prepareDependencies, preparedReceipt, preparedTreeReady, stagePreparedTree } from "./prepared-tree.js";
import { executeOwnedTool, findTool } from "./tool-execution.js";
import { download } from "./tool-downloads.js";
import { hexBootstrap, rebarBootstrap, hexLibrary, inspectMixLock, managedMixInputs } from "./elixir-lock.js";
import { userDirectory } from "../storage/storage.js";

const receiptName = ".workbench-mix";
const manifestLimit = 4 * 1024 ** 2;

function mixTools(directory: string, env: NodeJS.ProcessEnv) {
  const tool = (name: string) =>
    realpathSync(required(findTool(name, env, directory), `The Elixir environment requires ${name}`));
  return { elixir: tool("elixir"), erlang: tool("erl"), mix: tool("mix") };
}

function mixIdentity(directory: string, tools: ReturnType<typeof mixTools>) {
  const hash = createHash("sha256").update(
    JSON.stringify([3, process.platform, process.arch, tools, hexBootstrap.sha256, rebarBootstrap.sha256, "test"]),
  );
  const config = join(directory, "config");
  const files = existsSync(config)
    ? readdirSync(config, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".exs"))
        .map((entry) =>
          join(entry.parentPath, entry.name)
            .slice(directory.length + 1)
            .replaceAll("\\", "/"),
        )
        .sort()
    : [];
  for (const file of ["mix.exs", "mix.lock", ...files]) {
    hash.update(JSON.stringify(file));
    hash.update(
      createHash("sha256")
        .update(readBoundedFile(join(directory, file), manifestLimit, "Mix input"))
        .digest(),
    );
  }
  return hash.digest("hex");
}

function mixInstallation(identity: string, env: NodeJS.ProcessEnv) {
  // Acquisition prepares from a disposable source snapshot and checks may use another one.
  return ownedPath(env.WORKBENCH_STORAGE_ROOT ?? userDirectory("cache"), `package-managers/elixir/${identity}`);
}

export async function scopedMixInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const identity = mixIdentity(directory, mixTools(directory, env));
  const path = mixInstallation(identity, env);
  if (!(await preparedTreeReady(join(path, receiptName), join(path, "prefix"), identity, "content", signal)))
    throw new Error("Scoped Elixir dependencies are missing or damaged; run workbench prepare for this root");
  return path;
}

function mixEnvironment(base: NodeJS.ProcessEnv, prepared: string, build: string, online: boolean) {
  // Pin the state roots and verification settings for this invocation, including
  // when an interactive shell already has another Mix or Hex configuration.
  const env = Object.fromEntries(
    Object.entries(base).filter(([name]) => !/^(?:ERL[A-Z_]*|ELIXIR_|HEX_|MIX_|REBAR_)/i.test(name)),
  );
  return {
    ...env,
    ERL_FLAGS: `+S ${String(cpuBudget(base))} +fnu`,
    MIX_HOME: join(prepared, "mix"),
    MIX_DEPS_PATH: join(prepared, "deps"),
    MIX_BUILD_PATH: build,
    HEX_HOME: join(prepared, "hex"),
    HEX_OFFLINE: online ? "0" : "1",
    HEX_NO_COLOR: "1",
    MIX_ENV: "test",
    REBAR_BASE_DIR: join(build, "rebar"),
    REBAR_CACHE_DIR: join(build, "rebar-cache"),
    REBAR_GLOBAL_CONFIG_DIR: join(build, "rebar-config"),
  };
}

export async function executeElixirMix(directory: string, distribution: string, role: string) {
  const cancellation = processCancellation();
  try {
    await runElixirMix(directory, distribution, role, cancellation.signal);
  } finally {
    cancellation.close();
  }
}

async function runElixirMix(directory: string, distribution: string, role: string, signal: AbortSignal) {
  const base = process.env;
  const lockScript = join(distribution, "examples/languages/elixir/scripts/locked-hex.exs");
  const build = required(base.WORKBENCH_BUILD_DIR, "Run Mix preparation and checks through Workbench");
  const tools = mixTools(directory, base);
  const { elixir, mix } = tools;
  const inputs = () => mixIdentity(directory, tools);
  const identity = inputs();
  const scoped = base.WORKBENCH_CHECK_SCOPED === "1";
  const prepared = scoped
    ? required(base.WORKBENCH_CHECK_PREPARED_MIX, "Missing scoped Mix dependencies")
    : mixInstallation(identity, base);
  const payload = join(prepared, "prefix");
  const receipt = join(prepared, receiptName);
  const run = (file: string, args: string[], env: NodeJS.ProcessEnv) =>
    executeOwnedTool(file, args, { cwd: directory, env, signal });
  const runMix = (args: string[], env: NodeJS.ProcessEnv) => run(mix, args, env);

  if ((role === "prepare" || role === "release") && !scoped) {
    await prepareDependencies({
      destination: prepared,
      cache: "Mix dependencies",
      signal,
      refresh: false,
      ready: (level) => preparedTreeReady(receipt, payload, identity, level, signal),
      acquire: async () => {
        const packages = await inspectMixLock(
          directory,
          elixir,
          lockScript,
          mixEnvironment(base, payload, build, false),
          signal,
        );
        const managed = managedMixInputs(directory, packages);
        if (managed) return { managed: true as const, ...managed };
        if (base.WORKBENCH_OFFLINE === "1")
          throw new Error("Verified Mix dependencies are missing. Run Workbench preparation with networking first.");
        const needsRebar = packages.some(({ managers }) => managers.includes("rebar3"));
        return { managed: false as const, rebar: needsRebar ? await download(rebarBootstrap, { signal }) : undefined };
      },
      build: async (archives, work, publish) => {
        const source = join(work.directory, "prefix");
        mkdirSync(join(source, "deps"), { recursive: true });
        const env = mixEnvironment(base, source, join(work.directory, "build"), !archives.managed);
        if (archives.managed) {
          const hexArchive = join(work.directory, `hex-${hexBootstrap.version}.ez`);
          copyFileSync(archives.hex, hexArchive);
          await runMix(["archive.install", hexArchive, "--force"], env);
          const inventory = join(work.directory, "locked-packages.json");
          writeFileSync(inventory, JSON.stringify(archives.packages));
          await run(elixir, ["-pa", hexLibrary(source), lockScript, "install", inventory], env);
        } else {
          // Mix verifies its signed Hex bootstrap catalog and the registry's package metadata.
          await runMix(["local.hex", hexBootstrap.version, "--force"], env);
          await runMix(["deps.get", "--check-locked"], env);
        }
        if (archives.rebar) await runMix(["local.rebar", "rebar3", archives.rebar, "--force"], env);
        if (inputs() !== identity) throw new Error("Mix inputs changed during frozen preparation");
        await publish(
          async (staging) => {
            await stagePreparedTree(source, staging, "prefix", receiptName, identity, "Mix dependencies", signal);
          },
          { mode: existsSync(prepared) ? "replace-owned" : "create" },
        );
      },
    });
    if (role === "prepare") return;
  }

  const env = mixEnvironment(base, payload, join(build, "mix-test"), false);
  if (role === "format" || role === "format-write") {
    await runMix(role === "format" ? ["format", "--check-formatted"] : ["format"], env);
    return;
  }
  const ready = scoped
    ? preparedReceipt(receipt, payload, identity)
    : await preparedTreeReady(receipt, payload, identity, "shape", signal);
  if (!ready) throw new Error("Verified Mix dependencies are missing or damaged. Run Workbench preparation first.");
  if (role === "prepare") return;
  if (role === "advisory") {
    await runMix(["hex.audit"], { ...env, HEX_HOME: join(build, "hex-audit"), HEX_OFFLINE: "0" });
    return;
  }
  if (role === "compile") {
    await runMix(["compile", "--warnings-as-errors", "--all-warnings"], env);
    return;
  }
  if (role === "test" || role === "coverage") {
    await runMix(["test", "--warnings-as-errors", ...(role === "coverage" ? ["--cover"] : [])], env);
    return;
  }
  if (role === "release") {
    const releaseEnvironment = mixEnvironment(base, payload, join(build, "mix-prod"), false);
    const output = resolve(
      base.WORKBENCH_RELEASE_OUTPUT ?? base.WORKBENCH_DIST_DIR ?? join(directory, "dist"),
      "elixir",
    );
    await packageOutputAsync(directory, output, async (candidate) => {
      await runMix(["release", "--overwrite", "--path", join(candidate, "release")], {
        ...releaseEnvironment,
        MIX_ENV: "prod",
      });
    });
    return;
  }
  throw new Error(`Unknown Mix operation: ${role}`);
}
