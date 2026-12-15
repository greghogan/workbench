import { decodeCacheError, decodeCacheProgress } from "../../../src/server/cache/cache-protocol.ts";
import { InventoryService } from "../../../src/server/cache/inventory-service.ts";
import { OverviewService } from "../../../src/server/cache/overview-service.ts";
import { cacheRowKey } from "../../../src/server/cache/cache-view-model.ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { join, resolve } from "node:path";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { invalidateCacheSize } from "../../../src/core/storage/cache-generation.mjs";
import { emptyInventory } from "../../../src/server/cache/cache-inventory.ts";
import { CacheTasks } from "../../../src/server/cache/cache-worker.ts";
import { workerFailure } from "../../../src/server/http/error-response.ts";

const workers = vi.hoisted(
  () =>
    [] as (import("node:events").EventEmitter & {
      postMessage: ReturnType<typeof vi.fn>;
      terminate: ReturnType<typeof vi.fn<() => Promise<number>>>;
    })[],
);
vi.mock("node:worker_threads", async () => {
  const { EventEmitter } = await import("node:events");
  class Worker extends EventEmitter {
    private readonly readOnly: boolean;
    postMessage = vi.fn((message: unknown) => {
      if (message && typeof message === "object" && "cancel" in message && this.readOnly)
        queueMicrotask(() => this.emit("exit", 0));
    });
    terminate = vi.fn(() => {
      this.emit("exit", 1);
      return Promise.resolve(1);
    });
    constructor(_path: string, options: { workerData: { workbenchCache: { kind: string; digest?: string } } }) {
      super();
      const task = options.workerData.workbenchCache;
      this.readOnly =
        ["overview", "inventory", "measure", "project", "assets"].includes(task.kind) && task.digest === undefined;
      workers.push(this);
    }
  }
  return { Worker, parentPort: null };
});
const inventoriesUnderTest: InventoryService[] = [];
let state: string;
beforeEach(() => {
  state = mkdtempSync(join(tmpdir(), "workbench-cache-service-"));
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
});
function inventoryService(tasks: CacheTasks): InventoryService {
  const service = new InventoryService(() => tasks);
  inventoriesUnderTest.push(service);
  return service;
}
afterEach(() => {
  for (const service of inventoriesUnderTest.splice(0)) service.close();
  workers.splice(0);
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(state, { recursive: true, force: true });
});
const distribution = resolve(import.meta.dirname, "../../../..");
test("Projects starts only an overview worker and accepts independently completed cache totals", async () => {
  const tasks = new CacheTasks(distribution);
  const run = vi.spyOn(tasks, "run");
  const publish = vi.fn();
  const overview = new OverviewService(tasks, publish);
  const path = resolve("checkout");
  const row = cacheRowKey("project-", path);
  const pending = { text: "Calculating…", title: "Size measurement is pending", uncertain: false, pending: true };
  const value = {
    projects: [{ id: "b".repeat(24), path, name: "Fixture", state: "registered", updated: "2026-01-01T00:00:00Z" }],
    totals: {
      [row]: {
        quantities: { owned: { ...pending }, eligible: pending, retained: pending, tools: pending, shared: pending },
        images: "0 B",
      },
    },
    issues: [],
  };
  try {
    expect(overview.read().refreshing).toBe(true);
    expect(run.mock.calls.map(([task]) => task.kind)).toEqual(["overview"]);
    workers[0]?.emit("message", { progress: { kind: "overview", value } });
    expect(overview.read().totals[row]?.quantities.owned).toEqual(pending);
    const size = { cell: row + "-owned", text: "5 B", title: "Measured filesystem estimate" };
    workers[0]?.emit("message", { progress: { kind: "project-size", size } });
    expect(publish).toHaveBeenLastCalledWith(size);
    expect(overview.read().totals[row]?.quantities).toMatchObject({
      owned: { text: "5 B", pending: false },
      eligible: { text: "Calculating…", pending: true },
    });
    const detail = tasks.run({ kind: "inventory" });
    workers[1]?.emit("message", { value: emptyInventory() });
    workers[1]?.emit("exit", 0);
    await expect(detail).resolves.toEqual(emptyInventory());
  } finally {
    overview.close();
    await tasks.close();
  }
});
test("automatic inventory refresh reuses the snapshot for fifteen minutes", async () => {
  vi.useFakeTimers();
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  try {
    await inventories.read();
    const worker = workers[0];
    if (!worker) throw new Error("Missing inventory worker");
    worker.emit("message", { value: emptyInventory() });
    worker.emit("exit", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(inventories.refreshing).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    await inventories.read();
    expect(workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(14 * 60_000 + 44_999);
    await inventories.read();
    expect(workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await inventories.read();
    expect(workers).toHaveLength(2);
  } finally {
    inventories.close();
    await tasks.close();
  }
});
test("cache scans can finish after arbitrarily long elapsed time", async () => {
  vi.useFakeTimers();
  const tasks = new CacheTasks(distribution),
    result = tasks.run({ kind: "inventory" });
  let completed = false;
  void result.then(() => {
    completed = true;
  });
  const worker = workers[0];
  if (!worker) throw new Error("Expected inspection worker");
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
  expect(worker.terminate).not.toHaveBeenCalled();
  expect(completed).toBe(false);
  worker.emit("message", { value: emptyInventory() });
  worker.emit("exit", 0);
  await expect(result).resolves.toEqual(emptyInventory());
  await tasks.close();
});

test("failed inventory refreshes retain the complete values and retry automatically after backoff", async () => {
  vi.useFakeTimers();
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  const original = emptyInventory();
  original.kept = ["/retained"];
  try {
    await inventories.read();
    workers[0]?.emit("message", { value: original });
    workers[0]?.emit("exit", 0);
    await vi.advanceTimersByTimeAsync(0);
    inventories.invalidate();
    await inventories.read();
    workers[1]?.emit("message", workerFailure(new Error("Temporary inventory failure")));
    workers[1]?.emit("exit", 1);
    await vi.advanceTimersByTimeAsync(0);
    expect(inventories.view()).toMatchObject({ kept: ["/retained"], problem: "Temporary inventory failure" });
    await inventories.read();
    expect(workers).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1000);
    await inventories.read();
    expect(workers).toHaveLength(3);
    const replacement = emptyInventory();
    replacement.kept = ["/new"];
    workers[2]?.emit("message", { value: replacement });
    workers[2]?.emit("exit", 0);
    await vi.advanceTimersByTimeAsync(0);
    expect(inventories.view()).toMatchObject({ kept: ["/new"], problem: "" });
  } finally {
    inventories.close();
    await tasks.close();
  }
});

test("fresh project discovery replaces old totals before auxiliary discovery finishes", async () => {
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  try {
    const fresh = inventories.read({ refresh: "metadata" });
    expect(inventories.read({ refresh: "metadata" })).toBe(fresh);
    let completed = false;
    void fresh.then(() => {
      completed = true;
    });
    workers[0]?.emit("message", {
      progress: { kind: "metadata", value: { ...emptyInventory(), pendingComponents: ["builders"] } },
    });
    await Promise.resolve();
    expect(completed).toBe(false);
    expect(inventories.view().pendingComponents).toEqual(["builders"]);
    const original = emptyInventory();
    original.kept = ["/retained"];
    workers[0]?.emit("message", { progress: { kind: "metadata", value: original } });
    expect((await fresh).kept).toEqual(["/retained"]);
    workers[0]?.emit("message", { value: original });
    workers[0]?.emit("exit", 0);
    await vi.waitFor(() => {
      expect(inventories.refreshing).toBe(false);
    });
    inventories.invalidate();
    const refresh = inventories.read({ refresh: "metadata" });
    workers[1]?.emit("message", {
      progress: { kind: "metadata", value: { ...emptyInventory(), pendingComponents: ["builders"] } },
    });
    expect(inventories.view()).toMatchObject({ kept: [], pendingComponents: ["builders"] });
    const revised = emptyInventory();
    revised.issues.push({ component: "tools", phase: "discovery", message: "Tool inspection failed" });
    workers[1]?.emit("message", { progress: { kind: "metadata", value: revised } });
    expect(await refresh).toMatchObject({ kept: [], issues: revised.issues });
    workers[1]?.emit("message", { value: revised });
    workers[1]?.emit("exit", 0);
    await vi.waitFor(() => {
      expect(inventories.view()).toMatchObject({ kept: [], issues: revised.issues, refreshing: false });
    });
  } finally {
    inventories.close();
    await tasks.close();
  }
});

test.each([false, true])(
  "a directory generation change refreshes only that measurement (active scan: %s)",
  async (scanning) => {
    vi.useFakeTimers();
    const root = mkdtempSync(join(tmpdir(), "workbench-measure-invalidation-"));
    const first = join(root, "first"),
      second = join(root, "second");
    for (const path of [first, second]) {
      mkdirSync(path);
      invalidateCacheSize(path, true);
    }
    const tasks = new CacheTasks(distribution),
      inventories = inventoryService(tasks);
    try {
      const value = emptyInventory();
      value.sizes = [first, second].map((directory, index) => ({
        directory,
        state: "ready",
        bytes: (index + 1) * 10,
        measuredAt: new Date().toISOString(),
      }));
      await inventories.read();
      const finishScan = async () => {
        workers[0]?.emit("message", { value });
        workers[0]?.emit("exit", 0);
        await vi.advanceTimersByTimeAsync(0);
      };
      if (scanning) workers[0]?.emit("message", { progress: { kind: "metadata", value } });
      else await finishScan();
      const calls = vi.spyOn(tasks, "run");
      invalidateCacheSize(first, true);
      await vi.advanceTimersByTimeAsync(15_000);
      await inventories.read();
      if (scanning) {
        expect(calls).not.toHaveBeenCalled();
        await finishScan();
      }
      expect(calls.mock.calls.map(([task]) => task.kind)).toEqual(["measure"]);
      expect(inventories.view().sizes.map((size) => size.bytes)).toEqual([10, 20]);
      workers[1]?.emit("message", {
        value: { size: { directory: first, state: "ready", bytes: 15, measuredAt: new Date().toISOString() } },
      });
      workers[1]?.emit("exit", 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(inventories.view().sizes.map((size) => size.bytes)).toEqual([15, 20]);
      expect(calls).toHaveBeenCalledOnce();
    } finally {
      inventories.close();
      await tasks.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
test("shutdown cancels scans while draining an admitted mutation", async () => {
  const tasks = new CacheTasks(distribution),
    scan = tasks.run({ kind: "inventory" }),
    mutation = tasks.run({ kind: "keep", identity: "fixture", keep: true });
  const rejected = expect(scan).rejects.toMatchObject({ name: "AbortError", status: 503 });
  let closed = false;
  const closing = tasks.close().then(() => {
    closed = true;
  });
  await rejected;
  expect(workers[0]?.postMessage).toHaveBeenCalledWith({ cancel: true });
  expect(workers[1]?.terminate).not.toHaveBeenCalled();
  expect(closed).toBe(false);
  workers[1]?.emit("message", { value: { applied: true } });
  workers[1]?.emit("exit", 0);
  await mutation;
  await closing;
  expect(closed).toBe(true);
});

test("an explicit cleanup preview can run while both inventory measurements are busy", async () => {
  const tasks = new CacheTasks(distribution);
  const scans = Promise.allSettled([
    tasks.run({ kind: "inventory" }),
    tasks.run({ kind: "measure", directory: state }),
  ]);
  const preview = tasks.run({ kind: "assets" });
  const checked = expect(preview).resolves.toMatchObject({ entries: [], bytes: 0 });
  try {
    await expect(tasks.run({ kind: "measure", directory: state })).rejects.toMatchObject({ status: 503 });
    await expect(tasks.run({ kind: "assets" })).rejects.toMatchObject({ status: 503 });
    workers[2]?.emit("message", { value: { entries: [], digest: "a".repeat(64), bytes: 0, issues: [] } });
    workers[2]?.emit("exit", 0);
    await checked;
  } finally {
    await tasks.close();
    await scans;
  }
});

test("worker messages validate typed results and reject malformed or unexpected progress", async () => {
  const tasks = new CacheTasks(distribution);
  const result = tasks.run({ kind: "keep", identity: "/fixture", keep: true });
  const rejected = expect(result).rejects.toThrow("Invalid cache worker data");
  workers[0]?.emit("message", { value: { applied: "yes" } });
  workers[0]?.emit("exit", 0);
  await rejected;
  expect(workers[0]?.postMessage).toHaveBeenCalledWith({ cancel: true });
  await tasks.close();
});

test("fresh inventory requests can publish metadata while the owned size scan continues", async () => {
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  const fresh = inventories.read({ refresh: "metadata" });
  const value = emptyInventory();
  value.kept.push("/retained");
  const worker = workers[0];
  if (!worker) throw new Error("Missing inventory worker");
  worker.emit("message", { progress: { kind: "metadata", value } });
  expect(await fresh).toMatchObject({ complete: true, refreshing: true, kept: ["/retained"] });
  expect((await inventories.read()).kept).toEqual(["/retained"]);
  expect(workers).toHaveLength(1);
  inventories.invalidate();
  expect(inventories.view().kept).toEqual(["/retained"]);
  await vi.waitFor(() => {
    expect(inventories.refreshing).toBe(false);
  });
  const second = inventories.read({ refresh: "metadata" });
  const replacement = workers[1];
  if (!replacement) throw new Error("Missing replacement worker");
  replacement.emit("message", { progress: { kind: "metadata", value: emptyInventory() } });
  await second;
  replacement.emit("message", { value: emptyInventory() });
  replacement.emit("exit", 0);
  inventories.close();
  await tasks.close();
});

test("different projects share forced discovery and only remeasure the additional checkout", async () => {
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  const calls = vi.spyOn(tasks, "run");
  const first = inventories.read({ refresh: "sizes", priority: "/first" });
  const second = inventories.read({ refresh: "sizes", priority: "/second" });
  expect(inventories.read({ refresh: "sizes", priority: "/second" })).toBe(second);
  const data = emptyInventory();
  for (const checkout of ["/first", "/second", "/unrelated"]) {
    const directory = join(state, checkout);
    data.inventory.entries.push({
      kind: "builds",
      directory,
      bytes: 1,
      identity: { checkout, root: ".", environment: "native", fingerprint: "fixture" },
    });
    data.sizes.push({ directory, state: "ready", bytes: 1, measuredAt: new Date().toISOString() });
  }
  workers[0]?.emit("message", { value: data });
  workers[0]?.emit("exit", 0);
  await Promise.all([first, second]);
  await vi.waitFor(() => {
    expect(calls).toHaveBeenCalledTimes(2);
  });
  expect(calls.mock.calls.map(([task]) => task)).toEqual([
    { kind: "inventory", priority: "/first", force: true },
    { kind: "measure", directory: join(state, "/second"), force: true },
  ]);
  workers[1]?.emit("message", { value: { size: data.sizes[1] } });
  workers[1]?.emit("exit", 0);
  await tasks.close();
});

test("forced remeasurement replaces an older scan rather than reusing already-published metadata", async () => {
  const tasks = new CacheTasks(distribution),
    inventories = inventoryService(tasks);
  const first = inventories.read({ refresh: "metadata" }),
    worker = workers[0];
  if (!worker) throw new Error("Missing original worker");
  worker.emit("message", { progress: { kind: "metadata", value: emptyInventory() } });
  await first;
  const fresh = inventories.read({ refresh: "sizes" });
  expect(inventories.read({ refresh: "sizes" })).toBe(fresh);
  await vi.waitFor(() => {
    expect(workers).toHaveLength(2);
  });
  expect(worker.postMessage).toHaveBeenCalledWith({ cancel: true });
  const replacement = workers[1],
    value = emptyInventory();
  value.kept.push("/fresh");
  replacement?.emit("message", { progress: { kind: "metadata", value } });
  expect(await fresh).toMatchObject({ kept: ["/fresh"], refreshing: true });
  const stale = emptyInventory();
  stale.kept.push("/obsolete");
  worker.emit("message", { value: stale });
  expect(inventories.view().kept).toEqual(["/fresh"]);
  replacement?.emit("message", { value });
  replacement?.emit("exit", 0);
  inventories.close();
  await tasks.close();
});
test("protocol discriminators and error status reject coercible non-string and non-numeric values", () => {
  expect(() => decodeCacheError({ error: { message: "failure" }, status: "409" })).toThrow("Invalid worker failure");
  expect(() => decodeCacheProgress({ kind: "size", size: { directory: "/fixture", state: ["pending"] } })).toThrow(
    "Invalid cache worker data",
  );
});

test("cache inventory carries pending replacements through the worker protocol", () => {
  const value = emptyInventory();
  value.inventory.operations = [
    {
      directory: resolve("replacement"),
      target: resolve("cache"),
      location: "operation",
      action: "replace",
      state: "pending",
      digest: "a".repeat(64),
    },
  ];
  const message = { kind: "metadata", value };
  expect(decodeCacheProgress(message)).toEqual(message);
});

test("shutdown admission rejects every read-only task including unused asset inspection", async () => {
  const tasks = new CacheTasks(distribution);
  tasks.cancelPending();
  await expect(tasks.run({ kind: "assets" })).rejects.toMatchObject({ status: 503 });
  expect(workers).toHaveLength(0);
  await tasks.close();
});
