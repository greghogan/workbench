import assert from "node:assert/strict";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { constants, cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [language, artifact = process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR] =
  process.argv.slice(2);
if ((language !== "lua" && language !== "kotlin" && language !== "elixir" && language !== "racket") || !artifact)
  throw new Error("Select a Lua, Kotlin, Elixir, or Racket release artifact");

const source = resolve(artifact);
const windows = process.platform === "win32";
const windowsBatch = (language === "lua" || language === "elixir") && windows;
const payload = language === "kotlin" ? "count" : language;

function launcher(directory: string, words: readonly string[]): [string, ...string[]] {
  if (language === "racket")
    return [join(directory, "racket", windows ? "workbench-count.exe" : "bin/workbench-count"), words.join(" ")];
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
  const relocated = join(temporary, "relocated release"),
    cwd = join(temporary, "working directory");
  mkdirSync(cwd);
  cpSync(join(source, payload), join(relocated, payload), {
    recursive: true,
    mode: constants.COPYFILE_FICLONE,
    verbatimSymlinks: true,
  });
  const system = process.env.SystemRoot;
  const env = {
    PATH: language === "kotlin" ? process.env.PATH : windows && system ? join(system, "System32") : "/usr/bin:/bin",
    ...(windows ? { SystemRoot: system, USERPROFILE: cwd, TMP: cwd, TEMP: cwd } : { HOME: cwd, TMPDIR: cwd }),
  };
  for (const [words, count] of [
    [["one two", "three"], "3"],
    [[""], "0"],
  ] as const) {
    const [command, ...args] = launcher(relocated, words);
    const output: SpawnSyncReturns<string> = spawnSync(command, args, {
      cwd,
      env,
      encoding: "utf8",
      ...(language === "elixir" ? { input: words.join(" ") + "\n" } : {}),
      timeout: 30_000,
      windowsVerbatimArguments: windowsBatch,
    });
    if (output.error) throw output.error;
    assert.equal(output.status, 0, output.stderr);
    const expected: string =
      language === "elixir" || language === "racket" ? JSON.stringify({ words: Number(count) }) : count;
    assert.equal(output.stdout.trim(), expected);
  }
  console.log(`Verified the packaged ${language} command from a separate directory.`);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
