import MarkdownIt from "markdown-it";
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { readText } from "../runtime/files.js";

/** Console fences are executable contracts: one shell command and its complete stdout. */
export function checkDocExamples(file: string, env = process.env): void {
  const path = resolve(file);
  const blocks = new MarkdownIt()
    .parse(readText(path), {})
    .filter((token) => token.type === "fence" && token.info.trim() === "console");
  if (!blocks.length) throw new Error(`${file}: no executable console examples`);
  for (const block of blocks) {
    const newline = block.content.indexOf("\n");
    const firstLine = block.content.slice(0, newline);
    if (!firstLine.startsWith("$ ") || !firstLine.slice(2).trim())
      throw new Error(
        `${file}: expected a $ command at the start of the console example on line ${String((block.map?.[0] ?? 0) + 1)}`,
      );
    const command = firstLine.slice(2);
    const expected = block.content.slice(newline + 1);
    const result = spawnSync("sh", ["-eu", "-c", command], {
      cwd: dirname(path),
      env,
      encoding: "utf8",
    });
    if (result.error || result.status !== 0 || result.stderr || result.stdout.replaceAll("\r\n", "\n") !== expected)
      throw new Error(
        `${file}: example failed: ${command}\n${result.error ?? ""}${result.stderr}\nExpected stdout:\n${expected}Actual stdout:\n${result.stdout}`,
      );
  }
  console.log(`Verified ${String(blocks.length)} console examples in ${file}.`);
}
