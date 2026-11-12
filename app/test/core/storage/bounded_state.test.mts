import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { BoundedState } from "../../../src/core/storage/bounded-state.ts";
import { marker, readRun } from "../../../src/core/storage/logs/log-run.ts";
import * as files from "../../../src/core/runtime/file-reads.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "workbench-state-race-"));
  temporary.push(directory);
  const path = join(directory, "state.json");
  const state = new BoundedState(
    () => path,
    1024,
    (value) => {
      if (typeof value !== "number") throw new Error("Invalid numeric state");
      return value;
    },
    () => 0,
  );
  state.write(1);
  return { path, state };
}
test("a state read retries transient replacement and decodes the complete replacement", () => {
  const { state } = fixture();
  const read = vi.spyOn(files, "readBoundedFile").mockImplementationOnce(() => {
    state.write(2);
    throw new files.FileChanged("State replaced during read");
  });
  expect(state.read()).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);
});
test("persistent changes remain bounded and malformed stable state is not retried", () => {
  const { state, path } = fixture();
  const read = vi.spyOn(files, "readBoundedFile").mockImplementation(() => {
    throw new files.FileChanged("Still changing");
  });
  expect(() => state.read()).toThrow("Still changing");
  expect(read).toHaveBeenCalledTimes(3);
  read.mockRestore();
  const stable = vi.spyOn(files, "readBoundedFile");
  writeFileSync(path, "{}");
  expect(() => state.read()).toThrow("Invalid numeric state");
  expect(stable).toHaveBeenCalledOnce();
});

test("only a missing file means empty state", () => {
  const { path, state } = fixture();
  rmSync(path);
  expect(state.read()).toBe(0);
  const inaccessible = Object.assign(new Error("Access denied"), { code: "EACCES" });
  vi.spyOn(files, "readBoundedFile").mockImplementationOnce(() => {
    throw inaccessible;
  });
  expect(() => state.read()).toThrow(inaccessible);
  writeFileSync(path, Buffer.from([0x22, 0xff, 0x22]));
  expect(() => state.read()).toThrow("invalid UTF-8");
});

test("reading owner metadata tolerates atomic log completion during a read", () => {
  const { path } = fixture();
  const directory = join(path, "..");
  const receipt = join(directory, marker);
  const started = new Date().toISOString();
  writeFileSync(receipt, JSON.stringify({ version: 1, state: "active", started, files: [], errors: [] }));
  const read = vi.spyOn(files, "readBoundedFile").mockImplementationOnce(() => {
    writeFileSync(
      receipt,
      JSON.stringify({
        version: 1,
        state: "completed",
        started,
        completed: started,
        files: [],
        errors: [],
      }),
    );
    throw new files.FileChanged("Receipt replaced during read");
  });
  expect(readRun(directory).state).toBe("completed");
  expect(read).toHaveBeenCalledTimes(2);
});
