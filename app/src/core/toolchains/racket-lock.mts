import { readFileSync } from "node:fs";
import { join } from "node:path";
import { record, records, string, strings } from "../runtime/values.mjs";

export const racketLockFile = "racket.lock.json";
export const racketInputs = ["info.rkt", racketLockFile];

interface RacketPackage {
  name: string;
  url: string;
  sha256: string;
  catalogChecksum: string;
  format: "tar" | "zip";
  platforms?: string[];
  subdirectory?: string;
}

export function readRacketLock(root: string): RacketPackage[] {
  const context = `${racketLockFile}: invalid locked Racket package`;
  const lock = record(JSON.parse(readFileSync(join(root, racketLockFile), "utf8")), context);
  if (lock.schema_version !== 1) throw new Error(`${racketLockFile}: unsupported schema version`);
  const names = new Set<string>();
  return records(lock.packages, context).map((entry) => {
    const name = string(entry.name, context);
    const url = string(entry.url, context);
    const sha256 = string(entry.sha256, context);
    const revision = string(entry.revision, context);
    const catalog = string(entry.catalog, context);
    const checksum = string(entry.catalog_checksum, context);
    const format = entry.format;
    const platforms = entry.platforms === undefined ? undefined : strings(entry.platforms, context);
    const subdirectory = entry.subdirectory === undefined ? undefined : string(entry.subdirectory, context);
    if (
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name) ||
      names.has(name.toLowerCase()) ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      !revision ||
      new URL(url).protocol !== "https:" ||
      new URL(catalog).protocol !== "https:" ||
      !/^[a-f0-9]{40}$/.test(checksum) ||
      (format !== "zip" && format !== "tar")
    )
      throw new Error(`${context}: ${name}`);
    names.add(name.toLowerCase());
    return {
      name,
      url,
      sha256,
      catalogChecksum: checksum,
      format,
      ...(platforms ? { platforms } : {}),
      ...(subdirectory ? { subdirectory } : {}),
    };
  });
}

export function racketArchiveDestination({ name, format }: RacketPackage) {
  return `racket/${name}.${format === "zip" ? "zip" : "tar.gz"}`;
}
