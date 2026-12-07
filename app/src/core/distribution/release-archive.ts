import { withTransferProgress } from "../artifacts/artifact-transfer-progress.js";
import { releaseArchiveByteLimit } from "./bundle-layout.mts";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { copyFileDigest, readBoundedFile } from "../runtime/file-reads.js";
import { extractArchive } from "../toolchains/tool-downloads.js";
import { record } from "../runtime/values.mjs";
import { readDistributionManifest } from "./distribution-source-manifest.js";

const releaseArchiveName = "workbench.tar.gz";

export function readReleaseChecksum(artifacts: string): string {
  const contents = readBoundedFile(join(artifacts, "SHA256SUMS"), 4096, "Workbench checksums").toString();
  const sha256 = /^([a-f0-9]{64}) {2}workbench\.tar\.gz\n$/.exec(contents)?.[1];
  if (!sha256) throw new Error("Expected a SHA-256 checksum for workbench.tar.gz");
  return sha256;
}

/** Use the same verified private bytes for unpacking and for delegating installation to npm. */
export async function stageReleaseArchive(source: string, sha256: string, scratch: string, signal?: AbortSignal) {
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("A Workbench release requires its expected SHA-256 checksum");
  const archive = join(scratch, releaseArchiveName);
  const { digest } = await withTransferProgress("stage release archive", undefined, (progress) =>
    copyFileDigest(source, archive, releaseArchiveByteLimit, signal, progress),
  );
  if (digest !== sha256) {
    await rm(archive);
    throw new Error("Workbench release archive checksum mismatch");
  }
  const destination = join(scratch, "release");
  mkdirSync(destination, { mode: 0o700 });
  const directory = await extractArchive(
    archive,
    destination,
    {
      url: pathToFileURL(archive).href,
      sha256,
      format: "tar",
      strip: 1,
      bin: "bin",
    },
    undefined,
    signal,
  );
  const runtime = record(
    JSON.parse(readBoundedFile(join(directory, "package.json"), 1024 * 1024, "Workbench package manifest").toString()),
    "Invalid Workbench package manifest",
  );
  for (const [field, host] of [
    ["os", process.platform],
    ["cpu", process.arch],
  ] as const) {
    const selection = runtime[field];
    if (selection !== undefined && !(Array.isArray(selection) && selection.includes(host)))
      throw new Error(`Workbench package requires ${field} ${JSON.stringify(selection)}; this host uses ${host}`);
  }
  return { archive, directory, manifest: readDistributionManifest(directory) };
}
