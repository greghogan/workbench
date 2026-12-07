import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

export class InvalidInventoryEntry extends Error {}
interface InventoryEntry {
  path: string;
  name: string;
  file?: { size: number; mode: number };
}

/** Stable traversal order is part of both the dependency receipt and the external runtime digest.
 * Do not follow a linked directory or accept a special file as a dependency. */
export async function* regularTree(directory: string, signal?: AbortSignal): AsyncGenerator<InventoryEntry> {
  async function* visit(base: string, prefix: string): AsyncGenerator<InventoryEntry> {
    signal?.throwIfAborted();
    const entries = await readdir(base);
    for (const entry of entries.sort()) {
      signal?.throwIfAborted();
      const path = join(base, entry),
        name = prefix + entry,
        stat = await lstat(path);
      if (stat.isDirectory()) {
        yield { path, name };
        yield* visit(path, name + "/");
      } else if (stat.isFile()) yield { path, name, file: stat };
      else throw new InvalidInventoryEntry("Unexpected entry in verified tree (uncertain file type): " + path);
    }
  }
  yield* visit(directory, "");
}
