import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { DiagnosticCapture, retainDiagnosticStream } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { runOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { isMainScript } from "./script-entry.mts";
import { required } from "../app/src/core/runtime/values.mjs";
import type { ProcessLock } from "../app/src/core/storage/process-lock.js";

import { diagnosticFiles } from "./ci-diagnostic-groups.mts";

/** Keep the job log live and save a bounded, redacted head and tail as a downloadable artifact. */
export async function runDiagnosticTests(
  command: string,
  args: string[],
  reports: string,
  signal: AbortSignal,
  options: { env?: NodeJS.ProcessEnv; owner?: ProcessLock; label?: string } = {},
) {
  mkdirSync(reports, { recursive: true });
  const logs: Promise<{ error: unknown } | undefined>[] = [];
  const result = await runOwnedChild(command, args, {
    cwd: process.cwd(),
    env: options.env ?? process.env,
    signal,
    ...(options.owner ? { owner: options.owner, stopDescendantsOnExit: true } : {}),
    output(stdout, stderr) {
      for (const [name, source, terminal] of [
        ["stdout", stdout, process.stdout],
        ["stderr", stderr, process.stderr],
      ] as const) {
        const excerpt = new DiagnosticCapture();
        const output = new Writable({
          write(bytes: Buffer, _encoding, done) {
            excerpt.add(bytes);
            terminal.write(bytes, done);
          },
        });
        const log = retainDiagnosticStream(source, output).then(async () => {
          output.end();
          await finished(output, { cleanup: true });
          writeFileSync(join(reports, `test-${name}.log`), excerpt.text());
        });
        // Retain a streaming error until the child outcome is available.
        logs.push(
          log.then(
            () => undefined,
            (error: unknown) => ({ error }),
          ),
        );
      }
    },
  });
  const capture = await Promise.all(logs);
  const failure = processFailure(options.label ?? "Focused Vitest run", result);
  if (failure) throw failure;
  for (const log of capture) if (log) throw log.error;
}

async function run(group: string, target: string, expectedNode: string, reports: string) {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  if (`${os}-${process.arch}` !== target || process.versions.node !== expectedNode)
    throw new Error(
      `Expected ${target} with Node ${expectedNode}, got ${os}-${process.arch} with ${process.versions.node}`,
    );
  const files = diagnosticFiles(group, target);
  mkdirSync(reports, { recursive: true });
  const report = join(reports, "tests.json");
  const cancellation = processCancellation();
  const started = performance.now();
  try {
    await runDiagnosticTests(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--configLoader", "native", "--outputFile", report, ...files],
      reports,
      cancellation.signal,
    );
    const { numPassedTests } = JSON.parse(readFileSync(report, "utf8")) as { numPassedTests?: number };
    if (!numPassedTests) throw new Error("Focused Vitest run executed zero tests");
  } finally {
    cancellation.close();
    writeFileSync(
      join(reports, "test-time.json"),
      JSON.stringify({ milliseconds: performance.now() - started }) + "\n",
    );
  }
}

if (isMainScript(import.meta.url)) {
  try {
    await run(
      required(process.argv[2], "Missing diagnostic group"),
      required(process.argv[3], "Missing diagnostic target"),
      required(process.argv[4], "Missing Node pin"),
      required(process.argv[5], "Missing diagnostic report directory"),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Focused tests failed");
    process.exitCode = 1;
  }
}
