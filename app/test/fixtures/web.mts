import { recordProject } from "./record-project.mjs";
import { afterEach, vi } from "vitest";
import * as finalization from "../../src/core/git/finalization-requests.ts";
import { startWebServer } from "../../src/server/http/server.ts";
import { distribution } from "./adoption.mjs";
import { rm } from "node:fs/promises";

export { recordProject as webFixture };

export function hiddenValue(html: string, name: string): string {
  const value = new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
  if (!value) throw new Error(`missing ${name} in page`);
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">");
}

/** One lifecycle owns fixture roots and every listener, including listeners replaced within a test. */
export function webServers() {
  const roots: string[] = [],
    servers: Awaited<ReturnType<typeof startWebServer>>[] = [];
  let restoreFinalization: (() => void) | undefined;
  afterEach(async () => {
    try {
      const outcomes = await Promise.allSettled(servers.splice(0).map((server) => server.close()));
      const failures = outcomes.flatMap((outcome) =>
        outcome.status === "rejected" ? [outcome.reason as unknown] : [],
      );
      if (failures.length) throw new AggregateError(failures, "web fixture cleanup failed");
    } finally {
      restoreFinalization?.();
      restoreFinalization = undefined;
      for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true, maxRetries: 4 });
      vi.unstubAllEnvs();
    }
  });
  return {
    project: (initialize?: (root: string) => void) => {
      const root = recordProject(initialize);
      roots.push(root);
      return root;
    },
    start: async (
      root: string,
      {
        backgroundFinalization = false,
        ...options
      }: NonNullable<Parameters<typeof startWebServer>[1]> & {
        backgroundFinalization?: boolean;
      } = {},
    ) => {
      // A detached worker can rewrite the exact commits an HTTP review test is inspecting or outlive its fixture.
      if (!backgroundFinalization && !restoreFinalization) {
        const request = vi.spyOn(finalization, "requestAutomaticFinalization").mockImplementation(() => undefined),
          wake = vi.spyOn(finalization, "wakeFinalization").mockResolvedValue(undefined);
        restoreFinalization = () => {
          request.mockRestore();
          wake.mockRestore();
        };
      }
      vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
      const server = await startWebServer(root, { port: 0, ...options });
      servers.push(server);
      return server;
    },
  };
}
export async function readReconciledWebPage(
  web: Awaited<ReturnType<typeof startWebServer>>,
  path: string,
  layout?: string,
) {
  await web.monitor.reconcileAfterChange();
  return readWebPage(web, path, layout);
}

/** Use the server's ordinary request path; tests reconcile explicitly after direct fixture mutations. */
export async function readWebPage(web: Awaited<ReturnType<typeof startWebServer>>, path: string, layout?: string) {
  const response = await fixtureRequest(
    web.url + path,
    layout ? { headers: { Cookie: "workbench-layout=" + layout } } : {},
  );
  return { response, html: await response.text() };
}

/** Record tests share an event loop with their server and synchronous Git assertions, not a browser's connection pool. */
async function fixtureRequest(url: string, options: Parameters<typeof fetch>[1] = {}) {
  const headers = new Headers(options.headers);
  headers.set("Connection", "close");
  try {
    return await fetch(url, { ...options, headers });
  } catch (cause) {
    throw new Error(`Web fixture ${options.method ?? "GET"} ${new URL(url).pathname} failed`, { cause });
  }
}
export function postWebForm(
  web: Awaited<ReturnType<typeof startWebServer>>,
  path: string,
  values: Record<string, string>,
  headers: Record<string, string> = {},
) {
  return fixtureRequest(web.url + path, {
    method: "POST",
    body: new URLSearchParams(values),
    headers: { Accept: "application/json", ...headers },
    redirect: "manual",
  });
}
