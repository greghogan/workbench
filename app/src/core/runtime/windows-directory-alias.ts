import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { createOwnedScratch } from "./owned-scratch.mjs";

/** Use a junction for a qualified Windows tool only when it gives the directory a shorter spelling. */
export async function createWindowsDirectoryAlias(target: string, pathBudget: number) {
  const original = resolve(target);
  if (process.platform !== "win32" || original.length <= pathBudget) return;
  const scratch = createOwnedScratch(tmpdir(), "wbj");
  const path = join(scratch.directory, "d");
  if (path.length > pathBudget) {
    await settleCleanup(
      [scratch.release],
      new Error(
        `Cannot give the Windows tool a working directory within ${String(pathBudget)} characters: ${original}`,
      ),
    );
    return;
  }
  try {
    symlinkSync(original, path, "junction");
    diagnostic(
      LogLevel.Debug,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Prepared,
      { source: original, junction: path, sourceLength: original.length, junctionLength: path.length },
      undefined,
      "Shortened Windows tool directory",
    );
    return { ...scratch, path };
  } catch (error) {
    await settleCleanup([scratch.release], error);
    throw error;
  }
}
