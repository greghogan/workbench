import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  statSync,
  openSync,
  closeSync,
  readSync,
  writeSync,
  lstatSync,
  existsSync,
  readdirSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { userDirectory } from "../../storage/storage.js";
import { withTransferSpace } from "../../artifacts/transfer-space.js";
import { withTransferProgress } from "../../artifacts/artifact-transfer-progress.js";
import { withCacheLockSync, recoverAbandonedCacheLock } from "../../storage/cache-lock.js";
import { acquireProcessLock, inspectProcessLock } from "../../storage/process-lock.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { record, strings } from "../../runtime/values.mjs";
import { hashFile, readBoundedFile } from "../../runtime/file-reads.js";

export const blockBytes = 4 * 1024 * 1024;
export const digest = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
export const workerRoot = () => join(userDirectory("cache"), "ci-workers");
export function contentID(value: unknown) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) throw new Error("Invalid worker content ID");
  return value;
}
export interface Content {
  bytes: number;
  blocks: string[];
}
export function content(value: unknown): Content {
  const item = record(value, "Invalid worker content");
  const bytes = item.bytes;
  const blocks = strings(item.blocks, "Invalid worker blocks").map(contentID);
  if (
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes < 0 ||
    blocks.length !== Math.ceil(bytes / blockBytes)
  )
    throw new Error("Invalid worker content length");
  return { bytes, blocks };
}
export function blockSizes(files: Content[]) {
  const sizes = new Map<string, number>();
  for (const file of files) {
    let remaining = file.bytes;
    for (const id of file.blocks) {
      const bytes = Math.min(remaining, blockBytes);
      if (sizes.has(id) && sizes.get(id) !== bytes) throw new Error("Conflicting worker block lengths");
      sizes.set(contentID(id), bytes);
      remaining -= bytes;
    }
    if (remaining !== 0) throw new Error("Worker file size mismatch");
  }
  return sizes;
}
export function transferBytes(ids: string[], sizes: Map<string, number>) {
  return ids.reduce((sum, id) => {
    const bytes = sizes.get(contentID(id));
    if (bytes === undefined) throw new Error("Worker requested an unrelated block");
    return sum + bytes;
  }, 0);
}
function writeBlock(fd: number, b: Buffer) {
  let offset = 0;
  while (offset < b.length) {
    const n = writeSync(fd, b, offset, b.length - offset);
    if (!n) throw new Error("Short worker file write");
    offset += n;
  }
}
const hashPattern = /^[a-f0-9]{64}$/;
export function workerStorePath(project: string, shared?: string) {
  return shared ? join(shared, "workbench-workers-v1") : join(workerRoot(), "projects", digest(project), "objects");
}

export function withWorkerLock<T>(directory: string, action: () => T) {
  return withCacheLockSync(directory, action, 30_000, (expected) => {
    recoverAbandonedCacheLock(directory, expected);
  });
}

/** Only immutable, verified blocks are shared. Scratch and locks for active
 * sessions are kept outside the namespace of content IDs. */
export class WorkerStore {
  constructor(readonly directory: string) {}
  // A local process table cannot prove that a different machine has stopped.
  get shared() {
    return this.directory.endsWith("workbench-workers-v1");
  }
  async use<T>(action: () => Promise<T> | T) {
    const leases = join(this.directory, "leases");
    const owner = withWorkerLock(this.directory, () => {
      mkdirSync(leases, { recursive: true, mode: 0o700 });
      const lock = acquireProcessLock(join(leases, randomUUID()), true);
      if (!lock) throw new Error("Failed to reserve worker cache");
      return lock;
    });
    try {
      return await action();
    } finally {
      owner.release();
    }
  }
  inspect(prune: boolean, expected?: string) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(this.directory).isDirectory()) throw new Error("Invalid worker cache directory");
    return withWorkerLock(this.directory, () => {
      const leases = join(this.directory, "leases");
      let active = false;
      const abandoned: string[] = [];
      if (existsSync(leases)) {
        for (const name of readdirSync(leases)) {
          const path = join(leases, name);
          if (!this.shared && inspectProcessLock(path).abandoned) abandoned.push(path);
          else active = true;
        }
      }
      if (prune && active) throw new Error("Worker cache is in use; retry after active work finishes");
      const marker = join(this.directory, "storage-id");
      if (!existsSync(marker)) writeAtomic(marker, digest(randomUUID()), 0o600);
      const identity = contentID(readBoundedFile(marker, 64, "worker storage identity").toString());
      const version = createHash("sha256").update(identity).update(String(active));
      const objects = new Map<string, number>();
      const retained = new Set<string>();
      const stale: string[] = [];
      const indexes: string[] = [];
      for (const id of readdirSync(this.directory).sort()) {
        if (!hashPattern.test(id) && !/^[0-9a-f]{64}\.image$/.test(id)) continue;
        const stat = lstatSync(join(this.directory, id), { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n) continue;
        version.update(JSON.stringify([id, String(stat.ino), String(stat.ctimeNs), String(stat.size)]));
        if (hashPattern.test(id)) objects.set(id, Number(stat.size));
        else indexes.push(id);
      }
      // A complete retained archive can be the only copy of an unpublished
      // image. Preserve every referenced block, even across several indexes.
      for (const index of indexes) {
        const data = record(
          JSON.parse(readBoundedFile(join(this.directory, index), 4 * 1024 * 1024, "worker image").toString()),
          "Invalid image",
        );
        const blocks = [...content(data.metadata).blocks, ...content(data.archive).blocks];
        if (blocks.every((id) => objects.has(id))) for (const id of blocks) retained.add(id);
        else stale.push(index);
      }
      const generation = version.digest("hex");
      if (expected !== undefined && generation !== expected) throw new Error("Worker cache changed since preview");
      if (prune) for (const path of abandoned) rmSync(path, { recursive: true });
      let bytes = 0,
        reclaimable = 0;
      for (const [id, size] of objects) {
        bytes += size;
        if (active || retained.has(id)) continue;
        reclaimable += size;
        if (prune) unlinkSync(join(this.directory, id));
      }
      if (prune) for (const id of stale) unlinkSync(join(this.directory, id));
      return {
        bytes,
        objects: objects.size,
        active,
        pruned: prune,
        identity,
        generation,
        reclaimable,
        protected: active ? objects.size : retained.size,
      };
    });
  }
  // Negotiation, acknowledgement and admission can all see the same block.
  // Cache only within this store instance. Reads still verify the actual bytes.
  private readonly verified = new Map<string, string>();
  private valid(id: string) {
    const path = join(this.directory, contentID(id));
    const info = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!info) return false;
    if (!info.isFile() || info.nlink !== 1n) throw new Error("Unsafe worker block " + id);
    if (info.size > blockBytes) return false;
    const key = [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join("/");
    if (this.verified.get(id) === key) return true;
    if (hashFile(path, blockBytes, "worker block") !== id) return false;
    this.verified.set(id, key);
    return true;
  }
  missing(files: Content[]) {
    return [...blockSizes(files).keys()].filter((id) => !this.valid(id));
  }
  receive<T>(
    files: Content[],
    operation: string,
    action: (ids: string[], bytes: number, sizes: Map<string, number>) => T,
  ) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const sizes = blockSizes(files);
    const ids = [...sizes.keys()].filter((id) => !this.valid(id));
    const bytes = transferBytes(ids, sizes);
    return withTransferSpace(this.directory, bytes, operation, () => action(ids, bytes, sizes));
  }
  copyFrom(source: WorkerStore, files: Content[]) {
    this.receive(files, "Copying shared worker inputs", (ids, _bytes, sizes) => {
      for (const id of ids) this.put(id, source.read(id), sizes.get(id));
    });
  }
  read(id: string) {
    const bytes = readBoundedFile(join(this.directory, contentID(id)), blockBytes, "worker block");
    if (digest(bytes) !== id) throw new Error("Corrupt worker block " + id);
    return bytes;
  }
  put(id: string, bytes: Buffer, expected = bytes.length) {
    if (bytes.length !== expected) throw new Error("Worker block size mismatch");
    if (bytes.length > blockBytes || digest(bytes) !== contentID(id))
      throw new Error("Worker transfer digest mismatch");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, id);
    if (!this.valid(id)) writeAtomic(path, bytes, 0o600);
  }
  async capture(path: string): Promise<Content> {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const size = statSync(path).size;
    return withTransferSpace(this.directory, size, "Capturing worker inputs", () =>
      withTransferProgress("capture worker blocks", size, async (progress) => {
        const blocks: string[] = [];
        const fd = openSync(path, "r");
        let bytes = 0;
        try {
          const buffer = Buffer.allocUnsafe(blockBytes);
          for (;;) {
            let length = 0;
            while (length < blockBytes) {
              const n = readSync(fd, buffer, length, blockBytes - length, null);
              if (!n) break;
              length += n;
            }
            if (!length) break;
            const chunk = buffer.subarray(0, length);
            const id = digest(chunk);
            bytes += length;
            if (bytes > size) throw new Error("Worker input grew during capture");
            this.put(id, chunk);
            blocks.push(id);
            progress(bytes);
            await new Promise<void>((resolve) => {
              setImmediate(resolve);
            });
          }
        } finally {
          closeSync(fd);
        }
        return { bytes, blocks };
      }),
    );
  }
  async *blocks(file: Content) {
    let total = 0;
    for (const id of file.blocks) {
      const block = this.read(id);
      if (block.length !== Math.min(blockBytes, file.bytes - total)) throw new Error("Worker block size mismatch");
      yield block;
      total += block.length;
      await new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    }
    if (total !== file.bytes) throw new Error("Worker file size mismatch");
  }
  async restore(file: Content, path: string) {
    const fd = openSync(path, "wx", 0o600);
    try {
      for await (const block of this.blocks(file)) writeBlock(fd, block);
    } finally {
      closeSync(fd);
    }
  }
}
