import { afterEach, expect, test, vi } from "vitest";
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, statfsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireProcessLock } from "../../../../src/core/storage/process-lock.ts";
import { randomBytes } from "node:crypto";
import { PassThrough } from "node:stream";
import { withTransferSpace } from "../../../../src/core/artifacts/transfer-space.ts";
import {
  Channel,
  encodeBlock,
  sendContent,
  receiveContent,
  getContent,
} from "../../../../src/core/execution/ci/worker-channel.ts";
import { WorkerStore, blockBytes, digest } from "../../../../src/core/execution/ci/worker-store.ts";

const roots: string[] = [];
function temporary() {
  const root = mkdtempSync(join(tmpdir(), "worker-transfer-"));
  roots.push(root);
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, "state"));
  return root;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("worker results use bounded compression and verify the original block before caching", async () => {
  const store = new WorkerStore(temporary());
  const bytes = Buffer.alloc(blockBytes, 42);
  const frame = encodeBlock(bytes);
  expect(frame.codec).toBe("zstd");
  expect(frame.data.length).toBeLessThan(bytes.length);
  expect(encodeBlock(Buffer.from("abc"))).toEqual({ data: "YWJj" });
  const packed = randomBytes(512 * 1024);
  expect(encodeBlock(packed)).toEqual({ data: packed.toString("base64") });

  async function download(data: object, length = bytes.length, id = digest(bytes)) {
    const input = new PassThrough();
    input.end(JSON.stringify({ id, ...data }) + "\n");
    await getContent(new Channel(input, new PassThrough()), store, [{ bytes: length, blocks: [id] }]);
  }
  await expect(download({ ...frame, codec: "unknown" })).rejects.toThrow(/codec/);
  await expect(download(frame, 100)).rejects.toThrow();
  await expect(download(frame, bytes.length, digest(Buffer.alloc(bytes.length)))).rejects.toThrow();
  await download(frame);
  expect(store.read(digest(bytes)).equals(bytes)).toBe(true);
});

test("large worker inventories preserve UTF-8 text across bounded frames", async () => {
  const wire = new PassThrough();
  const link = new Channel(wire, wire);
  const message = { op: "probe", data: "漢".repeat(3 * 1024 * 1024) };
  const [reply] = await Promise.all([link.receive(), link.send(message)]);
  expect(reply).toEqual(message);
  const input = new PassThrough();
  input.end(JSON.stringify({ part: "", offset: 1, bytes: 9 * 1024 * 1024 }) + "\n");
  await expect(new Channel(input, wire).receive()).rejects.toThrow(/segment/);
});

test("a disconnected upload keeps verified blocks and repairs only corrupt or missing content on retry", async () => {
  const root = temporary(),
    from = new WorkerStore(join(root, "source")),
    to = new WorkerStore(join(root, "destination"));
  const data = ["first", "second", "third"].map((value) => Buffer.from(value));
  const files = data.map((bytes) => ({ blocks: [digest(bytes)], bytes: bytes.length }));
  for (const bytes of data) from.put(digest(bytes), bytes);
  const tx = new PassThrough(),
    rx = new PassThrough();
  const sender = new Channel(rx, tx),
    receiver = new Channel(tx, rx);
  const [first, second] = data;
  if (!first || !second) throw new Error("Missing fixture");
  const interrupted = receiveContent(receiver, to, files);
  expect((await sender.receive()).need).toHaveLength(3);
  for (const bytes of [first, second])
    await sender.send({ op: "block", id: digest(bytes), data: bytes.toString("base64") });
  tx.end();
  await expect(interrupted).rejects.toThrow(/disconnected/);
  writeFileSync(join(to.directory, digest(second)), "broken");
  expect(to.missing(files)).toEqual(files.slice(1).flatMap((file) => file.blocks));
  const upload = new PassThrough(),
    download = new PassThrough();
  const client = new Channel(download, upload),
    server = new Channel(upload, download);
  const accept = async () => receiveContent(server, to, (await server.receive()).files);
  await Promise.all([accept(), sendContent(client, from, files)]);
  expect(to.missing(files)).toEqual([]);
  await getContent(client, to, files);
  expect(upload.readableLength).toBe(0);
  expect(to.read(digest(second))).toEqual(second);
});

test("storage reservations coordinate distinct roots on one device and release on failure", async () => {
  const root = temporary(),
    other = join(root, "other");
  mkdirSync(other);
  const { bavail, bsize } = statfsSync(root);
  const peak = Math.floor(bavail * bsize * 0.75);
  await expect(
    withTransferSpace(root, peak, "input", async () => {
      expect(() => {
        withTransferSpace(other, peak, "output", () => undefined);
      }).toThrow(/output/);
      await Promise.resolve();
      throw new Error("disconnect");
    }),
  ).rejects.toThrow(/disconnect/);
  expect(withTransferSpace(other, peak, "retry", () => true)).toBe(true);
});

test("prune reclaims only dead tracked local leases and preserves foreign ownership", () => {
  const root = temporary();
  for (const name of ["local", "workbench-workers-v1"]) {
    const store = new WorkerStore(join(root, name));
    const lease = join(store.directory, "leases", "abandoned");
    acquireProcessLock(lease, true);
    const owner = join(lease, "owner.json");
    const data = JSON.parse(readFileSync(owner, "utf8")) as Record<string, unknown>;
    writeFileSync(owner, JSON.stringify({ ...data, pid: 2147483647 }));
    if (store.shared) {
      expect(() => store.inspect(true)).toThrow(/in use/);
      expect(existsSync(owner)).toBe(true);
    } else {
      expect(store.inspect(true).active).toBe(false);
      expect(existsSync(owner)).toBe(false);
    }
  }
});

test("a shared copy counts repeated blocks once and rejects a false byte estimate before publication", () => {
  const root = temporary();
  const source = new WorkerStore(join(root, "source"));
  const target = new WorkerStore(join(root, "target"));
  const data = Buffer.from("input");
  const id = digest(data);
  source.put(id, data);
  const file = { blocks: [id], bytes: data.length };
  target.receive([file, file], "shared copy", (ids, bytes) => {
    expect(ids).toEqual([id]);
    expect(bytes).toBe(data.length);
  });
  expect(() => {
    target.copyFrom(source, [{ ...file, bytes: 1 }]);
  }).toThrow(/size mismatch/);
  expect(target.missing([file])).toEqual([id]);
  target.copyFrom(source, [file, file]);
  expect(target.read(id)).toEqual(data);
});
