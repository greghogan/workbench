import { createHash } from "node:crypto";
import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "smol-toml";
import { readPublisherSigningPolicy, verifyPublisherFiles } from "../artifacts/publisher-signatures.mts";
import { unpackReleaseDirectory } from "../artifacts/release-directory.js";
import type { ArchiveSuffix } from "../artifacts/artifact-catalog.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { writeNew } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { record } from "../runtime/values.mjs";
import { recoverCacheAssetLock, withCacheInstallation } from "../storage/cache-operations.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { sameToolPin, toolPin, toolPinIdentity, type ToolPin } from "../toolchains/tool-pin.js";
import { distributionSourceFile, readDistributionSource } from "./distribution-identity.js";

const ownershipFile = ".workbench-artifact";
const installationFile = ".workbench-release.json";
const platform = `${process.platform}-${process.arch}`;
const archiveLimit = 512 * 1024 * 1024;
const formats = [".tar.gz", ".tar.bz2", ".tar.zst", ".tar", "-uncompressed.zip", ".zip"] as const;

export function workbenchInstallation(pin: ToolPin) {
  const identity = createHash("sha256")
    .update(toolPinIdentity(toolPin(pin)))
    .digest("hex");
  return {
    identity,
    directory: ownedPath(userDirectory("cache"), `toolchains/workbench/${pin.revision}/${platform}/${identity}`),
  };
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

/** Select an installation by its owned destination and the verified source recorded inside it. */
export function managedWorkbench(pin: ToolPin) {
  const { directory, identity } = workbenchInstallation(pin);
  if (!lstatSync(directory, { throwIfNoEntry: false })) return;
  const entry = ownedPath(directory, "bin/workbench.mjs");
  const receipt = record(
    JSON.parse(
      readBoundedFile(ownedPath(directory, installationFile), 4096, "Workbench installation receipt").toString(),
    ),
    "Invalid Workbench installation receipt",
  );
  const source = readDistributionSource(directory);
  if (
    receipt.version !== 1 ||
    receipt.identity !== identity ||
    typeof receipt.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(receipt.sha256) ||
    typeof receipt.sourceBuild !== "boolean" ||
    typeof receipt.bytes !== "number" ||
    !Number.isSafeInteger(receipt.bytes) ||
    receipt.bytes < 0 ||
    !source ||
    !sameToolPin(source, pin) ||
    readBoundedFile(ownedPath(directory, ownershipFile), 128, "Workbench installation marker").toString().trim() !==
      identity ||
    !lstatSync(entry).isFile()
  )
    throw new Error(`${directory}: invalid managed Workbench installation`);
  return { directory, entry, bytes: receipt.bytes };
}

function repositoryIdentity(pin: ToolPin): string {
  return toolPinIdentity(pin).split("#")[0] ?? "";
}

/** Only user-local configuration can extend trust to a release publisher. */
export function workbenchPublisher(pin: ToolPin) {
  const directory = userDirectory("config");
  const settings = join(directory, "publishers.toml");
  let text: string;
  try {
    text = readBoundedFile(settings, 64 * 1024, "Workbench publishers").toString();
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  const publishers = record(parse(text).publishers, "Expected publishers in " + settings);
  const repository = repositoryIdentity(pin);
  const publisher = Object.hasOwn(publishers, repository) ? publishers[repository] : undefined;
  return publisher === undefined ? undefined : readPublisherSigningPolicy(publisher, directory);
}

function releaseFormat(archive: string): ArchiveSuffix {
  if (archive.endsWith(".tgz")) return "tar.gz";
  const extension = formats.find((value) => archive.endsWith(value));
  if (!extension) throw new Error("Unsupported Workbench release archive format");
  return extension.slice(1) as ArchiveSuffix;
}

function installedBytes(directory: string): number {
  let bytes = 0;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    bytes += entry.isDirectory() ? installedBytes(path) : lstatSync(path).size;
  }
  return bytes;
}

export interface WorkbenchArchive {
  archive: string;
  signature?: string;
}

/** The producer owns its staged archive. The same private bytes are signed, hashed, and extracted. */
export async function installManagedWorkbench(
  pin: ToolPin,
  acquire: (scratch: string) => Promise<WorkbenchArchive>,
  signal: AbortSignal,
  sourceBuild = false,
) {
  const { directory, identity } = workbenchInstallation(pin);
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  recoverCacheAssetLock(directory);
  await withCacheLock(directory, async () => {
    if (managedWorkbench(pin)) return;
    await withCacheInstallation(directory, false, async (scratch) => {
      signal.throwIfAborted();
      const supplied = await acquire(scratch);
      const format = releaseFormat(supplied.archive);
      const archive = join(scratch, `workbench.${format}`);
      const stat = lstatSync(supplied.archive);
      if (!stat.isFile() || stat.size > archiveLimit) throw new Error("Workbench archive is missing or oversized");
      copyFileSync(supplied.archive, archive, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
      if (!sourceBuild) {
        const policy = workbenchPublisher(pin);
        if (!policy || !supplied.signature)
          throw new Error("Supply the Workbench archive signature and configure its publisher in publishers.toml");
        await verifyPublisherFiles(policy, "release", [{ file: archive, signature: supplied.signature }], signal);
      }
      const sha256 = hashFile(archive);
      const extraction = join(scratch, "release");
      mkdirSync(extraction, { mode: 0o700 });
      const candidate = await unpackReleaseDirectory(archive, extraction, format, sha256);
      const source = readDistributionSource(candidate);
      if (source?.revision !== pin.revision || (!sourceBuild && !sameToolPin(source, pin)))
        throw new Error("Workbench archive contains a different repository or revision");
      // The explicit build verified the fetched source. A fork can keep the package's original repository declaration.
      if (sourceBuild && !sameToolPin(source, pin))
        writeFileSync(
          ownedPath(candidate, distributionSourceFile),
          JSON.stringify({ schema_version: 1, ...toolPin(pin) }) + "\n",
        );
      const pkg = record(
        JSON.parse(readBoundedFile(ownedPath(candidate, "package.json"), 1024 * 1024).toString()),
        "Invalid Workbench package metadata",
      );
      if (
        !Array.isArray(pkg.os) ||
        !pkg.os.includes(process.platform) ||
        !Array.isArray(pkg.cpu) ||
        !pkg.cpu.includes(process.arch)
      )
        throw new Error(`Workbench archive does not support ${platform}`);
      if (!lstatSync(ownedPath(candidate, "bin/workbench.mjs"), { throwIfNoEntry: false })?.isFile())
        throw new Error("Workbench archive is missing its entry point");
      const bytes = installedBytes(candidate);
      writeNew(
        ownedPath(candidate, installationFile),
        JSON.stringify({ version: 1, identity, sha256, sourceBuild, bytes }) + "\n",
        0o600,
      );
      writeNew(ownedPath(candidate, ownershipFile), identity + "\n", 0o600);
      signal.throwIfAborted();
      renameSync(candidate, directory);
    });
  });
  const installed = managedWorkbench(pin);
  if (!installed) throw new Error("Workbench installation did not publish its verified receipt");
  return installed;
}
