import { createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readlink, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar, { type Header } from "tar-stream";
import { archiveEncoder, transferArchive } from "../toolchains/acquisition/artifact-decoders.js";
import { archivePath, unsafeArchiveText } from "../toolchains/acquisition/archive-paths.js";
import { runOwnedChild } from "../runtime/owned-child.mjs";
import { DiagnosticCapture } from "../diagnostics/diagnostic-text.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { required } from "../runtime/values.mjs";
import { hashFileAsync } from "../runtime/file-reads.js";
import { extractZipArchive } from "../toolchains/acquisition/archive-extraction.js";
import { artifactLimits, DigestStream } from "../toolchains/acquisition/artifact-streams.js";
import { extractVerifiedTar } from "../toolchains/filtered-artifacts.js";
import type { ProcessLock } from "../storage/process-lock.js";
import type { ArchiveSuffix } from "./artifact-catalog.js";

type ReleaseHeader = Partial<Header> & Pick<Header, "name" | "type">;

export async function packZipPaths(
  directory: string,
  archive: string,
  paths: string[],
  format: "zip" | "uncompressed.zip",
  signal: AbortSignal,
  options: { owner?: ProcessLock | undefined; maximum?: number } = {},
) {
  const command =
    process.platform === "win32"
      ? join(required(process.env.SystemRoot, "SystemRoot is required to locate Windows tar.exe"), "System32/tar.exe")
      : process.platform === "darwin"
        ? "/usr/bin/tar"
        : "bsdtar";
  const cancellation = new AbortController();
  const operation = AbortSignal.any([signal, cancellation.signal]);
  const measured = new DigestStream(options.maximum ?? artifactLimits.compressed, "ZIP archive");
  const diagnostic = new DiagnosticCapture();
  let created = false;
  let failure: unknown;
  let writing: Promise<void> | undefined;
  try {
    const outcome = await runOwnedChild(
      command,
      [
        "--format",
        "zip",
        "--options",
        format === "uncompressed.zip" ? "zip:compression=store" : "zip:compression=deflate",
        "--no-mac-metadata",
        "-cf",
        "-",
        "--",
        ...paths,
      ],
      {
        cwd: directory,
        env: process.env,
        signal: operation,
        ...(options.owner ? { owner: options.owner } : {}),
        stopDescendantsOnExit: true,
        output(stdout, stderr) {
          stderr.on("data", (chunk: Buffer) => diagnostic.add(chunk));
          const output = createWriteStream(archive, { flags: "wx", mode: 0o600 });
          output.once("open", () => {
            created = true;
          });
          writing = pipeline(stdout, measured, output, { signal: operation }).catch((error: unknown) => {
            failure = error;
            cancellation.abort(error);
          });
        },
      },
    );
    await writing;
    signal.throwIfAborted();
    if (failure) throw failure;
    const error = processFailure("Write ZIP archive", outcome, { stderr: diagnostic.text() });
    if (error) throw error;
    if (!created || !measured.bytes) throw new Error("ZIP packer did not produce an archive");
    return { sha256: measured.hash.digest("hex"), bytes: measured.bytes };
  } catch (error) {
    cancellation.abort();
    await writing;
    if (created) await rm(archive, { force: true });
    throw error;
  }
}

async function* releaseEntries(root: string, signal: AbortSignal) {
  const contained = (path: string) => {
    const name = relative(root, path);
    return !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`);
  };
  async function* entry(name: string, source: string): AsyncGenerator<{ source: string; header: ReleaseHeader }> {
    signal.throwIfAborted();
    archivePath(name);
    const stat = await lstat(source);
    const common = { name, mtime: new Date(0), uid: 0, gid: 0, mode: stat.mode & 0o777 };
    if (stat.isFile()) {
      yield { source, header: { ...common, type: "file", size: stat.size } };
      return;
    }
    let header: ReleaseHeader;
    if (stat.isDirectory()) header = { ...common, type: "directory" };
    else if (stat.isSymbolicLink()) {
      const linkname = await readlink(source);
      if (
        unsafeArchiveText(linkname) ||
        isAbsolute(linkname) ||
        !contained(resolve(dirname(source), linkname)) ||
        !contained(await realpath(source))
      )
        throw new Error(`Release link escapes its package: ${name}`);
      header = { ...common, type: "symlink", linkname };
    } else throw new Error(`Unsupported release file: ${name}`);
    yield { source, header };
    if (stat.isDirectory())
      for (const child of (await readdir(source)).sort()) yield* entry(`${name}/${child}`, join(source, child));
  }
  if (!(await readdir(root)).length) throw new Error("Release preparation produced no files");
  yield* entry("release", root);
}

/** Stream the target archive from the builder's private output directory. */
export async function packReleaseDirectory(
  directory: string,
  artifact: string,
  format: ArchiveSuffix,
  signal: AbortSignal,
) {
  const root = await realpath(directory);
  if (format === "zip" || format === "uncompressed.zip") {
    for await (const { header } of releaseEntries(root, signal)) {
      if (process.platform === "win32" && header.type === "symlink")
        throw new Error(`Windows release archive cannot preserve the symbolic link ${header.name}`);
    }
    return packZipPaths(dirname(root), artifact, [basename(root)], format, signal);
  }
  const pack = tar.pack();
  const digest = new DigestStream(artifactLimits.compressed, "release archive");
  const transfer = transferArchive(
    Readable.from(pack),
    createWriteStream(artifact, { flags: "wx", mode: 0o600 }),
    (operation) => archiveEncoder(`package.${format}`, operation),
    signal,
    [],
    [digest],
  );
  void transfer.catch(() => {
    // The writer below propagates the pipeline failure and drains the stream before cleanup.
  });
  try {
    for await (const { source, header } of releaseEntries(root, signal)) {
      if (header.type === "file") await pipeline(createReadStream(source), pack.entry(header), { signal });
      else
        await new Promise<void>((ok, reject) => {
          pack.entry(header, (error) => {
            if (error) reject(error);
            else ok();
          });
        });
    }
    pack.finalize();
    await transfer;
    return { sha256: digest.hash.digest("hex"), bytes: digest.bytes };
  } catch (error) {
    pack.destroy(error as Error);
    await Promise.allSettled([transfer]);
    signal.throwIfAborted();
    throw new Error(`Could not write ${format} release archive`, { cause: error });
  }
}

export function unpackReleaseDirectory(
  archive: string,
  directory: string,
  format: ArchiveSuffix,
  sha256: string,
  signal?: AbortSignal,
) {
  if (format.endsWith("zip"))
    return extractZipArchive(archive, directory, 1, artifactLimits, "contained", undefined, signal);
  return extractVerifiedTar(archive, directory, { sha256, strip: 1 }, [], signal);
}

/** Publish the archive to CI reports only after its extracted files pass the release verifier. */
export async function verifyPackedRelease(
  source: string,
  destination: string,
  format: ArchiveSuffix,
  signal: AbortSignal,
  verify: (directory: string) => void,
) {
  const scratch = await mkdtemp(join(dirname(destination), ".release-package-"));
  try {
    const archive = join(scratch, `package.${format}`);
    const extracted = join(scratch, "extracted");
    await mkdir(extracted);
    const writtenDigest = await packReleaseDirectory(source, archive, format, signal);
    const digest = writtenDigest?.sha256 ?? (await hashFileAsync(archive, signal));
    const directory = await unpackReleaseDirectory(archive, extracted, format, digest, signal);
    signal.throwIfAborted();
    verify(directory);
    signal.throwIfAborted();
    if ((await hashFileAsync(archive, signal)) !== digest)
      throw new Error("Release archive changed during verification");
    await rename(archive, destination);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
