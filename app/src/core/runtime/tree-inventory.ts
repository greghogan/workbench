import { lstat, readdir, readlink, realpath } from "node:fs/promises";
import { join, isAbsolute, relative, resolve, sep } from "node:path";

export class InvalidInventoryEntry extends Error {}
interface InventoryEntry {
  path: string;
  name: string;
  file?: { size: number; mode: number };
  link?: string;
}

/** Stable traversal order is part of both the dependency receipt and the external runtime digest.
 * Do not follow a linked directory or accept a special file as a dependency. */
export async function* regularTree(
  directory: string,
  signal?: AbortSignal,
  links: "reject" | "internal" = "reject",
): AsyncGenerator<InventoryEntry> {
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
      else if (stat.isSymbolicLink() && links === "internal") {
        // The link spelling is inventoried, never traversed. Its target must also occur in this tree.
        const link = await readlink(path);
        const destination = relative(resolve(directory), resolve(base, link));
        if (isAbsolute(link) || isAbsolute(destination) || destination === ".." || destination.startsWith(".." + sep))
          throw new InvalidInventoryEntry("Linked dependency leaves its installation: " + path);
        const resolved = relative(await realpath(directory), await realpath(path));
        if (isAbsolute(resolved) || resolved === ".." || resolved.startsWith(".." + sep))
          throw new InvalidInventoryEntry("Resolved dependency leaves its installation: " + path);
        yield { path, name, link };
      } else throw new InvalidInventoryEntry("Unexpected entry in verified tree (uncertain file type): " + path);
    }
  }
  yield* visit(directory, "");
}
