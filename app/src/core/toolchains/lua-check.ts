import { record, string } from "../runtime/values.mjs";
import { packageOutput } from "../artifacts/package-output.js";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ownedPath, relativePath } from "../runtime/paths.js";
import { macosSDK } from "../execution/checks/check-macos-isolation.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { required } from "../runtime/invariants.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { languageRootsFromData } from "../projects/project-configuration.js";
import { projectPaths } from "../projects/project-paths.js";
import { readToml } from "../runtime/files.js";
import { copyFileToDescriptor, readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { luaInstallations, prepareLuaTrees, verifyLuaInstallation, type LuaPreparationTools } from "./lua-manager.js";
import { luaLockFile, readLuaInputs, selectLuaRockspec } from "./lua-lock.mjs";
import { sevenZipCommand } from "./seven-zip.js";
import { executeOwnedTool, findTool } from "./tool-execution.js";

const luaCovReporter = `
local reporters = require("luacov.reporter")
local reporter = setmetatable({}, reporters.ReporterBase)
reporter.__index = reporter
local summary = {}
function reporter:on_file_error(filename, operation, message)
  error(operation .. " " .. filename .. ": " .. message)
end
function reporter:on_end_file(filename, covered, missed)
  local path = filename:gsub(string.char(92), "/")
  assert(not summary[path], "Duplicate Lua coverage path: " .. path)
  summary[path] = { lines = { covered = covered, total = covered + missed } }
end
function reporter:on_end()
  self:write(require("dkjson").encode(summary), "\\n")
end
reporters.report(reporter)
`;

async function runLuaCoverage(
  directory: string,
  interpreter: string,
  test: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const work = createCacheScratch(required(env.WORKBENCH_BUILD_DIR, "Run coverage through Workbench"), "lua-coverage");
  let failure: unknown;
  try {
    const configuration = join(work.directory, "config.lua");
    const report = join(work.directory, "report.lua");
    const output = join(directory, env.WORKBENCH_COVERAGE_DIR ?? "coverage");
    mkdirSync(output, { recursive: true });
    writeFileSync(
      configuration,
      `
return {
  include = { "^src/" },
  includeuntestedfiles = { "src" },
  statsfile = os.getenv("WORKBENCH_LUA_COVERAGE_STATS"),
  reportfile = os.getenv("WORKBENCH_LUA_COVERAGE_REPORT"),
}
`,
    );
    writeFileSync(report, luaCovReporter);
    const context = {
      cwd: directory,
      env: {
        ...env,
        LUACOV_CONFIG: configuration,
        WORKBENCH_LUA_COVERAGE_STATS: join(work.directory, "stats"),
        WORKBENCH_LUA_COVERAGE_REPORT: join(output, "coverage-summary.json"),
      },
      signal,
      owner: work.owner,
    };
    await executeOwnedTool(interpreter, ["-lluacov", test, "test"], context);
    await executeOwnedTool(interpreter, [report], context);
  } catch (error) {
    failure = error;
  }
  await settleCleanup([work.release], failure);
}

export function luaTools(directory: string, env: NodeJS.ProcessEnv): LuaPreparationTools {
  const requiredTool = (name: string) => {
    const tool = findTool(name, env, directory);
    if (!tool) throw new Error(`The selected Lua environment needs ${name}`);
    return tool;
  };
  const interpreter = requiredTool("lua");
  const root = env.WORKBENCH_LUA_NATIVE_ROOT ?? resolve(dirname(realpathSync(interpreter)), "..");
  const rocks = env.WORKBENCH_LUAROCKS_NATIVE_ROOT;
  const windows = process.platform === "win32";
  const compiler =
    windows && env.WORKBENCH_COMPILER === "clang"
      ? requiredTool("clang-cl")
      : (env.WORKBENCH_CC ?? requiredTool(env.WORKBENCH_COMPILER ?? "cc"));
  const library =
    env.WORKBENCH_LUA_LIBRARY ?? join(root, "lib", process.platform === "win32" ? "lua54.lib" : "liblua.a");
  return {
    interpreter,
    compiler,
    ...(windows
      ? {
          linker: requiredTool(
            join(dirname(required(env.WORKBENCH_MSVC_CC, "Select the MSVC SDK to build Lua rocks")), "link.exe"),
          ),
          archiver: requiredTool(sevenZipCommand()),
        }
      : {}),
    include: env.WORKBENCH_LUA_INCLUDE ?? join(root, "include"),
    library,
    luaRocks: rocks ? join(rocks, "src/bin/luarocks") : requiredTool("luarocks"),
    luaRocksAdmin: rocks ? join(rocks, "src/bin/luarocks-admin") : requiredTool("luarocks-admin"),
    ...(rocks ? { luaRocksModules: join(rocks, "src") } : {}),
  };
}

function luaFiles(directory: string, ...roots: string[]): string[] {
  return roots.flatMap((root) =>
    readdirSync(join(directory, root), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".lua"))
      .map((entry) => join(entry.parentPath, entry.name)),
  );
}

function configuredRockspec(root: string, directory: string) {
  const registry = ownedPath(root, projectPaths.projects);
  return languageRootsFromData(readToml(registry), registry).find(
    (entry) => entry.language === "lua" && resolve(root, entry.path) === directory,
  )?.rockspec;
}

export type LuaTreeRole = "test" | "runtime";

export async function scopedLuaTree(
  root: string,
  directory: string,
  env: NodeJS.ProcessEnv,
  roles: readonly LuaTreeRole[],
  signal?: AbortSignal,
) {
  if (!roles.length || !env.WORKBENCH_LUA_NATIVE_ROOT || !existsSync(join(directory, luaLockFile))) return [];
  const recipe = selectLuaRockspec(directory, configuredRockspec(root, directory));
  const installations = luaInstallations(directory, recipe, luaTools(directory, env), env, signal);
  const trees = await Promise.all(
    roles.map(async (role) => {
      const installation = installations(role);
      if (!(await verifyLuaInstallation(installation, signal))) return undefined;
      return { role, series: installation.series, path: join(installation.destination, "tree") };
    }),
  );
  return trees.filter((tree) => tree !== undefined);
}

function luaReleaseLayout(root: string) {
  const file = ownedPath(root, "release-layout.json");
  const value = record(JSON.parse(readBoundedFile(file, 8192, "Lua release layout").toString("utf8")), file);
  const name = (key: string) => {
    const text = string(value[key], "Missing Lua release " + key);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(text)) throw new Error("Invalid Lua release " + key);
    return text;
  };
  const source = string(value.source, "Missing Lua release source");
  relativePath(source, "Lua release source");
  const entry = string(value.entry, "Missing Lua release entry point");
  relativePath(entry, "Lua release entry point");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*[.]lua$/.test(entry))
    throw new Error("Lua release entry point must be a portable Lua path");
  const directory = ownedPath(root, source);
  if (!lstatSync(ownedPath(directory, entry)).isFile()) throw new Error("Lua release entry point must be a file");
  return { directory, entry, command: name("command"), packageName: name("directory") };
}

export async function executeLuaCheck(root: string, directory: string, distribution: string, role: string) {
  const cancellation = processCancellation();
  const { signal } = cancellation;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^LUA(?:_INIT|_PATH|_CPATH)/i.test(name)),
  );
  let selectedTools: LuaPreparationTools | undefined;
  const tools = () => {
    selectedTools ??= luaTools(directory, env);
    return selectedTools;
  };
  const prepare = async (roles: readonly LuaTreeRole[]) => {
    if (env.WORKBENCH_CHECK_SCOPED === "1")
      return roles.map((role) => ({
        directory: required(
          env[role === "runtime" ? "WORKBENCH_CHECK_LUA_RUNTIME" : "WORKBENCH_CHECK_LUA_TEST"],
          "Scoped Lua dependencies are missing; run workbench prepare for this root",
        ),
        series: required(env.WORKBENCH_CHECK_LUA_SERIES, "Missing Lua series"),
      }));
    if (process.platform === "darwin" && !env.SDKROOT)
      env.SDKROOT = required(macosSDK(env), "Select an installed macOS SDK with xcode-select");
    const rockspec = configuredRockspec(root, directory);
    return prepareLuaTrees(
      { directory, distribution, tools: tools(), signal, env, ...(rockspec ? { rockspec } : {}) },
      roles,
    );
  };
  const treeFor = async (role: LuaTreeRole) => required((await prepare([role]))[0], "Lua preparation produced no tree");
  const run = (command: string, args: string[]) => executeOwnedTool(command, args, { cwd: directory, env, signal });
  let failure: unknown;
  try {
    switch (role) {
      case "setup":
        await prepare(env.WORKBENCH_PREPARE_HOST_CACHE ? ["test", "runtime"] : ["test"]);
        return;
      case "format":
      case "format-write":
        await run("stylua", [...(role === "format" ? ["--check"] : []), "src", "test"]);
        return;
      case "type":
        await run("luac", ["-p", ...luaFiles(directory, "src", "test")]);
        return;
      case "release": {
        const layout = luaReleaseLayout(directory);
        const tree = await treeFor("runtime");
        const output = ownedPath(
          resolve(env.WORKBENCH_RELEASE_OUTPUT ?? env.WORKBENCH_DIST_DIR ?? join(directory, "dist")),
          layout.packageName,
        );
        const { interpreter } = tools();
        const runtime = basename(interpreter);
        if (!/^[a-zA-Z0-9._-]+$/.test(runtime)) throw new Error("Lua executable name cannot be used in a launcher");
        const launcher = process.platform === "win32" ? layout.command + ".cmd" : layout.command;
        if (launcher.toLowerCase() === runtime.toLowerCase())
          throw new Error("The Lua release command must have a different name from the runtime executable");
        packageOutput(directory, output, (staged) => {
          mkdirSync(join(staged, "bin"), { recursive: true });
          cpSync(layout.directory, join(staged, "app"), { recursive: true });
          cpSync(join(distribution, "examples/languages/lua/scripts/launch-release.lua"), join(staged, "launch.lua"));
          for (const name of ["share", "lib"])
            if (existsSync(join(tree.directory, name)))
              cpSync(join(tree.directory, name), join(staged, name), { recursive: true });
          // Managed profiles can expose Lua through a link to an immutable store.
          const executable = realpathSync(interpreter);
          writeAtomic(
            join(staged, "bin", runtime),
            (descriptor) => copyFileToDescriptor(executable, descriptor),
            0o755,
          );
          if (process.platform === "win32") {
            const dll = join(dirname(interpreter), "lua54.dll");
            if (existsSync(dll)) cpSync(dll, join(staged, "bin/lua54.dll"));
            writeFileSync(
              join(staged, "bin", launcher),
              `@echo off\r\n"%~dp0${runtime}" -E "%~dp0..\\launch.lua" "${layout.entry}" "${tree.series}" %*\r\n`,
            );
          } else {
            writeFileSync(
              join(staged, "bin", launcher),
              `#!/bin/sh\nset -eu\nhere=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$here/${runtime}" -E "$here/../launch.lua" "${layout.entry}" "${tree.series}" "$@"\n`,
              { mode: 0o755 },
            );
          }
        });
        return;
      }
      case "lint":
      case "test":
      case "coverage": {
        const tree = await treeFor("test");
        const modules = join(tree.directory, "share/lua", tree.series);
        const cmodules = join(tree.directory, "lib/lua", tree.series);
        const extension = process.platform === "win32" ? "dll" : "so";
        env.LUA_PATH = ["src/?.lua", join(modules, "?.lua"), join(modules, "?/init.lua")].join(";");
        env.LUA_CPATH = join(cmodules, "?." + extension);
        const executable = role === "lint" ? "luacheck" : "busted";
        const version = required(readLuaInputs(directory).versions.get(executable), "Missing locked " + executable);
        // LuaRocks writes wrappers with the private preparation path. Run the
        // locked entry point from the published tree with its isolated paths.
        const script = join(
          tree.directory,
          "lib/luarocks",
          "rocks-" + tree.series,
          executable,
          version,
          "bin",
          executable,
        );
        const interpreter = required(findTool("lua", env, directory), "The selected Lua environment needs lua");
        if (role === "coverage") {
          await runLuaCoverage(directory, interpreter, script, env, signal);
          return;
        }
        await run(interpreter, role === "lint" ? [script, "src", "test"] : [script, "test"]);
        return;
      }
      default:
        throw new Error("Unknown Lua check role " + role);
    }
  } catch (error) {
    failure = error;
  } finally {
    await settleCleanup([cancellation.close], failure);
  }
}
