import { parsePreparedReceipt } from "./prepared-receipt.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { createHash } from "node:crypto";
import { realpathSync, lstatSync, mkdirSync } from "node:fs";
import { regularTree, InvalidInventoryEntry } from "../runtime/tree-inventory.js";
import { createCacheScratch, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { stageOwnedCacheTree, withCacheWriter, type CachePublisher } from "../storage/cache-operations.js";
import { dirname, join } from "node:path";
import { hashFileAsync, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";

export type Verification = "shape" | "content";

/** Registered build generations own their prepared trees. Standalone preparation has a shared fallback. */
export function preparedPackageDirectory(manager: string, identity: string, env: NodeJS.ProcessEnv) {
  const cache = env.WORKBENCH_CACHE_HOME ?? userDirectory("cache");
  // Prepared containers use the same package-cache mount for connected acquisition and offline execution.
  const storage =
    env.WORKBENCH_PREPARED === "1"
      ? cache
      : (env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR ?? env.WORKBENCH_STORAGE_ROOT ?? cache);
  return ownedPath(storage, `package-managers/${manager}/${identity}`);
}

/** Multiple launcher names can point at a single binary. Never cache probes across executions. */
export async function toolFingerprints(paths: readonly string[], signal?: AbortSignal) {
  const digests = new Map<string, string>();
  const fingerprints: string[][] = [];
  for (const path of paths) {
    signal?.throwIfAborted();
    const executable = realpathSync(path);
    const digest = digests.get(executable) ?? (await hashFileAsync(executable, signal));
    digests.set(executable, digest);
    fingerprints.push([executable, digest]);
  }
  return fingerprints;
}

/** Trust the checked mount only after verification at scope creation. Unscoped roles may see mutable state. */
export async function requirePreparedInput(
  label: string,
  receipt: string,
  tree: string,
  identity: string,
  signal?: AbortSignal,
) {
  if (!(await preparedTreeReady(receipt, tree, identity, "content", signal)))
    throw new Error(label + " missing or damaged; run workbench prepare for this root");
}

type Links = "reject" | "internal";
async function inventory(directory: string, verification: Verification, signal?: AbortSignal, links: Links = "reject") {
  const shape = createHash("sha256"),
    content = createHash("sha256");
  for await (const { path, name, file, link } of regularTree(directory, signal, links)) {
    if (link !== undefined) shape.update(JSON.stringify([name, "link", link]));
    else if (!file) shape.update(JSON.stringify([name, "directory"]));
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
  links: Links = "reject",
) {
  const { shape, content } = await inventory(directory, "content", signal, links);
  signal?.throwIfAborted();
  writeAtomic(path, `${identity}\n${shape}\n${content}\n`, 0o600, () => signal?.throwIfAborted());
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
  policy: { mount: "verified" } | { verify: Verification; links?: Links },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if ("mount" in policy) return Boolean(preparedReceipt(receipt, directory, identity));
  return preparedTreeReady(receipt, directory, identity, policy.verify, signal, policy.links);
}

export async function preparedTreeReady(
  path: string,
  directory: string,
  identity: string,
  verification: Verification,
  signal?: AbortSignal,
  links: Links = "reject",
) {
  signal?.throwIfAborted();
  const proof = preparedReceipt(path, directory, identity);
  if (!proof) return false;
  try {
    const actual = await inventory(directory, verification, signal, links);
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
