import { symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { createOwnedScratch } from "./owned-scratch.mjs";

/** Give a native Windows tool a short spelling of an existing, owned directory. */
export async function createWindowsDirectoryAlias(target: string) {
  const scratch = createOwnedScratch(tmpdir(), "wbj");
  const path = join(scratch.directory, "d");
  try {
    symlinkSync(resolve(target), path, "junction");
    return { ...scratch, path };
  } catch (error) {
    await settleCleanup([scratch.release], error);
    throw error;
  }
}
