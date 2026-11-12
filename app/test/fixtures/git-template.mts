import { constants, cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/** Seed only path-independent history. Each test owns even its Git objects and config. */
export function repositoryTemplate() {
  const seeds = new Map<string, string>();
  afterAll(() => {
    for (const path of seeds.values()) rmSync(path, { recursive: true, force: true });
    seeds.clear();
  });
  return (destination: string, format: string | undefined, initialize: (directory: string) => void) => {
    const key = format ?? "default";
    let seed = seeds.get(key);
    if (!seed) {
      seed = mkdtempSync(join(tmpdir(), "workbench-git-template-"));
      try {
        initialize(seed);
      } catch (error) {
        rmSync(seed, { recursive: true, force: true });
        throw error;
      }
      seeds.set(key, seed);
    }
    cpSync(seed, destination, {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      verbatimSymlinks: true,
      // Use Node's per-entry copy. The native recursive copy can lose destination directories on container overlays.
      filter: () => true,
    });
  };
}
