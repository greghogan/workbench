import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../../../runtime/file-reads.js";
import { writeAtomic } from "../../../runtime/file-publication.mjs";
import { userDirectory } from "../../../storage/storage.js";

export function guixChannelDigest(channels: string): string {
  return createHash("sha256")
    .update(readBoundedFile(channels, 1024 * 1024, "Guix channels"))
    .digest("hex");
}

function receipt(digest: string) {
  const directory = join(userDirectory("cache"), "guix-managers");
  return { directory, path: join(directory, `${process.arch}-${digest}.json`) };
}

function manager(profile: string): string | undefined {
  if (!/^\/gnu\/store\/[a-z0-9]{32}-[^/]+$/.test(profile)) return;
  const executable = join(profile, "bin", "guix");
  return existsSync(executable) && realpathSync(profile) === profile ? executable : undefined;
}

/** The system store supplies immutable profile bytes; a pruned profile simply needs re-realization. */
export function cachedGuixManager(channels: string): string | undefined {
  const { path } = receipt(guixChannelDigest(channels));
  if (!existsSync(path)) return;
  const value: unknown = JSON.parse(readBoundedFile(path, 8192, "Guix manager receipt").toString());
  if (typeof value !== "string") throw new Error("Invalid Guix manager receipt");
  return manager(value);
}

export function recordGuixManager(channels: string, digest: string, profile: string): void {
  if (guixChannelDigest(channels) !== digest) throw new Error("Guix channels changed during preparation");
  const realized = realpathSync(profile);
  if (!manager(realized)) return;
  const { directory, path } = receipt(digest);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeAtomic(path, JSON.stringify(realized) + "\n", 0o600);
}
