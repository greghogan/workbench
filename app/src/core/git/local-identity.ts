import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeNew } from "../runtime/file-publication.mjs";
import { InvalidInput } from "../runtime/input-errors.js";

export const localIdentityPattern = /^[a-f0-9]{24}$/;
export type RepositoryId = string & { readonly __repositoryId: unique symbol };

export function readLocalIdentity(path: string): string | undefined {
  try {
    return readBoundedFile(path, 4096, "local Git identity").toString();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Concurrent first users keep the identity published by the first writer. */
export function publishLocalIdentity(path: string, id = randomBytes(12).toString("hex")): void {
  try {
    writeNew(path, id + "\n", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

export const repositoryIdentityPath = (common: string): string => join(common, "workbench", "repository-id");

export function repositoryStateId(common: string): RepositoryId | undefined {
  const path = repositoryIdentityPath(common);
  const saved = readLocalIdentity(path);
  if (saved === undefined) return undefined;
  const id = saved.slice(0, -1);
  if (!saved.endsWith("\n") || !localIdentityPattern.test(id))
    throw new InvalidInput(`${path}: invalid local repository identity`);
  return id as RepositoryId;
}

export function ensureRepositoryStateId(common: string): RepositoryId {
  const existing = repositoryStateId(common);
  if (existing) return existing;
  const path = repositoryIdentityPath(common);
  publishLocalIdentity(path);
  const identity = repositoryStateId(common);
  if (!identity) throw new InvalidInput(`${path}: missing local repository identity after publication`);
  return identity;
}
