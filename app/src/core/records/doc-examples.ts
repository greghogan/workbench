import MarkdownIt from "markdown-it";
import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import type { ProcessLock } from "../storage/process-lock.js";
import { dirname, resolve } from "node:path";
import { readText } from "../runtime/files.js";

/** Console fences are executable contracts: one shell command and its complete stdout. */
export async function checkDocExamples(
  file: string,
  options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; owner?: ProcessLock } = {},
): Promise<void> {
  const cancellation = processCancellation();
  try {
    await runExamples(file, options.env ?? process.env, options.signal ?? cancellation.signal, options.owner);
  } finally {
    cancellation.close();
  }
}

async function runExamples(file: string, env: NodeJS.ProcessEnv, signal: AbortSignal, owner?: ProcessLock) {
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
    const result = await captureOwnedChild(
      "sh",
      ["-eu", "-c", command],
      {
        cwd: dirname(path),
        env,
        signal,
        stopDescendantsOnExit: true,
        ...(owner ? { owner } : {}),
      },
      1024 * 1024,
    );
    signal.throwIfAborted();
    if (
      result.error ||
      result.status !== 0 ||
      result.descendantsActive ||
      result.stderr ||
      result.stdout.replaceAll("\r\n", "\n") !== expected
    )
      throw new Error(
        `${file}: example failed: ${command}\n${result.error ?? ""}${result.stderr}\nExpected stdout:\n${expected}Actual stdout:\n${result.stdout}`,
      );
  }
  console.log(`Verified ${String(blocks.length)} console examples in ${file}.`);
}
