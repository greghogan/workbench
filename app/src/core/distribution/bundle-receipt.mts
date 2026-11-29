import { applicationWorkerBundle, bundleEntries, bundleFormats, bundles, lazyBundles } from "./bundle-layout.mts";
import { isRecord } from "../runtime/values.mjs";

export const maximumBundleBytes = 16 * 1024 * 1024;
export const serverBundleEntries = ["main", applicationWorkerBundle, ...lazyBundles] as const;
const digest = /^[a-f0-9]{64}$/;
const bundlePath = (name: string) => `bundle/${name}.cjs`;

export interface BundleReceipt {
  version: 1;
  inputs: string;
  outputs: Record<string, string>;
}

export function runtimeBundleHashes(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value) || value.version !== 1 || !isRecord(value.outputs)) return undefined;
  const hashes: Record<string, string> = {};
  for (const [path, hash] of Object.entries(value.outputs)) {
    if (!/^bundle\/[A-Za-z0-9_.-]+$/.test(path) || typeof hash !== "string" || !digest.test(hash)) return undefined;
    hashes[path] = hash;
  }
  return serverBundleEntries.every((name) => Object.hasOwn(hashes, bundlePath(name))) ? hashes : undefined;
}

/** Packaging requires the full build. Instrumented server runs carry hashes for uncompressed runtime files. */
export function parseBundleReceipt(value: unknown): BundleReceipt | undefined {
  if (!isRecord(value) || typeof value.inputs !== "string" || !digest.test(value.inputs)) return undefined;
  const outputs = runtimeBundleHashes(value);
  if (!outputs) return undefined;
  let count = 1;
  for (const name of bundleEntries) {
    const loader = bundlePath(name);
    if (!Object.hasOwn(outputs, loader)) return undefined;
    count++;
    const compression = bundles[name].compression;
    if (compression === "none") continue;
    const extensions = compression === "brotli" ? [bundleFormats.brotli] : Object.values(bundleFormats);
    if (extensions.filter((suffix) => Object.hasOwn(outputs, `${loader}.${suffix}`)).length !== 1) return undefined;
    count++;
  }
  if (!Object.hasOwn(outputs, "bundle/THIRD_PARTY_NOTICES.txt") || Object.keys(outputs).length !== count)
    return undefined;
  return { version: 1, inputs: value.inputs, outputs };
}
