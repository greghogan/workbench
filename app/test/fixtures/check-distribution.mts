import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { distribution } from "./adoption.mjs";

let runtime: string | undefined;
afterAll(() => {
  if (runtime) rmSync(runtime, { recursive: true, force: true });
});

/** A test file shares the executable bytes while each case owns its project, receipts, and index. */
export function checkDistribution(): string {
  if (runtime) return runtime;
  const path = mkdtempSync(join(tmpdir(), "workbench-check-runtime-"));
  try {
    for (const entry of [
      ".githooks",
      ".node-version",
      ".tool-versions",
      "Makefile",
      "bin",
      "bundle",
      "languages",
      "app/resources",
    ])
      cpSync(join(distribution, entry), join(path, entry), { recursive: true });
    runtime = path;
    return runtime;
  } catch (error) {
    rmSync(path, { recursive: true, force: true });
    throw error;
  }
}
