import { isUtf8 } from "node:buffer";
import { InvalidInput } from "./input-errors.js";
import { readBoundedFile, FileChanged } from "./file-reads.js";
import { writeAtomic } from "../scripts/file-publication.mjs";

/** Reads and writes pass through the same decoder and byte limit. */
export class BoundedState<T> {
  constructor(
    private readonly file: () => string,
    private readonly limit: number,
    private readonly decode: (value: unknown) => T,
    private readonly empty: () => T,
  ) {}
  read(): T {
    const path = this.file();
    let body: string;
    for (let attempt = 0; ; attempt++) {
      try {
        const bytes = readBoundedFile(path, this.limit, "state file");
        if (!isUtf8(bytes)) throw new InvalidInput(`${path}: invalid UTF-8 in state file`);
        body = bytes.toString("utf8");
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return this.empty();
        // An atomic replacement can change the open inode's ctime during a read.
        if (!(error instanceof FileChanged) || attempt >= 2) throw error;
      }
    }
    return this.decode(JSON.parse(body) as unknown);
  }
  write(value: T): void {
    const body = JSON.stringify(this.decode(value), null, 2) + "\n";
    if (Buffer.byteLength(body) > this.limit) throw new Error(`${this.file()}: state exceeds the size limit`);
    writeAtomic(this.file(), body, 0o600);
  }
}
