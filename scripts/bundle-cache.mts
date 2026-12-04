import { createHash } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { InvalidInput } from "../app/src/core/runtime/input-errors.ts";
import { bundleInputDigest } from "../app/src/core/distribution/bundle-inputs.mts";
export { bundleInputDigest, toolingInputDigest } from "../app/src/core/distribution/bundle-inputs.mts";
import { bundleBuildReceipt, bundleEntries } from "../app/src/core/distribution/bundle-layout.mts";

import {
  maximumBundleBytes,
  parseBundleReceipt,
  type BundleReceipt,
} from "../app/src/core/distribution/bundle-receipt.mts";

export { bundleBuildReceipt as bundleCacheFile };
const bundleCacheFile = bundleBuildReceipt;
export const developmentToolingReceipt = "bundle/.workbench-tooling.json";
// Git-installed npm packages ship sources and the server verifies their bundles at startup.
const bundleIgnore = ".workbench-tooling.json\n";
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export function saveBundleCache(
  root: string,
  inputs: string,
  outputs: readonly { path: string; contents: Uint8Array }[],
): void {
  if (bundleInputDigest(root) !== inputs)
    throw new Error("Source changed during bundle construction; rebuild with stable inputs");
  const receipt: BundleReceipt = {
    version: 1,
    inputs,
    outputs: Object.fromEntries(outputs.map((file) => [file.path, digest(file.contents)])),
  };
  writeAtomic(join(root, bundleCacheFile), JSON.stringify(receipt) + "\n");
  writeAtomic(join(root, "bundle/.npmignore"), bundleIgnore);
}

/** Read complete, verified bundle bytes for the requested checkout. */
export function readPreparedBundles(
  source: string,
  receiptFile = bundleCacheFile,
  destinationInputs = () => bundleInputDigest(source),
  expectedReceiptDigest?: string,
) {
  let value: unknown;
  try {
    const path = join(source, receiptFile);
    const bytes = readBoundedFile(path, 65536, "bundle build receipt");
    if (expectedReceiptDigest !== undefined && digest(bytes) !== expectedReceiptDigest) return undefined;
    value = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (
      error instanceof SyntaxError ||
      error instanceof InvalidInput ||
      (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(error.code)))
    )
      return undefined;
    throw error;
  }
  const receipt = parseBundleReceipt(value);
  if (!receipt) return undefined;
  const entries = Object.entries(receipt.outputs);
  const files: { path: string; bytes: Buffer }[] = [];
  let total = 0;
  for (const [path, expected] of entries) {
    try {
      const limit = Math.min(maximumBundleBytes, 64 * 1024 * 1024 - total);
      const bytes = readBoundedFile(join(source, path), limit, "bundle output");
      total += bytes.length;
      if (digest(bytes) !== expected) return undefined;
      files.push({ path, bytes });
    } catch (error) {
      if (
        error instanceof InvalidInput ||
        (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "ELOOP"].includes(String(error.code)))
      )
        return undefined;
      throw error;
    }
  }
  if (destinationInputs() !== receipt.inputs) return undefined;
  const obsolete = bundleEntries.flatMap((name) =>
    ["br", "gz", "zst"]
      .map((suffix) => `bundle/${name}.cjs.${suffix}`)
      .filter((path) => !Object.hasOwn(receipt.outputs, path)),
  );
  return { value: receipt, files, obsolete };
}

/** Reuse only complete, intact outputs for identical source and build inputs. */
export function reuseBundles(
  source: string,
  destination = source,
  {
    receiptFile = bundleCacheFile,
    destinationInputs = () => bundleInputDigest(destination),
    expectedReceiptDigest,
  }: { receiptFile?: string; destinationInputs?: () => string; expectedReceiptDigest?: string } = {},
): boolean {
  const prepared = readPreparedBundles(source, receiptFile, destinationInputs, expectedReceiptDigest);
  if (!prepared) return false;
  const { value, files, obsolete } = prepared;
  if (destination === source && obsolete.some((path) => existsSync(join(destination, path)))) return false;
  if (destination !== source) {
    for (const { path, bytes } of files) writeAtomic(join(destination, path), bytes);
    for (const path of obsolete) rmSync(join(destination, path), { force: true });
    writeAtomic(join(destination, bundleCacheFile), JSON.stringify(value) + "\n");
    writeAtomic(join(destination, "bundle/.npmignore"), bundleIgnore);
  }
  return true;
}
