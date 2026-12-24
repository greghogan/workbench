import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export function verifyCommand(executable, cwd, env = process.env) {
  for (const [args, status, stdout, stderr] of [
    [["one two three"], 0, '{"words":3}\n', ""],
    [[" \t"], 0, '{"words":0}\n', ""],
    [[], 1, "", "usage: workbench-count TEXT\n"],
  ]) {
    const result = spawnSync(executable, args, { cwd, env, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    assert.equal(result.status, status);
    assert.equal(result.stdout.replaceAll("\r\n", "\n"), stdout);
    assert.equal(result.stderr.replaceAll("\r\n", "\n"), stderr);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = resolve(process.argv[2] ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
  const executable = process.platform === "win32" ? "workbench-count.exe" : "workbench-count";
  const scratch = mkdtempSync(join(tmpdir(), "workbench nim release "));
  try {
    const root = realpathSync(directory);
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isSymbolicLink()) continue;
      const path = join(entry.parentPath, entry.name);
      const link = readlinkSync(path);
      const target = relative(root, realpathSync(resolve(dirname(path), link)));
      if (isAbsolute(link) || isAbsolute(target) || target === ".." || target.startsWith(".." + sep))
        throw new Error(`Release symlink escapes its runtime directory: ${path}`);
    }
    const runtime = join(scratch, "runtime");
    cpSync(root, runtime, { recursive: true, verbatimSymlinks: true });
    const relocated = join(runtime, executable);
    const env = process.platform === "win32" && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {};
    verifyCommand(relocated, scratch, env);
    console.log("Verified the relocated Nim executable outside the source checkout and build directory.");
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
