import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { registerProject } from "../../../../src/core/projects/project-registry.ts";
import { fixtureToolTable } from "../../../fixtures/project-pin.mts";
import { hostPlatform } from "../../../../src/core/execution/ci/ci-routing.ts";
import { runtimeRevision, workerProtocol } from "../../../../src/core/execution/ci/worker-job.ts";
import { Channel } from "../../../../src/core/execution/ci/worker-channel.ts";
import { serveWorker } from "../../../../src/core/execution/ci/worker-server.ts";
import { digest, WorkerStore, workerStorePath } from "../../../../src/core/execution/ci/worker-store.ts";
import {
  cacheHosts,
  inspectHostCaches,
  savedHostCaches,
  applyHostCaches,
} from "../../../../src/core/execution/ci/cache-hosts.ts";

let temp: string, root: string, store: WorkerStore;
beforeEach(() => {
  temp = realpathSync(mkdtempSync(join(tmpdir(), "worker-caches-")));
  for (const kind of ["CONFIG", "CACHE", "STATE", "DATA"]) vi.stubEnv("WORKBENCH_" + kind + "_HOME", join(temp, kind));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve("."));
  root = join(temp, "checkout");
  mkdirSync(join(root, "workbench"), { recursive: true });
  mkdirSync(join(temp, "CONFIG"));
  writeFileSync(
    join(root, "workbench/config.toml"),
    "schema_version=1\n" +
      fixtureToolTable +
      "[compatibility]\nrequired=false\n[markdown]\nwrap_width=120\n[citations]\nlibrary_dir='library/citations'\n",
  );
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="demo"\npath="."\n');
  store = new WorkerStore(workerStorePath(root));
  store.put(digest("old"), Buffer.from("old"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(temp, { recursive: true, force: true });
});
function config(operations: string[], allowed = [root]) {
  writeFileSync(
    join(temp, "CONFIG/config.toml"),
    '[workers.hosts.builder]\nplatform="' +
      hostPlatform() +
      '"\noperations=["inspect"]\nprojects=' +
      JSON.stringify(allowed) +
      "\n[workers.serve]\nprojects=" +
      JSON.stringify(allowed) +
      "\noperations=" +
      JSON.stringify(operations) +
      "\n",
  );
}

test("host selection and saved measurements avoid implicit worker connections", async () => {
  config(["inspect"]);
  expect(cacheHosts(root, {})).toEqual(["local", "builder"]);
  expect(cacheHosts(root, { local: true })).toEqual(["local"]);
  expect(cacheHosts(root, { worker: "builder" })).toEqual(["builder"]);
  expect(() => cacheHosts(temp, { worker: "builder" })).toThrow(/permission/);
  expect(cacheHosts(temp, { all: true })).toEqual(["local", "builder"]);
  expect(savedHostCaches(root, {})).toEqual([{ host: "local" }, { host: "builder" }]);
  const selection = { local: true, fresh: true };
  const preview = await inspectHostCaches(root, selection);
  expect(preview[0]?.error).toBeUndefined();
  expect(savedHostCaches(root, selection)[0]?.groups).toContainEqual(
    expect.objectContaining({ type: "Transfer blocks", reclaimable: 3 }),
  );
  await store.use(async () => {
    const result = await applyHostCaches(root, selection, preview);
    expect(result[0]?.skipped).toMatch(/changed/);
    expect(store.inspect(false).objects).toBe(1);
  });
  const result = await applyHostCaches(root, selection, preview);
  expect(result[0]?.removedBytes).toBe(3);
  expect(store.inspect(false).objects).toBe(0);
});

test("a changed block generation invalidates the whole offer under the store lock", () => {
  const prior = store.inspect(false);
  store.put(digest("new"), Buffer.from("new"));
  expect(() => store.inspect(true, prior.generation)).toThrow(/changed/);
  expect(store.inspect(false).objects).toBe(2);
  const item = { blocks: [digest("old")], bytes: 3 };
  writeFileSync(join(store.directory, digest("receipt") + ".image"), JSON.stringify({ metadata: item, archive: item }));
  expect(store.inspect(true)).toMatchObject({ protected: 1, reclaimable: 3 });
  expect(store.read(digest("old")).toString()).toBe("old");
});

async function request(action: string, token?: unknown, projects?: string[]) {
  const input = new PassThrough(),
    output = new PassThrough();
  const server = serveWorker(root, new Channel(input, output));
  const client = new Channel(output, input);
  try {
    await client.request({
      op: "hello",
      version: workerProtocol,
      revision: runtimeRevision(root),
      platform: hostPlatform(),
      action,
      inspect: true,
    });
    const reply = await client.request({ op: "cache", token, ...(projects ? { all: true, projects } : {}) });
    await client.send({ op: "close" });
    return reply;
  } finally {
    input.end();
    await server;
    output.end();
  }
}
test("worker enforces grants and consumes only a reviewed, current cache request", async () => {
  config(["inspect"]);
  const review = await request("inspect");
  expect(review.prunable).toBe(false);
  const snapshot = review.cache as { token: string };
  expect(JSON.stringify(review)).not.toContain(temp);
  await expect(request("prune", snapshot.token)).rejects.toThrow();
  expect(existsSync(join(store.directory, digest("old")))).toBe(true);
  config(["inspect", "prune"]);
  await expect(request("prune")).rejects.toThrow();
  expect(await request("prune", snapshot.token)).toMatchObject({ cache: { removedBytes: 3 } });
  expect((await request("prune", snapshot.token)).cache).toHaveProperty("skipped");
});

test("restricted --all intersects registrations and worker grants without falling back to the landing project", async () => {
  config(["inspect"]);
  const failed = await inspectHostCaches(root, { worker: "builder", all: true });
  expect(failed[0]?.error).toMatch(/restricted --all/);
  const first = registerProject(root, "Demo");
  const other = join(temp, "second");
  mkdirSync(join(other, "workbench"), { recursive: true });
  writeFileSync(join(other, "workbench/projects.toml"), '[[project]]\nid="demo"\npath="."\n');
  const second = registerProject(other, "Demo");
  const blocks = new WorkerStore(workerStorePath(other));
  blocks.put(digest("other"), Buffer.from("other"));
  const ids = [digest(first.id), digest(second.id)];
  expect(await request("inspect", undefined, [digest(second.id)])).toMatchObject({ scopeUnavailable: true });
  config(["inspect", "prune"], [root, other]);
  const reviewed = await request("inspect", undefined, ids);
  const reply = reviewed.cache as { groups: { type: string; bytes: number }[]; token: string };
  expect(reply.groups.filter((group) => group.type === "Transfer blocks").map((group) => group.bytes)).toEqual([3, 5]);
  const narrowed = await request("inspect", undefined, [digest(second.id)]);
  const preview = narrowed.cache as { token: string };
  expect(await request("prune", preview.token, [digest(second.id)])).toMatchObject({ cache: { removedBytes: 5 } });
  expect(store.inspect(false).objects).toBe(1);
});
