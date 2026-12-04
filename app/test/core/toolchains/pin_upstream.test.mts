import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { cachedPinUpstream, pinUpstreamLabel, refreshPinUpstream } from "../../../src/core/toolchains/pin-upstream.ts";

let cache: string | undefined;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (cache) rmSync(cache, { recursive: true, force: true });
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
