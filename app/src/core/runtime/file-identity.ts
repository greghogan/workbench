import { lstatSync, statSync } from "node:fs";
export const fileMetadata = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** A read-only pass may share metadata. Reads that open a file and the final
 * consistency check still inspect the actual filesystem. */
export function metadataObservation() {
  const entries = new Map<string, ReturnType<typeof fileMetadata>>();
  return (path: string) => {
    if (!entries.has(path)) entries.set(path, fileMetadata(path));
    return entries.get(path);
  };
}

export function inputStamp(path: string, inspect = fileMetadata): string {
  try {
    const stat = inspect(path);
    if (!stat) return "missing";
    const target = stat.isSymbolicLink() ? statSync(path, { throwIfNoEntry: false }) : undefined;
    return JSON.stringify([
      stat.ino,
      stat.size,
      stat.mtimeMs,
      stat.ctimeMs,
      ...(target ? [target.ino, target.size, target.mtimeMs, target.ctimeMs] : []),
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || (error as NodeJS.ErrnoException).code === "ENOTDIR")
      return "missing";
    throw error;
  }
}
