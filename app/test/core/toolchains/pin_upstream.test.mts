import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import {
  cachedPinUpstream,
  pinUpstreamLabel,
  refreshPinUpstream,
  workbenchUpstreamKey,
} from "../../../src/core/toolchains/pin-upstream.ts";

let cache: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (cache) rmSync(cache, { recursive: true, force: true });
});

test("Zig tracks stable releases independently of the development build", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ master: {}, "0.16.0": {}, "0.17.1": {} }));
  const result = await refreshPinUpstream(["zig"], { fetcher });
  expect(result.zig).toMatchObject({ release: { version: "0.17.1" } });
});

test("automatically observes stable versions and keeps last success offline or after an upstream failure", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const clock = vi.spyOn(Date, "now");
  const start = Date.now();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json([
        { version: "v26.12.2" },
        { version: "v27.0.0-rc.1" },
        { version: "v26.9.0" },
        { version: "v26.13.0" },
      ]),
    );
  const tools = ["node", "unknown-tool"];
  const first = await refreshPinUpstream(tools, { fetcher });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[0]).toBe("https://nodejs.org/dist/index.json");
  expect(first).toMatchObject({
    node: { status: "current", release: { version: "26.13.0" } },
    "unknown-tool": { status: "unsupported" },
  });
  expect(await refreshPinUpstream(tools, { fetcher })).toEqual(first);
  expect(fetcher).toHaveBeenCalledTimes(1);

  clock.mockReturnValue(start + 2 * 24 * 60 * 60_000);
  vi.stubEnv("WORKBENCH_OFFLINE", "1");
  const offline = await refreshPinUpstream(tools, { fetcher });
  expect(offline).toMatchObject({ node: { status: "stale", release: { version: "26.13.0" } } });
  expect(fetcher).toHaveBeenCalledTimes(1);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  fetcher.mockRejectedValueOnce(new Error("unreachable"));
  expect(await refreshPinUpstream(tools, { fetcher })).toEqual(offline);
  expect(await refreshPinUpstream(tools, { fetcher })).toEqual(offline);
  expect(fetcher).toHaveBeenCalledTimes(2);
  const node = cachedPinUpstream(tools).node;
  if (!node) throw new Error("Missing cached observation");
  expect(pinUpstreamLabel(node)).toContain("Latest stable 26.13.0 · Stale");
});

test("preserves an exhausted upstream quota across reads without assigning it to unsupported tools", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response("Limit exceeded", { status: 403, headers: { "x-ratelimit-remaining": "0" } }));
  const tools = ["ninja", "llvm-runtime"];
  const expected = { ninja: { status: "unavailable", rateLimited: true }, "llvm-runtime": { status: "unsupported" } };
  expect(await refreshPinUpstream(tools, { fetcher })).toEqual(expected);
  expect(cachedPinUpstream(tools)).toEqual(expected);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("Workbench release observations follow the pin repository and distinguish absent releases", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const fork = workbenchUpstreamKey("https://github.com/example/fork");
  const mirror = workbenchUpstreamKey("https://github.com/example/mirror");
  const internal = workbenchUpstreamKey("https://git.example.invalid/tools/workbench");
  const request = vi.fn<typeof fetch>((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/example/fork/"))
      return Promise.resolve(Response.json({ tag_name: "v1.2.3", draft: false, prerelease: false }));
    if (url.endsWith("releases?per_page=1")) return Promise.resolve(Response.json([]));
    return Promise.resolve(new Response(null, { status: 404 }));
  });
  const result = await refreshPinUpstream([fork, mirror, internal], { fetcher: request });
  expect(result).toMatchObject({
    [fork]: {
      status: "current",
      release: { version: "1.2.3", url: "https://github.com/example/fork/releases/tag/v1.2.3" },
    },
    [mirror]: { status: "no-releases" },
    [internal]: { status: "unavailable" },
  });
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "https://api.github.com/repos/example/fork/releases/latest",
    "https://api.github.com/repos/example/mirror/releases/latest",
    "https://api.github.com/repos/example/mirror/releases?per_page=1",
  ]);
});

test("a disconnected viewer does not cancel a shared upstream lookup", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const reply = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>(() => reply.promise);
  const viewer = new AbortController();
  const first = refreshPinUpstream(["node"], { fetcher, signal: viewer.signal });
  const other = refreshPinUpstream(["node"], { fetcher });
  viewer.abort();
  expect(await first).toEqual({ node: { status: "unavailable" } });
  reply.resolve(Response.json([{ version: "v26.13.0" }]));
  expect(await other).toMatchObject({ node: { release: { version: "26.13.0" } } });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(cachedPinUpstream(["node"])).toMatchObject({ node: { release: { version: "26.13.0" } } });
});

test("the one MiB upstream cache keeps fresh results and evicts the oldest records", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const limit = 1024 * 1024;
  const state = join(cache, "tool-upstream.json");
  const oldest = workbenchUpstreamKey("https://github.com/example/oldest");
  const fixtures = Object.fromEntries(
    Array.from({ length: 4400 }, (_, index) => [
      workbenchUpstreamKey("https://github.com/example/fork-" + String(index).padStart(4, "0")),
      { attempted: index + 2 },
    ]),
  ) as Record<string, { attempted: number }>;
  fixtures[oldest] = { attempted: 1 };
  let contents = JSON.stringify(fixtures, null, 2) + "\n";
  const fill = workbenchUpstreamKey(
    "https://github.com/example/" + "p".repeat(limit - Buffer.byteLength(contents) - 85),
  );
  fixtures[fill] = { attempted: 4500 };
  contents = JSON.stringify(fixtures, null, 2) + "\n";
  expect(Buffer.byteLength(contents)).toBeLessThanOrEqual(limit);
  writeFileSync(state, contents);
  const fetcher = vi.fn<typeof fetch>(() => Promise.resolve(Response.json([{ version: "v26.13.0" }])));
  expect(await refreshPinUpstream(["node"], { fetcher })).toMatchObject({
    node: { status: "current", release: { version: "26.13.0" } },
  });
  const persisted = readFileSync(state);
  expect(persisted.length).toBeLessThanOrEqual(limit);
  expect(JSON.parse(persisted.toString())).not.toHaveProperty([oldest]);
  expect(JSON.parse(persisted.toString())).toHaveProperty("node");
});

test("a slow source leaves the other lookup slots available for queued requests", async () => {
  cache = mkdtempSync(join(tmpdir(), "pin-upstream-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "");
  const slow = Promise.withResolvers<Response>();
  const sources = Array.from({ length: 12 }, (_, i) =>
    workbenchUpstreamKey("https://github.com/example/source-" + String(i)),
  );
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(() => slow.promise)
    .mockImplementation(() => Promise.resolve(Response.json([])));
  const pending = refreshPinUpstream(sources, { fetcher });
  try {
    await vi.waitFor(() => {
      expect(fetcher).toHaveBeenCalledTimes(sources.length);
    });
  } finally {
    slow.resolve(Response.json([]));
    await pending;
  }
});
