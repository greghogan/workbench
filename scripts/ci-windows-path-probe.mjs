import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runWindowsUtf8Console } from "../app/src/core/runtime/windows-utf8-console.mjs";

if (process.argv[2] === "console-child") {
  await runWindowsUtf8Console([process.argv[3]], process.argv[4], process.argv[5]);
  process.exit();
}
const root = mkdtempSync(join(tmpdir(), "wb-path-probe-"));
const tool = join(process.env.ProgramFiles, "7-Zip", "7z.exe");
const build = join(root, "console");
const archive = join(root, "fixture.7z");
const deep = (stem) => {
  let path = join(root, stem);
  while (path.length < 282) path = join(path, "deep folder with space 雪");
  mkdirSync(path, { recursive: true });
  return path;
};
function launch(command, args, cwd) {
  return spawnSync(command, args, { cwd, encoding: "utf8", timeout: 10000 });
}
function extract(directory) {
  const result = launch(tool, ["x", "-y", "-o" + directory, archive], root);
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stdout + result.stderr);
}
async function observe(label, operation) {
  try {
    await operation();
    console.log(label + ": passed");
  } catch (error) {
    console.log(label + ": " + String(error));
  }
}
try {
  mkdirSync(build);
  writeFileSync(join(root, "hello.txt"), "verified payload");
  const made = launch(tool, ["a", archive, "hello.txt"], root);
  assert.equal(made.status, 0, made.stderr || made.stdout);
  const output = deep("archive");
  console.log("7-Zip output path length " + output.length);
  await observe("7-Zip direct", () => {
    extract(output);
    assert.equal(readFileSync(join(output, "hello.txt"), "utf8"), "verified payload");
  });
  const zipTarget = deep("archive-alias");
  const zipAlias = join(root, "zip");
  symlinkSync(zipTarget, zipAlias, "junction");
  try { await observe("7-Zip via junction", () => extract(zipAlias)); }
  finally { rmSync(zipAlias); }
  assert.equal(readFileSync(join(zipTarget, "hello.txt"), "utf8"), "verified payload");

  const source = deep("source");
  writeFileSync(join(source, "输入.txt"), "utf8-console");
  const js = join(root, "input.mjs");
  writeFileSync(js, [
    'import {readFileSync,writeFileSync} from "node:fs";',
    'import {spawnSync} from "node:child_process";',
    'import assert from "node:assert/strict";',
    'assert.equal(readFileSync("输入.txt", "utf8"), "utf8-console");',
    'const child = spawnSync(process.execPath,["-p","process.cwd()"],{encoding:"utf8"});',
    'console.log(JSON.stringify({cwd:process.cwd(),child:child.stdout.trim(),status:child.status}));',
    'assert.equal(child.status,0,child.error?.message);',
    'writeFileSync("输出.txt", "qualified");',
  ].join("\n"));
  writeFileSync(join(root, "输入.txt"), "utf8-console");
  await runWindowsUtf8Console([js], build, root);
  console.log("Private console cwd length " + source.length);
  const consoleAt = (directory) => {
    const result = launch(process.execPath, [process.argv[1], "console-child", js, build, directory], root);
    console.log(result.stdout?.trim());
    if (result.error || result.status !== 0)
      throw result.error ?? new Error(result.stderr?.slice(0, 600) || String(result.status));
  };
  await observe("Private console direct", () => consoleAt(source));
  const alias = join(root, "cwd");
  symlinkSync(source, alias, "junction");
  try { consoleAt(alias); console.log("Private console via junction: passed"); }
  finally { rmSync(alias); }
  assert.equal(readFileSync(join(realpathSync.native(source), "输出.txt"), "utf8"), "qualified");
} finally { rmSync(root, { recursive: true, force: true }); }
