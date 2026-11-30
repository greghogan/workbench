import { fileMetadata } from "../runtime/file-identity.js";
import { readArchiveIndex } from "./archive-store.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { readdirSync } from "node:fs";
import { extname } from "node:path";
import { ownedPath, inspectOwnedPath } from "../runtime/paths.js";
import type { BrowserRecord } from "./record-service.js";

export function supportingFiles(
  record: Pick<BrowserRecord, "type" | "path" | "directory" | "archive">,
  observe?: (path: string) => void,
  inspect = fileMetadata,
): { path: string; size: number }[] {
  if (record.type === "CHARTER") return [];
  const base = record.path.slice(0, -extname(record.path).length);
  if (record.archive) {
    const archive = readArchiveIndex(record.archive.repository, record.archive.revision);
    const prefix = record.archive.path.slice(0, -extname(record.archive.path).length) + "/";
    const files = [...archive.files.keys()]
      .filter((path) => path.startsWith(prefix))
      .map((path) => ({ path, size: archive.sizes.get(path) ?? 0 }));
    if (files.length > 1000) throw new InvalidInput("supporting file list exceeds 1000 entries");
    return files;
  }
  const files: { path: string; size: number }[] = [];
  const walk = (path: string) => {
    const absolute = inspectOwnedPath(record.directory, path, inspect);
    observe?.(absolute);
    const stat = inspect(absolute);
    if (!stat) return;
    if (files.length >= 1000) throw new Error("supporting file list exceeds 1000 entries");
    if (stat.isDirectory()) for (const name of readdirSync(ownedPath(record.directory, path))) walk(`${path}/${name}`);
    else if (stat.isFile()) files.push({ path, size: stat.size });
    else throw new Error("unsupported supporting file");
  };
  walk(base);
  return files;
}
