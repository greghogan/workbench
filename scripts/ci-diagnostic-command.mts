import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { DiagnosticCapture, retainDiagnosticStream } from "../app/src/core/diagnostics/diagnostic-text.mjs";
import { runOwnedChild } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import type { ProcessLock } from "../app/src/core/storage/process-lock.js";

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
