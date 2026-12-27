import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync } from "node:fs";
import { join, relative } from "node:path";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { required } from "../runtime/invariants.js";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { hashFileAsync, readBoundedFile } from "../runtime/file-reads.js";
import {
  prepareDependencies,
  preparedPackageDirectory,
  preparedTreeReady,
  requirePreparedInput,
  stagePreparedTree,
  toolFingerprints,
  verifiedInstallation,
} from "./prepared-tree.js";
import { extractVerifiedTar } from "./filtered-artifacts.js";
import { executeOwnedTool, findSelectedTool } from "./tool-execution.js";

// Guix Zig 0.16 writes normalized archives into the global cache instead of
// populating --pkg-dir. Only consult this preparation's private cache.
async function unpackCachedPackages(cache: string, destination: string, signal: AbortSignal) {
  const archives = join(cache, "p");
  if (!existsSync(archives)) return;
  for (const file of readdirSync(archives)) {
    signal.throwIfAborted();
    const name = file.slice(0, -7);
    if (!file.endsWith(".tar.gz") || !/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/.test(name))
      throw new Error("Unknown Zig package archive: " + file);
    // Zig 0.17 may retain the same archive as well as its verified directory.
    const installed = join(destination, name);
    if (existsSync(installed)) {
      if (!lstatSync(installed).isDirectory() || !readdirSync(installed).length)
        throw new Error("Incomplete Zig package directory: " + name);
      continue;
    }
    const archive = join(archives, file);
    const staging = join(cache, name);
    mkdirSync(staging);
    const sha256 = await hashFileAsync(archive, signal);
    const content = await extractVerifiedTar(archive, staging, { sha256, strip: 1 }, [], signal);
    renameSync(content, installed);
  }
}

const receipt = ".workbench-zig";
const packages = "packages";

export const zigRoles = ["prepare", "format", "format-write", "test", "build", "release"] as const;

function selectedCompiler(env: NodeJS.ProcessEnv) {
  return realpathSync(required(findSelectedTool("zig", env), "The Zig environment requires zig"));
}

const generated = new Set([".git", ".zig-cache", "zig-cache", "zig-pkg", "zig-out"]);

// Local packages can change the fetched graph without changing the root manifest.
// Include nested manifests conservatively so Zig remains the only ZON parser.
function localManifests(directory: string, root = directory): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && !generated.has(entry.name)) {
      for (const manifest of localManifests(path, root)) files.push(manifest);
    }
    if (directory !== root && entry.name === "build.zig.zon") files.push(relative(root, path));
  }
  return files;
}

async function packageInputs(
  directory: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
  zig = selectedCompiler(env),
) {
  if (!existsSync(join(directory, "build.zig.zon")))
    throw new Error(
      "Zig package preparation requires build.zig.zon. Add the project manifest or configure project-owned build commands.",
    );
  const manifest = readBoundedFile(join(directory, "build.zig.zon"), 4 * 1024 * 1024, "Zig package manifest");
  const hash = createHash("sha256")
    .update("zig-offline-packages-v2")
    .update(JSON.stringify(await toolFingerprints([zig], signal)))
    .update(JSON.stringify(["build.zig.zon", manifest.length]))
    .update(manifest);
  for (const file of localManifests(directory).sort()) {
    signal?.throwIfAborted();
    const contents = readBoundedFile(join(directory, file), 4 * 1024 * 1024, "Zig package manifest");
    hash.update(JSON.stringify([file.replaceAll("\\", "/"), contents.length])).update(contents);
  }
  const identity = hash.digest("hex");
  return { zig, identity, destination: preparedPackageDirectory("zig", identity, env) };
}

export async function scopedZigInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const { identity, destination } = await packageInputs(directory, env, signal);
  await requirePreparedInput("Zig packages", join(destination, receipt), join(destination, packages), identity, signal);
  return destination;
}

export function executeZigRole(directory: string, role: (typeof zigRoles)[number]) {
  return withProcessCancellation(async (signal) => {
    const base = process.env;
    const build = required(base.WORKBENCH_BUILD_DIR, "Run Zig checks through Workbench");
    const zig = selectedCompiler(base);
    const env = {
      ...base,
      ZIG_LIB_DIR: undefined,
      ZIG_LOCAL_CACHE_DIR: join(build, "zig-local"),
      ZIG_GLOBAL_CACHE_DIR: join(build, "zig-global"),
    };
    const run = (args: string[]) => executeOwnedTool(zig, args, { cwd: directory, env, signal });

    if (role === "format" || role === "format-write") {
      const excluded = [...generated, "vendor", "build", "dist"].filter((name) => existsSync(join(directory, name)));
      await run([
        "fmt",
        ...(role === "format" ? ["--check"] : []),
        ...excluded.flatMap((name) => ["--exclude", name]),
        ".",
      ]);
      return;
    }

    const { identity, destination } = await packageInputs(directory, base, signal, zig);
    const scoped = base.WORKBENCH_CHECK_SCOPED === "1";
    const root = scoped ? required(base.WORKBENCH_CHECK_PREPARED_ZIG, "Missing scoped Zig packages") : destination;
    const proof = join(root, receipt);
    const tree = join(root, packages);
    const jobs = "-j" + String(cpuBudget(base));

    if (!scoped && (role === "prepare" || role === "release")) {
      await prepareDependencies({
        destination,
        cache: "Zig packages",
        signal,
        refresh: false,
        verifyInputs: async () => {
          if ((await packageInputs(directory, base, signal)).identity !== identity)
            throw new Error("Zig compiler or manifest changed during preparation");
        },
        ready: (level) => preparedTreeReady(proof, tree, identity, level, signal),
        acquire: () => Promise.resolve(),
        build: async (_, work, publish) => {
          const source = join(work.directory, packages);
          mkdirSync(source);
          // Fetch all eager and lazy packages without executing the project's build script.
          const cache = join(work.directory, "zig-fetch");
          await executeOwnedTool(zig, ["build", "--fetch=all", "--pkg-dir", source, jobs], {
            cwd: directory,
            env: { ...env, ZIG_GLOBAL_CACHE_DIR: cache },
            signal,
          });
          await unpackCachedPackages(cache, source, signal);
          await publish(
            async (staging) => {
              await stagePreparedTree(source, staging, packages, receipt, identity, "Zig packages", signal);
            },
            { mode: existsSync(destination) ? "replace-owned" : "create" },
          );
        },
      });
    } else if (
      !(await verifiedInstallation(
        proof,
        tree,
        identity,
        scoped ? { mount: "verified" } : { verify: "content" },
        signal,
      ))
    )
      throw new Error("Verified Zig packages are missing or damaged. Run workbench prepare for this root.");
    if (role === "prepare") return;

    // System mode forbids package downloads even if Zig finds an unrelated developer cache.
    const args = ["build", "--system", tree, jobs];
    if (role === "test") args.push("test");
    else {
      if (role === "release") args.push("--release=safe");
      args.push(
        "--prefix",
        role === "release"
          ? required(base.WORKBENCH_RELEASE_OUTPUT ?? base.WORKBENCH_DIST_DIR, "Missing Zig release directory")
          : join(build, "zig-out"),
      );
    }
    await run(args);
  });
}
