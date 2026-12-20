import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { managedCheckInputs } from "../../../src/core/execution/environments/managed/managed-check-inputs.mts";
import {
  assertLuaInterpreter,
  luaArchiveFile,
  parseLuaRocksLock,
  readLuaArchives,
  readLuaInputs,
  selectLuaRockspec,
} from "../../../src/core/toolchains/lua-lock.mts";

const lock = `return {
  dependencies = { ansicolors = "1.0.2-3", ["owner/native-rock"] = "2.1-1" },
  build_dependencies = { ansicolors = "1.0.2-3" },
  test_dependencies = { busted = "2.3.0-1" },
}
`;

test("reads LuaRocks lock groups as data and rejects conflicting versions and expressions", () => {
  expect([...parseLuaRocksLock(lock).versions]).toEqual([
    ["ansicolors", "1.0.2-3"],
    ["owner/native-rock", "2.1-1"],
    ["busted", "2.3.0-1"],
  ]);
  expect(parseLuaRocksLock(lock).groups.get("build_dependencies")).toEqual(new Set(["ansicolors"]));
  expect(parseLuaRocksLock(lock).groups.get("test_dependencies")).toEqual(new Set(["busted"]));
  expect(() =>
    parseLuaRocksLock(
      lock.replace('build_dependencies = { ansicolors = "1.0.2-3"', 'build_dependencies = { ansicolors = "2.0-1"'),
    ),
  ).toThrow(/conflicting versions/);
  expect(() => parseLuaRocksLock('return { dependencies = { bust = "2.3-1" .. "" } }')).toThrow(/literal/);
  expect(() => parseLuaRocksLock(lock + "unexpected")).toThrow(/literal/);
  expect([...parseLuaRocksLock("return { } -- no dependencies").versions]).toEqual([]);
  expect([...parseLuaRocksLock(`--[=[\n${lock}]=]\nreturn { }`).versions]).toEqual([]);
  expect(() => parseLuaRocksLock(`--[[\n${lock}`)).toThrow(/unterminated block comment/);
});

test("native and managed Lua acquisition use the same complete source archive inventory", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-lua-lock-"));
  try {
    const lockPath = join(root, "luarocks.lock");
    const lockWithInterpreter = lock.replace("dependencies = {", 'dependencies = { lua = "5.4-1", utf8 = "5.4-1",');
    writeFileSync(lockPath, lockWithInterpreter);
    const rocks = [...parseLuaRocksLock(lock).versions].map(([name, version]) => ({
      name,
      version,
      url: `https://luarocks.org/manifests/${name}-${version}.src.rock`,
      sha256: "a".repeat(64),
    }));
    const write = (entries: typeof rocks) => {
      writeFileSync(join(root, luaArchiveFile), JSON.stringify({ schema_version: 1, rocks: entries }));
    };
    expect(() => managedCheckInputs(root)).toThrow(/luarocks-archives\.json/);
    write(rocks);
    expect(readLuaArchives(root)).toEqual(rocks);
    expect(managedCheckInputs(root).inputs).toEqual(
      rocks
        .map(({ name, version, url, sha256 }) => ({
          destination: `luarocks/${name}-${version}.src.rock`,
          url,
          hash: `sha256-${Buffer.from(sha256, "hex").toString("base64")}`,
        }))
        .sort((a, b) => a.destination.localeCompare(b.destination)),
    );
    write(rocks.slice(0, 2));
    expect(() => readLuaArchives(root)).toThrow(/missing locked rock busted/);
    write([...rocks, ...rocks.slice(0, 1)]);
    expect(() => readLuaArchives(root)).toThrow(/mismatched source archive/);
    writeFileSync(lockPath, lockWithInterpreter.replace('lua = "5.4-1"', 'lua = "5.3-1"'));
    write(rocks);
    expect(() => {
      assertLuaInterpreter(readLuaInputs(root).versions, "5.4");
    }).toThrow(/lua requires 5\.3-1/);
    writeFileSync(join(root, "old.rockspec"), "");
    writeFileSync(join(root, "app.rockspec"), "");
    expect(() => selectLuaRockspec(root)).toThrow(/explicit --rockspec/);
    expect(selectLuaRockspec(root, "app.rockspec")).toBe("app.rockspec");
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
