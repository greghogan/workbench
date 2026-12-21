import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [language, artifact = process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR] =
  process.argv.slice(2);
if ((language !== "lua" && language !== "kotlin" && language !== "elixir") || !artifact)
  throw new Error("Select a Lua, Kotlin, or Elixir release artifact");

const directory = resolve(artifact);
const windowsBatch = language !== "kotlin" && process.platform === "win32";

function launcher(words: readonly string[]): [string, ...string[]] {
  if (language === "kotlin") return ["java", "-jar", join(directory, "count/count.jar"), ...words];
  const [path, args] =
    language === "elixir"
      ? ([
          join(directory, "elixir/release/bin/workbench_count" + (windowsBatch ? ".bat" : "")),
          ["eval", "WorkbenchCount.main(IO.read(:stdio, :eof))"],
        ] as const)
      : ([join(directory, "lua/bin/workbench-count" + (windowsBatch ? ".cmd" : "")), words] as const);
  if (!windowsBatch) return [path, ...args];
  const arguments_ = args.map((word) => '"' + word + '"').join(" ");
  return ["cmd.exe", "/d", "/s", "/c", `""${path}" ${arguments_}"`];
}

const temporary = mkdtempSync(join(tmpdir(), "workbench word count-"));
try {
  for (const [words, count] of [
    [["one two", "three"], "3"],
    [[""], "0"],
  ] as const) {
    const [command, ...args] = launcher(words);
    const output: SpawnSyncReturns<string> = spawnSync(command, args, {
      cwd: temporary,
      encoding: "utf8",
      ...(language === "elixir" ? { input: words.join(" ") + "\n" } : {}),
      timeout: 30_000,
      windowsVerbatimArguments: windowsBatch,
    });
    if (output.error) throw output.error;
    assert.equal(output.status, 0, output.stderr);
    const expected: string = language === "elixir" ? JSON.stringify({ words: Number(count) }) : count;
    assert.equal(output.stdout.trim(), expected);
  }
  console.log(`Verified the packaged ${language} command from a separate directory.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
