import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [language, artifact = process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR] =
  process.argv.slice(2);
if ((language !== "lua" && language !== "kotlin") || !artifact)
  throw new Error("Select a Lua or Kotlin release artifact");

const directory = resolve(artifact);
const windowsLua = language === "lua" && process.platform === "win32";

function launcher(words: readonly string[]): [string, ...string[]] {
  if (language === "kotlin") return ["java", "-jar", join(directory, "count/count.jar"), ...words];
  if (!windowsLua) return [join(directory, "lua/bin/workbench-count"), ...words];
  const path = join(directory, "lua/bin/workbench-count.cmd");
  const arguments_ = words.map((word) => '"' + word + '"').join(" ");
  return ["cmd.exe", "/d", "/s", "/c", `""${path}" ${arguments_}"`];
}

const temporary = mkdtempSync(join(tmpdir(), "workbench word count-"));
try {
  for (const [words, count] of [
    [["one two", "three"], "3"],
    [[""], "0"],
  ] as const) {
    const [command, ...args] = launcher(words);
    const output = spawnSync(command, args, {
      cwd: temporary,
      encoding: "utf8",
      timeout: 30_000,
      windowsVerbatimArguments: windowsLua,
    });
    if (output.error) throw output.error;
    assert.equal(output.status, 0, output.stderr);
    assert.equal(output.stdout.trim(), count);
  }
  console.log(`Verified the packaged ${language} command from a separate directory.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
