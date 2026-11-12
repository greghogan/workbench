import type { Writable } from "node:stream";

/** A bounded observational sink: one omission notice after drain, with failures available to its owner. */
export class BoundedDiagnosticWriter {
  omitted = 0;
  failure: unknown;
  private pending = 0;
  private disposed = false;
  private readonly error = (error: unknown) => {
    this.failure ??= error;
  };
  private readonly written = (error?: Error | null) => {
    if (error) this.error(error);
    if (!this.disposed && this.output.writableLength === 0) this.flushOmissions();
  };
  constructor(
    private readonly output: Writable,
    private readonly notice: (omitted: number) => string,
    private readonly limit = 65536,
  ) {
    output.on("error", this.error);
  }
  write(text: string): boolean {
    if (this.failure) return false;
    // A single diagnostic may exceed a very small queue budget. Never append
    // another record over budget. Completion also fires below the stream high-water mark.
    if (this.output.writableLength && this.output.writableLength + Buffer.byteLength(text) > this.limit) {
      this.omitted++;
      this.pending++;
      return false;
    }
    try {
      this.output.write(text, this.written);
      return true;
    } catch (error) {
      this.failure ??= error;
      return false;
    }
  }
  flushOmissions(final = false): void {
    if (!this.pending || this.failure) return;
    const omitted = this.pending;
    if (final) {
      try {
        this.output.write(this.notice(omitted));
        this.pending = 0;
      } catch (error) {
        this.failure ??= error;
      }
    } else if (!this.output.writableLength) {
      this.pending = 0;
      this.write(this.notice(omitted));
    }
  }
  dispose(): void {
    this.output.removeListener("error", this.error);
    this.disposed = true;
  }
}
