import { realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { createOwnedScratch } from "./owned-scratch.mjs";

/** Use a junction for a qualified Windows tool only when it gives the directory a shorter spelling. */
export async function createWindowsDirectoryAlias(target: string, pathBudget?: number) {
  const original = resolve(target);
  if (process.platform !== "win32" || (pathBudget !== undefined && original.length <= pathBudget)) return;
  const temporary = realpathSync.native(tmpdir());
  if (join(temporary, "wbj-XXXXXX", "d").length >= original.length && pathBudget === undefined) return;
  const scratch = createOwnedScratch(temporary, "wbj");
  const path = join(scratch.directory, "d");
  if (path.length >= original.length || (pathBudget !== undefined && path.length > pathBudget)) {
    const failure =
      pathBudget === undefined
        ? undefined
        : new Error(
            `Cannot give the Windows tool a working directory within ${String(pathBudget)} characters: ${original}`,
          );
    await settleCleanup([scratch.release], failure);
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
