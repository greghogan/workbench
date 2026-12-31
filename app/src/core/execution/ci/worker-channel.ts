import { constants, zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { once } from "node:events";
import { type Readable, type Writable } from "node:stream";
import { record, string, strings } from "../../runtime/values.mjs";
import { withTransferProgress } from "../../artifacts/artifact-transfer-progress.js";
import { blockSizes, blockBytes, content, transferBytes, type Content, type WorkerStore } from "./worker-store.js";

export type Message = Record<string, unknown>;
const limit = 8 * 1024 * 1024;
const inventoryLimit = 64 * 1024 * 1024;
// Durable requests include the same inventory plus local reconnect metadata.
export const workerRecordLimit = inventoryLimit + 64 * 1024;
export function workerRequestRecord(value: unknown) {
  const text = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(text) > workerRecordLimit) throw new Error("Worker request too large to save");
  return text;
}
const batchSize = 4096;
/** Newlines delimit bounded control messages. Bulk transfers use one verified
 * block per message and await stream backpressure, never one SSH command per file. */
async function* frames(input: Readable) {
  const pending: string[] = [];
  let bytes = 0;
  input.setEncoding("utf8");
  for await (const chunk of input) {
    if (typeof chunk !== "string") throw new Error("Invalid worker stream");
    let start = 0;
    for (;;) {
      const pos = chunk.indexOf("\n", start);
      const part = chunk.slice(start, pos < 0 ? undefined : pos);
      bytes += Buffer.byteLength(part);
      if (bytes > limit) throw new Error("Worker frame too large");
      pending.push(part);
      if (pos < 0) break;
      const line = pending.join("");
      pending.length = 0;
      bytes = 0;
      start = pos + 1;
      yield record(JSON.parse(line), "Invalid worker response");
    }
  }
  if (bytes) throw new Error("Incomplete worker response");
}

export class Channel {
  private operation = "handshake";
  private transferred = 0;
  private submitted = false;
  private task: string | undefined;
  private resultReceived = false;
  describe() {
    return (
      this.operation +
      " after " +
      String(this.transferred) +
      " payload bytes" +
      (this.resultReceived
        ? ". The worker returned a result; inspect the retained report before retrying"
        : this.submitted
          ? ". Check worker status" + (this.task ? " for " + this.task : "") + " before resubmitting the job"
          : "")
    );
  }
  progress(direction: string, bytes: number) {
    this.operation = direction;
    this.transferred = bytes;
  }
  private readonly input: AsyncGenerator<Message>;
  constructor(
    source: Readable,
    private readonly output: Writable,
  ) {
    this.input = frames(source);
  }
  private async write(line: string) {
    if (!this.output.write(line + "\n")) await once(this.output, "drain");
  }
  async send(message: Message) {
    if (typeof message.op === "string" && !["block", "fetch", "received", "close"].includes(message.op))
      this.progress(message.op, 0);
    if (message.op === "start") {
      this.submitted = true;
      if (typeof message.id === "string" && /^[a-f0-9]{64}$/.test(message.id)) this.task = message.id;
    }
    const line = JSON.stringify(message);
    const bytes = Buffer.byteLength(line);
    if (bytes <= limit) return this.write(line);
    if (bytes > inventoryLimit) throw new Error("Worker inventory too large");
    // Large probe, start and report inventories must reach the recipient as a
    // single validated request. Split on bytes, including inside UTF-8 text.
    // Most inventories contain only paths and hexadecimal IDs. Slice them
    // directly. Non-ASCII offsets are wire bytes, not JS string positions.
    const body = bytes === line.length ? undefined : Buffer.from(line);
    for (let offset = 0; offset < bytes; offset += blockBytes) {
      const part = body?.subarray(offset, offset + blockBytes) ?? Buffer.from(line.slice(offset, offset + blockBytes));
      await this.write(JSON.stringify({ offset, bytes, part: part.toString("base64") }));
    }
  }
  private async frame() {
    const next = await this.input.next();
    if (next.done) throw new Error("Worker disconnected");
    if (next.value.error !== undefined) throw new Error(string(next.value.error, "Invalid worker error"));
    return next.value;
  }
  async receive(): Promise<Message> {
    let message = await this.frame();
    if (message.part === undefined) return message;
    const total = message.bytes;
    if (typeof total !== "number" || !Number.isSafeInteger(total) || total <= limit || total > inventoryLimit)
      throw new Error("Invalid worker inventory size");
    const body = Buffer.allocUnsafe(total);
    let offset = 0;
    for (;;) {
      if (message.offset !== offset || message.bytes !== total) throw new Error("Unexpected worker inventory segment");
      const part = Buffer.from(string(message.part, "Missing worker inventory segment"), "base64");
      if (part.length !== Math.min(blockBytes, total - offset))
        throw new Error("Invalid worker inventory segment size");
      offset += part.copy(body, offset);
      if (offset === total) break;
      message = await this.frame();
    }
    const result = record(JSON.parse(body.toString()), "Invalid worker inventory");
    if (result.error !== undefined) throw new Error(string(result.error, "Invalid worker error"));
    return result;
  }
  async request(message: Message) {
    await this.send(message);
    const response = await this.receive();
    if (message.op === "start") this.resultReceived = true;
    return response;
  }
}

function transferProgress(
  operation: string,
  bytes: number,
  action: (progress: (processed: number) => void) => Promise<void>,
) {
  return withTransferProgress(operation, bytes, async (update) => {
    let processed = 0;
    const timer = process.stderr.isTTY
      ? setInterval(() => {
          process.stderr.write(`Worker ${operation}: ${String(processed)} of ${String(bytes)} bytes\n`);
        }, 10_000).unref()
      : undefined;
    try {
      await action((value) => {
        processed = value;
        update(value);
      });
    } finally {
      clearInterval(timer);
    }
  });
}

// Hashes and transfer reservations describe original bytes in both directions.
// Keep the raw frame for incompressible blocks, including compressed image layers.
export function encodeBlock(block: Buffer) {
  const compress = (bytes: Buffer) => zstdCompressSync(bytes, { params: { [constants.ZSTD_c_compressionLevel]: 3 } });
  // Sample large blocks only. A compressed layer is usually incompressible at
  // arbitrary offsets, where there is no file header to identify the format.
  if (block.length >= 256 * 1024) {
    const sample = block.subarray(0, 64 * 1024);
    if (compress(sample).length >= sample.length) return { data: block.toString("base64") };
  }
  const compressed = compress(block);
  return compressed.length < block.length
    ? { codec: "zstd", data: compressed.toString("base64") }
    : { data: block.toString("base64") };
}

function storeBlock(store: WorkerStore, id: string, frame: Message, sizes: ReadonlyMap<string, number>) {
  const expected = sizes.get(id);
  if (!expected || expected > blockBytes) throw new Error("Invalid worker block size");
  const data = Buffer.from(string(frame.data, "Missing worker block"), "base64");
  if (frame.codec !== undefined && frame.codec !== "zstd") throw new Error("Unknown worker block codec");
  const block =
    frame.codec === "zstd"
      ? zstdDecompressSync(data, {
          maxOutputLength: expected,
          params: { [constants.ZSTD_d_windowLogMax]: Math.log2(blockBytes) },
        })
      : data;
  store.put(id, block, expected);
  return block.length;
}

export async function sendContent(link: Channel, store: WorkerStore, files: Content[], imageFor?: string) {
  const reply = await link.request({ op: "missing", files, imageFor });
  const sizes = blockSizes(files);
  const ids = strings(reply.need, "Missing worker transfer plan");
  const bytes = transferBytes(ids, sizes);
  await transferProgress("upload", bytes, async (progress) => {
    let sent = 0;
    link.progress("upload", 0);
    for (const key of ids) {
      if (!sizes.delete(key)) throw new Error("Worker requested a duplicate block");
      const block = store.read(key);
      await link.send({ op: "block", id: key, ...encodeBlock(block) });
      sent += block.length;
      link.progress("upload", sent);
      progress(sent);
    }
    link.progress("verifying upload", sent);
    const ack = await link.request({ op: "received" });
    if (ack.complete !== true) throw new Error("Worker has incomplete inputs");
  });
}
export async function receiveContent(link: Channel, store: WorkerStore, body: unknown) {
  if (!Array.isArray(body)) throw new Error("Missing worker file inventory");
  const files = body.map(content);
  await store.receive(files, "Receiving worker inputs", async (ids, _bytes, sizes) => {
    await link.send({ need: ids });
    for (const id of ids) {
      const frame = await link.receive();
      if (frame.op !== "block" || frame.id !== id) throw new Error("Unexpected source block");
      storeBlock(store, id, frame, sizes);
    }
    if ((await link.receive()).op !== "received") throw new Error("Unfinished transfer");
    await link.send({ complete: store.missing(files).length === 0 });
  });
}
export async function getContent(link: Channel, store: WorkerStore, files: Content[]) {
  await store.receive(files, "Downloading worker results", (ids, bytes, sizes) =>
    transferProgress("download", bytes, async (progress) => {
      let received = 0;
      link.progress("download", 0);
      for (let start = 0; start < ids.length; start += batchSize) {
        const batch = ids.slice(start, start + batchSize);
        await link.send({ op: "fetch", ids: batch });
        for (const id of batch) {
          const reply = await link.receive();
          if (reply.id !== id) throw new Error("Unexpected result block");
          received += storeBlock(store, id, reply, sizes);
          link.progress("download", received);
          progress(received);
        }
      }
    }),
  );
}
