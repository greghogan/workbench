import { EventEmitter, once } from "node:events";
import { MessagePort, type Worker } from "node:worker_threads";
import { afterEach, expect, test, vi } from "vitest";
import { WorkspaceMonitor } from "../../../src/server/workspace/live.ts";
import { WorkspaceCollector } from "../../../src/server/workspace/workspace-service.ts";
import { WorkspaceRequest } from "../../../src/server/workspace/workspace-protocol.ts";
import { workerFailure } from "../../../src/server/http/error-response.ts";
import { InvalidInput } from "../../../src/core/runtime/input-errors.ts";
import { webServers } from "../../fixtures/web.mjs";
const fixtures = webServers();
class ControlledWorker extends EventEmitter {
  postMessage = vi.fn((message: unknown) => {
    if (message === WorkspaceRequest.Close) queueMicrotask(() => this.emit("exit", 0));
  });
}
afterEach(() => vi.useRealTimers());
test("failed read workers back off, retain the snapshot, and allow explicit recovery after exhaustion", async () => {
  const root = fixtures.project(),
    snapshot = new WorkspaceCollector(root).collect(),
    workers: ControlledWorker[] = [];
  vi.useFakeTimers();
  const monitor = new WorkspaceMonitor(root, 100000, undefined, () => {
    const worker = new ControlledWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  try {
    const ready = monitor.ready();
    workers[0]?.emit("message", { ok: true, snapshot });
    await ready;

    for (let attempt = 0; attempt < 4; attempt++) {
      const previous = monitor.index;
      workers[attempt]?.emit("exit", 1);
      expect(monitor.index).toBe(previous);
      if (attempt < 3) {
        await vi.advanceTimersByTimeAsync(1000 * 2 ** attempt);
        expect(workers).toHaveLength(attempt + 2);
        workers[attempt + 1]?.emit("message", { ok: true, snapshot });
        await vi.advanceTimersByTimeAsync(0);
      }
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(workers).toHaveLength(4);
    expect(monitor.problem).toContain("exhausted");
    const retry = monitor.retry();
    expect(workers).toHaveLength(5);
    workers[4]?.emit("message", { ok: true, snapshot });
    await retry;
    expect(monitor.problem).toBe("");
    expect(monitor.revision).toBe(snapshot.revision);
  } finally {
    await monitor.close();
  }
});
test("ordinary invalid documents are reported without restarting the read worker", async () => {
  const root = fixtures.project(),
    workers: ControlledWorker[] = [];
  vi.useFakeTimers();
  const monitor = new WorkspaceMonitor(root, 100000, undefined, () => {
    const worker = new ControlledWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  try {
    const ready = monitor.ready();
    workers[0]?.emit("message", { ok: false, ...workerFailure(new InvalidInput("Malformed record")) });
    await expect(ready).rejects.toThrow("Malformed record");
    await vi.advanceTimersByTimeAsync(7000);
    expect(workers).toHaveLength(1);
  } finally {
    await monitor.close();
  }
});

test("unchanged publications preserve the index and explicit reconciliation requests fresh inputs", async () => {
  const root = fixtures.project(),
    snapshot = new WorkspaceCollector(root).collect(),
    worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(root, 100000, undefined, () => worker as unknown as Worker);
  try {
    const ready = monitor.ready();
    worker.emit("message", { ok: true, snapshot });
    await ready;
    const index = monitor.index;
    const pending = monitor.reconcile();
    worker.emit("message", {
      ok: true,
      unchanged: { revision: snapshot.revision, collectedAt: "2030-01-01T00:00:00.000Z" },
    });
    await pending;
    expect(monitor.index).toBe(index);
    expect(monitor.index?.snapshot.collectedAt).toBe("2030-01-01T00:00:00.000Z");
    const fresh = monitor.reconcile(true);
    expect(worker.postMessage).toHaveBeenLastCalledWith(WorkspaceRequest.Fresh);
    worker.emit("message", { ok: true, snapshot });
    await fresh;
    const invalid = monitor.reconcile();
    worker.emit("message", { ok: true, unchanged: { revision: "other", collectedAt: "invalid" } });
    await expect(invalid).rejects.toThrow("invalid unchanged");
  } finally {
    await monitor.close();
  }
});

test("concurrent readers share one refresh and fresh callers share one follow-up after the active read", async () => {
  const root = fixtures.project(),
    snapshot = new WorkspaceCollector(root).collect(),
    worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(root, 100000, undefined, () => worker as unknown as Worker);
  try {
    const ready = monitor.ready();
    worker.emit("message", { ok: true, snapshot });
    await ready;
    worker.postMessage.mockClear();
    const reading = monitor.reconcile();
    const otherReader = monitor.reconcile();
    expect(otherReader).toBe(reading);
    const firstFresh = monitor.reconcile(true),
      secondFresh = monitor.reconcile(true);
    expect(firstFresh).toBe(secondFresh);
    expect(worker.postMessage.mock.calls.map(([request]) => request)).toEqual([WorkspaceRequest.Refresh]);
    worker.emit("message", { ok: true, snapshot });
    await reading;
    await Promise.resolve();
    expect(worker.postMessage.mock.calls.map(([request]) => request)).toEqual([
      WorkspaceRequest.Refresh,
      WorkspaceRequest.Fresh,
    ]);
    worker.emit("message", { ok: true, snapshot });
    await Promise.all([firstFresh, secondFresh]);
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
  } finally {
    await monitor.close();
  }
});

test("mutation reconciliation waits past an older capture before publishing the changed workspace", async () => {
  const snapshot = new WorkspaceCollector(fixtures.project()).collect(),
    worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(snapshot.root, 100000, undefined, () => worker as unknown as Worker);
  try {
    const ready = monitor.ready();
    worker.emit("message", { ok: true, snapshot });
    await ready;
    const reading = monitor.reconcile(),
      changed = monitor.reconcileAfterChange();
    const requested = new Promise<void>((resolve) => {
      worker.postMessage.mockImplementationOnce(() => {
        resolve();
      });
    });
    worker.emit("message", { ok: true, snapshot });
    await reading;
    await requested;
    expect(monitor.index?.snapshot.revision).toBe(snapshot.revision);
    worker.emit("message", { ok: true, snapshot: { ...snapshot, revision: "changed-after-approval" } });
    await changed;
    expect(monitor.index?.snapshot.revision).toBe("changed-after-approval");
    expect(worker.postMessage).toHaveBeenLastCalledWith(WorkspaceRequest.Refresh);
  } finally {
    await monitor.close();
  }
});

test("a mutation during a queued fresh scan receives a further fresh boundary", async () => {
  const snapshot = new WorkspaceCollector(fixtures.project()).collect(),
    worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(snapshot.root, 100000, undefined, () => worker as unknown as Worker);
  try {
    const ready = monitor.ready();
    worker.emit("message", { ok: true, snapshot });
    await ready;
    worker.postMessage.mockClear();
    const read = monitor.reconcile(),
      first = monitor.reconcile(true);
    worker.emit("message", { ok: true, snapshot });
    await read;
    await Promise.resolve();
    const later = monitor.reconcile(true);
    expect(later).not.toBe(first);
    worker.emit("message", { ok: true, snapshot });
    await first;
    await Promise.resolve();
    expect(worker.postMessage.mock.calls.map(([request]) => request)).toEqual([
      WorkspaceRequest.Refresh,
      WorkspaceRequest.Fresh,
      WorkspaceRequest.Fresh,
    ]);
    worker.emit("message", { ok: true, snapshot });
    await later;
  } finally {
    await monitor.close();
  }
});
test.each(["failure", "shutdown"])("queued fresh callers settle during worker %s", async (outcome) => {
  const snapshot = new WorkspaceCollector(fixtures.project()).collect(),
    worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(snapshot.root, 100000, undefined, () => worker as unknown as Worker);
  const ready = monitor.ready();
  worker.emit("message", { ok: true, snapshot });
  await ready;
  const reading = monitor.reconcile(),
    fresh = monitor.reconcile(true);
  const outcomes = Promise.allSettled([reading, fresh]);
  try {
    if (outcome === "failure") {
      worker.emit("error", new Error("Read worker failed"));
      worker.emit("exit", 1);
    } else {
      const closing = monitor.close();
      worker.emit("message", { ok: true, snapshot });
      await closing;
    }
    const results = await outcomes;
    expect(results).toHaveLength(2);
    expect(results.every((result) => result.status === (outcome === "failure" ? "rejected" : "fulfilled"))).toBe(true);
  } finally {
    await monitor.close();
  }
});

test("cancelled searches retain their admission until the worker closes its reply port", async () => {
  const worker = new ControlledWorker();
  const monitor = new WorkspaceMonitor(fixtures.project(), 100000, undefined, () => worker as unknown as Worker);
  try {
    const controller = new AbortController();
    const searches = Array.from({ length: 4 }, async () =>
      monitor.search("revision", ["project:ADR-1"], "phrase", controller.signal),
    );
    const rejected = Promise.allSettled(searches);
    const calls = worker.postMessage.mock.calls.slice(-4);
    const replies = calls.map(([request]) => {
      if (!request || typeof request !== "object" || !("search" in request)) throw new Error("Missing search request");
      const search = request.search;
      if (!search || typeof search !== "object" || !("reply" in search) || !(search.reply instanceof MessagePort))
        throw new Error("Missing search reply port");
      return search.reply;
    });
    const first = replies.shift();
    if (!first) throw new Error("Missing first search");
    const cancel = once(first, "message");
    controller.abort();
    await expect(cancel).resolves.toEqual(["cancel"]);
    for (const result of await rejected) {
      if (result.status !== "rejected") throw new Error("Cancelled search fulfilled");
      const reason: unknown = result.reason;
      expect(reason).toMatchObject({ name: "AbortError" });
    }
    await expect(monitor.search("revision", ["project:ADR-1"], "phrase")).rejects.toMatchObject({ status: 503 });
    first.close();
    await vi.waitFor(() => {
      expect(worker.listenerCount("exit")).toBe(4);
    });
    for (const reply of replies) reply.close();
  } finally {
    await monitor.close();
  }
});
