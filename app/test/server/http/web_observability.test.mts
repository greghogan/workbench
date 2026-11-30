import { parseDOM } from "../../fixtures/dom.mjs";
import { startWebServer } from "../../../src/server/http/server.ts";
import { afterEach, expect, test, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ServerResponse, IncomingMessage, ServerResponse as Response } from "node:http";
import * as fs from "node:fs";
import { webServers, readReconciledWebPage, hiddenValue, postWebForm } from "../../fixtures/web.mjs";
import { configureDiagnostics, type DiagnosticEvent } from "../../../src/core/diagnostics/diagnostics.mjs";

import { Socket } from "node:net";
import { eventStream, keepalive } from "../../../src/server/http/event-stream.ts";
import { WebMetrics } from "../../../src/server/http/observability.ts";
import { createLocalServer } from "../../../src/server/http/http-listener.ts";
const servers = webServers();
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, watch: vi.fn(actual.watch), createReadStream: vi.fn(actual.createReadStream) };
});
afterEach(() => {
  configureDiagnostics();
  vi.restoreAllMocks();
});
function collect(): DiagnosticEvent[] {
  const events: DiagnosticEvent[] = [];
  configureDiagnostics({
    format: "json",
    level: "debug",
    sink: (text) => {
      events.push(JSON.parse(text) as DiagnosticEvent);
    },
  });
  return events;
}
test("peer resets are quiet cancellations while malformed HTTP remains an operator warning", () => {
  const events = collect(),
    server = createLocalServer(() => undefined, new WebMetrics());
  for (const [code, bytes] of [
    ["ECONNRESET", 0],
    ["HPE_INVALID_METHOD", 8],
    ["ERR_HTTP_REQUEST_TIMEOUT", 0],
    ["ERR_HTTP_REQUEST_TIMEOUT", 12],
  ] as const) {
    const socket = new Socket();
    Object.defineProperty(socket, "bytesRead", { value: bytes });
    server.emit("clientError", Object.assign(new Error(code), { code }), socket);
    expect(socket.destroyed).toBe(true);
  }
  expect(
    events.map(({ level, outcome, error, fields }) => [level, outcome, error?.code, fields.connectionBytesRead]),
  ).toEqual([
    ["debug", "cancelled", "ECONNRESET", 0],
    ["warn", "rejected", "HPE_INVALID_METHOD", 8],
    ["debug", "cancelled", "ERR_HTTP_REQUEST_TIMEOUT", 0],
    ["warn", "rejected", "ERR_HTTP_REQUEST_TIMEOUT", 12],
  ]);
});
test("nested request observers share one quiet cancellation log while maintaining separate metrics", () => {
  const events = collect(),
    socket = new Socket();
  try {
    const request = new IncomingMessage(socket);
    request.url = "/reviews";
    request.method = "GET";
    const response = new Response(request),
      hub = new WebMetrics(),
      project = new WebMetrics();
    const id = hub.request(request, response);
    expect(project.request(request, response)).toBe(id);
    expect(hub.request(request, response)).toBe(id);
    response.emit("close");
    response.emit("finish");
    const logs = events.filter((event) => event.operation === "web.request" && event.fields.requestId === id);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ level: "debug", outcome: "cancelled", fields: { status: null } });
    const gauges = { collectedAt: undefined, refreshing: false, watchers: 0, collectionsActive: 0 };
    for (const metrics of [hub, project]) {
      expect(metrics.snapshot(gauges).counters.requests).toBe(1);
      expect(metrics.snapshot(gauges).counters.requestAborts).toBe(1);
    }
  } finally {
    socket.destroy();
  }
});
test("HTTP failures correlate private operator causes with a controlled browser response", async () => {
  const events = collect(),
    root = servers.project();
  const web = await servers.start(root, {
    collectionRunner: () =>
      Promise.reject(
        new Error("private worker failure", {
          cause: Object.assign(new Error("underlying OS failure"), { code: "EIO" }),
        }),
      ),
  });
  const page = await readReconciledWebPage(web, "/collections");
  const response = await postWebForm(web, "/actions/collection-preview", {
    csrf: hiddenValue(page.html, "csrf"),
    source: "/fixture",
    commit: "a".repeat(40),
    visibility: "public",
    collection: ".",
  });
  expect(response.status).toBe(500);
  const body = await response.text(),
    id = response.headers.get("x-workbench-request-id");
  expect(body).toContain(id);
  expect(body).not.toContain("private worker failure");
  const failure = events.find(
    (event) => event.operation === "web.request" && event.outcome === "failed" && event.fields.requestId === id,
  );
  expect(failure).toMatchObject({
    level: "error",
    message: "Could not serve request",
    fields: { method: "POST", route: "/actions/collection-preview", status: 500 },
  });
  expect(failure?.fields.durationMs).toBeGreaterThanOrEqual(0);
  expect(failure?.error).toMatchObject({
    message: "private worker failure",
    causes: [{ code: "EIO", message: "underlying OS failure" }],
  });
});
test("metrics distinguish request failures from valid zeros and expose cumulative duration units", async () => {
  collect();
  const web = await servers.start(servers.project());
  await fetch(web.url + "/missing");
  const response = await fetch(web.url + "/metrics");
  const metrics = (await response.json()) as {
    version: number;
    kind: string;
    counters: Record<string, number>;
    gauges: { snapshotAgeMs: number | null; watchers: number };
  };
  expect(metrics).toMatchObject({ version: 1, kind: "workbench-web-metrics" });
  expect(metrics.counters.requestFailures).toBeGreaterThanOrEqual(1);
  expect(metrics.counters.requestDurationMsTotal).toBeGreaterThan(0);
  expect(metrics.counters.requestDurationMsMax).toBeLessThanOrEqual(metrics.counters.requestDurationMsTotal ?? 0);
  expect(metrics.gauges.snapshotAgeMs).not.toBeNull();
  expect(metrics.gauges.watchers).toBeGreaterThan(0);
});
test("a completed edit remains applied when the following refresh fails", async () => {
  const events = collect(),
    root = servers.project(),
    web = await servers.start(root);
  const editor = await readReconciledWebPage(web, "/records/demo:ADR-0?view=edit");
  const file = join(root, "workbench/decisions/ADR-00.md"),
    reconcile = web.monitor.reconcile.bind(web.monitor);
  // Watcher reconciliation can race the action. Fail every refresh after the edit reaches disk,
  // rather than allowing an unrelated background refresh to consume a one-shot rejection.
  vi.spyOn(web.monitor, "reconcile").mockImplementation((fresh) =>
    readFileSync(file, "utf8").includes("Saved exact text.")
      ? Promise.reject(new Error("refresh unavailable"))
      : reconcile(fresh),
  );
  const response = await postWebForm(web, "/actions/save", {
    csrf: hiddenValue(editor.html, "csrf"),
    id: "demo:ADR-0",
    expected: hiddenValue(editor.html, "expected"),
    contents: "# Human edit\n\nSaved exact text.\n",
  });
  expect(response.status).toBe(200);
  expect(readFileSync(file, "utf8")).toContain("Saved exact text.");
  expect(events.find((event) => event.operation === "web.action.refresh")?.fields).toMatchObject({
    outcome: "applied",
    observed: "previous snapshot retained",
  });
});
test("slow live clients expose dropped-delivery diagnostics and a counter", async () => {
  const events = collect(),
    web = await servers.start(servers.project());
  let live: ServerResponse | undefined;
  web.server.on("request", (request, response) => {
    if (request.url === "/events") live = response;
  });
  const response = await fetch(web.url + "/events");
  if (!live) throw new Error("Expected live response");
  Object.defineProperty(live, "writableLength", { configurable: true, value: 65537 });
  web.monitor.emit("change", "changed");
  await response.body?.cancel().catch(() => undefined);
  const snapshot = web.metrics.snapshot({
    collectedAt: web.monitor.index?.snapshot.collectedAt,
    refreshing: false,
    watchers: web.monitor.watcherCount,
    collectionsActive: 0,
  });
  expect(snapshot.counters.slowClientDisconnects).toBe(1);
  expect(
    events.some((event) => event.outcome === "dropped" && event.message?.includes("queued events unavailable")),
  ).toBe(true);
});
test("watcher failure and recovery are explicit while periodic reconciliation remains available", async () => {
  const events = collect();
  let failedDirectory: string | undefined;
  vi.mocked(fs.watch).mockImplementationOnce((directory) => {
    failedDirectory = String(directory);
    throw Object.assign(new Error("watch budget exhausted"), { code: "ENOSPC" });
  });
  const web = await servers.start(servers.project());
  await web.monitor.reconcile(true);
  const watchEvents = events.filter((event) => event.operation === "workspace.watch");
  const failures = watchEvents.filter((event) => event.outcome === "degraded");
  const recoveries = watchEvents.filter((event) => event.outcome === "recovered");
  expect(failedDirectory).toBeDefined();
  expect(failures.some((event) => event.fields.directory === failedDirectory)).toBe(true);
  expect(recoveries.some((event) => event.fields.directory === failedDirectory)).toBe(true);
  const metrics = web.metrics.snapshot({
    collectedAt: web.monitor.index?.snapshot.collectedAt,
    refreshing: false,
    watchers: web.monitor.watcherCount,
    collectionsActive: 0,
  });
  expect(metrics.counters.watchFailures).toBe(failures.length);
  expect(metrics.counters.watchRecoveries).toBe(recoveries.length);
});
test("supporting-file stream failures retain their cause and correlation identity", async () => {
  const events = collect(),
    root = servers.project();
  fs.mkdirSync(join(root, "workbench/decisions/ADR-00"));
  fs.writeFileSync(join(root, "workbench/decisions/ADR-00/evidence.txt"), "retained evidence");
  const web = await servers.start(root);
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  let closed: Promise<void> = Promise.resolve();
  vi.mocked(fs.createReadStream).mockImplementationOnce((...args) => {
    const stream = actual.createReadStream(...args);
    closed = new Promise<void>((resolve) => {
      stream.once("close", resolve);
    });
    queueMicrotask(() => {
      stream.destroy(Object.assign(new Error("source read failed"), { code: "EIO" }));
    });
    return stream;
  });
  await expect(
    fetch(web.url + "/records/demo:ADR-0/files?path=workbench/decisions/ADR-00/evidence.txt&download=1"),
  ).rejects.toThrow();
  await closed;
  const failure = events.find((event) => event.operation === "web.supporting-file" && event.outcome === "failed");
  expect(failure?.error?.code).toBe("EIO");
  expect(failure?.fields.requestId).toEqual(expect.any(String));
});

test("only the browser listener reports server startup and shutdown", async () => {
  const events = collect();
  const listener = await servers.start(servers.project());
  const projectView = await servers.start(servers.project(), { listen: false });
  await projectView.close();
  await listener.close();
  expect(events.filter((event) => event.operation === "web.service").map((event) => event.outcome)).toEqual([
    "listening",
    "stopping",
    "stopped",
  ]);
});

test("shutdown releases the HTTP listener even when worker cleanup reports a failure", async () => {
  const root = servers.project();
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve(import.meta.dirname, "../../../.."));
  const web = await startWebServer(root, { port: 0 });
  const original = web.monitor.close.bind(web.monitor);
  vi.spyOn(web.monitor, "close").mockImplementation(async () => {
    await original();
    throw new Error("worker cleanup canary");
  });
  await expect(web.close()).rejects.toThrow("worker cleanup canary");
  expect(web.server.listening).toBe(false);
});

test("document responses expose bounded preparation phases and metrics retain their units", async () => {
  const root = servers.project(),
    web = await servers.start(root);
  fs.writeFileSync(join(root, "workbench/decisions/ADR-00.md"), "# ADR-0: Revised\n\nNew decision.\n");
  const response = await fetch(web.url + "/records/demo:ADR-0/review");
  expect(response.status).toBe(200);
  const timing = response.headers.get("server-timing");
  expect(timing).toMatch(/workspace;dur=\d+\.\d+/);
  expect(timing).toMatch(/render;dur=\d+\.\d+/);
  await response.arrayBuffer();
  const metrics = web.metrics.snapshot({
    collectedAt: undefined,
    refreshing: false,
    watchers: 0,
    collectionsActive: 0,
  });
  for (const phase of ["workspace", "render", "collect", "formatting"] as const) {
    expect(metrics.phases[phase]?.samples).toBeGreaterThan(0);
    expect(metrics.phases[phase]?.totalMs).toBeGreaterThanOrEqual(metrics.phases[phase]?.maxMs ?? 0);
  }
});

test("repeated unchanged review requests reuse captured workspace inputs", async () => {
  const root = servers.project();
  fs.writeFileSync(join(root, "workbench/decisions/ADR-00.md"), "# ADR-0: Revised\n\nNew decision.\n");
  const web = await servers.start(root, { pollInterval: 100000 });
  await (await fetch(web.url + "/records/demo:ADR-0/review")).arrayBuffer();
  const counters = () =>
    web.metrics.snapshot({ collectedAt: undefined, refreshing: false, watchers: 0, collectionsActive: 0 }).counters;
  const before = counters();
  for (let index = 0; index < 3; index++) {
    const response = await fetch(web.url + "/records/demo:ADR-0/review");
    expect(response.status).toBe(200);
    expect(parseDOM(await response.text()).window.document.body.textContent).toContain("New decision.");
  }
  const after = counters();
  expect(after.workspaceReuses - before.workspaceReuses).toBeGreaterThanOrEqual(3);
  expect(after.workspaceCaptures).toBe(before.workspaceCaptures);
});

test("a broken event subscriber is disconnected without interrupting the next subscriber", () => {
  const clients = new Set([
    new Response(new IncomingMessage(new Socket())),
    new Response(new IncomingMessage(new Socket())),
  ]);
  const { sendEvent, openStream } = eventStream(new WebMetrics(), (client) => clients.delete(client));
  for (const client of clients) expect(openStream(client, keepalive)).toBe(true);
  const [broken, healthy] = clients;
  if (!broken || !healthy) throw new Error("expected both subscribers");
  vi.spyOn(broken, "write").mockImplementation(() => {
    throw new Error("closed");
  });
  const write = vi.spyOn(healthy, "write");
  for (const client of clients) sendEvent(client, keepalive);
  expect([...clients]).toEqual([healthy]);
  expect(write).toHaveBeenCalledWith(keepalive);
  healthy.emit("error", new Error("lost connection"));
  expect(clients.size).toBe(0);
});
