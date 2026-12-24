import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const artifact = resolve(process.argv[2] ?? process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
const windows = process.platform === "win32";
const name = windows ? "workbench-count.exe" : "workbench-count";
const temporary = mkdtempSync(join(tmpdir(), "workbench ocaml release "));

function makeRemovable(directory) {
  // Store-derived payloads preserve read-only directory modes when copied.
  chmodSync(directory, 0o700);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) makeRemovable(join(directory, entry.name));
  }
}

try {
  const payload = join(temporary, "relocated payload");
  cpSync(join(artifact, "ocaml"), payload, { recursive: true, verbatimSymlinks: true });
  const command = join(payload, "bin", name);
  const env = windows ? { SystemRoot: process.env.SystemRoot } : {};
  for (const [args, status, stdout, stderr] of [
    [["one two three"], 0, '{"words":3}\n', ""],
    [[" \t"], 0, '{"words":0}\n', ""],
    [["--help"], 0, "Usage: workbench-count TEXT\n", ""],
    [[], 2, "", "Usage: workbench-count TEXT\n"],
  ]) {
    const result = spawnSync(command, args, { cwd: temporary, env, encoding: "utf8" });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout.replaceAll("\r\n", "\n"), stdout);
    assert.equal(result.stderr.replaceAll("\r\n", "\n"), stderr);
  }
} finally {
  makeRemovable(temporary);
  rmSync(temporary, { recursive: true, force: true });
}
console.log("Verified the relocated OCaml command.");
