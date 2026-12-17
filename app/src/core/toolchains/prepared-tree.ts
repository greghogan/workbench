import { parsePreparedReceipt } from "./prepared-receipt.js";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { regularTree, InvalidInventoryEntry } from "../runtime/tree-inventory.js";
import { createCacheScratch, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { cacheScratchRoot } from "../storage/storage.js";
import { stageOwnedCacheTree, withCacheWriter, type CachePublisher } from "../storage/cache-operations.js";
import { dirname, join } from "node:path";
import { hashFileAsync, readBoundedFile } from "../runtime/file-reads.js";

export type Verification = "shape" | "content";

async function inventory(directory: string, verification: Verification, signal?: AbortSignal) {
  const shape = createHash("sha256"),
    content = createHash("sha256");
  for await (const { path, name, file } of regularTree(directory, signal)) {
    if (!file) shape.update(JSON.stringify([name, "directory"]));
    else {
      shape.update(JSON.stringify([name, file.size, file.mode & 0o111]));
      if (verification === "content") content.update(await hashFileAsync(path, signal, file.size));
    }
  }
  return { shape: shape.digest("hex"), content: content.digest("hex") };
}

export function preparedDirectory(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
    throw error;
  }
}

export async function writePreparedTreeReceipt(
  path: string,
  directory: string,
  identity: string,
  signal?: AbortSignal,
) {
  const { shape, content } = await inventory(directory, "content", signal);
  signal?.throwIfAborted();
  writeFileSync(path, `${identity}\n${shape}\n${content}\n`);
}

// A check using a previously prepared, read-only mount only needs its bound receipt.
export function preparedReceipt(path: string, directory: string, identity: string) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 256 || !preparedDirectory(directory)) return;
    return parsePreparedReceipt(readBoundedFile(path, 256, "prepared dependency receipt").toString("utf8"), identity);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
  return undefined;
}

/** Scoped roles inherit content verification from mount creation. Shape-only reuse requires
 * a manager that checks the consumed bytes itself or reconstructs its mutable package view. */
export async function verifiedInstallation(
  receipt: string,
  directory: string,
  identity: string,
  policy: { mount: "verified" } | { verify: Verification },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if ("mount" in policy) return Boolean(preparedReceipt(receipt, directory, identity));
  return preparedTreeReady(receipt, directory, identity, policy.verify, signal);
}

export async function preparedTreeReady(
  path: string,
  directory: string,
  identity: string,
  verification: Verification,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const proof = preparedReceipt(path, directory, identity);
  if (!proof) return false;
  try {
    const actual = await inventory(directory, verification, signal);
    return proof.shape === actual.shape && (verification === "shape" || proof.content === actual.content);
  } catch (error) {
    if (
      error instanceof InvalidInventoryEntry ||
      ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")
    )
      return false;
    throw error;
  }
}

/** Bind the receipt to the original bytes. A cross-device copy must reproduce them before publication. */
export async function stagePreparedTree(
  source: string,
  payload: string,
  child: string,
  receipt: string,
  identity: string,
  cache: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const proof = join(payload, receipt),
    candidate = join(payload, child);
  await writePreparedTreeReceipt(proof, source, identity, signal);
  const method = await stageOwnedCacheTree(source, candidate, cache, signal);
  if (!(await preparedTreeReady(proof, candidate, identity, method === "copy" ? "content" : "shape", signal)))
    throw new Error("The staged " + cache + " installation failed inventory verification");
  signal.throwIfAborted();
  return method;
}

/** The writer owns inspection through activation. Explicit acquisition also refreshes the offline inputs on a hit. */
export async function prepareDependencies<T>(options: {
  destination: string;
  cache: string;
  signal: AbortSignal;
  refresh: boolean;
  verifyInputs?: () => void | Promise<void>;
  ready: (level: Verification) => Promise<boolean>;
  acquire: () => Promise<T>;
  build: (inputs: T, work: OwnedScratch, publish: CachePublisher) => Promise<void>;
}) {
  const { destination, signal, cache, refresh } = options;
  const verify = async () => {
    signal.throwIfAborted();
    await options.verifyInputs?.();
    signal.throwIfAborted();
  };
  signal.throwIfAborted();
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  await withCacheWriter(
    destination,
    async (publish) => {
      // This writer starts a new use of a potentially restored installation.
      // Rehash the bytes even when the caller can skip network acquisition.
      const installed = await options.ready("content");
      if (installed && !refresh) return verify();
      signal.throwIfAborted();
      const inputs = await options.acquire();
      signal.throwIfAborted();
      if (installed) return verify();
      const work = createCacheScratch(dirname(destination), cache, cacheScratchRoot());
      let failure: unknown;
      try {
        // Preparation and cross-volume staging can take minutes. Recheck the original
        // inputs inside the publication transaction, before activating the candidate.
        await options.build(inputs, work, (stage, publication) =>
          publish(async (directory, method) => {
            const candidate = await stage?.(directory, method);
            await verify();
            return typeof candidate === "string" ? candidate : undefined;
          }, publication),
        );
      } catch (error) {
        failure = error;
      }
      await settleCleanup([work.release], failure);
    },
    { signal },
  );
}
