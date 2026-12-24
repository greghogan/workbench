import { isMainScript } from "./script-entry.mts";
import { hashFile } from "../app/src/core/runtime/file-reads.js";
import { nextZipEntry } from "../app/src/core/toolchains/acquisition/archive-extraction.js";
import { artifactLimits } from "../app/src/core/toolchains/acquisition/artifact-streams.js";
import { archivePath } from "../app/src/core/toolchains/acquisition/archive-paths.js";
import { openPromise } from "yauzl";
import { parseArgs } from "node:util";

/** Inspect the central directory of a previously authenticated download without unpacking it.
 * These are measurements for a human pin review. Extraction enforces the reviewed limits independently. */
export async function zipFootprint(path: string, strip = 0, signal = AbortSignal.timeout(120000)) {
  if (!Number.isSafeInteger(strip) || strip < 0) throw new Error("Expected a nonnegative strip count");
  const zip = await openPromise(path, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true });
  try {
    let entries = 0,
      retained = 0,
      maxFile = 0,
      longest = "";
    for (let entry = await nextZipEntry(zip, signal); entry; entry = await nextZipEntry(zip, signal)) {
      signal.throwIfAborted();
      if (++entries > 400_000) throw new Error("Archive exceeds the reviewed ZIP inventory limit");
      const name = archivePath(entry.fileName).split("/").slice(strip).join("/");
      if (!name || entry.fileName.endsWith("/")) continue;
      if (!Number.isSafeInteger(entry.uncompressedSize) || entry.uncompressedSize < 0)
        throw new Error("Invalid unpacked size in ZIP metadata");
      retained += entry.uncompressedSize;
      if (!Number.isSafeInteger(retained)) throw new Error("ZIP inventory exceeds exact byte accounting");
      maxFile = Math.max(maxFile, entry.uncompressedSize);
      if (name.length > longest.length) longest = name;
    }
    return { entries, retained, maxFile, longest, pathUnits: longest.length };
  } finally {
    zip.close();
  }
}

if (isMainScript(import.meta.url)) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { sha256: { type: "string" }, strip: { type: "string", default: "0" } },
  });
  const [file] = positionals;
  if (positionals.length !== 1 || !file || !values.sha256 || !/^[a-f0-9]{64}$/.test(values.sha256))
    throw new Error("Usage: node scripts/inspect-tool-zip.mjs --sha256 DIGEST [--strip COUNT] ARCHIVE");
  const checksum = () => hashFile(file, artifactLimits.compressed, "pinned tool ZIP");
  if (checksum() !== values.sha256) throw new Error("Archive differs from the independently verified digest");
  const facts = await zipFootprint(file, Number(values.strip));
  if (checksum() !== values.sha256) throw new Error("ZIP changed during inspection");
  console.log(JSON.stringify({ sha256: values.sha256, ...facts }, null, 2));
}
