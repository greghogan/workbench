import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { artifactLimits } from "./acquisition/artifact-streams.js";
import { packZipPaths } from "../artifacts/release-directory.js";
import { extractZipArchive } from "./acquisition/archive-extraction.js";
import { copyFileDigest, hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { required } from "../runtime/invariants.js";
import { userDirectory } from "../storage/storage.js";
import { lockedArchives } from "./locked-archives.js";
import {
  assertLuaInterpreter,
  luaArchiveInputs,
  luaArchiveName,
  luaDependencyGroups,
  luaInputFiles,
  readLuaInputs,
  selectLuaRockspec,
  type LuaArchive,
  type LuaDependencyLock,
} from "./lua-lock.mjs";
import { prepareDependencies, preparedTreeReady, stagePreparedTree } from "./prepared-tree.js";
import { execute, executeOwnedTool, findTool } from "./tool-execution.js";

export interface LuaPreparationTools {
  interpreter: string;
  compiler: string;
  linker?: string;
  archiver?: string;
  include: string;
  library: string;
  luaRocks: string;
  luaRocksAdmin: string;
  /** Source installations use the selected LuaRocks module tree with both commands. */
  luaRocksModules?: string;
}

export type LuaPreparationRole = "runtime" | "build" | "test";
const roleGroups = { runtime: 1, build: 2, test: 3 } as const;
const metadataLimit = 1024 * 1024;
const receipt = ".workbench-lua";
const windowsRockFlags = "/nologo /MD /O2 /FIio.h /FIconio.h /Disatty=_isatty";

function selectedRocks(lock: LuaDependencyLock, role: LuaPreparationRole) {
  return new Set(luaDependencyGroups.slice(0, roleGroups[role]).flatMap((name) => [...(lock.groups.get(name) ?? [])]));
}

function bareRockName(archive: LuaArchive) {
  return archive.name.slice(archive.name.lastIndexOf("/") + 1);
}

function compilerCommand(path: string): string {
  // LuaRocks combines CC and LD with its flags as shell command fragments.
  return process.platform === "win32" ? '"' + path + '"' : "'" + path.replaceAll("'", "'\"'\"'") + "'";
}

async function verifyRockArchive(file: string, directory: string, archive: LuaArchive, signal: AbortSignal) {
  await extractZipArchive(file, directory, 0, artifactLimits, {}, undefined, signal);
  const expected = luaArchiveName(archive).replace(/\.src\.rock$/, ".rockspec");
  // Rockspecs may compute their package names and versions. The locked archive
  // authenticates the input and the installed inventory checks the resolved identity.
  readBoundedFile(join(directory, expected), metadataLimit, "embedded rockspec");
}

/** Hash the runtime, LuaRocks entry points, compiler, and development ABI used to produce this tree. */
function luaInstallationInputs(directory: string, rockspec: string, tools: LuaPreparationTools, abi: string) {
  const toolFiles = [
    tools.interpreter,
    tools.compiler,
    ...(tools.linker ? [tools.linker] : []),
    ...(tools.archiver ? [tools.archiver] : []),
    tools.library,
    tools.luaRocks,
    tools.luaRocksAdmin,
    ...["lua.h", "lauxlib.h", "luaconf.h", "lualib.h"].map((name) => join(tools.include, name)),
  ];
  const toolDigests = toolFiles.map((file) => hashFile(realpathSync(file), artifactLimits.file, "Lua toolchain"));
  const files = [rockspec, ...luaInputFiles].map((file) =>
    hashFile(join(directory, file), metadataLimit, "Lua dependency input"),
  );
  return (role: LuaPreparationRole) =>
    createHash("sha256")
      .update(
        JSON.stringify([
          tools.linker ? [windowsRockFlags, 3] : 3,
          process.platform,
          process.arch,
          abi,
          role,
          rockspec,
          toolDigests,
          ...files,
        ]),
      )
      .digest("hex");
}

function readInstalledTree(tree: string, series: string, expected: ReadonlyMap<string, LuaArchive>) {
  const metadata = join(tree, "lib", "luarocks", "rocks-" + series);
  for (const [name, rock] of expected) {
    const installed = join(metadata, name, rock.version);
    readBoundedFile(join(installed, `${name}-${rock.version}.rockspec`), metadataLimit, "installed rockspec");
    if (rock.name !== name) {
      const namespace = readBoundedFile(join(installed, "rock_namespace"), 4096, "installed rock namespace");
      if (namespace.toString("utf8").trim() !== rock.name.slice(0, rock.name.lastIndexOf("/")))
        throw new Error(`LuaRocks installed the wrong namespace for ${rock.name}`);
    }
  }
  for (const entry of readdirSync(metadata, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (!expected.has(entry.name)) throw new Error(`LuaRocks installed an undeclared rock: ${entry.name}`);
    const versions = readdirSync(join(metadata, entry.name));
    if (versions.length !== 1 || versions[0] !== expected.get(entry.name)?.version)
      throw new Error(`LuaRocks installed an undeclared version: ${entry.name}`);
  }
}

export function luaInstallations(
  directory: string,
  rockspec: string,
  tools: LuaPreparationTools,
  environment: NodeJS.ProcessEnv,
  signal?: AbortSignal,
) {
  const safeEnv = Object.fromEntries(
    Object.entries(environment).filter(
      ([name]) => !/^(?:LUA|LUAROCKS|HOME$|USERPROFILE$|XDG_CONFIG_HOME$|TMP(?:DIR)?$|TEMP$)/i.test(name),
    ),
  );
  signal?.throwIfAborted();
  const abi = execute(
    tools.interpreter,
    ["-E", "-e", 'print(_VERSION, string.packsize("j"), string.packsize("n"), string.pack("I2", 1):byte())'],
    {
      env: safeEnv,
      cwd: directory,
      capture: true,
      maxBuffer: 4096,
      timeout: 10_000,
    },
  ).trim();
  const series = /^Lua (\d+\.\d+)\s+\d+\s+\d+\s+\d+$/.exec(abi)?.[1];
  if (!series) throw new Error("The selected Lua interpreter did not report its ABI");
  const identify = luaInstallationInputs(directory, rockspec, tools, abi);
  const cache = join(userDirectory("cache"), "package-managers", "lua");
  return (role: LuaPreparationRole) => {
    const identity = identify(role);
    return { identity, destination: join(cache, identity), series, abi, safeEnv };
  };
}

export async function verifyLuaInstallation(
  installation: { destination: string; identity: string },
  signal?: AbortSignal,
) {
  const { destination, identity } = installation;
  return preparedTreeReady(join(destination, receipt), join(destination, "tree"), identity, "content", signal);
}

interface LuaPreparation {
  directory: string;
  distribution: string;
  tools: LuaPreparationTools;
  signal: AbortSignal;
  rockspec?: string;
  env?: NodeJS.ProcessEnv;
}

export async function prepareLuaTrees(options: LuaPreparation, roles: readonly LuaPreparationRole[]) {
  const { directory, tools, signal } = options;
  const rockspec = selectLuaRockspec(directory, options.rockspec);
  const lock = readLuaInputs(directory);
  const install = luaInstallations(directory, rockspec, tools, options.env ?? process.env, signal);
  const trees = [];
  // Publish each tree under its own writer lease. Their interpreter and lock are common.
  for (const role of new Set(roles)) {
    const selection = install(role);
    assertLuaInterpreter(lock.versions, selection.series);
    trees.push(await prepareLuaInstallation(options, lock, rockspec, role, selection));
  }
  return trees;
}

async function prepareLuaInstallation(
  options: LuaPreparation,
  lock: ReturnType<typeof readLuaInputs>,
  rockspec: string,
  role: LuaPreparationRole,
  { identity, destination, series, abi, safeEnv }: ReturnType<ReturnType<typeof luaInstallations>>,
) {
  const { directory, distribution, tools, signal } = options;
  const tree = "tree";
  await prepareDependencies({
    destination,
    cache: "lua",
    signal,
    verifyInputs: () => {
      if (luaInstallationInputs(directory, rockspec, tools, abi)(role) !== identity)
        throw new Error("Lua inputs changed during preparation");
    },
    refresh: !!safeEnv.WORKBENCH_PREPARE_HOST_CACHE,
    ready: (level) => preparedTreeReady(join(destination, receipt), join(destination, tree), identity, level, signal),
    acquire: async () => {
      const keys = selectedRocks(lock, role);
      const rocks = [...lock.archives].flatMap(([key, rock]) => (keys.has(key) ? [rock] : []));
      const inputs = rocks.flatMap(luaArchiveInputs);
      const files = await lockedArchives(directory, distribution, inputs, signal);
      return { rocks, files: new Map(inputs.map((input, index) => [input.url, files[index]])) };
    },
    build: async ({ rocks, files }, work, publish) => {
      const home = join(work.directory, "home");
      const repository = join(work.directory, "server");
      const selected = join(work.directory, tree);
      const project = join(work.directory, "project");
      const configuration = join(home, "config.lua");
      for (const path of [home, repository, selected, project]) mkdirSync(path);
      const settings = [
        "rocks_servers = {}",
        "rocks_trees = {}",
        "wrap_bin_scripts = false",
        `lua_modules_path = "share/lua/${series}"`,
        `lib_modules_path = "lib/lua/${series}"`,
      ];
      if (tools.archiver) {
        const copy = join(work.directory, "copy-rock.cmd");
        // LuaRocks passes a quoted wildcard to its Windows copy utility.
        // The native copy commands handle it independently of MSYS globbing.
        writeFileSync(
          copy,
          [
            "@echo off",
            'if not "%~1"=="-dR" goto copy_file',
            '"%SystemRoot%\\System32\\robocopy.exe" "%~dp2." "%~3" /E /SL /R:0 /W:0 /NJH /NJS /NFL /NDL /NP',
            "if errorlevel 8 exit /b 1",
            "exit /b 0",
            ":copy_file",
            'copy /y /b "%~f1" "%~f2" >nul',
            "exit /b %errorlevel%",
            "",
          ].join("\r\n"),
        );
        const shellString = (tool: string) => JSON.stringify('"' + tool + '"');
        settings.push(`variables = { SEVENZ = ${shellString(tools.archiver)}, CP = ${shellString(copy)} }`);
      }
      writeFileSync(configuration, settings.join("\n") + "\n");
      const env = {
        ...safeEnv,
        HOME: home,
        USERPROFILE: home,
        TMPDIR: home,
        TMP: home,
        TEMP: home,
        XDG_CONFIG_HOME: home,
        LUAROCKS_CONFIG: configuration,
        LUAROCKS_SYSCONFDIR: home,
        ...(tools.luaRocksModules
          ? {
              LUA_PATH:
                join(tools.luaRocksModules, "?.lua") + ";" + join(tools.luaRocksModules, "?", "init.lua") + ";;",
            }
          : {}),
      };
      const invoke = (script: string, args: string[]) =>
        executeOwnedTool(
          tools.luaRocksModules ? tools.interpreter : script,
          tools.luaRocksModules ? [script, ...args] : args,
          { cwd: project, env, signal, owner: work.owner },
        );
      const servers = new Set<string>();
      const expected = new Map<string, LuaArchive>();
      const dependencies: string[] = [];
      for (const [index, rock] of rocks.entries()) {
        const file = required(files.get(rock.url), "Missing verified LuaRocks source");
        const extracted = join(work.directory, "inspect-" + String(index));
        mkdirSync(extracted);
        const basename = bareRockName(rock);
        if (expected.has(basename)) throw new Error(`One LuaRocks tree cannot contain both sources named ${basename}`);
        expected.set(basename, rock);
        const slash = rock.name.lastIndexOf("/");
        const server = slash < 0 ? repository : join(repository, "manifests", rock.name.slice(0, slash));
        mkdirSync(server, { recursive: true });
        const target = join(server, luaArchiveName(rock));
        // Copy exactly the checked bytes and detect replacement during the transfer.
        const source = rock.rockspec ? join(extracted, rock.rockspec.sourceFile) : target;
        if ((await copyFileDigest(file, source, artifactLimits.compressed, signal)).digest !== rock.sha256)
          throw new Error(`LuaRocks source changed while staging: ${rock.name}`);
        if (rock.rockspec) {
          const recipe = luaArchiveName(rock).replace(/\.src\.rock$/, ".rockspec");
          const checked = required(files.get(rock.rockspec.url), "Missing verified LuaRocks rockspec");
          const staged = await copyFileDigest(checked, join(extracted, recipe), metadataLimit, signal);
          if (staged.digest !== rock.rockspec.sha256) throw new Error(`LuaRocks rockspec changed: ${rock.name}`);
          const members = [recipe, rock.rockspec.sourceFile];
          if (process.platform === "linux")
            await executeOwnedTool("zip", ["-q", "-X", "-0", target, ...members], {
              cwd: extracted,
              env,
              signal,
              owner: work.owner,
            });
          else await packZipPaths(extracted, target, members, "zip", signal, work.owner);
        }
        const inspection = rock.rockspec ? join(work.directory, "packed-" + String(index)) : extracted;
        if (rock.rockspec) mkdirSync(inspection);
        await verifyRockArchive(target, inspection, rock, signal);
        servers.add(server);
        dependencies.push(JSON.stringify(rock.name + " == " + rock.version));
      }
      for (const server of servers) await invoke(tools.luaRocksAdmin, ["--tree=" + selected, "make_manifest", server]);
      if (rocks.length) {
        if (process.platform !== "win32" && !findTool("find", env, project))
          throw new Error("LuaRocks needs find to inventory and deploy the locked modules");
        // Nix and Guix keep the C runtime outside LuaRocks' default search paths.
        const rtDirectory =
          process.platform === "linux"
            ? (safeEnv.WORKBENCH_LUA_RT_LIBDIR ??
              dirname(
                execute(tools.compiler, ["-print-file-name=librt.a"], {
                  cwd: project,
                  env,
                  capture: true,
                  maxBuffer: 4096,
                  timeout: 10_000,
                }).trim(),
              ))
            : "";
        const spec = "workbench-locked-deps-1.0-1.rockspec";
        writeFileSync(
          join(project, spec),
          'rockspec_format = "3.0"\npackage = "workbench-locked-deps"\nversion = "1.0-1"\nsource = { url = "file://." }\nbuild = { type = "builtin" }\ndependencies = { ' +
            dependencies.join(", ") +
            " }\n",
        );
        await invoke(tools.luaRocks, [
          "--lua-version=" + series,
          "--tree=" + selected,
          // LuaRocks accepts local paths directly. A Windows file URL adds an
          // extra slash before the drive letter, which its filesystem rejects.
          "--only-server=" + repository.replaceAll("\\", "/"),
          "make",
          spec,
          "--only-deps",
          "--deps-mode=one",
          "LUA=" + tools.interpreter,
          "LUA_BINDIR=" + dirname(tools.interpreter),
          "LUA_INCDIR=" + tools.include,
          "LUA_LIBDIR=" + dirname(tools.library),
          "LUALIB=" + basename(tools.library),
          "CC=" + compilerCommand(tools.compiler),
          "LD=" + compilerCommand(tools.linker ?? tools.compiler),
          ...(isAbsolute(rtDirectory) ? ["RT_LIBDIR=" + rtDirectory] : []),
          // Native Windows rocks use the CRT file and console APIs. Their
          // declarations must be visible when the sources use POSIX aliases.
          ...(tools.linker ? ["CFLAGS=" + windowsRockFlags] : []),
        ]);
        readInstalledTree(selected, series, expected);
      }
      await publish(async (candidate) => {
        await stagePreparedTree(selected, candidate, tree, receipt, identity, "lua", signal);
      });
    },
  });
  return { directory: join(destination, tree), identity, series };
}
