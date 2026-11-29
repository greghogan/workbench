import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { request } from "node:http";
import { hostname, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { listenLocal } from "../../../src/server/http/http-listener.ts";
import { activePrivateListenerProcesses } from "../../../src/server/http/system-ownership.ts";
import { systemSignOutPath } from "../../../src/server/http/browser-auth.ts";
import { startUnixJobserver } from "../../../src/server/http/unix-jobserver.ts";
import { discoverSystemService, startSystemService } from "../../../src/server/http/system-service.ts";
import { processCancellation } from "../../../src/core/runtime/owned-child.mjs";
import { inspectCacheMetadataLock, CacheLockState } from "../../../src/core/storage/cache-lock.ts";

const service = vi.hoisted(() => ({
  port: 0,
  ready: vi.fn<() => void>(),
  uid: 1234,
  name: "workbench-fixture",
  forwarded: vi.fn(),
  closeWorkers: vi.fn<() => Promise<void>>(),
}));

// Preserve real socket, file, and lock behavior. Model administrator ownership and process supervision at the OS boundary.
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, lstatSync: vi.fn(actual.lstatSync), readFileSync: vi.fn(actual.readFileSync) };
});
vi.mock("../../../src/core/distribution/unix-system-authority.js", async (original) => ({
  ...(await original<typeof import("../../../src/core/distribution/unix-system-authority.ts")>()),
  verifySystemPath: vi.fn(),
}));
vi.mock("../../../src/core/distribution/installed-release.js", () => ({ checkInstalledServiceStart: vi.fn() }));
vi.mock("../../../src/core/distribution/systemd-service.js", () => ({
  notifySystemdServiceReady: () => {
    service.ready();
  },
  systemdServiceProcess: () => true,
}));
vi.mock("../../../src/server/http/system-ownership.js", () => ({
  activePrivateListenerProcesses: vi.fn(() => [] as number[]),
}));
vi.mock("../../../src/server/http/unix-jobserver.js", () => ({ startUnixJobserver: vi.fn() }));
vi.mock("../../../src/core/runtime/owned-child.mjs", async (original) => ({
  ...(await original<typeof import("../../../src/core/runtime/owned-child.mjs")>()),
  processCancellation: vi.fn(),
}));
vi.mock("../../../src/server/http/browser-auth.js", async (original) => ({
  ...(await original<typeof import("../../../src/server/http/browser-auth.ts")>()),
  localBrowserUsername: () => service.name,
}));
vi.mock("../../../src/server/http/system-workers.js", async (original) => {
  const real = await original<typeof import("../../../src/server/http/system-workers.ts")>();
  const serviceAccount = (uid: number) =>
    uid === service.uid ? { uid, gid: uid, name: service.name, home: "/home/workbench-fixture" } : undefined;
  return {
    ...real,
    serviceAccount,
    AccountWorkers: class extends real.AccountWorkers {
      constructor(distribution: string, directory: string, idle: number) {
        super(distribution, directory, idle, {
          serviceAccount: (uid) => Promise.resolve(serviceAccount(uid)),
          accountWorkerPath: () => "/usr/bin",
          openWorker: (_distribution, _directory, account) => {
            const exit = Promise.withResolvers<undefined>();
            return Promise.resolve({
              exited: exit.promise,
              close: () => {
                exit.resolve(undefined);
                return exit.promise;
              },
              forward: (_request, response) => {
                service.forwarded({ uid: account.uid, name: account.name, home: account.home });
                response.end("account worker");
                return Promise.resolve();
              },
            });
          },
        });
      }
      override async close() {
        await super.close();
        await service.closeWorkers();
      }
    },
  };
});
vi.mock("../../../src/server/http/http-listener.js", async (original) => {
  const real = await original<typeof import("../../../src/server/http/http-listener.ts")>();
  return {
    ...real,
    listenLocal: vi.fn<typeof real.listenLocal>(async (server, host) => {
      await real.listenLocal(server, host, 0);
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture HTTP listener");
      service.port = address.port;
    }),
  };
});

const actual = await vi.importActual<typeof fs>("node:fs");
const owned: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  for (const root of owned.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), "wb-unix-system-"));
  owned.push(root);
  const runtime = join(root, "runtime"),
    state = join(root, "state"),
    distribution = join(root, "distribution");
  const inbox = join(runtime, "login"),
    control = join(runtime, "control.sock"),
    sessionFile = join(state, "browser-sessions.json");
  for (const path of [runtime, state, distribution]) fs.mkdirSync(path);
  vi.stubEnv("WORKBENCH_SYSTEM_RUNTIME_DIRECTORY", runtime);
  vi.stubEnv("WORKBENCH_SYSTEM_STATE_DIRECTORY", state);
  vi.stubEnv("WORKBENCH_CONFIG_HOME", join(root, "config"));
  const uid = vi.spyOn(process, "getuid").mockReturnValue(0);
  vi.spyOn(process, "geteuid").mockReturnValue(0);
  vi.mocked(fs.readFileSync).mockImplementation((path, options) =>
    path === "/proc/sys/net/ipv4/ip_unprivileged_port_start" ? "1024\n" : actual.readFileSync(path, options),
  );
  vi.mocked(fs.lstatSync).mockImplementation((path, options) => {
    const info = actual.lstatSync(path, options);
    if (typeof path === "string" && info && typeof info.uid === "number") {
      if (path === inbox || path === control || path === sessionFile) info.uid = 0;
      if (dirname(path) === inbox) info.uid = service.uid;
    }
    return info;
  });
  vi.mocked(activePrivateListenerProcesses).mockReturnValue([]);
  const closeJobserver = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  vi.mocked(startUnixJobserver).mockResolvedValue({ close: closeJobserver });
  service.closeWorkers.mockResolvedValue(undefined);
  const origin = "http://127.0.0.1";

  const start = () => {
    const stop = new AbortController();
    vi.mocked(processCancellation).mockReturnValue({ signal: stop.signal, close: vi.fn() });
    const listening = Promise.withResolvers<undefined>();
    service.ready.mockImplementation(() => {
      listening.resolve(undefined);
    });
    const done = startSystemService(distribution, { port: 80 });
    return { stop, ready: Promise.race([listening.promise, done]), done };
  };
  const signIn = async () => {
    uid.mockReturnValue(service.uid);
    try {
      return await discoverSystemService(distribution, false, AbortSignal.timeout(5000));
    } finally {
      uid.mockReturnValue(0);
    }
  };
  const browse = (credential: string, path = "/", method = "GET", sameOrigin = true) =>
    new Promise<number>((resolve, reject) => {
      const http = request(
        {
          hostname: "127.0.0.1",
          port: service.port,
          path,
          method,
          signal: AbortSignal.timeout(5000),
          headers: {
            host: new URL(origin).host,
            ...(sameOrigin ? { origin } : {}),
            authorization: `Basic ${Buffer.from(`${service.name}:${credential}`).toString("base64")}`,
          },
        },
        (response) => {
          response.resume();
          response.once("end", () => {
            resolve(response.statusCode ?? 0);
          });
          response.once("error", reject);
        },
      );
      http.once("error", reject);
      http.end();
    });
  return { start, signIn, browse, origin, control, inbox, runtime, sessionFile, closeJobserver };
}

const linuxTest = test.skipIf(process.platform !== "linux");

linuxTest("restarts recover an abandoned lease and preserve sign-in and sign-out decisions", async () => {
  const f = fixture();
  let running = f.start();
  try {
    await running.ready;
    const access = await f.signIn();
    expect(access).toMatchObject({ url: f.origin, shared: true, signIn: { username: service.name } });
    if (!access) throw new Error("Missing fixture sign-in");
    const credential = access.signIn.password;
    expect(await f.browse(credential)).toBe(200);
    expect(service.forwarded).toHaveBeenCalledWith({
      uid: service.uid,
      name: service.name,
      home: "/home/workbench-fixture",
    });
    expect(fs.readdirSync(f.inbox)).toEqual([]);
    expect(fs.readFileSync(f.sessionFile, "utf8").includes(credential)).toBe(false);
    running.stop.abort();
    await running.done;
    expect(fs.existsSync(f.control)).toBe(false);

    const lease = join(f.runtime, "system");
    fs.mkdirSync(lease + ".lock");
    // This PID is outside Linux's allocation range. Recovery only probes it with signal 0.
    fs.writeFileSync(
      join(lease + ".lock", "owner.json"),
      JSON.stringify({ host: hostname(), pid: 2 ** 31 - 1, token: randomUUID() }),
    );
    expect(inspectCacheMetadataLock(lease).state).toBe(CacheLockState.Abandoned);
    running = f.start();
    await running.ready;
    expect(inspectCacheMetadataLock(lease).state).toBe(CacheLockState.Active);
    expect(await f.browse(credential)).toBe(200);
    expect(await f.browse(credential, systemSignOutPath, "POST", false)).toBe(403);
    expect(await f.browse(credential, systemSignOutPath, "POST")).toBe(200);
    running.stop.abort();
    await running.done;

    running = f.start();
    await running.ready;
    expect(await f.browse(credential)).toBe(401);
    const replacement = await f.signIn();
    if (!replacement) throw new Error("Missing replacement sign-in");
    expect(await f.browse(replacement.signIn.password)).toBe(200);
  } finally {
    running.stop.abort();
    await running.done;
  }
  expect(f.closeJobserver).toHaveBeenCalledTimes(3);
  expect(inspectCacheMetadataLock(join(f.runtime, "system")).state).toBe(CacheLockState.Unlocked);
});

linuxTest("shutdown during the private-listener wait releases startup resources without binding", async () => {
  const f = fixture();
  const waiting = Promise.withResolvers<undefined>();
  vi.mocked(activePrivateListenerProcesses).mockImplementation(() => {
    waiting.resolve(undefined);
    return [123];
  });
  const running = f.start();
  try {
    await Promise.race([waiting.promise, running.ready]);
    expect(inspectCacheMetadataLock(join(f.runtime, "system")).state).toBe(CacheLockState.Active);
    expect(fs.existsSync(f.control)).toBe(false);
    expect(listenLocal).not.toHaveBeenCalled();
  } finally {
    running.stop.abort();
    await running.done;
  }
  expect(service.closeWorkers).toHaveBeenCalledOnce();
  expect(fs.existsSync(f.inbox)).toBe(false);
  expect(inspectCacheMetadataLock(join(f.runtime, "system")).state).toBe(CacheLockState.Unlocked);
});

linuxTest(
  "startup failure preserves its cause while a failing worker cleanup still closes both listeners",
  async () => {
    const f = fixture();
    const startup = new Error("Jobserver startup failed"),
      cleanup = new Error("Worker shutdown failed");
    vi.mocked(startUnixJobserver).mockRejectedValueOnce(startup);
    service.closeWorkers.mockRejectedValueOnce(cleanup);
    const failed = f.start();
    await expect(failed.ready).rejects.toMatchObject({ cause: startup, errors: [startup, cleanup] });
    expect(vi.mocked(listenLocal).mock.calls[0]?.[0].listening).toBe(false);
    expect(fs.existsSync(f.control)).toBe(false);
    expect(fs.existsSync(f.inbox)).toBe(false);
    expect(inspectCacheMetadataLock(join(f.runtime, "system")).state).toBe(CacheLockState.Unlocked);
    const retry = f.start();
    try {
      await retry.ready;
      expect(await f.signIn()).toMatchObject({ url: f.origin });
    } finally {
      retry.stop.abort();
      await retry.done;
    }
  },
);
