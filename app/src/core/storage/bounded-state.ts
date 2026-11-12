import { isUtf8 } from "node:buffer";
import { InvalidInput, MissingResource, StateConflict } from "../runtime/input-errors.js";
import { FileChanged, readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";

/** An atomic replacement can update the open inode's ctime while it is being read. */
export function readAtomicSnapshot<T>(read: () => T): T {
  for (let attempt = 0; ; attempt++) {
    try {
      return read();
    } catch (error) {
      if (!(error instanceof FileChanged) || attempt >= 2) throw error;
    }
  }
}

/** Reads and writes pass through the same decoder and byte limit. */
export class BoundedState<T> {
  constructor(
    private readonly file: () => string,
    private readonly limit: number,
    private readonly decode: (value: unknown) => T,
    private readonly empty: () => T,
  ) {}
  private decodeAt(value: unknown): T {
    try {
      return this.decode(value);
    } catch (cause) {
      const message = `${this.file()}: ${cause instanceof Error ? cause.message : String(cause)}`;
      if (cause instanceof InvalidInput) throw new InvalidInput(message, { cause });
      if (cause instanceof MissingResource) throw new MissingResource(message, { cause });
      if (cause instanceof StateConflict) throw new StateConflict(message, { cause });
      throw new Error(message, { cause });
    }
  }
  read(): T {
    const path = this.file();
    let body: string;
    try {
      const bytes = readAtomicSnapshot(() => readBoundedFile(path, this.limit, "state file"));
      if (!isUtf8(bytes)) throw new InvalidInput(`${path}: invalid UTF-8 in state file`);
      body = bytes.toString("utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ENOTDIR") return this.empty();
      throw error;
    }
    let input: unknown;
    try {
      input = JSON.parse(body) as unknown;
    } catch (cause) {
      throw new Error(`${path}: invalid JSON`, { cause });
    }
    return this.decodeAt(input);
  }
  write(value: T): void {
    const body = JSON.stringify(this.decodeAt(value), null, 2) + "\n";
    if (Buffer.byteLength(body) > this.limit) throw new Error(`${this.file()}: state exceeds the size limit`);
    writeAtomic(this.file(), body, 0o600);
  }
}
