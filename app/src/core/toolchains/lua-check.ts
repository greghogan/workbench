import { cpSync, existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { ownedPath } from "../runtime/paths.js";
import { macosSDK } from "../execution/checks/check-macos-isolation.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { required } from "../runtime/invariants.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { languageRootsFromData } from "../projects/project-configuration.js";
import { projectPaths } from "../projects/project-paths.js";
import { readToml } from "../runtime/files.js";
import { copyFileToDescriptor } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { luaInstallations, prepareLuaTree, verifyLuaInstallation, type LuaPreparationTools } from "./lua-manager.js";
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
    const output = join(directory, "coverage");
    mkdirSync(output, { recursive: true });
    writeFileSync(
      configuration,
      `
return {
  include = { "^src/" },
  includeuntestedfiles = { "src" },
  statsfile = os.getenv("WORKBENCH_LUA_COVERAGE_STATS"),
  reportfile = "coverage/coverage-summary.json",
}
`,
    );
    writeFileSync(report, luaCovReporter);
    const context = {
      cwd: directory,
      env: { ...env, LUACOV_CONFIG: configuration, WORKBENCH_LUA_COVERAGE_STATS: join(work.directory, "stats") },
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
  const prepare = async (selected: "runtime" | "test") => {
    if (env.WORKBENCH_CHECK_SCOPED === "1") {
      const directory = required(
        env[selected === "runtime" ? "WORKBENCH_CHECK_LUA_RUNTIME" : "WORKBENCH_CHECK_LUA_TEST"],
        "Scoped Lua dependencies are missing; run workbench prepare for this root",
      );
      return { directory, series: required(env.WORKBENCH_CHECK_LUA_SERIES, "Missing Lua series") };
    }
    if (process.platform === "darwin" && !env.SDKROOT)
      env.SDKROOT = required(macosSDK(env), "Select an installed macOS SDK with xcode-select");
    const rockspec = configuredRockspec(root, directory);
    return prepareLuaTree({
      directory,
      distribution,
      tools: tools(),
      role: selected,
      signal,
      env,
      ...(rockspec ? { rockspec } : {}),
    });
  };
  const run = (command: string, args: string[]) => executeOwnedTool(command, args, { cwd: directory, env, signal });
  let failure: unknown;
  try {
    switch (role) {
      case "setup":
        await prepare("test");
        if (env.WORKBENCH_PREPARE_HOST_CACHE) await prepare("runtime");
        return;
      case "format":
      case "format-write":
        await run("stylua", [...(role === "format" ? ["--check"] : []), "src", "test"]);
        return;
      case "type":
        await run("luac", ["-p", ...luaFiles(directory, "src", "test")]);
        return;
      case "release": {
        const tree = await prepare("runtime");
        const output = ownedPath(
          resolve(env.WORKBENCH_RELEASE_OUTPUT ?? env.WORKBENCH_DIST_DIR ?? join(directory, "dist")),
          "lua",
        );
        mkdirSync(join(output, "bin"), { recursive: true });
        cpSync(join(directory, "src"), join(output, "app"), { recursive: true });
        for (const name of ["share", "lib"])
          if (existsSync(join(tree.directory, name)))
            cpSync(join(tree.directory, name), join(output, name), { recursive: true });
        const { interpreter } = tools();
        const runtime = basename(interpreter);
        // Managed profiles can expose Lua through a link to an immutable store.
        const executable = realpathSync(interpreter);
        writeAtomic(join(output, "bin", runtime), (descriptor) => copyFileToDescriptor(executable, descriptor), 0o755);
        if (process.platform === "win32") {
          const dll = join(dirname(interpreter), "lua54.dll");
          if (existsSync(dll)) cpSync(dll, join(output, "bin/lua54.dll"));
          writeFileSync(
            join(output, "bin/workbench-count.cmd"),
            '@echo off\r\n"%~dp0' + runtime + '" -E "%~dp0..\\app\\main.lua" %*\r\n',
          );
        } else {
          writeFileSync(
            join(output, "bin/workbench-count"),
            '#!/bin/sh\nset -eu\nhere=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)\nexec "$here/' +
              runtime +
              '" -E "$here/../app/main.lua" "$@"\n',
            { mode: 0o755 },
          );
        }
        return;
      }
      case "lint":
      case "test":
      case "coverage": {
        const tree = await prepare("test");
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
        await run(interpreter, role === "lint" ? [script, "--std", "lua54+busted", "src", "test"] : [script, "test"]);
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
