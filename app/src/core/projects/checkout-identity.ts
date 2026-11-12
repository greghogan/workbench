import { lstatSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { localIdentityPattern, publishLocalIdentity, readLocalIdentity } from "../git/local-identity.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { InvalidInput } from "../runtime/input-errors.js";

export type CheckoutId = string & { readonly __checkoutId: unique symbol };

export function isCheckoutId(value: unknown): value is CheckoutId {
  return typeof value === "string" && localIdentityPattern.test(value);
}

export function checkoutMetadataDirectory(root: string): string | undefined {
  const path = join(root, ".git");
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return undefined;
  if (entry.isDirectory()) return realpathSync.native(path);
  const pointer = /^gitdir: ([^\0\r\n]+)\r?\n?$/.exec(readBoundedFile(path, 8192, "Git worktree pointer").toString());
  if (!pointer?.[1]) throw new InvalidInput(`${path}: invalid Git worktree pointer`);
  return realpathSync.native(resolve(root, pointer[1]));
}

export function checkoutRegistrationPath(root: string): string | undefined {
  const directory = checkoutMetadataDirectory(root);
  return directory && join(directory, "workbench", "registration");
}

export function readCheckoutIdentity(path: string): CheckoutId | undefined {
  const saved = readLocalIdentity(path);
  if (saved === undefined) return undefined;
  const id = saved.slice(0, -1);
  if (!saved.endsWith("\n") || !isCheckoutId(id)) throw new InvalidInput(`${path}: invalid checkout identity`);
  return id;
}

export function readCheckoutId(root: string): CheckoutId | undefined {
  const path = checkoutRegistrationPath(root);
  return path ? readCheckoutIdentity(path) : undefined;
}

export function ensureCheckoutIdentity(path: string, registeredBeforeGit?: string): CheckoutId {
  const saved = readCheckoutIdentity(path);
  if (saved) return saved;
  publishLocalIdentity(path, registeredBeforeGit);
  const created = readCheckoutIdentity(path);
  if (!created) throw new InvalidInput(`${path}: missing checkout identity after publication`);
  return created;
}
