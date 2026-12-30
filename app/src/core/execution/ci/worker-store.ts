import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  openSync,
  closeSync,
  readSync,
  writeSync,
  lstatSync,
  existsSync,
  readdirSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { userDirectory } from "../../storage/storage.js";
import { withCacheLockSync } from "../../storage/cache-lock.js";
import { acquireProcessLock, inspectProcessLock } from "../../storage/process-lock.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { record, strings } from "../../runtime/values.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";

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
    const owner = withCacheLockSync(this.directory, () => {
      mkdirSync(leases, { recursive: true, mode: 0o700 });
      const lock = acquireProcessLock(join(leases, randomUUID()));
      if (!lock) throw new Error("Failed to reserve worker cache");
      return lock;
    });
    try {
      return await action();
    } finally {
      owner.release();
    }
  }
  inspect(prune: boolean) {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    return withCacheLockSync(this.directory, () => {
      const leases = join(this.directory, "leases");
      const active =
        existsSync(leases) &&
        readdirSync(leases).some((id) => this.shared || !inspectProcessLock(join(leases, id)).abandoned);
      if (prune && active) throw new Error("Worker cache is in use; retry after active work finishes");
      let bytes = 0,
        objects = 0;
      if (existsSync(this.directory))
        for (const id of readdirSync(this.directory)) {
          if (!hashPattern.test(id)) {
            if (prune && /^[0-9a-f]{64}\.image$/.test(id)) {
              const index = join(this.directory, id),
                stat = lstatSync(index);
              if (stat.isFile() && stat.nlink === 1) unlinkSync(index);
            }
            continue;
          }
          const file = join(this.directory, id);
          const stat = lstatSync(file);
          if (!stat.isFile() || stat.nlink !== 1) continue;
          if (prune) unlinkSync(file);
          bytes += stat.size;
          objects++;
        }
      return { bytes, objects, active, pruned: prune };
    });
  }
  missing(files: Content[]) {
    const unique = new Set(files.flatMap((f) => f.blocks));
    return [...unique].filter((id) => !existsSync(join(this.directory, id)));
  }
  read(id: string) {
    const bytes = readBoundedFile(join(this.directory, contentID(id)), blockBytes, "worker block");
    if (digest(bytes) !== id) throw new Error("Corrupt worker block " + id);
    return bytes;
  }
  put(id: string, bytes: Buffer) {
    if (bytes.length > blockBytes || digest(bytes) !== contentID(id))
      throw new Error("Worker transfer digest mismatch");
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const path = join(this.directory, id);
    if (!existsSync(path)) writeAtomic(path, bytes, 0o600);
  }
  async capture(path: string): Promise<Content> {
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
        this.put(id, chunk);
        blocks.push(id);
        bytes += length;
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
    } finally {
      closeSync(fd);
    }
    return { bytes, blocks };
  }
  async restore(file: Content, path: string) {
    const fd = openSync(path, "wx", 0o600);
    let total = 0;
    try {
      for (const id of file.blocks) {
        const block = this.read(id);
        if (block.length !== Math.min(blockBytes, file.bytes - total)) throw new Error("Worker block size mismatch");
        writeBlock(fd, block);
        total += block.length;
        await new Promise<void>((resolve) => {
          setImmediate(resolve);
        });
      }
      if (total !== file.bytes) throw new Error("Worker file size mismatch");
    } finally {
      closeSync(fd);
    }
  }
}
