import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, test } from "vitest";
import { checkWindowsCommand, execute } from "../../../src/core/toolchains/tool-execution.ts";

test("native execution needs no shell and preserves literal arguments", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-tool-execution-")));
  try {
    const script = join(root, "tool space 雪.mjs"),
      args = ["writer's notes", "", 'a "quote"', "C:\\trailing path\\", "$HOME;$(false)"];
    writeFileSync(script, "console.log(JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}));\n");
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => name.toUpperCase() !== "PATH"),
    );
    const result = execute(basename(process.execPath).replace(/\.exe$/i, ""), [script, ...args], {
      cwd: root,
      env: { ...environment, PATH: dirname(process.execPath) },
      capture: true,
    });
    expect(JSON.parse(result)).toEqual({ args, cwd: root });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows command budgets count quoted backslashes, astral characters and the final NUL", () => {
  expect(() => {
    checkWindowsCommand(["x", "a".repeat(32764)]);
  }).not.toThrow();
  expect(() => {
    checkWindowsCommand(["x", "a".repeat(32765)]);
  }).toThrow(/32767/);
  expect(() => {
    checkWindowsCommand(["x", "🙂".repeat(16383)]);
  }).toThrow(/32767/);
  expect(() => {
    checkWindowsCommand(["x", " " + "a".repeat(32760) + "\\"]);
  }).toThrow(/32767/);
});
