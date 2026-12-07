import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { PassThrough, type Readable, type Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { constants, createGunzip, createGzip, createZstdCompress, createZstdDecompress } from "node:zlib";

interface ArchiveFilter {
  input: Writable;
  output: Readable;
  completed: Promise<void>;
}

function streamFilter(stream: Transform): ArchiveFilter {
  return { input: stream, output: stream, completed: Promise.resolve() };
}

function externalFilter(command: string, args: string[], signal: AbortSignal): ArchiveFilter {
  signal.throwIfAborted();
  const child = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
  const abort = () => {
    child.kill();
  };
  signal.addEventListener("abort", abort, { once: true });
  const completed = new Promise<void>((resolve, reject) => {
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new Error(`This archive format requires ${command}. Install it and make it available on PATH.`, {
              cause: error,
            })
          : error,
      );
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", abort);
      if (code === 0) resolve();
      else reject(new Error(`${command} archive filter failed`));
    });
  });
  return { input: child.stdin, output: child.stdout, completed };
}

/** Keep decompressor memory and cancellation independent of retained archive contents. */
export function archiveDecoder(path: string, signal: AbortSignal, windowLog: number): ArchiveFilter {
  if (path.endsWith(".xz"))
    return externalFilter("xz", ["--decompress", "--stdout", "--memlimit-decompress=128MiB"], signal);
  if (path.endsWith(".bz2")) return externalFilter("bzip2", ["--decompress", "--stdout"], signal);
  if (path.endsWith(".zst"))
    return streamFilter(createZstdDecompress({ params: { [constants.ZSTD_d_windowLogMax]: windowLog } }));
  if (path.endsWith(".gz") || path.endsWith(".tgz") || path.endsWith(".crate")) return streamFilter(createGunzip());
  return streamFilter(new PassThrough());
}

/** Node's threaded zstd stream can emit buffered data after EOF on multi-GiB inputs.
 * Use the Linux parallel compressor where installed, retaining the built-in single-worker codec elsewhere. */
export function layerEncoder(
  codec: "gzip" | "zstd",
  level: number,
  threads: number,
  signal: AbortSignal,
): ArchiveFilter {
  if (codec === "gzip") return streamFilter(createGzip({ level }));
  const executable =
    process.platform === "linux" && threads > 1
      ? ["/usr/bin/zstd", "/bin/zstd"].find((program) => existsSync(program))
      : undefined;
  if (executable)
    return externalFilter(
      executable,
      [
        "--quiet",
        "--stdout",
        "--no-check",
        "-T" + String(threads),
        ...(level < 0
          ? ["--fast=" + String(-level)]
          : level >= 20
            ? ["--ultra", "-" + String(level)]
            : ["-" + String(level)]),
      ],
      signal,
    );
  return streamFilter(createZstdCompress({ params: { [constants.ZSTD_c_compressionLevel]: level } }));
}

export function archiveEncoder(path: string, signal: AbortSignal, gzipLevel?: number): ArchiveFilter {
  if (path.endsWith(".tar")) return streamFilter(new PassThrough());
  if (path.endsWith(".tar.gz")) return streamFilter(createGzip(gzipLevel === undefined ? {} : { level: gzipLevel }));
  if (path.endsWith(".tar.zst")) return streamFilter(createZstdCompress());
  if (path.endsWith(".tar.bz2")) return externalFilter("bzip2", ["--compress", "--stdout"], signal);
  throw new Error("Unsupported TAR archive filename");
}

/** Own both sides of the filter until its output and producer status have been checked. */
export async function transferArchive(
  source: Readable,
  destination: NodeJS.WritableStream & { destroy(error: Error): void },
  filter: (signal: AbortSignal) => ArchiveFilter,
  signal: AbortSignal,
  before: Transform[] = [],
  after: Transform[] = [],
): Promise<void> {
  const cancellation = new AbortController();
  signal = AbortSignal.any([signal, cancellation.signal]);
  const { input, output, completed } = filter(signal);
  const transfers = [
    pipeline([source, ...before, input], { signal }),
    pipeline([output, ...after, destination], { signal }),
    completed,
  ];
  try {
    await Promise.all(transfers);
  } catch (error) {
    // Deliver the cause to the TAR reader or writer before cancellation closes its stream.
    source.destroy(error as Error);
    destination.destroy(error as Error);
    cancellation.abort(error);
    await Promise.allSettled(transfers);
    throw error;
  }
}
