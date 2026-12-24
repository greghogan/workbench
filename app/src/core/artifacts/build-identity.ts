import { compactDigest } from "../runtime/compact-digest.js";
import { existsSync, lstatSync } from "node:fs";
import { isAbsolute, join, sep, win32 } from "node:path";
import { ownedPath, relativePath } from "../runtime/paths.js";
import { readText } from "../runtime/files.js";
import type { CheckEnvironment } from "../execution/environments/environments.js";

export const buildReceipt = ".workbench-build.json";
export interface BuildIdentity {
  checkout: string;
  root: string;
  environment: CheckEnvironment;
  fingerprint: string;
  localCI?: { image: string; target: string };
}

export type BuildCacheKind = "builds" | "dependencies" | "checks" | "logs";
export const latestCheckResult = "latest-result";
export const buildReceipts: Record<BuildCacheKind, string> = {
  builds: buildReceipt,
  dependencies: ".workbench-dependencies.json",
  checks: ".workbench-check-result.json",
  logs: ".workbench-check-logs.json",
};
export const ownerScope = (identity: BuildIdentity) =>
  [identity.root, identity.localCI?.image ?? null, identity.localCI?.target ?? null] as const;

/** All environments and generations of one owner use the same build lock. */
export const buildOwnerKey = (identity: BuildIdentity): string =>
  JSON.stringify([identity.checkout, ...ownerScope(identity)]);

/** Receipts are untrusted cache input; validate before using them to select cleanup paths or locks. */
export function readBuildIdentity(directory: string, filename: string): BuildIdentity {
  const receipt = ownedPath(directory, filename);
  if (!existsSync(receipt) || !lstatSync(receipt).isFile()) throw new Error(`${directory}: unowned build directory`);
  const value = JSON.parse(readText(receipt)) as BuildIdentity | null;
  if (
    !value ||
    typeof value.checkout !== "string" ||
    !(isAbsolute(value.checkout) || win32.isAbsolute(value.checkout)) ||
    typeof value.root !== "string" ||
    !["native", "guix", "nix", "nix-docker", "devcontainer"].includes(value.environment) ||
    typeof value.fingerprint !== "string" ||
    !/^[a-f0-9]{24}$/.test(value.fingerprint)
  )
    throw new Error(`${receipt}: invalid build ownership`);
  relativePath(value.root.split(sep).join("/"), receipt, true);
  const localCI: unknown = value.localCI;
  if (
    localCI !== undefined &&
    (typeof localCI !== "object" ||
      localCI === null ||
      !("image" in localCI) ||
      typeof localCI.image !== "string" ||
      !localCI.image.length ||
      !("target" in localCI) ||
      typeof localCI.target !== "string" ||
      !localCI.target.length)
  )
    throw new Error(`${receipt}: invalid local CI ownership`);
  return value;
}

export function buildStorageRoots(storageRoot: string, identity: Pick<BuildIdentity, "checkout" | "root">) {
  const suffix = `${compactDigest(identity.checkout)}/${compactDigest(identity.root)}`;
  return {
    roots: ownedPath(join(storageRoot, "builds"), suffix),
    dependencyRoots: ownedPath(join(storageRoot, "dependencies"), suffix),
    checkRoots: ownedPath(join(storageRoot, "check-results"), suffix),
  };
}
