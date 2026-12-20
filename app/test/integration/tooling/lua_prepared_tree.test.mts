import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test, vi } from "vitest";
import { prepareLuaTree, type LuaPreparationTools } from "../../../src/core/toolchains/lua-manager.js";
import { toolDownloadPath } from "../../../src/core/toolchains/tool-downloads.js";
import { executeOwnedTool } from "../../../src/core/toolchains/tool-execution.js";

// A provisioned fixture supplies the exact compiled Lua distribution, LuaRocks scripts, and compiler.
const configured = process.env.WORKBENCH_TEST_LUA_TOOLS;
const sourceArchives = process.env.WORKBENCH_TEST_LUA_ARCHIVES;
const alternate = process.env.WORKBENCH_TEST_LUA_ALTERNATE_TOOLS;
const archives = [
  {
    name: "argparse/argparse",
    version: "0.7.2-1",
    url: "https://luarocks.org/manifests/argparse/argparse-0.7.2-1.src.rock",
    sha256: "c122a25224876e93bd380ceb51af28cd8a72296e098b2eed4f06d85f54f1a0b4",
  },
  {
    name: "luafilesystem",
    version: "1.9.0-1",
    url: "https://luarocks.org/manifests/hisham/luafilesystem-1.9.0-1.src.rock",
    sha256: "3de68d619f6ad95a27f4728814375447d921305194b7050dee6199057c31282f",
  },
];

test.runIf(!!configured && !!sourceArchives)(
  "installs locked LuaRocks groups offline and rejects missing inputs or an incompatible runtime",
  async () => {
    if (!configured || !sourceArchives) throw new Error("Missing pinned Lua qualification inputs");
    const tools = JSON.parse(configured) as LuaPreparationTools;
    const root = mkdtempSync(join(tmpdir(), "workbench-prepared-lua-"));
    const cache = join(root, "cache");
    const directory = join(root, "project");
    const rockspec = "test-app-1.0-1.rockspec";
    const lock =
      'return { dependencies = { lua = "5.4-1", argparse = "0.7.2-1" }, test_dependencies = { luafilesystem = "1.9.0-1" } }';
    const inventory = join(directory, "luarocks-archives.json");
    const lockPath = join(directory, "luarocks.lock");
    const signal = AbortSignal.timeout(90_000);
    const run = (role: "runtime" | "test", selected = tools) =>
      prepareLuaTree({ directory, distribution: process.cwd(), tools: selected, signal, role, rockspec });
    const load = (tree: string, script: string, interpreter = tools.interpreter) =>
      executeOwnedTool(
        interpreter,
        [
          "-E",
          "-e",
          'local tree = assert(os.getenv("TEST_LUA_TREE")); package.path = tree .. "/share/lua/5.4/?.lua"; package.cpath = tree .. "/lib/lua/5.4/?." .. (package.config:sub(1, 1) == string.char(92) and "dll" or "so"); ' +
            script,
        ],
        { cwd: root, signal, captureLimit: 4096, env: { ...process.env, TEST_LUA_TREE: tree } },
      );
    try {
      vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
      vi.stubEnv("WORKBENCH_OFFLINE", "1");
      mkdirSync(directory);
      writeFileSync(join(directory, rockspec), 'package = "test-app"\nversion = "1.0-1"');
      writeFileSync(lockPath, lock);
      writeFileSync(inventory, JSON.stringify({ schema_version: 1, rocks: archives }));
      for (const archive of archives) {
        const file = toolDownloadPath(archive, cache);
        mkdirSync(dirname(file), { recursive: true });
        copyFileSync(join(sourceArchives, new URL(archive.url).pathname.split("/").at(-1) ?? ""), file);
      }
      const runtime = await run("runtime");
      expect(
        await load(
          runtime.directory,
          'assert(require("argparse")); assert(not pcall(require, "lfs")); print("runtime")',
        ),
      ).toContain("runtime");
      const checks = await run("test");
      expect(
        await load(checks.directory, 'assert(require("argparse")); assert(require("lfs").currentdir()); print("test")'),
      ).toContain("test");
      expect(await run("test")).toEqual(checks);
      expect(runtime.identity).not.toBe(checks.identity);
      if (alternate) {
        const alternateTools = JSON.parse(alternate) as LuaPreparationTools;
        const other = await run("test", alternateTools);
        expect(other.identity).not.toBe(checks.identity);
        expect(
          await load(other.directory, 'assert(require("lfs")); print("alternate")', alternateTools.interpreter),
        ).toContain("alternate");
        const incompatible = await load(
          checks.directory,
          'local ok, err = pcall(require, "lfs"); assert(not ok); print(err)',
          alternateTools.interpreter,
        );
        expect(incompatible).toMatch(/incompatible numeric types|version mismatch/);
      }
      writeFileSync(inventory, JSON.stringify({ schema_version: 1, rocks: archives.slice(0, 1) }));
      await expect(run("test")).rejects.toThrow(/missing locked rock luafilesystem/);
      writeFileSync(inventory, JSON.stringify({ schema_version: 1, rocks: archives }));
      writeFileSync(lockPath, lock.replace("5.4-1", "5.3-1"));
      await expect(run("runtime")).rejects.toThrow(/requires 5\.3-1/);
    } finally {
      vi.unstubAllEnvs();
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
