import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { withCacheLock } from "../../storage/cache-lock.js";
import { StateConflict } from "../../runtime/input-errors.js";

/** Acquisition runs in a private sibling. Only a successful, complete
 * acquisition becomes visible to concurrent offline sessions. */
export async function withCheckFixtures<T>(
  directory: string,
  environment: NodeJS.ProcessEnv,
  preparing: boolean,
  action: () => Promise<T>,
  signal?: AbortSignal,
) {
  const storage = environment.WORKBENCH_FIXTURES_DIR;
  const lock = join(directory, "fixtures.lock");
  if (!storage || !existsSync(lock)) return action();
  const input = () => {
    const bytes = readBoundedFile(lock, 1024 * 1024, "fixture lock");
    if (!bytes.length) throw new StateConflict("Empty fixture lock: " + lock);
    return createHash("sha256").update(bytes).digest("hex");
  };
  const identity = input();
  const final = join(storage, identity);
  const missing = () => new StateConflict("Fixture inputs missing or changed. Run workbench prepare for " + directory);
  async function run(path: string) {
    environment.WORKBENCH_FIXTURES_DIR = path;
    try {
      return await action();
    } finally {
      environment.WORKBENCH_FIXTURES_DIR = storage;
    }
  }
  // The storage root is prepared by Workbench. Never follow a fixture
  // generation planted as a symlink by a previous acquisition.
  const complete = () => {
    const directoryStat = lstatSync(final, { throwIfNoEntry: false });
    if (directoryStat && !directoryStat.isDirectory()) throw missing();
    return directoryStat !== undefined;
  };
  if (!preparing) {
    if (!complete()) throw missing();
    return run(final);
  }
  mkdirSync(storage, { recursive: true, mode: 0o700 });
  return withCacheLock(
    final,
    async () => {
      signal?.throwIfAborted();
      const staging = mkdtempSync(join(storage, ".prepare-"));
      try {
        const result = await run(staging);
        signal?.throwIfAborted();
        if (input() !== identity) throw missing();
        // Published sets are immutable. A repeated acquisition can verify its own
        // inputs without replacing the directory mounted in another checkout.
        if (!complete()) renameSync(staging, final);
        return result;
      } finally {
        rmSync(staging, { recursive: true, force: true });
      }
    },
    undefined,
    signal,
  );
}
