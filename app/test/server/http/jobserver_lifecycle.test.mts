import * as fs from "node:fs";
import { createServer, type Socket } from "node:net";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test, expect, vi } from "vitest";
import { startWindowsJobserver } from "../../../src/server/http/windows-jobserver.ts";
import { startUnixJobserver } from "../../../src/server/http/unix-jobserver.ts";
import { HostActivitySampler } from "../../../src/core/execution/checks/host-activity.ts";
import { userConfigValues } from "../../../src/core/configuration/user-config.ts";
import { windowsJobControl } from "../../../src/core/execution/checks/windows-jobserver-protocol.ts";
import { jobserverPaths, sendJobFrame } from "../../../src/core/execution/checks/unix-jobserver-protocol.ts";
import { unixJobserverIdentity, withUnixJobLease } from "../../../src/core/execution/checks/unix-jobserver-client.ts";

vi.mock("../../../src/core/execution/checks/windows-jobserver-protocol.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/execution/checks/windows-jobserver-protocol.ts")>()),
  windowsJobControl: vi.fn(),
}));
vi.mock("../../../src/core/distribution/unix-system-authority.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/core/distribution/unix-system-authority.ts")>()),
  verifySystemPath: vi.fn(),
}));
vi.mock("../../../src/core/execution/checks/unix-jobserver-protocol.ts", async (original) => ({
  ...(await original<typeof import("../../../src/core/execution/checks/unix-jobserver-protocol.ts")>()),
  administratorOwned: (uid: number | bigint) => Number(uid) === process.getuid?.(),
}));
const rootPaths: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  for (const path of rootPaths.splice(0)) fs.rmSync(path, { recursive: true, force: true });
});
const project = "a".repeat(64);
function fixture() {
  const root = fs.mkdtempSync(join(tmpdir(), "wb-j-"));
  rootPaths.push(root);
  vi.stubEnv("WORKBENCH_STATE_HOME", root);
  vi.stubEnv("WORKBENCH_SYSTEM_RUNTIME_DIRECTORY", root);
  vi.stubEnv("WORKBENCH_CONFIG_HOME", root);
  vi.spyOn(HostActivitySampler.prototype, "sample").mockResolvedValue({ memoryPressure: false });
  return {
    root,
    preferences: { ...userConfigValues(), "daemon.job_limit": 1, "daemon.worker_slots": 1 },
    receipts: join(root, "job-leases"),
  };
}

test("Windows admission reserves each observed owner once and recovers its lease after restart", async () => {
  const { preferences, receipts } = fixture();
  const generation = "f".repeat(32),
    id = "a".repeat(32),
    sid = "S-1-5-21-1000",
    prefix = "jobs " + sid;
  const frame = prefix + " start " + id + " " + generation + " " + project + " 21";
  const observed = Promise.withResolvers<Record<string, unknown>>();
  vi.mocked(windowsJobControl).mockReturnValue(observed.promise);
  const server = startWindowsJobserver("fixture", generation, preferences);
  try {
    const requests = [server.request(frame), server.request(frame)];
    observed.resolve({ creation: "42", present: true, active: 0 });
    const results = await Promise.all(requests);
    expect(results.filter((result) => result.error)).toHaveLength(1);
    await vi.waitFor(
      () => {
        expect(fs.readdirSync(receipts)).toEqual([id]);
      },
      { timeout: 5000 },
    );
    expect(await server.request(prefix + " poll " + id + " " + generation)).toMatchObject({ state: "granted" });
    expect(await server.request("jobs S-1-5-21-999 release " + id + " " + generation)).toHaveProperty("error");
  } finally {
    await server.close();
  }
  expect(await server.request(frame)).toHaveProperty("error");
  vi.mocked(windowsJobControl).mockResolvedValue({ creation: "0", present: false, active: 0 });
  const next = startWindowsJobserver("fixture", "e".repeat(32), preferences);
  try {
    expect(await next.request(frame)).toHaveProperty("error");
    await vi.waitFor(
      () => {
        expect(fs.readdirSync(receipts)).toEqual([]);
      },
      { timeout: 5000 },
    );
  } finally {
    await next.close();
  }
});

test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
  "Unix machine leases share a real socket, cancel blocked work, and drain the receipt",
  async () => {
    const { root, preferences, receipts } = fixture();
    const paths = jobserverPaths(root);
    const server = await startUnixJobserver(root, preferences);
    const deadline = AbortSignal.timeout(10000);
    try {
      const endpoint = unixJobserverIdentity();
      if (!endpoint) throw new Error("Missing fixture jobserver");
      await expect(withUnixJobLease("old", project, deadline, () => Promise.resolve())).rejects.toThrow("restarted");
      await withUnixJobLease(endpoint, project, deadline, async () => {
        expect(fs.readdirSync(receipts)).toHaveLength(1);
        const cancel = new AbortController(),
          action = vi.fn(() => Promise.resolve());
        const pending = withUnixJobLease(endpoint, project, AbortSignal.any([deadline, cancel.signal]), action);
        await vi.waitFor(() => {
          expect(fs.readdirSync(paths.inbox)).toHaveLength(2);
        });
        cancel.abort();
        await expect(pending).rejects.toThrow();
        expect(action).not.toHaveBeenCalled();
      });
      await vi.waitFor(
        () => {
          expect(fs.readdirSync(receipts)).toEqual([]);
        },
        { timeout: 5000 },
      );
      await expect(withUnixJobLease(endpoint, project, deadline, () => Promise.resolve("next"))).resolves.toBe("next");
    } finally {
      await server.close();
    }
  },
);

test("Windows shutdown drains pending observations and prevents late grants", async () => {
  const { preferences, receipts } = fixture();
  const observation = Promise.withResolvers<Record<string, unknown>>();
  vi.mocked(windowsJobControl).mockReturnValue(observation.promise);
  const generation = "a".repeat(32);
  const server = startWindowsJobserver("fixture", generation, preferences);
  const pending = server.request(
    ["jobs", "S-1-5-21-1000", "start", "c".repeat(32), generation, project, "22"].join(" "),
  );
  const closed = server.close();
  observation.resolve({ creation: "42", present: true, active: 0 });
  await closed;
  expect(await pending).toHaveProperty("error");
  expect(fs.readdirSync(receipts)).toEqual([]);
});

test("an unavailable Windows supervisor holds only the uncertain receipt until recovery", async () => {
  const { preferences, receipts } = fixture();
  const blocked = "b".repeat(32),
    finished = "c".repeat(32);
  fs.mkdirSync(receipts, { recursive: true });
  for (const id of [blocked, finished])
    fs.writeFileSync(join(receipts, id), JSON.stringify({ sid: "S-1-5-21-1000", pid: "21", creation: "42" }));
  let unavailable = true;
  vi.mocked(windowsJobControl).mockImplementation((_helper, args) => {
    if (args[1] === blocked && unavailable) return Promise.reject(new Error("supervisor busy"));
    return Promise.resolve({ creation: "0", present: false, active: 0 });
  });
  const server = startWindowsJobserver("fixture", "d".repeat(32), preferences);
  try {
    await vi.waitFor(
      () => {
        expect(fs.readdirSync(receipts)).toEqual([blocked]);
      },
      { timeout: 5000 },
    );
    unavailable = false;
    await vi.waitFor(
      () => {
        expect(fs.readdirSync(receipts)).toEqual([]);
      },
      { timeout: 5000 },
    );
  } finally {
    await server.close();
  }
});

test("a stalled Windows observation retains its own reservation while a drained owner retires", async () => {
  const { preferences, receipts } = fixture();
  fs.mkdirSync(receipts, { recursive: true });
  const a = "a".repeat(32),
    b = "b".repeat(32);
  for (const id of [a, b])
    fs.writeFileSync(join(receipts, id), JSON.stringify({ sid: "S-1-5-21-1000", pid: "21", creation: "42" }));
  const slow = Promise.withResolvers<Record<string, unknown>>();
  const drained = { creation: "0", present: false, active: 0 };
  vi.mocked(windowsJobControl).mockImplementation((_helper, args) =>
    args[1] === a ? slow.promise : Promise.resolve(drained),
  );
  const server = startWindowsJobserver("fixture", "e".repeat(32), preferences);
  try {
    await vi.waitFor(
      () => {
        expect(fs.readdirSync(receipts)).toEqual([a]);
      },
      { timeout: 1000 },
    );
  } finally {
    slow.resolve(drained);
    await server.close();
  }
});

test.skipIf(process.platform !== "linux" || process.getuid?.() === 0)(
  "only complete replies keep a queued lease alive",
  async () => {
    const { root } = fixture();
    const { inbox, socket } = jobserverPaths(root);
    fs.mkdirSync(inbox);
    fs.chmodSync(inbox, 0o1733);
    const service = createServer();
    service.listen(socket);
    await once(service, "listening");
    fs.chmodSync(socket, 0o666);
    const endpoint = unixJobserverIdentity();
    if (!endpoint) throw new Error("Missing fixture endpoint");
    const connections: Socket[] = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const run = vi.fn(() => Promise.resolve("ran once"));
      const connect = async () => {
        const ready = Promise.withResolvers<Socket>();
        service.once("connection", (socket) => {
          connections.push(socket);
          socket.once("data", () => {
            ready.resolve(socket);
          });
        });
        const notices: string[] = [];
        const result = withUnixJobLease(
          endpoint,
          project,
          new AbortController().signal,
          run,
          undefined,
          undefined,
          (reason) => {
            if (reason) notices.push(reason);
          },
        );
        return { peer: await ready.promise, result, notices };
      };
      const silent = await connect();
      const rejected = expect(silent.result).rejects.toThrow(/response timed out/);
      // The timed-out client may reset the peer while the incomplete frame is in flight.
      silent.peer.on("error", (error: NodeJS.ErrnoException) => {
        expect(error.code).toBe("ECONNRESET");
      });
      silent.peer.write('{"state":"waiting"');
      await vi.advanceTimersByTimeAsync(16000);
      await rejected;
      expect(run).not.toHaveBeenCalled();
      const slow = await connect();
      for (const reason of ["memory pressure", "job limit", "job startup"]) {
        vi.advanceTimersByTime(10000);
        sendJobFrame(slow.peer, { state: "waiting", reason });
        await vi.waitFor(() => {
          expect(slow.notices.at(-1)).toBe(reason);
        });
      }
      sendJobFrame(slow.peer, { state: "granted" });
      await expect(slow.result).resolves.toBe("ran once");
      expect(run).toHaveBeenCalledOnce();
      expect(fs.readdirSync(inbox)).toEqual([]);
    } finally {
      vi.useRealTimers();
      for (const peer of connections) peer.destroy();
      await new Promise<void>((resolve) => {
        service.close(() => {
          resolve();
        });
      });
    }
  },
);
