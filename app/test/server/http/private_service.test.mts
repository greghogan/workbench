import { createServer, type Socket } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Writable } from "node:stream";
import { redact } from "../../../src/core/diagnostics/diagnostic-text.mjs";
import { privateServicePaths, privateServiceReady } from "../../../src/server/http/private-service.ts";
import { CacheLockState, inspectCacheMetadataLock } from "../../../src/core/storage/cache-lock.ts";
import { readLog } from "../../../src/core/storage/logs/log-reader.ts";
import { expect, onTestFinished, test } from "vitest";

const distribution = resolve(import.meta.dirname, "../../../..");
interface Ready {
  url: string;
  username: string;
  password: string;
  pid?: number;
}
interface Invocation {
  child: ChildProcess;
  ready: Promise<Ready>;
  waiting: Promise<void>;
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

interface PrivateServiceFixture {
  start: (...options: string[]) => Invocation;
  state: string;
  stopBackground: () => Promise<void>;
  disconnectOwner: () => void;
  startup?: { entered: Promise<void>; proceed: string };
}

async function withPrivateServiceFixture(
  run: (fixture: PrivateServiceFixture) => Promise<void>,
  delayStartup = false,
): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-private-service-")));
  const state = join(root, "long-state-home", "account-state".repeat(7));
  const temporary = join(root, "tmp");
  mkdirSync(temporary);
  const env = {
    ...process.env,
    WORKBENCH_DISTRIBUTION_ROOT: distribution,
    WORKBENCH_PROJECT_ROOT: root,
    WORKBENCH_CONFIG_HOME: join(root, "config"),
    WORKBENCH_CACHE_HOME: join(root, "cache"),
    WORKBENCH_DATA_HOME: join(root, "data"),
    WORKBENCH_STATE_HOME: state,
    WORKBENCH_SYSTEM_RUNTIME_DIRECTORY: join(root, "system-runtime"),
    WORKBENCH_LOG_LEVEL: "info",
    WORKBENCH_LOG_FORMAT: "text",
    TMPDIR: temporary,
    DOCKER_HOST: `unix://${join(root, "docker.sock")}`,
  };
  const paths = privateServicePaths(state);
  let entered: (() => void) | undefined;
  const startup = delayStartup
    ? {
        entered: new Promise<void>((resolve) => {
          entered = resolve;
        }),
        proceed: join(root, "proceed"),
      }
    : undefined;
  const sockets = new Set<Socket>();
  const owner = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    if (startup)
      socket.once("data", (message) => {
        if (message.toString() === "listening") entered?.();
      });
  });
  await new Promise<void>((resolve, reject) => {
    owner.once("error", reject);
    owner.listen(0, "127.0.0.1", resolve);
  });
  const address = owner.address();
  if (!address || typeof address === "string") throw new Error("Fixture owner has no listening port");
  function disconnectOwner() {
    if (owner.listening) owner.close();
    for (const socket of sockets) socket.destroy();
  }
  const preload = join(root, "startup.cjs");
  writeFileSync(
    preload,
    `
let owner;
if (require("node:worker_threads").isMainThread && process.argv.includes("serve")) {
  owner = require("node:net").connect(${String(address.port)}, "127.0.0.1");
  owner.unref();
  owner.once("error", () => process.exit(1));
  owner.once("close", () => process.exit(1));
}
` +
      (startup
        ? `
if (process.argv.includes("--service")) {
  const fs = require("node:fs");
  const server = require("node:net").Server.prototype;
  const listen = server.listen;
  server.listen = function (...args) {
    server.listen = listen;
    owner.write("listening");
    const waiting = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(startup.proceed)})) return;
      clearInterval(waiting);
      listen.apply(this, args);
    }, 20);
    return this;
  };
}
`
        : ""),
  );
  const children: Invocation[] = [];
  let finished = false;
  let launchedBackground = false;
  async function stopBackground() {
    if (!launchedBackground) return;
    const claim = inspectCacheMetadataLock(paths.lease);
    if (claim.state !== CacheLockState.Active) return;
    try {
      process.kill(claim.owner.pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
    await expect
      .poll(
        () => {
          const current = inspectCacheMetadataLock(paths.lease);
          return (
            current.state === CacheLockState.Unlocked ||
            (current.state === CacheLockState.Active && current.digest !== claim.digest)
          );
        },
        { timeout: 5000 },
      )
      .toBe(true);
  }
  function start(...options: string[]): Invocation {
    if (finished) throw new Error("The private service fixture has finished");
    if (options.includes("--daemon")) launchedBackground = true;
    const child = spawn(process.execPath, [join(distribution, "bundle/main.cjs"), "serve", "--port", "0", ...options], {
      cwd: root,
      env: { ...env, NODE_OPTIONS: [process.env.NODE_OPTIONS, `--require "${preload}"`].filter(Boolean).join(" ") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    let errors = "";
    let reported = false;
    let resolveReady!: (access: Ready) => void;
    let rejectReady!: (error: Error) => void;
    const ready = new Promise<Ready>((resolve, reject) => {
      resolveReady = resolve;
      rejectReady = reject;
    });
    void ready.catch(() => undefined);
    let reportWaiting!: () => void;
    let rejectWaiting!: (error: Error) => void;
    const waiting = new Promise<void>((resolve, reject) => {
      reportWaiting = resolve;
      rejectWaiting = reject;
    });
    void waiting.catch(() => undefined);
    child.stderr.on("data", (chunk: Buffer) => {
      if (errors.length < 4096) errors += chunk.toString();
      if (errors.replace(/\s+/gu, " ").includes("waiting for the current private Workbench listener")) reportWaiting();
    });
    child.stdout.on("data", (chunk: Buffer) => {
      if (reported) return;
      output += chunk.toString();
      const url = /^Workbench web UI: (http:\/\/127\.0\.0\.1:\d+(?:\/demonstration)?)(?=\r?\n)/m.exec(output)?.[1];
      const username = /^Sign-in username: ([^\r\n:]+)(?=\r?\n)/m.exec(output)?.[1];
      const password = /^Sign-in password: ([A-Za-z0-9_-]{43})(?=\r?\n)/m.exec(output)?.[1];
      const pid = /^Server PID: (\d+)(?=\r?\n)/m.exec(output)?.[1];
      if (url && username && password && (pid || !options.includes("--daemon"))) {
        reported = true;
        resolveReady({ url, username, password, ...(pid ? { pid: Number(pid) } : {}) });
      } else if (output.length > 4096) rejectReady(new Error("Private service did not report bounded sign-in output"));
    });
    child.once("error", (error) => {
      rejectReady(error);
      rejectWaiting(error);
    });
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("close", (code, signal) => {
        if (!reported) rejectReady(new Error(`Private service exited before sign-in was available: ${redact(errors)}`));
        rejectWaiting(new Error("Private service exited without waiting"));
        resolve({ code, signal });
      });
    });
    const result = { child, ready, waiting, closed };
    children.push(result);
    return result;
  }
  // Vitest runs this hook on timeout even when the test is still awaiting a server.
  onTestFinished(async () => {
    finished = true;
    if (startup) writeFileSync(startup.proceed, "");
    for (const { child, closed } of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        if (await Promise.race([closed.then(() => false), delay(2000, true, { ref: false })])) child.kill("SIGKILL");
      }
      await closed;
    }
    try {
      await stopBackground();
      // The detached server releases its lease before closing its diagnostic files.
      await expect.poll(() => sockets.size, { timeout: 5000 }).toBe(0);
    } finally {
      disconnectOwner();
    }
    rmSync(paths.directory, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });
  await run({ start, state, stopBackground, disconnectOwner, ...(startup ? { startup } : {}) });
}

test.skipIf(process.platform === "win32")(
  "private discovery reuses the listener and a supervised start can cancel its wait",
  () =>
    withPrivateServiceFixture(async ({ start, state }) => {
      const first = start();
      const second = start();
      const initial = await first.ready;
      const concurrent = await second.ready;
      expect(initial.username).toBe(userInfo().username);
      expect(concurrent.username).toBe(initial.username);
      expect(concurrent.url).toBe(initial.url);
      expect(concurrent.password === initial.password).toBe(true);
      const demoRequest = start("--demo");
      const demo = await demoRequest.ready;
      expect(new URL(demo.url).origin).toBe(initial.url);
      expect(demo.url.endsWith("/demonstration")).toBe(true);
      expect(demo.password === initial.password).toBe(true);
      expect(await demoRequest.closed).toEqual({ code: 0, signal: null });
      const completed = await Promise.race([
        first.closed.then((result) => ({ stopped: first, result })),
        second.closed.then((result) => ({ stopped: second, result })),
      ]);
      expect(completed.result).toEqual({ code: 0, signal: null });
      const running = completed.stopped === first ? second : first;
      const pid = running.child.pid;
      const stoppedPid = completed.stopped.child.pid;
      if (pid === undefined || stoppedPid === undefined) throw new Error("The fixture did not report its processes");
      expect(await privateServiceReady(distribution, pid, state, AbortSignal.timeout(5000))).toBe(true);
      expect(await privateServiceReady(distribution, stoppedPid, state, AbortSignal.timeout(5000))).toBe(false);
      const lease = readdirSync(join(state, "daemon")).find((name) => name.endsWith(".lock"));
      if (!lease) throw new Error("The running service did not publish its lease");
      expect(readFileSync(join(state, "daemon", lease, "owner.json"), "utf8").includes(initial.password)).toBe(false);

      const supervised = start("--service");
      await supervised.waiting;
      supervised.child.kill("SIGTERM");
      expect(await supervised.closed).toEqual({ code: 0, signal: null });
      const stillRunning = start();
      const existing = await stillRunning.ready;
      expect(existing.url).toBe(initial.url);
      expect(existing.password === initial.password).toBe(true);
      expect(await stillRunning.closed).toEqual({ code: 0, signal: null });
    }),
  20_000,
);

test.skipIf(process.platform === "win32")(
  "private discovery recovers a crash and rejects the old credential",
  () =>
    withPrivateServiceFixture(async ({ start, state }) => {
      const running = start();
      const initial = await running.ready;
      const pid = running.child.pid;
      if (pid === undefined) throw new Error("The fixture did not report its listener");
      running.child.kill("SIGKILL");
      expect(await running.closed).toEqual({ code: null, signal: "SIGKILL" });
      expect(await privateServiceReady(distribution, pid, state, AbortSignal.timeout(5000))).toBe(false);
      const restarted = start();
      const replacement = await restarted.ready;
      expect(replacement.password !== initial.password).toBe(true);
      const reused = start();
      const discovered = await reused.ready;
      expect(discovered.url).toBe(replacement.url);
      expect(discovered.password === replacement.password).toBe(true);
      expect(await reused.closed).toEqual({ code: 0, signal: null });
      const browse = (password: string) =>
        fetch(replacement.url + "/projects", {
          headers: { authorization: `Basic ${Buffer.from(`${replacement.username}:${password}`).toString("base64")}` },
        });
      const stale = await browse(initial.password);
      expect(stale.status).toBe(401);
      await stale.arrayBuffer();
      const current = await browse(replacement.password);
      expect(current.status).toBe(200);
      await current.arrayBuffer();

      restarted.child.kill("SIGTERM");
      expect(await restarted.closed).toEqual({ code: 0, signal: null });
      expect(readdirSync(join(state, "daemon"))).toEqual([]);
    }),
  20_000,
);

test.skipIf(process.platform === "win32")(
  "explicit background startup reuses the daemon and cleans its lease",
  () =>
    withPrivateServiceFixture(async ({ start, state, stopBackground }) => {
      const launch = start("--daemon", "--log-level", "warn", "--log-file-level", "debug");
      const background = await launch.ready;
      const backgroundPid = background.pid;
      expect(backgroundPid).toBeGreaterThan(0);
      expect(backgroundPid).not.toBe(launch.child.pid);
      expect(await launch.closed).toEqual({ code: 0, signal: null });
      const repeat = start("--daemon");
      const runningInBackground = await repeat.ready;
      expect(runningInBackground.pid).toBe(backgroundPid);
      expect(runningInBackground.password === background.password).toBe(true);
      expect(await repeat.closed).toEqual({ code: 0, signal: null });
      const authenticated = await fetch(background.url + "/projects", {
        headers: {
          authorization: `Basic ${Buffer.from(`${background.username}:${background.password}`).toString("base64")}`,
        },
      });
      expect(authenticated.status).toBe(200);
      await authenticated.arrayBuffer();
      await stopBackground();
      expect(readdirSync(join(state, "daemon"))).toEqual([]);
      const namespace = join(state, "logs", "server");
      let daemonLog: string | undefined;
      for (const name of readdirSync(namespace).filter((name) => /^[a-f0-9-]{36}$/u.test(name))) {
        const output: Buffer[] = [];
        const session = join(namespace, name);
        await readLog(
          session,
          new Writable({
            write(bytes: Buffer, _encoding, done) {
              output.push(bytes);
              done();
            },
          }),
        );
        if (Buffer.concat(output).toString().includes('"operation":"web.service","outcome":"listening"')) {
          expect(Buffer.concat(output).toString()).toContain('"level":"debug","operation":"web.request"');
          daemonLog = session;
          break;
        }
      }
      if (!daemonLog) throw new Error("The daemon did not retain its listening event");
      const stderr: Buffer[] = [];
      try {
        await readLog(
          daemonLog,
          new Writable({
            write(bytes: Buffer, _encoding, done) {
              stderr.push(bytes);
              done();
            },
          }),
          "stderr",
        );
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("No retained stderr output")) throw error;
      }
      expect(Buffer.concat(stderr).toString()).not.toMatch(/\b(?:DEBUG|INFO)\b/u);
    }),
  20_000,
);

test.skipIf(process.platform === "win32")(
  "cancelling daemon discovery before sign-in releases the listener lease",
  () =>
    withPrivateServiceFixture(async ({ start, state, startup }) => {
      if (!startup) throw new Error("Missing startup barrier");
      const launch = start("--daemon");
      await Promise.race([
        startup.entered,
        launch.closed.then(({ code, signal }) => {
          throw new Error(`Service launcher closed before the readiness barrier (${String(code ?? signal)})`);
        }),
      ]);
      const { lease } = privateServicePaths(state);
      expect(inspectCacheMetadataLock(lease).state).toBe(CacheLockState.Active);
      launch.child.kill("SIGTERM");
      await launch.closed;
      writeFileSync(startup.proceed, "");
      await expect.poll(() => inspectCacheMetadataLock(lease).state, { timeout: 5000 }).toBe(CacheLockState.Unlocked);
      await expect(launch.ready).rejects.toThrow(/before sign-in/);
    }, true),
  20_000,
);

test.skipIf(process.platform === "win32")(
  "a detached private fixture exits when its owning test worker disconnects",
  () =>
    withPrivateServiceFixture(async ({ start, disconnectOwner }) => {
      const launcher = start("--daemon");
      const { pid } = await launcher.ready;
      if (!pid) throw new Error("Expected detached service PID");
      await launcher.closed;
      disconnectOwner();
      await expect
        .poll(
          () => {
            try {
              process.kill(pid, 0);
              return false;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "ESRCH") return true;
              throw error;
            }
          },
          { timeout: 5000 },
        )
        .toBe(true);
    }),
);
