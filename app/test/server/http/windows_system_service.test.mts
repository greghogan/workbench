import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, request, type IncomingMessage } from "node:http";
import { createServer as createNetServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { listenUnix } from "../../../src/server/http/http-listener.ts";
import { createWindowsAccountTransport } from "../../../src/server/http/windows-browser-relay.ts";
import { createWindowsSystemBrowser } from "../../../src/server/http/windows-system-service.ts";

function endpoint(root: string, name: string): string {
  return process.platform === "win32" ? `\\\\.\\pipe\\Workbench-Test-${randomUUID()}` : join(root, name + ".sock");
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

test("Windows browser sessions stay isolated across forged and recreated account workers", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-windows-system-"));
  const origin = "http://127.0.0.1:38080";
  const entry = endpoint(root, "entry");
  const servers = new Set<Server>();
  const actor = (index: number) => ({
    sid: `S-1-5-21-123-456-789-${String(index)}`,
    username: "same-name",
    socket: endpoint(root, `account-${String(index)}`),
    workerKey: randomBytes(32).toString("hex"),
  });
  const worker = (account: ReturnType<typeof actor>) =>
    createWindowsAccountTransport(
      createHttpServer((incoming, reply) => {
        if (incoming.headers.authorization !== `Bearer ${account.workerKey}`) {
          reply.writeHead(403).end();
          return;
        }
        reply.end(account.sid);
      }),
      account.workerKey,
    );
  let replacement: ReturnType<typeof actor> | undefined;
  const recreated: string[] = [];
  const browser = createWindowsSystemBrowser(origin, 60_000, {
    async resume(sid) {
      const next = replacement;
      if (next?.sid !== sid) throw new Error("Worker unavailable");
      recreated.push(sid);
      await start(worker(next), next.socket);
      return next;
    },
  });

  async function start(server: Server, path: string): Promise<void> {
    await listenUnix(server, path);
    servers.add(server);
  }

  async function browse(password?: string, path = "/", method = "GET") {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const incoming = (response: IncomingMessage) => {
        let body = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          body += chunk;
        });
        response.once("error", reject);
        response.once("end", () => {
          resolve({ status: response.statusCode ?? 0, body });
        });
      };
      const outgoing = request(
        {
          socketPath: entry,
          path,
          method,
          headers: {
            host: new URL(origin).host,
            origin,
            connection: "close",
            ...(password ? { authorization: `Basic ${Buffer.from(`same-name:${password}`).toString("base64")}` } : {}),
          },
        },
        incoming,
      );
      outgoing.once("error", reject);
      outgoing.end();
    });
  }

  try {
    const first = actor(1201);
    const second = actor(1202);
    const firstWorker = worker(first);
    await start(firstWorker, first.socket);
    await start(worker(second), second.socket);
    await start(browser.server, entry);
    const firstPassword = browser.attach(first);
    const secondPassword = browser.attach(second);
    expect((await browse()).status).toBe(401);
    expect(await browse(firstPassword)).toEqual({ status: 200, body: first.sid });
    expect(await browse(secondPassword)).toEqual({ status: 200, body: second.sid });

    await close(firstWorker);
    servers.delete(firstWorker);
    const observed: Buffer[] = [];
    const forged = createNetServer((peer) => {
      peer.on("data", (bytes: Buffer) => {
        observed.push(bytes);
        peer.end(randomBytes(32));
      });
    });
    await start(forged, first.socket);
    expect((await browse(firstPassword)).status).toBe(503);
    expect(Buffer.concat(observed)).toHaveLength(32);
    await close(forged);
    servers.delete(forged);
    replacement = actor(1201);
    expect(await Promise.all([browse(firstPassword), browse(firstPassword)])).toEqual([
      { status: 200, body: first.sid },
      { status: 200, body: first.sid },
    ]);
    expect(recreated).toEqual([first.sid]);
    expect(await browse(secondPassword)).toEqual({ status: 200, body: second.sid });
    expect((await browse(secondPassword, "/sign-out", "POST")).status).toBe(200);
    expect((await browse(secondPassword)).status).toBe(401);
  } finally {
    await Promise.all([...servers].map(close));
    rmSync(root, { recursive: true, force: true });
  }
});

test("a disconnected browser request releases its Windows account worker for idle retirement", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-windows-browser-cancel-"));
  const entry = endpoint(root, "entry");
  const origin = "http://127.0.0.1:38080";
  const account = {
    sid: "S-1-5-21-1",
    username: "fixture",
    socket: endpoint(root, "worker"),
    workerKey: randomBytes(32).toString("hex"),
  };
  const opened = Promise.withResolvers<undefined>();
  const closed = Promise.withResolvers<undefined>();
  const worker = createWindowsAccountTransport(
    createHttpServer((_request, response) => {
      response.once("close", () => {
        closed.resolve(undefined);
      });
      opened.resolve(undefined);
    }),
    account.workerKey,
  );
  const retire = vi.fn<(sid: string) => Promise<void>>().mockResolvedValue(undefined);
  const browser = createWindowsSystemBrowser(origin, 60_000, {
    resume: () => Promise.reject(new Error("Unexpected resume")),
    idle: { milliseconds: 1000, retire },
  });
  const browserRequest = new AbortController();
  try {
    await listenUnix(worker, account.socket);
    await listenUnix(browser.server, entry);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const password = browser.attach(account);
    const outgoing = request({
      socketPath: entry,
      signal: browserRequest.signal,
      headers: {
        host: new URL(origin).host,
        authorization: `Basic ${Buffer.from(`${account.username}:${password}`).toString("base64")}`,
      },
    });
    const cancelled = Promise.withResolvers<Error>();
    outgoing.once("error", cancelled.resolve);
    outgoing.end();

    await Promise.race([opened.promise, cancelled.promise.then((error) => Promise.reject(error))]);
    await vi.advanceTimersByTimeAsync(2000);
    expect(retire).not.toHaveBeenCalled();

    browserRequest.abort();
    expect(await cancelled.promise).toMatchObject({ code: "ABORT_ERR" });
    await closed.promise;
    await vi.advanceTimersByTimeAsync(999);
    expect(retire).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(retire).toHaveBeenCalledExactlyOnceWith(account.sid);
  } finally {
    browserRequest.abort();
    browser.stopIdle();
    vi.useRealTimers();
    for (const server of [browser.server, worker]) if (server.listening) await close(server);
    rmSync(root, { recursive: true, force: true });
  }
});

test("an idle worker retries failed retirement until it stops or the coordinator shuts down", async () => {
  vi.useFakeTimers();
  const retire = vi.fn<(sid: string) => Promise<void>>().mockResolvedValue(undefined);
  retire.mockRejectedValueOnce(new Error("Worker control pipe busy"));
  const browser = createWindowsSystemBrowser("http://127.0.0.1:38080", 60_000, {
    resume: () => Promise.reject(new Error("Unexpected resume")),
    idle: { milliseconds: 1000, retire },
  });
  const account = { sid: "S-1-5-21-1", username: "demo", socket: "worker", workerKey: randomBytes(32).toString("hex") };
  try {
    browser.attach(account);
    await vi.advanceTimersByTimeAsync(1999);
    expect(retire).toHaveBeenCalledExactlyOnceWith(account.sid);
    await vi.advanceTimersByTimeAsync(2001);
    expect(retire).toHaveBeenCalledTimes(2);

    retire.mockRejectedValueOnce(new Error("Worker control pipe busy"));
    browser.attach({ ...account, socket: "replacement" });
    await vi.advanceTimersByTimeAsync(1000);
    browser.stopIdle();
    await vi.advanceTimersByTimeAsync(2000);
    expect(retire).toHaveBeenCalledTimes(3);
  } finally {
    browser.stopIdle();
    vi.useRealTimers();
  }
});
