import { createWriteStream } from "node:fs";
import type { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar, { type ExtractEvents } from "tar-stream";
import { archiveDecoder, transferArchive } from "./artifact-decoders.js";
import { ByteLimit, DigestStream, TarGuard, type ArtifactLimits } from "./artifact-streams.js";

/** Own the decoder until the consumer finishes, including an early exit during entry validation. */
export async function* readTarEntries(
  name: string,
  source: () => Readable,
  limits: ArtifactLimits,
  parent: AbortSignal,
  before: Transform[] = [new ByteLimit(limits.compressed, "TAR archive")],
) {
  parent.throwIfAborted();
  const cancellation = new AbortController();
  const signal = AbortSignal.any([parent, cancellation.signal]);
  const parser = tar.extract();
  const transfer = transferArchive(
    source(),
    parser,
    (operation) => archiveDecoder(name, operation, limits.windowLog),
    signal,
    before,
    [new TarGuard(limits)],
  );
  void transfer.catch(() => {
    // The consumer observes the transfer after draining the entries.
  });
  try {
    let count = 0;
    for await (const entry of parser) {
      signal.throwIfAborted();
      const size = entry.header.size ?? 0;
      if (!Number.isSafeInteger(size) || size < 0 || size > limits.file)
        throw new Error("archive entry exceeds its size limit");
      if (++count > limits.entries) throw new Error("archive exceeds its entry limit");
      yield { entry, size, signal };
    }
    await transfer;
  } finally {
    cancellation.abort();
    await Promise.allSettled([transfer]);
  }
}

export async function writeArchiveEntry(
  entry: Readable | ExtractEvents["entry"][1],
  path: string,
  size: number,
  mode: number,
  digest: boolean,
  signal: AbortSignal,
) {
  const measured = digest ? new DigestStream(size, "archive entry") : new ByteLimit(size, "archive entry");
  await pipeline(entry, measured, createWriteStream(path, { flags: "wx", mode }), { signal });
  if (measured.bytes !== size) throw new Error("truncated archive entry");
  return measured instanceof DigestStream ? measured.hash.digest("hex") : undefined;
}
