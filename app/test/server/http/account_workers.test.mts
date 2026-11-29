import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { test, expect, vi, afterEach } from "vitest";
import { bounded } from "../../../src/server/http/worker-lifetime.ts";
import { accountDirectory, AccountWorkers } from "../../../src/server/http/system-workers.ts";

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "wb-accounts-"));
  roots.push(root);
  const directory = join(root, "workers");
  const identity = (uid: number) => ({ uid, gid: uid, name: "user" + String(uid), home: root });
  const close = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const forward = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const openWorker = vi.fn(() =>
    Promise.resolve({ close, forward, exited: Promise.withResolvers<undefined>().promise }),
  );
  const workers = new AccountWorkers(root, directory, 100, {
    accountWorkerPath: () => root,
    serviceAccount: (uid) => Promise.resolve(identity(uid)),
    openWorker,
  });
  const request = (id: number) => {
    const incoming = new IncomingMessage(new Socket());
    return workers.request(identity(id), incoming, new ServerResponse(incoming));
  };
  return { directory, workers, request, close, openWorker, forward };
}
test("shutdown waits for every account and reports independent failures before retiring the directory", async () => {
  const { directory, workers, request, close } = fixture();
  await Promise.all([request(1), request(2)]);
  const second = Promise.withResolvers<undefined>();
  close.mockRejectedValueOnce(new Error("first")).mockImplementationOnce(() => second.promise);
  const pending = workers.close();
  expect(workers.close()).toBe(pending);
  await vi.waitFor(() => {
    expect(close).toHaveBeenCalledTimes(2);
  });
  expect(existsSync(directory)).toBe(true);
  second.reject(new Error("second"));
  await expect(pending).rejects.toMatchObject({
    errors: [{ cause: { message: "first" } }, { cause: { message: "second" } }],
  });
  expect(existsSync(directory)).toBe(false);
  await expect(request(1)).rejects.toThrow(/stopping/);
});
test("concurrent requests share one replacement after idle retirement", async () => {
  vi.useFakeTimers();
  const { workers, request, close, openWorker } = fixture();
  const stopped = Promise.withResolvers<undefined>();
  close.mockImplementationOnce(() => stopped.promise);
  await request(1);
  await vi.advanceTimersByTimeAsync(100);
  const waiting = [request(1), request(1)];
  expect(openWorker).toHaveBeenCalledTimes(1);
  stopped.resolve(undefined);
  await Promise.all(waiting);
  expect(openWorker).toHaveBeenCalledTimes(2);
  await workers.close();
});
test("startup failure releases the account and shutdown during startup never forwards a request", async () => {
  const { workers, request, openWorker, forward, close } = fixture();
  openWorker.mockRejectedValueOnce(new Error("startup failed"));
  await expect(request(1)).rejects.toThrow(/unavailable/);
  const opening = Promise.withResolvers<undefined>();
  const ready = Promise.withResolvers<Awaited<ReturnType<typeof openWorker>>>();
  openWorker.mockImplementationOnce(() => {
    opening.resolve(undefined);
    return ready.promise;
  });
  const pending = request(1);
  await opening.promise;
  const shutdown = workers.close();
  ready.resolve({ close, forward, exited: Promise.withResolvers<undefined>().promise });
  await Promise.all([shutdown, pending]);
  expect(close).toHaveBeenCalledOnce();
  expect(forward).not.toHaveBeenCalled();
});

test("a stalled pinned worker does not hold the request after its shutdown deadline", async () => {
  vi.useFakeTimers();
  const lease = Promise.withResolvers<undefined>();
  const failure = expect(bounded(lease.promise, 100, "shutdown", "pinned worker")).rejects.toThrow(
    /pinned worker shutdown timed out/,
  );
  await vi.advanceTimersByTimeAsync(101);
  await failure;
  lease.resolve(undefined);
  await lease.promise;
});

test("an account lookup coalesces only concurrent requests for the same UID", async () => {
  const held = Promise.withResolvers<undefined>();
  const lookup = vi.fn((uid: number) => (uid === 1 ? held.promise : Promise.resolve(undefined)));
  const directory = accountDirectory(lookup);
  const first = directory(1);
  expect(directory(1)).toBe(first);
  await directory(2);
  expect(lookup).toHaveBeenCalledTimes(2);
  held.resolve(undefined);
  await first;
  await directory(1);
  expect(lookup).toHaveBeenCalledTimes(3);
});

test("shutdown while resolving an identity cannot start another worker", async () => {
  const { workers, request, openWorker } = fixture();
  const pending = request(1);
  await Promise.all([workers.close(), expect(pending).rejects.toThrow(/stopping/)]);
  expect(openWorker).not.toHaveBeenCalled();
});
