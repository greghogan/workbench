import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { publicationTarget, writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { InvalidInput } from "../app/src/core/runtime/input-errors.ts";
import { toolingAdditionalSources } from "../app/src/core/distribution/tooling-artifacts.mts";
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
const roots = [
  "app/src",
  "app/test/integration/consumers",
  "app/test/fixtures/publisher-signing.mts",
  ".githooks/verify-staged.mjs",
  "scripts",
  "bin",
];
const configuration = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".npmrc",
  "tsconfig.json",
  ".node-version",
  ".prettierrc.json",
  "workbench/config.toml",
];

/** Canonical sources and build inputs identify disposable bundles; emitted helpers do not. */
export function bundleInputDigest(root: string): string {
  return sourceDigest(root, roots);
}

export function toolingInputDigest(root: string): string {
  return sourceDigest(root, [
    ...roots,
    "app/test/integration/browser",
    "app/test/fixtures",
    ...toolingAdditionalSources,
  ]);
}

function sourceDigest(root: string, sources: readonly string[]): string {
  const files = new Set(configuration);
  const visit = (path: string) => {
    if (publicationTarget(path)) return;
    if (!existsSync(join(root, path))) return;
    const metadata = lstatSync(join(root, path));
    if (metadata.isFile() || metadata.isSymbolicLink()) {
      const source = path.replace(/\.mjs$/, ".mts").replace(/\.cjs$/, ".cts");
      if (source !== path && existsSync(join(root, source))) return;
    }
    if (metadata.isSymbolicLink()) throw new Error(`${path}: symbolic-link bundle inputs cannot be cached`);
    if (metadata.isDirectory()) {
      for (const entry of readdirSync(join(root, path)))
        if (!["node_modules", "build", "dist", ".git", "__pycache__"].includes(entry)) visit(`${path}/${entry}`);
    } else if (metadata.isFile()) files.add(path);
  };
  for (const path of sources) visit(path);
  const hash = createHash("sha256").update("workbench-portable-bundles-v2\0");
  for (const path of [...files].sort()) {
    hash.update(path + "\0");
    if (existsSync(join(root, path))) {
      if (configuration.includes(path) && lstatSync(join(root, path)).isSymbolicLink())
        throw new Error(`${path}: symbolic-link bundle inputs cannot be cached`);
      const bytes = readFileSync(join(root, path));
      hash.update(String(bytes.length) + "\0").update(bytes);
    } else hash.update("absent\0");
  }
  return hash.digest("hex");
}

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
