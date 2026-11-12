// Generated from diagnostic-text.mts; edit the TypeScript source.
import { StringDecoder } from "node:string_decoder";
import { Transform } from "node:stream";
import { finished } from "node:stream/promises";
import { stripVTControlCharacters } from "node:util";
const credentialNames = "(?:authorization|password|api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|token|client[_-]?secret|private[_-]?key|secret)";
const safeText = (text) => stripVTControlCharacters(text).replace(/\p{Cc}/gu, (c) => c === "\n" || c === "	" ? c : "");
let measureWidth = (text) => Buffer.byteLength(text);
const textWidth = (text) => measureWidth(text.replaceAll("	", "        "));
function setDiagnosticTextWidth(measure) {
  const previous = measureWidth;
  measureWidth = measure;
  return () => {
    measureWidth = previous;
  };
}
const diagnosticColumns = (columns) => columns !== void 0 && Number.isSafeInteger(columns) && columns > 0 ? Math.min(80, columns) : 80;
function wrapDiagnosticText(text, columns = process.stderr.columns) {
  const width = diagnosticColumns(columns);
  const sources = safeText(text).split("\n");
  const frames = /* @__PURE__ */ new Set();
  for (const [index, source] of sources.entries()) {
    if (/^\s*(?:\|\s*)?[\^~]+(?:\s.*)?$/u.test(source)) {
      frames.add(index);
      if (index > 0) frames.add(index - 1);
    }
    if (/^\s*(?:>\s*)?\d+\s*\||^\s*\|/u.test(source)) frames.add(index);
  }
  return sources.flatMap((source, index) => {
    if (frames.has(index) || textWidth(source) <= width) return [source];
    const indent = /^[ \t]*/u.exec(source)?.[0] ?? "";
    const continuation = indent || "  ";
    const lines = [];
    let line = "", offset = 0;
    for (const word of source.matchAll(/'(?:[^']|'\\'')*'\S*|"(?:\\.|[^"\\])*"\S*|`[^`]*`\S*|\S+/gu)) {
      const gap = source.slice(offset, word.index);
      if (offset > 0 && textWidth(line + gap + word[0]) > width) {
        lines.push(line);
        line = continuation + word[0];
      } else line += gap + word[0];
      offset = word.index + word[0].length;
    }
    lines.push(line + source.slice(offset));
    return lines;
  }).join("\n");
}
function formatDiagnosticSections({ summary, groups = [], next }) {
  return [
    summary,
    ...groups.filter((group) => group.items.length).map(({ heading, items }) => `${heading}:
${items.map((item) => `  - ${item}`).join("\n")}`),
    next
  ].filter((paragraph) => paragraph !== void 0 && paragraph !== "").join("\n\n");
}
function formatDiagnosticMessage(header, message, columns = process.stderr.columns) {
  const text = `${header} ${message}`;
  return wrapDiagnosticText(
    message.includes("\n") || textWidth(text) > diagnosticColumns(columns) ? `${header}

${message.split("\n").map((line) => line ? `  ${line}` : "").join("\n")}` : text,
    columns
  );
}
function secretValues(env = process.env) {
  return Object.entries(env).flatMap(
    ([key, value]) => /(?:TOKEN|PASSWORD|SECRET|API_KEY|AUTHORIZATION|CREDENTIAL)/i.test(key) && value && value.length >= 6 && value.length <= 16384 ? [value] : []
  );
}
function redact(text, secrets = secretValues()) {
  let result = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length))
    result = result.split(secret).join("[REDACTED]");
  return result.replace(/https?:\/\/[^\s<>"']+/g, (text2) => {
    try {
      const url = new URL(text2);
      return url.origin + url.pathname;
    } catch {
      return "[invalid URL]";
    }
  }).replace(
    new RegExp(
      String.raw`\b(${credentialNames}["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:Bearer\s+)?[^\s,;]+)`,
      "gi"
    ),
    (_all, prefix, value) => prefix + (value.startsWith('"') ? '"[REDACTED]"' : value.startsWith("'") ? "'[REDACTED]'" : "[REDACTED]")
  );
}
function clipped(text, maximum = 4096, secrets = secretValues()) {
  return boundedText(safeText(redact(text, secrets)), maximum);
}
function boundedText(text, maximum = 4096) {
  const bytes = Buffer.from(text);
  if (bytes.length <= maximum) return { text: bytes.toString(), omitted: 0 };
  const budget = Math.max(0, maximum - 64);
  let head = Math.floor(budget / 2), tail = bytes.length - (budget - head);
  while (head > 0 && ((bytes[head] ?? 0) & 192) === 128) head--;
  while (tail < bytes.length && ((bytes[tail] ?? 0) & 192) === 128) tail++;
  const omitted = tail - head;
  return {
    text: `${bytes.subarray(0, head).toString()}[${String(omitted)} diagnostic bytes omitted]${bytes.subarray(tail).toString()}`,
    omitted
  };
}
class DiagnosticCapture {
  constructor(limit = 65536) {
    this.limit = limit;
    if (!Number.isSafeInteger(limit) || limit < 2 || limit > 1048576)
      throw new Error("diagnostic capture limit must be between 2 and 1048576 bytes");
  }
  limit;
  buffer = Buffer.alloc(0);
  cursor = 0;
  total = 0;
  add(bytes) {
    if (!bytes.length) return;
    const offset = this.total;
    this.total += bytes.length;
    if (this.buffer.length < Math.min(this.total, this.limit)) {
      const next = Buffer.alloc(Math.min(this.limit, Math.max(256, this.total, this.buffer.length * 2)));
      this.buffer.copy(next);
      this.buffer = next;
    }
    if (offset < this.limit) {
      const copied2 = bytes.copy(this.buffer, offset);
      if (copied2 === bytes.length) return;
      bytes = bytes.subarray(copied2);
    }
    const start = Math.floor(this.limit / 2);
    const capacity = this.limit - start;
    if (bytes.length >= capacity) {
      bytes.copy(this.buffer, start, bytes.length - capacity);
      this.cursor = 0;
      return;
    }
    const copied = bytes.copy(this.buffer, start + this.cursor);
    if (copied < bytes.length) bytes.copy(this.buffer, start, copied);
    this.cursor = (this.cursor + bytes.length) % capacity;
  }
  text() {
    return redact(this.rawText());
  }
  /** Only structured decoders may use raw capture; display paths must call text(). */
  rawText() {
    if (this.total <= this.limit) return this.buffer.toString("utf8", 0, this.total);
    const start = Math.floor(this.limit / 2);
    const first = this.buffer.subarray(0, start);
    const ring = this.buffer.subarray(start);
    const last = this.cursor ? Buffer.concat([ring.subarray(this.cursor), ring.subarray(0, this.cursor)]) : ring;
    let head = first.length, tail = 0;
    if (head) {
      let lead = head - 1;
      while (lead > 0 && ((first[lead] ?? 0) & 192) === 128) lead--;
      const byte = first[lead] ?? 0;
      const width = byte < 128 ? 1 : byte < 224 ? 2 : byte < 240 ? 3 : 4;
      if (head - lead < width) head = lead;
    }
    while (tail < last.length && ((last[tail] ?? 0) & 192) === 128) tail++;
    const skipped = this.total - head - (last.length - tail);
    return first.subarray(0, head).toString("utf8") + `
[${String(skipped)} diagnostic bytes omitted]
` + last.subarray(tail).toString("utf8");
  }
  get bytes() {
    return this.total;
  }
}
class DiagnosticRedactor extends Transform {
  constructor(secrets = secretValues()) {
    super();
    this.secrets = secrets;
    this.overlap = Math.max(4096, ...secrets.map((secret) => secret.length));
    this.multiline = secrets.some((secret) => secret.includes("\n"));
  }
  secrets;
  decoder = new StringDecoder("utf8");
  pending = "";
  overlap;
  multiline;
  continuation;
  escaped = false;
  _transform(bytes, _encoding, callback) {
    this.pending += this.decoder.write(bytes);
    if (this.continuation) {
      let boundary = -1;
      if (this.continuation === '"' || this.continuation === "'") {
        for (let index = 0; index < this.pending.length; index++) {
          const character = this.pending[index];
          if (this.escaped) this.escaped = false;
          else if (character === "\\") this.escaped = true;
          else if (character === this.continuation) {
            boundary = index + 1;
            break;
          }
        }
      } else {
        boundary = (this.continuation === "url" ? /[\s<>"']/ : /[\s,;]/).exec(this.pending)?.index ?? -1;
      }
      if (boundary < 0) {
        this.pending = "";
        callback();
        return;
      }
      this.pending = this.pending.slice(boundary);
      this.continuation = void 0;
      this.escaped = false;
    }
    for (const secret of this.secrets) this.pending = this.pending.split(secret).join("[REDACTED]");
    const url = /https?:\/\/[^\s<>"']*$/.exec(this.pending);
    const credential = new RegExp(
      String.raw`\b${credentialNames}["']?\s*[:=]\s*(?:"(?:\\[\s\S]|[^"\\])*\\?|'(?:\\[\s\S]|[^'\\])*\\?|(?:Bearer\s+)?[^\s,;"']*)$`,
      "i"
    ).exec(this.pending);
    const token = url && (!credential || url.index < credential.index) ? url : credential;
    if (token && token[0].length > this.overlap) {
      this.push(
        redact(this.pending.slice(0, token.index), this.secrets) + "[REDACTED: oversized token continuation omitted]"
      );
      const quote = token === credential ? /[:=]\s*(["'])/.exec(token[0])?.[1] : void 0;
      this.continuation = quote === '"' || quote === "'" ? quote : token === url ? "url" : "credential";
      this.escaped = (/\\+$/.exec(token[0])?.[0].length ?? 0) % 2 === 1;
      this.pending = "";
    } else {
      const prefix = redact(token ? this.pending.slice(0, token.index) : this.pending, this.secrets);
      this.pending = prefix + (token?.[0] ?? "");
      const newline = prefix.lastIndexOf("\n");
      const end = Math.min(
        prefix.length,
        newline >= 0 && !this.multiline ? newline + 1 : Math.max(0, this.pending.length - this.overlap)
      );
      this.push(this.pending.slice(0, end));
      this.pending = this.pending.slice(end);
    }
    callback();
  }
  _flush(callback) {
    if (!this.continuation) this.push(redact(this.pending + this.decoder.end(), this.secrets));
    callback();
  }
}
function retainDiagnosticStream(source, destination, secrets) {
  const redactor = new DiagnosticRedactor(secrets);
  const fail = (error) => {
    source.unpipe(redactor);
    redactor.unpipe(destination);
    redactor.destroy(error);
    source.resume();
  };
  const close = () => {
    if (!source.readableEnded) fail(new Error("Diagnostic source closed before its output was drained"));
  };
  source.on("error", fail);
  source.on("close", close);
  destination.on("error", fail);
  const completion = finished(redactor, { cleanup: true }).finally(() => {
    source.removeListener("error", fail);
    source.removeListener("close", close);
    destination.removeListener("error", fail);
  });
  source.pipe(redactor).pipe(destination, { end: false });
  return completion;
}
export {
  DiagnosticCapture,
  DiagnosticRedactor,
  boundedText,
  clipped,
  credentialNames,
  formatDiagnosticMessage,
  formatDiagnosticSections,
  redact,
  retainDiagnosticStream,
  safeText,
  secretValues,
  setDiagnosticTextWidth,
  wrapDiagnosticText
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImRpYWdub3N0aWMtdGV4dC5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgU3RyaW5nRGVjb2RlciB9IGZyb20gXCJub2RlOnN0cmluZ19kZWNvZGVyXCI7XG5pbXBvcnQgeyBUcmFuc2Zvcm0sIHR5cGUgVHJhbnNmb3JtQ2FsbGJhY2ssIHR5cGUgUmVhZGFibGUsIHR5cGUgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgeyBzdHJpcFZUQ29udHJvbENoYXJhY3RlcnMgfSBmcm9tIFwibm9kZTp1dGlsXCI7XG5cbmV4cG9ydCBjb25zdCBjcmVkZW50aWFsTmFtZXMgPVxuICBcIig/OmF1dGhvcml6YXRpb258cGFzc3dvcmR8YXBpW18tXT9rZXl8YWNjZXNzW18tXT90b2tlbnxyZWZyZXNoW18tXT90b2tlbnxpZFtfLV0/dG9rZW58dG9rZW58Y2xpZW50W18tXT9zZWNyZXR8cHJpdmF0ZVtfLV0/a2V5fHNlY3JldClcIjtcbmV4cG9ydCBjb25zdCBzYWZlVGV4dCA9ICh0ZXh0OiBzdHJpbmcpID0+XG4gIHN0cmlwVlRDb250cm9sQ2hhcmFjdGVycyh0ZXh0KS5yZXBsYWNlKC9cXHB7Q2N9L2d1LCAoYykgPT4gKGMgPT09IFwiXFxuXCIgfHwgYyA9PT0gXCJcXHRcIiA/IGMgOiBcIlwiKSk7XG5cbi8vIEJvb3RzdHJhcCBjYW5ub3QgbG9hZCB0aGUgbW9kZXJuIHRlcm1pbmFsLXdpZHRoIGRlcGVuZGVuY3kuIFVURi04IGJ5dGVzIHByb3ZpZGUgYSBjb25zZXJ2YXRpdmUgd2lkdGggdGhlcmUuXG5sZXQgbWVhc3VyZVdpZHRoID0gKHRleHQ6IHN0cmluZykgPT4gQnVmZmVyLmJ5dGVMZW5ndGgodGV4dCk7XG5jb25zdCB0ZXh0V2lkdGggPSAodGV4dDogc3RyaW5nKSA9PiBtZWFzdXJlV2lkdGgodGV4dC5yZXBsYWNlQWxsKFwiXFx0XCIsIFwiICAgICAgICBcIikpO1xuZXhwb3J0IGZ1bmN0aW9uIHNldERpYWdub3N0aWNUZXh0V2lkdGgobWVhc3VyZTogKHRleHQ6IHN0cmluZykgPT4gbnVtYmVyKTogKCkgPT4gdm9pZCB7XG4gIGNvbnN0IHByZXZpb3VzID0gbWVhc3VyZVdpZHRoO1xuICBtZWFzdXJlV2lkdGggPSBtZWFzdXJlO1xuICByZXR1cm4gKCkgPT4ge1xuICAgIG1lYXN1cmVXaWR0aCA9IHByZXZpb3VzO1xuICB9O1xufVxuY29uc3QgZGlhZ25vc3RpY0NvbHVtbnMgPSAoY29sdW1uczogbnVtYmVyIHwgdW5kZWZpbmVkKSA9PlxuICBjb2x1bW5zICE9PSB1bmRlZmluZWQgJiYgTnVtYmVyLmlzU2FmZUludGVnZXIoY29sdW1ucykgJiYgY29sdW1ucyA+IDAgPyBNYXRoLm1pbig4MCwgY29sdW1ucykgOiA4MDtcblxuLyoqIFdyYXAgcHJvc2UgYXQgd29yZCBib3VuZGFyaWVzOyB2YWx1ZXMgYW5kIHNvdXJjZSBmcmFtZXMgcmV0YWluIHRoZWlyIGV4YWN0IGNvbnRlbnRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHdyYXBEaWFnbm9zdGljVGV4dCh0ZXh0OiBzdHJpbmcsIGNvbHVtbnMgPSBwcm9jZXNzLnN0ZGVyci5jb2x1bW5zKTogc3RyaW5nIHtcbiAgY29uc3Qgd2lkdGggPSBkaWFnbm9zdGljQ29sdW1ucyhjb2x1bW5zKTtcbiAgY29uc3Qgc291cmNlcyA9IHNhZmVUZXh0KHRleHQpLnNwbGl0KFwiXFxuXCIpO1xuICBjb25zdCBmcmFtZXMgPSBuZXcgU2V0PG51bWJlcj4oKTtcbiAgZm9yIChjb25zdCBbaW5kZXgsIHNvdXJjZV0gb2Ygc291cmNlcy5lbnRyaWVzKCkpIHtcbiAgICBpZiAoL15cXHMqKD86XFx8XFxzKik/W1xcXn5dKyg/Olxccy4qKT8kL3UudGVzdChzb3VyY2UpKSB7XG4gICAgICBmcmFtZXMuYWRkKGluZGV4KTtcbiAgICAgIGlmIChpbmRleCA+IDApIGZyYW1lcy5hZGQoaW5kZXggLSAxKTtcbiAgICB9XG4gICAgaWYgKC9eXFxzKig/Oj5cXHMqKT9cXGQrXFxzKlxcfHxeXFxzKlxcfC91LnRlc3Qoc291cmNlKSkgZnJhbWVzLmFkZChpbmRleCk7XG4gIH1cbiAgcmV0dXJuIHNvdXJjZXNcbiAgICAuZmxhdE1hcCgoc291cmNlLCBpbmRleCkgPT4ge1xuICAgICAgaWYgKGZyYW1lcy5oYXMoaW5kZXgpIHx8IHRleHRXaWR0aChzb3VyY2UpIDw9IHdpZHRoKSByZXR1cm4gW3NvdXJjZV07XG4gICAgICBjb25zdCBpbmRlbnQgPSAvXlsgXFx0XSovdS5leGVjKHNvdXJjZSk/LlswXSA/PyBcIlwiO1xuICAgICAgY29uc3QgY29udGludWF0aW9uID0gaW5kZW50IHx8IFwiICBcIjtcbiAgICAgIGNvbnN0IGxpbmVzOiBzdHJpbmdbXSA9IFtdO1xuICAgICAgbGV0IGxpbmUgPSBcIlwiLFxuICAgICAgICBvZmZzZXQgPSAwO1xuICAgICAgZm9yIChjb25zdCB3b3JkIG9mIHNvdXJjZS5tYXRjaEFsbCgvJyg/OlteJ118J1xcXFwnJykqJ1xcUyp8XCIoPzpcXFxcLnxbXlwiXFxcXF0pKlwiXFxTKnxgW15gXSpgXFxTKnxcXFMrL2d1KSkge1xuICAgICAgICBjb25zdCBnYXAgPSBzb3VyY2Uuc2xpY2Uob2Zmc2V0LCB3b3JkLmluZGV4KTtcbiAgICAgICAgaWYgKG9mZnNldCA+IDAgJiYgdGV4dFdpZHRoKGxpbmUgKyBnYXAgKyB3b3JkWzBdKSA+IHdpZHRoKSB7XG4gICAgICAgICAgbGluZXMucHVzaChsaW5lKTtcbiAgICAgICAgICBsaW5lID0gY29udGludWF0aW9uICsgd29yZFswXTtcbiAgICAgICAgfSBlbHNlIGxpbmUgKz0gZ2FwICsgd29yZFswXTtcbiAgICAgICAgb2Zmc2V0ID0gd29yZC5pbmRleCArIHdvcmRbMF0ubGVuZ3RoO1xuICAgICAgfVxuICAgICAgbGluZXMucHVzaChsaW5lICsgc291cmNlLnNsaWNlKG9mZnNldCkpO1xuICAgICAgcmV0dXJuIGxpbmVzO1xuICAgIH0pXG4gICAgLmpvaW4oXCJcXG5cIik7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgRGlhZ25vc3RpY01lc3NhZ2Uge1xuICBzdW1tYXJ5OiBzdHJpbmc7XG4gIGdyb3Vwcz86IHJlYWRvbmx5IHsgaGVhZGluZzogc3RyaW5nOyBpdGVtczogcmVhZG9ubHkgc3RyaW5nW10gfVtdO1xuICBuZXh0Pzogc3RyaW5nO1xufVxuXG4vKiogS2VlcCB0aGUgc3VtbWFyeSwgYWZmZWN0ZWQgaXRlbXMsIGFuZCByZWNvdmVyeSBhY3Rpb24gaW4gc2VwYXJhdGUgcGFyYWdyYXBocy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBmb3JtYXREaWFnbm9zdGljU2VjdGlvbnMoeyBzdW1tYXJ5LCBncm91cHMgPSBbXSwgbmV4dCB9OiBEaWFnbm9zdGljTWVzc2FnZSk6IHN0cmluZyB7XG4gIHJldHVybiBbXG4gICAgc3VtbWFyeSxcbiAgICAuLi5ncm91cHNcbiAgICAgIC5maWx0ZXIoKGdyb3VwKSA9PiBncm91cC5pdGVtcy5sZW5ndGgpXG4gICAgICAubWFwKCh7IGhlYWRpbmcsIGl0ZW1zIH0pID0+IGAke2hlYWRpbmd9OlxcbiR7aXRlbXMubWFwKChpdGVtKSA9PiBgICAtICR7aXRlbX1gKS5qb2luKFwiXFxuXCIpfWApLFxuICAgIG5leHQsXG4gIF1cbiAgICAuZmlsdGVyKChwYXJhZ3JhcGgpID0+IHBhcmFncmFwaCAhPT0gdW5kZWZpbmVkICYmIHBhcmFncmFwaCAhPT0gXCJcIilcbiAgICAuam9pbihcIlxcblxcblwiKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZvcm1hdERpYWdub3N0aWNNZXNzYWdlKGhlYWRlcjogc3RyaW5nLCBtZXNzYWdlOiBzdHJpbmcsIGNvbHVtbnMgPSBwcm9jZXNzLnN0ZGVyci5jb2x1bW5zKTogc3RyaW5nIHtcbiAgY29uc3QgdGV4dCA9IGAke2hlYWRlcn0gJHttZXNzYWdlfWA7XG4gIHJldHVybiB3cmFwRGlhZ25vc3RpY1RleHQoXG4gICAgbWVzc2FnZS5pbmNsdWRlcyhcIlxcblwiKSB8fCB0ZXh0V2lkdGgodGV4dCkgPiBkaWFnbm9zdGljQ29sdW1ucyhjb2x1bW5zKVxuICAgICAgPyBgJHtoZWFkZXJ9XFxuXFxuJHttZXNzYWdlXG4gICAgICAgICAgLnNwbGl0KFwiXFxuXCIpXG4gICAgICAgICAgLm1hcCgobGluZSkgPT4gKGxpbmUgPyBgICAke2xpbmV9YCA6IFwiXCIpKVxuICAgICAgICAgIC5qb2luKFwiXFxuXCIpfWBcbiAgICAgIDogdGV4dCxcbiAgICBjb2x1bW5zLFxuICApO1xufVxuZXhwb3J0IGZ1bmN0aW9uIHNlY3JldFZhbHVlcyhlbnY6IE5vZGVKUy5Qcm9jZXNzRW52ID0gcHJvY2Vzcy5lbnYpOiBzdHJpbmdbXSB7XG4gIHJldHVybiBPYmplY3QuZW50cmllcyhlbnYpLmZsYXRNYXAoKFtrZXksIHZhbHVlXSkgPT5cbiAgICAvKD86VE9LRU58UEFTU1dPUkR8U0VDUkVUfEFQSV9LRVl8QVVUSE9SSVpBVElPTnxDUkVERU5USUFMKS9pLnRlc3Qoa2V5KSAmJlxuICAgIHZhbHVlICYmXG4gICAgdmFsdWUubGVuZ3RoID49IDYgJiZcbiAgICB2YWx1ZS5sZW5ndGggPD0gMTYzODRcbiAgICAgID8gW3ZhbHVlXVxuICAgICAgOiBbXSxcbiAgKTtcbn1cbmV4cG9ydCBmdW5jdGlvbiByZWRhY3QodGV4dDogc3RyaW5nLCBzZWNyZXRzID0gc2VjcmV0VmFsdWVzKCkpOiBzdHJpbmcge1xuICBsZXQgcmVzdWx0ID0gdGV4dDtcbiAgZm9yIChjb25zdCBzZWNyZXQgb2YgWy4uLnNlY3JldHNdLnNvcnQoKGEsIGIpID0+IGIubGVuZ3RoIC0gYS5sZW5ndGgpKVxuICAgIHJlc3VsdCA9IHJlc3VsdC5zcGxpdChzZWNyZXQpLmpvaW4oXCJbUkVEQUNURURdXCIpO1xuICByZXR1cm4gcmVzdWx0XG4gICAgLnJlcGxhY2UoL2h0dHBzPzpcXC9cXC9bXlxcczw+XCInXSsvZywgKHRleHQpID0+IHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbnN0IHVybCA9IG5ldyBVUkwodGV4dCk7XG4gICAgICAgIHJldHVybiB1cmwub3JpZ2luICsgdXJsLnBhdGhuYW1lO1xuICAgICAgfSBjYXRjaCB7XG4gICAgICAgIHJldHVybiBcIltpbnZhbGlkIFVSTF1cIjtcbiAgICAgIH1cbiAgICB9KVxuICAgIC5yZXBsYWNlKFxuICAgICAgbmV3IFJlZ0V4cChcbiAgICAgICAgU3RyaW5nLnJhd2BcXGIoJHtjcmVkZW50aWFsTmFtZXN9W1wiJ10/XFxzKls6PV1cXHMqKShcIig/OlxcXFwufFteXCJcXFxcXSkqXCJ8Jyg/OlxcXFwufFteJ1xcXFxdKSonfCg/OkJlYXJlclxccyspP1teXFxzLDtdKylgLFxuICAgICAgICBcImdpXCIsXG4gICAgICApLFxuICAgICAgKF9hbGwsIHByZWZpeDogc3RyaW5nLCB2YWx1ZTogc3RyaW5nKSA9PlxuICAgICAgICBwcmVmaXggKyAodmFsdWUuc3RhcnRzV2l0aCgnXCInKSA/ICdcIltSRURBQ1RFRF1cIicgOiB2YWx1ZS5zdGFydHNXaXRoKFwiJ1wiKSA/IFwiJ1tSRURBQ1RFRF0nXCIgOiBcIltSRURBQ1RFRF1cIiksXG4gICAgKTtcbn1cbmV4cG9ydCBmdW5jdGlvbiBjbGlwcGVkKHRleHQ6IHN0cmluZywgbWF4aW11bSA9IDQwOTYsIHNlY3JldHMgPSBzZWNyZXRWYWx1ZXMoKSk6IHsgdGV4dDogc3RyaW5nOyBvbWl0dGVkOiBudW1iZXIgfSB7XG4gIHJldHVybiBib3VuZGVkVGV4dChzYWZlVGV4dChyZWRhY3QodGV4dCwgc2VjcmV0cykpLCBtYXhpbXVtKTtcbn1cbmV4cG9ydCBmdW5jdGlvbiBib3VuZGVkVGV4dCh0ZXh0OiBzdHJpbmcsIG1heGltdW0gPSA0MDk2KTogeyB0ZXh0OiBzdHJpbmc7IG9taXR0ZWQ6IG51bWJlciB9IHtcbiAgY29uc3QgYnl0ZXMgPSBCdWZmZXIuZnJvbSh0ZXh0KTtcbiAgaWYgKGJ5dGVzLmxlbmd0aCA8PSBtYXhpbXVtKSByZXR1cm4geyB0ZXh0OiBieXRlcy50b1N0cmluZygpLCBvbWl0dGVkOiAwIH07XG4gIGNvbnN0IGJ1ZGdldCA9IE1hdGgubWF4KDAsIG1heGltdW0gLSA2NCk7XG4gIGxldCBoZWFkID0gTWF0aC5mbG9vcihidWRnZXQgLyAyKSxcbiAgICB0YWlsID0gYnl0ZXMubGVuZ3RoIC0gKGJ1ZGdldCAtIGhlYWQpO1xuICB3aGlsZSAoaGVhZCA+IDAgJiYgKChieXRlc1toZWFkXSA/PyAwKSAmIDB4YzApID09PSAweDgwKSBoZWFkLS07XG4gIHdoaWxlICh0YWlsIDwgYnl0ZXMubGVuZ3RoICYmICgoYnl0ZXNbdGFpbF0gPz8gMCkgJiAweGMwKSA9PT0gMHg4MCkgdGFpbCsrO1xuICBjb25zdCBvbWl0dGVkID0gdGFpbCAtIGhlYWQ7XG4gIHJldHVybiB7XG4gICAgdGV4dDogYCR7Ynl0ZXMuc3ViYXJyYXkoMCwgaGVhZCkudG9TdHJpbmcoKX1bJHtTdHJpbmcob21pdHRlZCl9IGRpYWdub3N0aWMgYnl0ZXMgb21pdHRlZF0ke2J5dGVzLnN1YmFycmF5KHRhaWwpLnRvU3RyaW5nKCl9YCxcbiAgICBvbWl0dGVkLFxuICB9O1xufVxuLyoqIEJvdW5kZWQgVVRGLTggaGVhZC90YWlsIGNhcHR1cmUgY291bnRzIGV2ZXJ5IG9taXR0ZWQgYnl0ZSwgaW5jbHVkaW5nIG92ZXJzaXplZCBmaXJzdCBjaHVua3MuICovXG5leHBvcnQgY2xhc3MgRGlhZ25vc3RpY0NhcHR1cmUge1xuICBwcml2YXRlIGJ1ZmZlciA9IEJ1ZmZlci5hbGxvYygwKTtcbiAgcHJpdmF0ZSBjdXJzb3IgPSAwO1xuICBwcml2YXRlIHRvdGFsID0gMDtcbiAgY29uc3RydWN0b3IocHJpdmF0ZSByZWFkb25seSBsaW1pdCA9IDY1NTM2KSB7XG4gICAgaWYgKCFOdW1iZXIuaXNTYWZlSW50ZWdlcihsaW1pdCkgfHwgbGltaXQgPCAyIHx8IGxpbWl0ID4gMTA0ODU3NilcbiAgICAgIHRocm93IG5ldyBFcnJvcihcImRpYWdub3N0aWMgY2FwdHVyZSBsaW1pdCBtdXN0IGJlIGJldHdlZW4gMiBhbmQgMTA0ODU3NiBieXRlc1wiKTtcbiAgfVxuICBhZGQoYnl0ZXM6IEJ1ZmZlcik6IHZvaWQge1xuICAgIGlmICghYnl0ZXMubGVuZ3RoKSByZXR1cm47XG4gICAgY29uc3Qgb2Zmc2V0ID0gdGhpcy50b3RhbDtcbiAgICB0aGlzLnRvdGFsICs9IGJ5dGVzLmxlbmd0aDtcbiAgICAvLyBTbWFsbCBjYXB0dXJlcyBncm93IG9uIGRlbWFuZC4gS2VlcCBhIGNvbnRpZ3VvdXMgcHJlZml4IHVudGlsIHRoZSBsaW1pdFxuICAgIC8vIGlzIHJlYWNoZWQsIHRoZW4gcm90YXRlIG9ubHkgdGhlIHN1ZmZpeCwgd2l0aG91dCBjb3B5aW5nIHByaW9yIGNodW5rcy5cbiAgICBpZiAodGhpcy5idWZmZXIubGVuZ3RoIDwgTWF0aC5taW4odGhpcy50b3RhbCwgdGhpcy5saW1pdCkpIHtcbiAgICAgIGNvbnN0IG5leHQgPSBCdWZmZXIuYWxsb2MoTWF0aC5taW4odGhpcy5saW1pdCwgTWF0aC5tYXgoMjU2LCB0aGlzLnRvdGFsLCB0aGlzLmJ1ZmZlci5sZW5ndGggKiAyKSkpO1xuICAgICAgdGhpcy5idWZmZXIuY29weShuZXh0KTtcbiAgICAgIHRoaXMuYnVmZmVyID0gbmV4dDtcbiAgICB9XG4gICAgaWYgKG9mZnNldCA8IHRoaXMubGltaXQpIHtcbiAgICAgIGNvbnN0IGNvcGllZCA9IGJ5dGVzLmNvcHkodGhpcy5idWZmZXIsIG9mZnNldCk7XG4gICAgICBpZiAoY29waWVkID09PSBieXRlcy5sZW5ndGgpIHJldHVybjtcbiAgICAgIGJ5dGVzID0gYnl0ZXMuc3ViYXJyYXkoY29waWVkKTtcbiAgICB9XG4gICAgY29uc3Qgc3RhcnQgPSBNYXRoLmZsb29yKHRoaXMubGltaXQgLyAyKTtcbiAgICBjb25zdCBjYXBhY2l0eSA9IHRoaXMubGltaXQgLSBzdGFydDtcbiAgICBpZiAoYnl0ZXMubGVuZ3RoID49IGNhcGFjaXR5KSB7XG4gICAgICBieXRlcy5jb3B5KHRoaXMuYnVmZmVyLCBzdGFydCwgYnl0ZXMubGVuZ3RoIC0gY2FwYWNpdHkpO1xuICAgICAgdGhpcy5jdXJzb3IgPSAwO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBjb3BpZWQgPSBieXRlcy5jb3B5KHRoaXMuYnVmZmVyLCBzdGFydCArIHRoaXMuY3Vyc29yKTtcbiAgICBpZiAoY29waWVkIDwgYnl0ZXMubGVuZ3RoKSBieXRlcy5jb3B5KHRoaXMuYnVmZmVyLCBzdGFydCwgY29waWVkKTtcbiAgICB0aGlzLmN1cnNvciA9ICh0aGlzLmN1cnNvciArIGJ5dGVzLmxlbmd0aCkgJSBjYXBhY2l0eTtcbiAgfVxuICB0ZXh0KCk6IHN0cmluZyB7XG4gICAgcmV0dXJuIHJlZGFjdCh0aGlzLnJhd1RleHQoKSk7XG4gIH1cbiAgLyoqIE9ubHkgc3RydWN0dXJlZCBkZWNvZGVycyBtYXkgdXNlIHJhdyBjYXB0dXJlOyBkaXNwbGF5IHBhdGhzIG11c3QgY2FsbCB0ZXh0KCkuICovXG4gIHJhd1RleHQoKTogc3RyaW5nIHtcbiAgICBpZiAodGhpcy50b3RhbCA8PSB0aGlzLmxpbWl0KSByZXR1cm4gdGhpcy5idWZmZXIudG9TdHJpbmcoXCJ1dGY4XCIsIDAsIHRoaXMudG90YWwpO1xuICAgIGNvbnN0IHN0YXJ0ID0gTWF0aC5mbG9vcih0aGlzLmxpbWl0IC8gMik7XG4gICAgY29uc3QgZmlyc3QgPSB0aGlzLmJ1ZmZlci5zdWJhcnJheSgwLCBzdGFydCk7XG4gICAgY29uc3QgcmluZyA9IHRoaXMuYnVmZmVyLnN1YmFycmF5KHN0YXJ0KTtcbiAgICBjb25zdCBsYXN0ID0gdGhpcy5jdXJzb3IgPyBCdWZmZXIuY29uY2F0KFtyaW5nLnN1YmFycmF5KHRoaXMuY3Vyc29yKSwgcmluZy5zdWJhcnJheSgwLCB0aGlzLmN1cnNvcildKSA6IHJpbmc7XG4gICAgbGV0IGhlYWQgPSBmaXJzdC5sZW5ndGgsXG4gICAgICB0YWlsID0gMDtcbiAgICBpZiAoaGVhZCkge1xuICAgICAgbGV0IGxlYWQgPSBoZWFkIC0gMTtcbiAgICAgIHdoaWxlIChsZWFkID4gMCAmJiAoKGZpcnN0W2xlYWRdID8/IDApICYgMHhjMCkgPT09IDB4ODApIGxlYWQtLTtcbiAgICAgIGNvbnN0IGJ5dGUgPSBmaXJzdFtsZWFkXSA/PyAwO1xuICAgICAgY29uc3Qgd2lkdGggPSBieXRlIDwgMHg4MCA/IDEgOiBieXRlIDwgMHhlMCA/IDIgOiBieXRlIDwgMHhmMCA/IDMgOiA0O1xuICAgICAgaWYgKGhlYWQgLSBsZWFkIDwgd2lkdGgpIGhlYWQgPSBsZWFkO1xuICAgIH1cbiAgICB3aGlsZSAodGFpbCA8IGxhc3QubGVuZ3RoICYmICgobGFzdFt0YWlsXSA/PyAwKSAmIDB4YzApID09PSAweDgwKSB0YWlsKys7XG4gICAgY29uc3Qgc2tpcHBlZCA9IHRoaXMudG90YWwgLSBoZWFkIC0gKGxhc3QubGVuZ3RoIC0gdGFpbCk7XG4gICAgcmV0dXJuIChcbiAgICAgIGZpcnN0LnN1YmFycmF5KDAsIGhlYWQpLnRvU3RyaW5nKFwidXRmOFwiKSArXG4gICAgICBgXFxuWyR7U3RyaW5nKHNraXBwZWQpfSBkaWFnbm9zdGljIGJ5dGVzIG9taXR0ZWRdXFxuYCArXG4gICAgICBsYXN0LnN1YmFycmF5KHRhaWwpLnRvU3RyaW5nKFwidXRmOFwiKVxuICAgICk7XG4gIH1cbiAgZ2V0IGJ5dGVzKCk6IG51bWJlciB7XG4gICAgcmV0dXJuIHRoaXMudG90YWw7XG4gIH1cbn1cblxuLyoqIFJlZGFjdCBzZWNyZXRzIGFjcm9zcyBzdHJlYW0gY2h1bmsgYm91bmRhcmllcyB3aXRob3V0IGJ1ZmZlcmluZyBhbiBlbnRpcmUgbG9nLiAqL1xuZXhwb3J0IGNsYXNzIERpYWdub3N0aWNSZWRhY3RvciBleHRlbmRzIFRyYW5zZm9ybSB7XG4gIHByaXZhdGUgcmVhZG9ubHkgZGVjb2RlciA9IG5ldyBTdHJpbmdEZWNvZGVyKFwidXRmOFwiKTtcbiAgcHJpdmF0ZSBwZW5kaW5nID0gXCJcIjtcbiAgcHJpdmF0ZSByZWFkb25seSBvdmVybGFwOiBudW1iZXI7XG4gIHByaXZhdGUgcmVhZG9ubHkgbXVsdGlsaW5lOiBib29sZWFuO1xuICBwcml2YXRlIGNvbnRpbnVhdGlvbjogXCJ1cmxcIiB8IFwiY3JlZGVudGlhbFwiIHwgJ1wiJyB8IFwiJ1wiIHwgdW5kZWZpbmVkO1xuICBwcml2YXRlIGVzY2FwZWQgPSBmYWxzZTtcbiAgY29uc3RydWN0b3IocHJpdmF0ZSByZWFkb25seSBzZWNyZXRzID0gc2VjcmV0VmFsdWVzKCkpIHtcbiAgICBzdXBlcigpO1xuICAgIHRoaXMub3ZlcmxhcCA9IE1hdGgubWF4KDQwOTYsIC4uLnNlY3JldHMubWFwKChzZWNyZXQpID0+IHNlY3JldC5sZW5ndGgpKTtcbiAgICB0aGlzLm11bHRpbGluZSA9IHNlY3JldHMuc29tZSgoc2VjcmV0KSA9PiBzZWNyZXQuaW5jbHVkZXMoXCJcXG5cIikpO1xuICB9XG4gIG92ZXJyaWRlIF90cmFuc2Zvcm0oYnl0ZXM6IEJ1ZmZlciwgX2VuY29kaW5nOiBCdWZmZXJFbmNvZGluZywgY2FsbGJhY2s6IFRyYW5zZm9ybUNhbGxiYWNrKTogdm9pZCB7XG4gICAgdGhpcy5wZW5kaW5nICs9IHRoaXMuZGVjb2Rlci53cml0ZShieXRlcyk7XG4gICAgaWYgKHRoaXMuY29udGludWF0aW9uKSB7XG4gICAgICBsZXQgYm91bmRhcnkgPSAtMTtcbiAgICAgIGlmICh0aGlzLmNvbnRpbnVhdGlvbiA9PT0gJ1wiJyB8fCB0aGlzLmNvbnRpbnVhdGlvbiA9PT0gXCInXCIpIHtcbiAgICAgICAgZm9yIChsZXQgaW5kZXggPSAwOyBpbmRleCA8IHRoaXMucGVuZGluZy5sZW5ndGg7IGluZGV4KyspIHtcbiAgICAgICAgICBjb25zdCBjaGFyYWN0ZXIgPSB0aGlzLnBlbmRpbmdbaW5kZXhdO1xuICAgICAgICAgIGlmICh0aGlzLmVzY2FwZWQpIHRoaXMuZXNjYXBlZCA9IGZhbHNlO1xuICAgICAgICAgIGVsc2UgaWYgKGNoYXJhY3RlciA9PT0gXCJcXFxcXCIpIHRoaXMuZXNjYXBlZCA9IHRydWU7XG4gICAgICAgICAgZWxzZSBpZiAoY2hhcmFjdGVyID09PSB0aGlzLmNvbnRpbnVhdGlvbikge1xuICAgICAgICAgICAgYm91bmRhcnkgPSBpbmRleCArIDE7XG4gICAgICAgICAgICBicmVhaztcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIGJvdW5kYXJ5ID0gKHRoaXMuY29udGludWF0aW9uID09PSBcInVybFwiID8gL1tcXHM8PlwiJ10vIDogL1tcXHMsO10vKS5leGVjKHRoaXMucGVuZGluZyk/LmluZGV4ID8/IC0xO1xuICAgICAgfVxuICAgICAgaWYgKGJvdW5kYXJ5IDwgMCkge1xuICAgICAgICB0aGlzLnBlbmRpbmcgPSBcIlwiO1xuICAgICAgICBjYWxsYmFjaygpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICB0aGlzLnBlbmRpbmcgPSB0aGlzLnBlbmRpbmcuc2xpY2UoYm91bmRhcnkpO1xuICAgICAgdGhpcy5jb250aW51YXRpb24gPSB1bmRlZmluZWQ7XG4gICAgICB0aGlzLmVzY2FwZWQgPSBmYWxzZTtcbiAgICB9XG4gICAgZm9yIChjb25zdCBzZWNyZXQgb2YgdGhpcy5zZWNyZXRzKSB0aGlzLnBlbmRpbmcgPSB0aGlzLnBlbmRpbmcuc3BsaXQoc2VjcmV0KS5qb2luKFwiW1JFREFDVEVEXVwiKTtcbiAgICBjb25zdCB1cmwgPSAvaHR0cHM/OlxcL1xcL1teXFxzPD5cIiddKiQvLmV4ZWModGhpcy5wZW5kaW5nKTtcbiAgICBjb25zdCBjcmVkZW50aWFsID0gbmV3IFJlZ0V4cChcbiAgICAgIFN0cmluZy5yYXdgXFxiJHtjcmVkZW50aWFsTmFtZXN9W1wiJ10/XFxzKls6PV1cXHMqKD86XCIoPzpcXFxcW1xcc1xcU118W15cIlxcXFxdKSpcXFxcP3wnKD86XFxcXFtcXHNcXFNdfFteJ1xcXFxdKSpcXFxcP3woPzpCZWFyZXJcXHMrKT9bXlxccyw7XCInXSopJGAsXG4gICAgICBcImlcIixcbiAgICApLmV4ZWModGhpcy5wZW5kaW5nKTtcbiAgICBjb25zdCB0b2tlbiA9IHVybCAmJiAoIWNyZWRlbnRpYWwgfHwgdXJsLmluZGV4IDwgY3JlZGVudGlhbC5pbmRleCkgPyB1cmwgOiBjcmVkZW50aWFsO1xuICAgIGlmICh0b2tlbiAmJiB0b2tlblswXS5sZW5ndGggPiB0aGlzLm92ZXJsYXApIHtcbiAgICAgIHRoaXMucHVzaChcbiAgICAgICAgcmVkYWN0KHRoaXMucGVuZGluZy5zbGljZSgwLCB0b2tlbi5pbmRleCksIHRoaXMuc2VjcmV0cykgKyBcIltSRURBQ1RFRDogb3ZlcnNpemVkIHRva2VuIGNvbnRpbnVhdGlvbiBvbWl0dGVkXVwiLFxuICAgICAgKTtcbiAgICAgIGNvbnN0IHF1b3RlID0gdG9rZW4gPT09IGNyZWRlbnRpYWwgPyAvWzo9XVxccyooW1wiJ10pLy5leGVjKHRva2VuWzBdKT8uWzFdIDogdW5kZWZpbmVkO1xuICAgICAgdGhpcy5jb250aW51YXRpb24gPSBxdW90ZSA9PT0gJ1wiJyB8fCBxdW90ZSA9PT0gXCInXCIgPyBxdW90ZSA6IHRva2VuID09PSB1cmwgPyBcInVybFwiIDogXCJjcmVkZW50aWFsXCI7XG4gICAgICB0aGlzLmVzY2FwZWQgPSAoL1xcXFwrJC8uZXhlYyh0b2tlblswXSk/LlswXS5sZW5ndGggPz8gMCkgJSAyID09PSAxO1xuICAgICAgdGhpcy5wZW5kaW5nID0gXCJcIjtcbiAgICB9IGVsc2Uge1xuICAgICAgLy8gUmVkYWN0IGNvbXBsZXRlIHRva2VucyBiZWZvcmUgY2hvb3NpbmcgYSBjaHVuayBib3VuZGFyeSwgd2hpbGUgcmV0YWluaW5nIGluY29tcGxldGUgdGFpbHMgdmVyYmF0aW0uXG4gICAgICBjb25zdCBwcmVmaXggPSByZWRhY3QodG9rZW4gPyB0aGlzLnBlbmRpbmcuc2xpY2UoMCwgdG9rZW4uaW5kZXgpIDogdGhpcy5wZW5kaW5nLCB0aGlzLnNlY3JldHMpO1xuICAgICAgdGhpcy5wZW5kaW5nID0gcHJlZml4ICsgKHRva2VuPy5bMF0gPz8gXCJcIik7XG4gICAgICBjb25zdCBuZXdsaW5lID0gcHJlZml4Lmxhc3RJbmRleE9mKFwiXFxuXCIpO1xuICAgICAgY29uc3QgZW5kID0gTWF0aC5taW4oXG4gICAgICAgIHByZWZpeC5sZW5ndGgsXG4gICAgICAgIG5ld2xpbmUgPj0gMCAmJiAhdGhpcy5tdWx0aWxpbmUgPyBuZXdsaW5lICsgMSA6IE1hdGgubWF4KDAsIHRoaXMucGVuZGluZy5sZW5ndGggLSB0aGlzLm92ZXJsYXApLFxuICAgICAgKTtcbiAgICAgIHRoaXMucHVzaCh0aGlzLnBlbmRpbmcuc2xpY2UoMCwgZW5kKSk7XG4gICAgICB0aGlzLnBlbmRpbmcgPSB0aGlzLnBlbmRpbmcuc2xpY2UoZW5kKTtcbiAgICB9XG4gICAgY2FsbGJhY2soKTtcbiAgfVxuICBvdmVycmlkZSBfZmx1c2goY2FsbGJhY2s6IFRyYW5zZm9ybUNhbGxiYWNrKTogdm9pZCB7XG4gICAgaWYgKCF0aGlzLmNvbnRpbnVhdGlvbikgdGhpcy5wdXNoKHJlZGFjdCh0aGlzLnBlbmRpbmcgKyB0aGlzLmRlY29kZXIuZW5kKCksIHRoaXMuc2VjcmV0cykpO1xuICAgIGNhbGxiYWNrKCk7XG4gIH1cbn1cblxuLyoqIERyYWluIHJlZGFjdGVkIGJ5dGVzIGJlZm9yZSBjbG9zaW5nIGEgcmV0YWluZWQgbG9nOyBhIGZhaWxlZCBzaW5rIG11c3Qgbm90IHN0YWxsIHRoZSBjaGlsZCBwcm9jZXNzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHJldGFpbkRpYWdub3N0aWNTdHJlYW0oc291cmNlOiBSZWFkYWJsZSwgZGVzdGluYXRpb246IFdyaXRhYmxlLCBzZWNyZXRzPzogc3RyaW5nW10pOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3QgcmVkYWN0b3IgPSBuZXcgRGlhZ25vc3RpY1JlZGFjdG9yKHNlY3JldHMpO1xuICBjb25zdCBmYWlsID0gKGVycm9yOiBFcnJvcikgPT4ge1xuICAgIHNvdXJjZS51bnBpcGUocmVkYWN0b3IpO1xuICAgIHJlZGFjdG9yLnVucGlwZShkZXN0aW5hdGlvbik7XG4gICAgcmVkYWN0b3IuZGVzdHJveShlcnJvcik7XG4gICAgc291cmNlLnJlc3VtZSgpO1xuICB9O1xuICBjb25zdCBjbG9zZSA9ICgpID0+IHtcbiAgICBpZiAoIXNvdXJjZS5yZWFkYWJsZUVuZGVkKSBmYWlsKG5ldyBFcnJvcihcIkRpYWdub3N0aWMgc291cmNlIGNsb3NlZCBiZWZvcmUgaXRzIG91dHB1dCB3YXMgZHJhaW5lZFwiKSk7XG4gIH07XG4gIHNvdXJjZS5vbihcImVycm9yXCIsIGZhaWwpO1xuICBzb3VyY2Uub24oXCJjbG9zZVwiLCBjbG9zZSk7XG4gIGRlc3RpbmF0aW9uLm9uKFwiZXJyb3JcIiwgZmFpbCk7XG4gIGNvbnN0IGNvbXBsZXRpb24gPSBmaW5pc2hlZChyZWRhY3RvciwgeyBjbGVhbnVwOiB0cnVlIH0pLmZpbmFsbHkoKCkgPT4ge1xuICAgIHNvdXJjZS5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWwpO1xuICAgIHNvdXJjZS5yZW1vdmVMaXN0ZW5lcihcImNsb3NlXCIsIGNsb3NlKTtcbiAgICBkZXN0aW5hdGlvbi5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWwpO1xuICB9KTtcbiAgc291cmNlLnBpcGUocmVkYWN0b3IpLnBpcGUoZGVzdGluYXRpb24sIHsgZW5kOiBmYWxzZSB9KTtcbiAgcmV0dXJuIGNvbXBsZXRpb247XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLHFCQUFxQjtBQUM5QixTQUFTLGlCQUF1RTtBQUNoRixTQUFTLGdCQUFnQjtBQUN6QixTQUFTLGdDQUFnQztBQUVsQyxNQUFNLGtCQUNYO0FBQ0ssTUFBTSxXQUFXLENBQUMsU0FDdkIseUJBQXlCLElBQUksRUFBRSxRQUFRLFlBQVksQ0FBQyxNQUFPLE1BQU0sUUFBUSxNQUFNLE1BQU8sSUFBSSxFQUFHO0FBRy9GLElBQUksZUFBZSxDQUFDLFNBQWlCLE9BQU8sV0FBVyxJQUFJO0FBQzNELE1BQU0sWUFBWSxDQUFDLFNBQWlCLGFBQWEsS0FBSyxXQUFXLEtBQU0sVUFBVSxDQUFDO0FBQzNFLFNBQVMsdUJBQXVCLFNBQStDO0FBQ3BGLFFBQU0sV0FBVztBQUNqQixpQkFBZTtBQUNmLFNBQU8sTUFBTTtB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S0FBSyxNQUFNO0FBQ2hFLFdBQUssVUFBVTtBQUFBLElBQ2pCLE9BQU87QUFFTCxZQUFNLFNBQVMsT0FBTyxRQUFRLEtBQUssUUFBUSxNQUFNLEdBQUcsTUFBTSxLQUFLLElBQUksS0FBSyxTQUFTLEtBQUssT0FBTztBQUM3RixXQUFLLFVBQVUsVUFBVSxRQUFRLENBQUMsS0FBSztBQUN2QyxZQUFNLFVBQVUsT0FBTyxZQUFZLElBQUk7QUFDdkMsWUFBTSxNQUFNLEtBQUs7QUFBQSxRQUNmLE9BQU87QUFBQSxRQUNQLFdBQVcsS0FBSyxDQUFDLEtBQUssWUFBWSxVQUFVLElBQUksS0FBSyxJQUFJLEdBQUcsS0FBSyxRQUFRLFNBQVMsS0FBSyxPQUFPO0FBQUEsTUFDaEc7QUFDQSxXQUFLLEtBQUssS0FBSyxRQUFRLE1BQU0sR0FBRyxHQUFHLENBQUM7QUFDcEMsV0FBSyxVQUFVLEtBQUssUUFBUSxNQUFNLEdBQUc7QUFBQSxJQUN2QztBQUNBLGFBQVM7QUFBQSxFQUNYO0FBQUEsRUFDUyxPQUFPLFVBQW1DO0FBQ2pELFFBQUksQ0FBQyxLQUFLLGFBQWMsTUFBSyxLQUFLLE9BQU8sS0FBSyxVQUFVLEtBQUssUUFBUSxJQUFJLEdBQUcsS0FBSyxPQUFPLENBQUM7QUFDekYsYUFBUztBQUFBLEVBQ1g7QUFDRjtBQUdPLFNBQVMsdUJBQXVCLFFBQWtCLGFBQXVCLFNBQW1DO0FBQ2pILFFBQU0sV0FBVyxJQUFJLG1CQUFtQixPQUFPO0FBQy9DLFFBQU0sT0FBTyxDQUFDLFVBQWlCO0FBQzdCLFdBQU8sT0FBTyxRQUFRO0FBQ3RCLGFBQVMsT0FBTyxXQUFXO0FBQzNCLGFBQVMsUUFBUSxLQUFLO0FBQ3RCLFdBQU8sT0FBTztBQUFBLEVBQ2hCO0FBQ0EsUUFBTSxRQUFRLE1BQU07QUFDbEIsUUFBSSxDQUFDLE9BQU8sY0FBZSxNQUFLLElBQUksTUFBTSx3REFBd0QsQ0FBQztBQUFBLEVBQ3JHO0FBQ0EsU0FBTyxHQUFHLFNBQVMsSUFBSTtBQUN2QixTQUFPLEdBQUcsU0FBUyxLQUFLO0FBQ3hCLGNBQVksR0FBRyxTQUFTLElBQUk7QUFDNUIsUUFBTSxhQUFhLFNBQVMsVUFBVSxFQUFFLFNBQVMsS0FBSyxDQUFDLEVBQUUsUUFBUSxNQUFNO0FBQ3JFLFdBQU8sZUFBZSxTQUFTLElBQUk7QUFDbkMsV0FBTyxlQUFlLFNBQVMsS0FBSztBQUNwQyxnQkFBWSxlQUFlLFNBQVMsSUFBSTtBQUFBLEVBQzFDLENBQUM7QUFDRCxTQUFPLEtBQUssUUFBUSxFQUFFLEtBQUssYUFBYSxFQUFFLEtBQUssTUFBTSxDQUFDO0FBQ3RELFNBQU87QUFDVDsiLCJuYW1lcyI6WyJ0ZXh0IiwiY29waWVkIl0sImZpbGUiOiJhcHAvc3JjL2NvcmUvZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy10ZXh0Lm1qcyJ9
