import { formatBytes } from "../runtime/byte-size.js";

// Count physical lines across the whole file, including a final unterminated
// line. Never retain a whole row: a single JSONL entry can be several MiB.
export function sample(limit: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const first = Buffer.alloc(limit),
    last = Buffer.alloc(limit);
  let size = 0,
    lines = 0,
    text = true,
    terminated = true;
  function observe(bytes: Buffer) {
    if (text) {
      try {
        decoder.decode(bytes, { stream: true });
      } catch {
        text = false;
      }
      if (bytes.includes(0)) text = false;
    }
    if (!text) {
      size += bytes.length;
      return;
    }
    for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) lines++;
    if (bytes.length) terminated = bytes.at(-1) === 10;
    if (size < limit) bytes.copy(first, size);
    const keep = Math.min(bytes.length, limit);
    last.copyWithin(0, keep);
    bytes.copy(last, limit - keep, bytes.length - keep);
    size += bytes.length;
  }
  function finish() {
    try {
      decoder.decode();
    } catch {
      text = false;
    }
    const omitted = Math.max(0, size - 2 * limit);
    const prefix = first.subarray(0, Math.min(size, limit));
    const suffix = last.subarray(limit - Math.min(limit, Math.max(0, size - limit)));
    // Skip only continuation bytes at a split, preserving literal U+FFFD.
    let start = 0;
    if (omitted) while (start < suffix.length && ((suffix[start] ?? 0) & 0xc0) === 0x80) start++;
    const head = new TextDecoder("utf-8", { ignoreBOM: true }).decode(prefix, { stream: true });
    return {
      size,
      lines: text ? lines + Number(!terminated) : undefined,
      preview: !text
        ? undefined
        : omitted
          ? head +
            "\n… " +
            formatBytes(size - Buffer.byteLength(head) - suffix.length + start) +
            " omitted …\n" +
            suffix.toString("utf8", start)
          : Buffer.concat([prefix, suffix]).toString("utf8"),
    };
  }
  return { observe, finish };
}

export type AttachmentSample = ReturnType<ReturnType<typeof sample>["finish"]>;
