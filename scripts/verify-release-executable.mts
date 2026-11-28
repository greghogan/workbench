import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/** Run a relocated executable without access to neighboring build products.
 * The project supplies the invocations and checks their results. */
export async function verifyReleaseExecutable(
  source: string,
  verify: (run: (args: readonly string[]) => string) => void | Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "workbench-release-check-"));
  try {
    const executable = join(directory, basename(source));
    copyFileSync(source, executable);
    await verify((args) => {
      const result = spawnSync(executable, args, { cwd: directory, encoding: "utf8" });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        const reason = result.signal ?? "exit " + String(result.status);
        throw new Error(`${basename(source)} release check failed (${reason}): ${result.stderr.trim()}`);
      }
      return result.stdout;
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
