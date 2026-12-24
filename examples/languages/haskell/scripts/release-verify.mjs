import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

const artifact = process.argv[2];
if (!artifact) throw new Error("Pass the Haskell release artifact directory.");

const scratch = mkdtempSync(join(tmpdir(), "workbench haskell release-"));
try {
  const release = join(scratch, "relocated application");
  const cwd = join(scratch, "separate working directory");
  const home = join(scratch, "runtime home");
  const temporary = join(scratch, "runtime temporary");
  cpSync(join(resolve(artifact), "haskell"), release, { recursive: true, verbatimSymlinks: true });
  for (const directory of [cwd, home, temporary]) mkdirSync(directory);
  const windows = process.platform === "win32";
  const systemRoot = windows
    ? Object.entries(process.env).find(([key]) => key.toLowerCase() === "systemroot")?.[1]
    : undefined;
  if (windows && !systemRoot) throw new Error("The Windows release verifier requires SystemRoot.");
  const env = {
    PATH: (systemRoot ? [join(systemRoot, "System32"), systemRoot] : ["/usr/bin", "/bin"]).join(delimiter),
    HOME: home,
    TMPDIR: temporary,
    TMP: temporary,
    TEMP: temporary,
    ...(systemRoot ? { SystemRoot: systemRoot, WINDIR: systemRoot, USERPROFILE: home } : {}),
  };
  const name = windows ? "workbench-count.exe" : "workbench-count";
  const executable = join(release, "bin", name);
  for (const [args, code, stdout, stderr] of [
    [["one two three"], 0, '{"words":3}\n', ""],
    [[""], 0, '{"words":0}\n', ""],
    [[], 1, "", "usage: workbench-count TEXT\n"],
  ]) {
    const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 30_000 });
    if (result.error) throw result.error;
    assert.equal(result.status, code, result.stderr);
    assert.equal(result.stdout.replaceAll("\r\n", "\n"), stdout);
    assert.equal(result.stderr.replaceAll("\r\n", "\n"), stderr);
  }
  console.log("Verified the relocated Haskell executable from a separate working directory.");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
