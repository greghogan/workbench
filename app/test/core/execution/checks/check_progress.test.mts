import stringWidth from "string-width";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CheckLines, CheckProgress } from "../../../../src/core/execution/checks/check-progress.ts";
import { routeDiagnostics, writeDiagnosticText } from "../../../../src/core/diagnostics/diagnostics.mjs";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

function screen(interactive = true, columns = 80, rows = 24) {
  let now = 0;
  const chunks: string[] = [];
  const lines: string[] = [];
  let row = 0,
    column = 0;
  const output = {
    isTTY: interactive,
    columns,
    rows,
    write(text: string) {
      chunks.push(text);
      for (const token of text.replaceAll("\u001b", "\ufffc").match(/\ufffc\[\d+A|\ufffc\[0J|\r|\n|[^\ufffc\r\n]+/g) ??
        []) {
        if (token.startsWith("\ufffc[") && token.endsWith("A")) row -= Number(token.slice(2, -1));
        else if (token === "\ufffc[0J") {
          lines.splice(row);
          column = 0;
        } else if (token === "\r") column = 0;
        else if (token === "\n") {
          row++;
          column = 0;
        } else {
          const previous = lines[row] ?? "";
          lines[row] = previous.slice(0, column) + token + previous.slice(column + token.length);
          column += token.length;
        }
        expect(row).toBeGreaterThanOrEqual(0);
      }
    },
  };
  return {
    chunks,
    lines,
    output,
    progress: new CheckProgress(3, output, () => now),
    advance: (milliseconds: number) => {
      now += milliseconds;
      vi.advanceTimersByTime(milliseconds);
    },
  };
}

test("interactive progress replaces active rows without erasing earlier output", () => {
  const { lines, progress, output } = screen();
  progress.message("Earlier validation passed.");
  progress.startGroup("a", "Python");
  progress.startGroup("b", "Rust");
  progress.event("a", "Python", { step: 1, number: 1, label: "lint", event: "start" });
  progress.event("b", "Rust", { step: 1, number: 2, label: "coverage", event: "start" });
  expect(lines.join("\n")).toContain("[1/3] Python: lint");
  expect(lines.join("\n")).toContain("[2/3] Rust: coverage");
  progress.event("a", "Python", { step: 1, number: 1, label: "lint", event: "pass" });
  progress.finishGroup("a", "Python", false);
  const finished = "[1/3] Passed Python: lint (0.0s)";
  expect(lines).toContain(finished);
  expect(lines.filter((line) => line !== finished).join("\n")).not.toContain("Python:");
  expect(lines.join("\n")).toContain("Rust: coverage");
  expect(lines.filter(Boolean).at(-1)).toBe("Elapsed [0.0s]");
  progress.event("b", "Rust", { step: 1, number: 2, label: "coverage", event: "pass" });
  progress.message("  Coverage vs HEAD: lines 100% (0.00 pp)");
  progress.event("b", "Rust", { step: 2, number: 3, label: "docs", event: "pass" });
  progress.finishGroup("b", "Rust", false);
  progress.diagnostic("Full check logs: /retained/logs\n", (text) => {
    output.write(text);
  });
  expect(lines.filter(Boolean).at(-1)).toBe("Elapsed [0.0s]");
  progress.close(true);
  expect(lines.filter(Boolean)).toEqual([
    "Earlier validation passed.",
    finished,
    "[2/3] Passed Rust: coverage (0.0s)",
    "  Coverage vs HEAD: lines 100% (0.00 pp)",
    "[3/3] Passed Rust: docs (0.0s)",
    "Full check logs: /retained/logs",
    "Passed 3/3 checks in 0.0s.",
  ]);
});

test("redirected output keeps planned numbers when concurrent checks finish out of order", () => {
  const { chunks, progress } = screen(false, 200);
  progress.startGroup("a", "Python");
  progress.startGroup("b", "Rust");
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "start" });
  progress.event("b", "Rust", { step: 1, number: 2, label: "lint", event: "start" });
  progress.event("b", "Rust", { step: 1, number: 2, label: "lint", event: "pass" });
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
  progress.finishGroup("a", "Python", false);
  progress.finishGroup("b", "Rust", false);
  progress.close(true);
  expect(chunks.join("")).not.toContain("\u001b");
  expect(progress.completed).toBe(2);
  expect(chunks.join("").split("\n").filter(Boolean)).toEqual([
    "Starting Python",
    "Starting Rust",
    "[1/3] Running Python: test",
    "[2/3] Running Rust: lint",
    "[2/3] Passed Rust: lint (0.0s)",
    "[1/3] Passed Python: test (0.0s)",
    "Completed Python (0.0s)",
    "Completed Rust (0.0s)",
    "Passed 2/3 checks in 0.0s.",
  ]);
});

test("status diagnostics preserve the final log path and leave no timer in scrollback", () => {
  const { lines, progress, output, advance } = screen();
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation((text) => {
    output.write(String(text));
    return true;
  });
  const restore = routeDiagnostics((text, forward) => {
    progress.diagnostic(text, forward);
  });
  try {
    progress.startGroup("a", "Python");
    progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
    progress.finishGroup("a", "Python", false);
    advance(1250);
    writeDiagnosticText("Full check logs: /retained/logs");
    progress.close(true);
    expect(lines.filter(Boolean)).toEqual([
      "[1/3] Passed Python: test (0.0s)",
      "Full check logs: /retained/logs",
      "Passed 1/3 checks in 1.3s.",
    ]);
  } finally {
    restore();
    stderr.mockRestore();
    progress.close(false);
  }
});

test("narrow terminals clip labels and sanitize external controls before redraw", () => {
  const { chunks, progress } = screen(true, 24);
  progress.startGroup("a", "Long label " + "é".repeat(100) + "\u001b[2J");
  const frames = chunks.filter((text) => text.includes("Elapsed"));
  expect(frames.length).toBeGreaterThan(0);
  for (const frame of frames)
    for (const line of frame.trimEnd().split("\n")) expect(stringWidth(line)).toBeLessThan(24);
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "fail" });
  progress.stop();
  progress.finishGroup("a", "Python", true);
  progress.close(false);
  expect(chunks.join("")).not.toContain("\u001b[2J");
});

test("diagnostic output temporarily removes the tracker and restores pending updates", () => {
  const { lines, progress } = screen();
  progress.startGroup("a", "Python");
  progress.suspend();
  progress.message("Deferred diagnostic");
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
  expect(lines.filter(Boolean)).toEqual([]);
  progress.resume();
  expect(lines[0]).toBe("Deferred diagnostic");
  expect(lines).toContain("[1/3] Passed Python: test (0.0s)");
  expect(lines.filter(Boolean).at(-1)).toBe("Elapsed [0.0s]");
  progress.finishGroup("a", "Python", false);
  progress.close(false);
});

test("line decoding preserves UTF-8 boundaries and recovers after an oversized diagnostic", () => {
  const lines: string[] = [];
  const decoder = new CheckLines((line) => lines.push(line));
  const bytes = Buffer.from(
    "héllo\nWORKBENCH_CHECK_EVENT\tstart\t1\n" + "x".repeat(70000) + "\nWORKBENCH_CHECK_EVENT\tpass\t1\nlast",
  );
  for (let index = 0; index < bytes.length; index += 3) decoder.push(bytes.subarray(index, index + 3));
  decoder.end();
  expect(lines).toEqual(["héllo", "WORKBENCH_CHECK_EVENT\tstart\t1", "WORKBENCH_CHECK_EVENT\tpass\t1", "last"]);
});

test("verbose decoding preserves oversized diagnostics without unbounded line buffering", () => {
  const ordinary: string[] = [],
    oversized: string[] = [];
  const decoder = new CheckLines(
    (line) => ordinary.push(line),
    (part) => oversized.push(part),
  );
  const text = "é".repeat(70000) + "\n";
  const bytes = Buffer.from(text + "next\n");
  for (let index = 0; index < bytes.length; index += 4096) decoder.push(bytes.subarray(index, index + 4096));
  decoder.end();
  expect(oversized.join("")).toBe(text);
  expect(ordinary).toEqual(["next"]);
});

test("a terminal with unknown dimensions uses readable fallback dimensions", () => {
  const { chunks, progress } = screen(true, 0);
  progress.startGroup("a", "Python");
  expect(chunks.join("")).toContain("Python: preparing / finishing session");
  progress.finishGroup("a", "Python", false);
  progress.close(false);
});

test("active runtimes refresh while completed task durations remain fixed in scrollback", () => {
  const { lines, chunks, progress, advance } = screen(true, 120);
  progress.startGroup("a", "Python");
  progress.event("a", "Python", { step: 1, number: 1, label: "lint", event: "start" });
  advance(1250);
  expect(lines.join("\n")).toContain("Python: lint [1.3s]");
  progress.event("a", "Python", { step: 1, number: 1, label: "lint", event: "pass" });
  progress.event("a", "Python", { step: 2, number: 2, label: "test", event: "start" });
  advance(2000);
  expect(lines.join("\n")).toContain("Passed Python: lint (1.3s)");
  expect(lines.join("\n")).toContain("Python: test [2.0s]");
  expect(chunks.join("").match(/Passed Python: lint/g)).toHaveLength(1);
  progress.event("a", "Python", { step: 2, number: 2, label: "test", event: "pass" });
  progress.finishGroup("a", "Python", false);
  expect(vi.getTimerCount()).toBe(1);
  advance(2000);
  expect(lines.filter(Boolean).at(-1)).toBe("Elapsed [5.3s]");
  progress.close(true);
  expect(vi.getTimerCount()).toBe(0);
  expect(lines.filter(Boolean).at(-1)).toBe("Passed 2/3 checks in 5.3s.");
  expect(lines.join("\n")).not.toContain("Elapsed");
  expect(chunks.join("")).not.toContain("checks completed");
  const closed = chunks.join("");
  advance(1000);
  progress.close(true);
  expect(chunks.join("")).toBe(closed);
});

test.each([1, 2, 3, 5])("the active pane stays within a %s-row viewport", (rows) => {
  const { chunks, progress, advance } = screen(true, 32, rows);
  for (const id of ["a", "b", "c", "d"]) progress.startGroup(id, "Very long language label");
  advance(1000);
  for (const chunk of chunks.filter((value) => !value.startsWith("\u001b"))) {
    expect(chunk.trimEnd().split("\n").length).toBeLessThanOrEqual(Math.max(1, rows - 1));
    for (const line of chunk.trimEnd().split("\n")) expect(stringWidth(line)).toBeLessThan(32);
  }
  progress.stop();
  progress.close(false);
  expect(vi.getTimerCount()).toBe(0);
});

test("plain progress has fixed completed runtimes and no refresh timer", () => {
  const { chunks, progress, advance } = screen(false);
  progress.startGroup("a", "Python");
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "start" });
  advance(65000);
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
  progress.finishGroup("a", "Python", false);
  progress.close(true);
  expect(chunks.join("")).toContain("Passed Python: test (1m 05s)");
  expect(vi.getTimerCount()).toBe(0);
  expect(chunks.join("")).not.toContain("\u001b");
});

test("cancelled groups are reported without claiming completion or failure", () => {
  const { chunks, progress } = screen(false);
  progress.startGroup("a", "Python");
  progress.stop();
  progress.finishGroup("a", "Python", "cancelled");
  progress.close(false);
  expect(chunks.join("")).toContain("Cancelled Python");
  expect(chunks.join("")).not.toContain("Completed Python");
  expect(chunks.join("")).not.toContain("Failed Python");
  expect(progress.completed).toBe(0);
});

test("cancellation clears active rows and stops animation and late progress events immediately", () => {
  const { lines, progress, advance } = screen();
  progress.startGroup("a", "Python");
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "start" });
  progress.stop();
  expect(vi.getTimerCount()).toBe(0);
  const stopped = [...lines];
  advance(1250);
  progress.stop();
  progress.startGroup("b", "Rust");
  progress.event("a", "Python", { step: 1, number: 1, label: "test", event: "pass" });
  progress.event("b", "Rust", { step: 2, number: 3, label: "build", event: "start" });
  expect(lines).toEqual(stopped);
  expect(lines.filter(Boolean)).toEqual(["Cancelling; waiting for cleanup."]);
  expect(progress.completed).toBe(0);
  progress.finishGroup("a", "Python", "cancelled");
  advance(1000);
  expect(vi.getTimerCount()).toBe(0);
  progress.close(false);
  expect(lines.filter(Boolean)).toEqual([
    "Cancelling; waiting for cleanup.",
    "[1/3] Cancelled Python: test (1.3s)",
    "Stopped 0/3 checks in 2.3s.",
  ]);
});

test("plain heartbeats show only long-running active checks and their latest captured output", () => {
  const { progress, chunks, advance } = screen(false);
  progress.startGroup("g", "demo");
  progress.event("g", "demo", { step: 1, number: 1, label: "types", event: "start" });
  progress.event("g", "demo", { step: 2, number: 2, label: "coverage", event: "start" });
  progress.event("g", "demo", { step: 1, number: 1, label: "types", event: "pass" });
  progress.activity("g", []);
  expect(chunks.join("")).not.toContain("Still running");
  advance(60_000);
  progress.activity("g", [
    [1, 123],
    [2, 456],
  ]);
  expect(chunks.at(-1)).toContain("[2/3] Still running demo: coverage (1m 00s; last output 1970-01-01T00:00:00.456Z)");
  progress.activity("g", []);
  expect(chunks.at(-1)).toContain("no captured output");
  progress.event("g", "demo", { step: 2, number: 2, label: "coverage", event: "pass" });
  const size = chunks.length;
  progress.activity("g", [[2, 789]]);
  expect(chunks).toHaveLength(size);
});
