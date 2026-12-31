import { setUserOption } from "../../../../src/core/configuration/user-config.ts";
import { afterEach, expect, test, vi } from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  utimesSync,
  writeFileSync,
  readFileSync,
  realpathSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { PassThrough } from "node:stream";
import { fixtureToolTable } from "../../../fixtures/project-pin.mts";
import { readCITargets } from "../../../../src/core/execution/ci/support/ci-contract.mts";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import { readRouting, resolveCheckRoute, hostPlatform } from "../../../../src/core/execution/ci/ci-routing.ts";
import { resultEvidence } from "../../../../src/core/execution/ci/worker-coordinator.ts";
import { workerPlan } from "../../../../src/core/execution/ci/worker-plan.ts";
import { snapshotCIProject } from "../../../../src/core/execution/ci/ci-workspace.ts";
import { workerSnapshot, parseSnapshot } from "../../../../src/core/execution/ci/worker-snapshot.ts";
import { WorkerStore, content, digest } from "../../../../src/core/execution/ci/worker-store.ts";
import {
  storeSource,
  sourceFiles,
  restoreSource,
  verifyTransfer,
} from "../../../../src/core/execution/ci/worker-inputs.ts";
import {
  requireNativePlatform,
  runtimeRevision,
  workerProtocol,
  parseTask,
  checkTaskPlatform,
  savedTask,
  workerOutcome,
  workerJobPath,
  verifyCheckSelection,
} from "../../../../src/core/execution/ci/worker-job.ts";
import { Channel, sendContent, getContent } from "../../../../src/core/execution/ci/worker-channel.ts";
import { serveWorker } from "../../../../src/core/execution/ci/worker-server.ts";

const temps: string[] = [];
function temporary() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "worker-routes-")));
  temps.push(root);
  return root;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of temps.splice(0)) rmSync(path, { recursive: true, force: true });
});
const git = (repo: string, ...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
function checkout() {
  const root = temporary();
  git(root, "init", "-q");
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/config.toml"),
    "schema_version=1\n" +
      fixtureToolTable +
      '[compatibility]\nrequired=false\n[markdown]\nwrap_width=120\n[citations]\nlibrary_dir="library/citations"\n[ci]\noperating_systems=["linux"]\nenvironments=[]\n[ci.architectures]\nlinux=["x64","arm64"]\n[[check]]\nname="Native test"\npath="."\nrole="test"\ncommand=["node","-e","process.exit(0)"]\n',
  );
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\nci_compatibility=false\nworker_platforms=["windows-arm64","macos-x64"]\n',
  );
  writeFileSync(join(root, ".node-version"), process.versions.node);
  writeFileSync(join(root, "package.json"), JSON.stringify({ engines: { node: ">=22.0.0" } }));
  writeFileSync(join(root, ".gitignore"), "ignored\n");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "initial",
  );
  return root;
}
test("a Mac can coordinate both Linux CPUs and Windows ARM without altering the hosted matrix", () => {
  const root = checkout();
  const hosts = Object.fromEntries(
    [
      ["arm", "linux-arm64"],
      ["vm", "linux-x64"],
      ["pc", "windows-arm64"],
    ].map(([key, platform]) => [
      key ?? "",
      { platform, projects: [root], operations: platform === "windows-arm64" ? ["checks"] : ["checks", "prepare"] },
    ]),
  );
  const routes = {
    "linux-x64": { checks: "vm" },
    "linux-arm64": { prepare: "arm" },
    "windows-arm64": { checks: "pc" },
  };
  const hosted = ciTargets(root).map((t) => t.id);
  const routing = readRouting(root, { hosts, routes });
  expect(() => workerPlan(root, { release: true }, routing, "macos-arm64")).toThrow(/omit --release/);
  expect(() => workerPlan(root, { remote: "other" }, routing, "macos-arm64")).toThrow(/omit --remote/);
  expect(() => workerPlan(root, { buildImages: true, registryImages: true }, routing, "macos-arm64")).toThrow(
    /mutually exclusive/,
  );
  const plan = workerPlan(root, {}, routing, "macos-arm64");
  expect(plan.selected.map((c) => c.route.host).sort()).toEqual(["arm", "pc", "vm"]);
  expect(plan.excluded.map((x) => x.id)).toEqual([expect.stringContaining("macos:x64")]);
  expect(ciTargets(root).map((t) => t.id)).toEqual(hosted);
  expect(hosted).toHaveLength(2);
  const override = readRouting(root, { hosts, routes, checkouts: { [root]: { "linux-arm64": { routine: false } } } });
  const id = ciTargets(root).find((t) => t.architecture === "arm64")?.id ?? "";
  expect(workerPlan(root, {}, override, "macos-arm64").selected.some((row) => row.target.id === id)).toBe(false);
  expect(workerPlan(root, { target: [id] }, override, "macos-arm64").selected[0]?.route.host).toBe("arm");
  expect(() => workerPlan(root, { target: [id] }, readRouting(root, {}), "macos-arm64")).toThrow(/no emulation/);
});
test("a checkout cannot authorize an SSH host or inject a remote command", () => {
  const root = temporary();
  const worker = { projects: [root], operations: ["checks"], platform: "linux-arm64" };
  for (const hosts of [
    { "-oProxyCommand=run": worker },
    { worker: { ...worker, command: "sh" } },
    { worker: { ...worker, platform: "macos-arm64", operations: ["prepare"] } },
  ])
    expect(() => readRouting(root, { hosts })).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-x64": { checks: "vm" } } } }),
  ).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-arm64": { prepare: "vm" } } } }),
  ).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-arm64": { checks: "unknown" } } } }),
  ).toThrow();
});
test("emulation is explicit, check-only and restricted to prepared Linux containers", () => {
  const root = checkout();
  const arm = ciTargets(root).find((t) => t.architecture === "arm64");
  if (!arm) throw new Error("Missing target");
  const policy = readRouting(root, { routes: { "linux-arm64": { checks: "emulate", prepare: "local" } } });
  const choose = (host: string, profiles: { native?: string }) => resolveCheckRoute(arm, policy, profiles, true, host);
  expect(choose("linux-x64", { native: "tools" })).toMatchObject({
    mode: "emulated",
    profile: "tools",
    platform: "linux-arm64",
  });
  expect(choose("macos-arm64", { native: "tools" })).toMatch(/Linux/);
  expect(choose("linux-x64", {})).toMatch(/prepared/);
  expect(choose("linux-arm64", {})).toMatch(/different/);
});
test("a cold transfer restores a private verifiable Git snapshot and a warm transfer needs no content", async () => {
  const root = checkout(),
    base = git(root, "rev-parse", "HEAD"),
    tmp = temporary(),
    copy = join(tmp, "worker");
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(tmp, "cache"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve("."));
  writeFileSync(join(root, "staged"), "to commit");
  git(root, "add", "staged");
  writeFileSync(join(root, "pending"), "not staged");
  writeFileSync(join(root, "ignored"), "private");
  const local = new WorkerStore(join(tmp, "one")),
    remote = new WorkerStore(join(tmp, "two"));
  const snapshot = await workerSnapshot(root);
  const source = await storeSource(root, snapshot, local);
  writeFileSync(join(root, "pending"), "later");
  const files = sourceFiles(source);
  expect(remote.missing(files).length).toBeGreaterThan(0);
  for (const id of remote.missing(files)) remote.put(id, local.read(id));
  expect(remote.missing(files)).toEqual([]);
  await restoreSource(copy, source, remote);
  expect(git(copy, "rev-parse", "HEAD")).toBe(base);
  expect(git(copy, "write-tree")).toBe(snapshot.trees[0]?.tree);
  expect(readFileSync(join(copy, "pending"), "utf8")).toBe("not staged");
  expect(existsSync(join(copy, "ignored"))).toBe(false);
  expect(existsSync(join(copy, ".git/config"))).toBe(true);
  expect(git(copy, "remote")).toBe("");
  const another = join(tmp, "second");
  await snapshotCIProject(copy, another);
  expect(readFileSync(join(another, "pending"), "utf8")).toBe("not staged");
  expect(git(root, "diff", "--cached", "--name-only")).toBe("staged");
  expect((await workerSnapshot(copy)).identity).toBe(snapshot.identity);
  expect(() => parseSnapshot({ ...snapshot, identity: "0".repeat(64) })).toThrow(/identity/);
});
test("resumed files verify every block, reject length substitution and preserve active caches", async () => {
  const root = temporary(),
    file = join(root, "test"),
    store = new WorkerStore(join(root, "data"));
  const bytes = Buffer.alloc(4 * 1024 * 1024 + 3, 7);
  writeFileSync(file, bytes);
  const manifest = await store.capture(file);
  expect(manifest.blocks.length).toBe(2);
  expect(() => content({ ...manifest, bytes: 0 })).toThrow(/length/);
  const first = manifest.blocks[0] ?? "";
  expect(() => {
    store.put(first, Buffer.from("bad"));
  }).toThrow(/digest/);
  await store.use(async () => {
    expect(() => store.inspect(true)).toThrow(/active|in use/);
    await store.restore(manifest, join(root, "ok"));
  });
  expect(readFileSync(join(root, "ok"))).toEqual(bytes);
  expect(store.inspect(false).objects).toBe(2);
  expect(store.inspect(true).objects).toBe(2);
  expect(store.missing([manifest])).toHaveLength(2);
});
test("transfer tolerates arbitrary frame boundaries but rejects unsolicited objects", async () => {
  const input = new PassThrough(),
    out = new PassThrough();
  const link = new Channel(input, out);
  input.write('{"state":"o');
  input.end('k"}\n{"next":true}\n');
  expect(await link.receive()).toEqual({ state: "ok" });
  expect(await link.receive()).toEqual({ next: true });
  await expect(link.receive()).rejects.toThrow(/disconnected/);
  const source = new PassThrough(),
    store = new WorkerStore(temporary());
  source.end(JSON.stringify({ need: [digest("other")] }) + "\n");
  await expect(sendContent(new Channel(source, out), store, [])).rejects.toThrow(/unrelated/);
});

test("worker requests cannot change the configured recipe, replay stale evidence or claim a foreign native host", () => {
  const root = checkout();
  // A check is validated on the receiving host, even when CI runs the test outside Linux.
  const platform = hostPlatform();
  const os = platform.split("-")[0] ?? process.platform;
  const arch = process.arch;
  const config = join(root, "workbench/config.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf8")
      .replace('operating_systems=["linux"]', 'operating_systems=["' + os + '"]')
      .replace('linux=["x64","arm64"]', os + '=["' + arch + '"]'),
  );
  const trees = [{ path: ".", tree: git(root, "write-tree"), base: git(root, "rev-parse", "HEAD") }];
  const snapshot = { trees, identity: digest(JSON.stringify(trees)) };
  const empty = { bytes: 0, blocks: [] };
  const id = ciTargets(root).at(0)?.id ?? "";
  const job = parseTask({
    id: digest("task"),
    source: { snapshot, repositories: [{ head: empty, pack: empty }] },
    platform,
    targets: [id],
    operation: "checks",
    mode: "native",
    retain: false,
    build: false,
    fresh: false,
  });
  const planned = workerPlan(root, { target: [id] }, readRouting(root, {}), platform);
  expect(verifyCheckSelection(root, job)).toEqual(planned.selected.map(({ target }) => target));
  expect(readCITargets(JSON.parse(JSON.stringify(verifyCheckSelection(root, job))))).toMatchObject([
    { id, release: false },
  ]);
  expect(() =>
    verifyCheckSelection(root, { ...job, platform: platform === "linux-arm64" ? "linux-x64" : "linux-arm64" }),
  ).toThrow(/recipe/);
  expect(() => verifyCheckSelection(root, { ...job, targets: ["unlisted"] })).toThrow(/target/);
  for (const change of [
    { operation: "publish" },
    { build: true },
    { fresh: true },
    { retain: true },
    { storage: "outside" },
    { targets: [] },
    { profile: "../escape" },
    { targets: ["a", "a"] },
    { mode: "emulate" },
    { command: "other" },
    { retain: 1 },
    { mode: "emulated" },
    { state: "passed" },
  ])
    expect(() => parseTask({ ...job, ...change })).toThrow();
  expect(() => {
    requireNativePlatform(hostPlatform() + "x");
  }).toThrow();
  expect(() => {
    checkTaskPlatform({ ...job, mode: "emulated" });
  }).toThrow(/emulation/i);
  const result = { ...job, snapshot: snapshot.identity, revision: "rev" };
  expect(() => {
    resultEvidence(job, result, "rev");
  }).not.toThrow();
  for (const stale of [
    { revision: "older" },
    { snapshot: "older" },
    { targets: [] },
    { mode: "emulated" },
    { id: "new" },
  ])
    expect(() => {
      resultEvidence(job, { ...result, ...stale }, "rev");
    }).toThrow(/match/);
  const directory = temporary();
  expect(workerOutcome(directory)).toMatchObject({ state: "unknown" });
  const submitted = join(directory, "request.json");
  // A saved inventory can span several SSH frames.
  writeFileSync(submitted, JSON.stringify(job).padEnd(8 * 1024 * 1024 + 1));
  expect(savedTask(directory)).toMatchObject({ id: job.id });
  expect(workerOutcome(directory)).toMatchObject({ state: "starting" });
  utimesSync(submitted, 1, 1);
  expect(workerOutcome(directory)).toMatchObject({ state: "incomplete" });
  writeFileSync(join(directory, "outcome.json"), JSON.stringify({ state: "failed", failure: "hardening failed" }));
  expect(workerOutcome(directory)).toMatchObject({ state: "failed", failure: "hardening failed" });
  expect(() => parseTask({ ...job, storage: "system" })).toThrow(/storage/);
  expect(parseTask({ ...job, storage: "shared" })).toMatchObject({ storage: "shared" });
  expect(() => parseTask({ ...job, storage: "transient" })).toThrow(/storage/);
});
test("worker transfer negotiates missing blocks, restricts downloads to results and authorizes cleanup separately", async () => {
  const root = checkout(),
    temp = temporary();
  vi.stubEnv("WORKBENCH_CONFIG_HOME", temp);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(temp, "cache"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve("."));
  writeFileSync(
    join(temp, "config.toml"),
    "[workers.serve]\nprojects=" + JSON.stringify([root]) + '\noperations=["checks"]\n',
  );
  const hello = {
    op: "hello",
    version: workerProtocol,
    revision: runtimeRevision(root),
    action: "checks",
    platform: hostPlatform(),
  };
  const session = async (fn: (channel: Channel) => Promise<void>) => {
    const tx = new PassThrough(),
      rx = new PassThrough();
    const server = serveWorker(root, new Channel(tx, rx));
    try {
      await fn(new Channel(rx, tx));
    } finally {
      tx.end();
      await server;
      rx.end();
    }
  };
  for (const mismatch of [{ revision: "other" }, { platform: "wrong" }, { action: "prepare" }, { sharedCache: true }])
    await session(async (link) => {
      await expect(link.request({ ...hello, ...mismatch })).rejects.toThrow();
    });
  await session(async (link) => {
    await expect(link.request({ ...hello, inspect: true })).rejects.toThrow(/cache request/);
  });
  const client = new WorkerStore(join(temp, "upload")),
    bytes = Buffer.from("some source bytes");
  const id = digest(bytes);
  client.put(id, bytes);
  const file = { bytes: bytes.length, blocks: [id] };
  await session(async (link) => {
    await link.request(hello);
    await sendContent(link, client, [file]);
    await sendContent(link, client, [file]);
    const items = [{ path: ".", tree: git(root, "write-tree"), base: git(root, "rev-parse", "HEAD") }];
    const snapshot = { trees: items, identity: digest(JSON.stringify(items)) };
    const task = {
      source: { snapshot, repositories: [{ pack: file, head: file }] },
      id: digest("pending"),
      operation: "checks",
      platform: hostPlatform(),
      mode: "native",
      targets: ["sample"],
      retain: false,
      build: false,
      fresh: false,
    };
    if (process.platform === "linux" || process.platform === "darwin") {
      expect(await link.request({ op: "probe", task })).toMatchObject({ ready: true, tools: ["git"] });
    }
    const sessionRoot = workerJobPath(root, task.id);
    mkdirSync(sessionRoot, { recursive: true });
    writeFileSync(join(sessionRoot, "request.json"), JSON.stringify(task));
    writeFileSync(join(sessionRoot, "job.log"), "first\nsecond\n");
    await link.send({ op: "resume", id: task.id, offset: 6 });
    expect(await link.receive()).toMatchObject({ progress: Buffer.from("second\n").toString("base64") });
    expect(await link.receive()).toMatchObject({ result: { state: "starting" } });
    expect(await link.request({ op: "resume", id: digest("absent") })).toMatchObject({ result: { state: "unknown" } });
    expect(await link.request({ op: "cancel", id: digest("not-running") })).toMatchObject({ state: "unknown" });
    await expect(getContent(link, new WorkerStore(join(temp, "retrieved")), [file])).rejects.toThrow(/result/);
  });
  await session(async (link) => {
    await expect(link.request({ ...hello, action: "prune", inspect: true })).rejects.toThrow(/does not allow/);
  });
});

test("a coordinator accepts only complete qualified archives corresponding to the authorized platform", async () => {
  const dir = temporary(),
    store = new WorkerStore(join(dir, "blocks"));
  const bytes = Buffer.from("layer");
  const profile = "native-toolchain",
    inputs = digest("inputs");
  const metadata = Buffer.from(
    JSON.stringify({
      version: 1,
      profile,
      inputs,
      platform: "linux-x64",
      image: "sha256:" + digest("config"),
      bytes: bytes.length,
      sha256: digest(bytes),
      verification: "verified",
    }),
  );
  const create = (data: Buffer) => {
    const hash = digest(data);
    store.put(hash, data);
    return { bytes: data.length, blocks: [hash] };
  };
  const image = {
    profile,
    architecture: "x64",
    inputs,
    metadata: create(metadata),
    archive: create(bytes),
    manifest: digest(metadata),
  };
  await expect(verifyTransfer(store, image)).resolves.toBeUndefined();
  await expect(verifyTransfer(store, { ...image, archive: create(Buffer.from("other")) })).rejects.toThrow(/archive/);
  await expect(verifyTransfer(store, { ...image, architecture: "arm64" })).rejects.toThrow(/manifest/);
  await expect(verifyTransfer(store, { ...image, inputs: digest("different") })).rejects.toThrow(/manifest/);
  await expect(verifyTransfer(store, { ...image, manifest: digest("different") })).rejects.toThrow(/digest/);
});

test("a personal worker spans checkouts, survives config edits and respects project restrictions", () => {
  const home = temporary(),
    first = temporary(),
    second = temporary();
  vi.stubEnv("WORKBENCH_CONFIG_HOME", home);
  writeFileSync(
    join(home, "config.toml"),
    [
      "[workers.hosts.vm]",
      'platform="linux-arm64"',
      'operations=["checks","prepare"]',
      "[workers.routes.linux-arm64]",
      'checks="vm"',
      "[workers.checkouts." + JSON.stringify(second) + ".linux-arm64]",
      'prepare="off"',
      "[workers.hosts.limited]",
      'platform="linux-x64"',
      'operations=["checks"]',
      "projects=" + JSON.stringify([first]),
    ].join("\n") + "\n",
  );
  setUserOption("diagnostics.level", "info");
  expect(readRouting(first).routes.get("linux-arm64")).toMatchObject({ checks: "vm", prepare: "vm" });
  expect(readRouting(second).routes.get("linux-arm64")).toMatchObject({ checks: "vm", prepare: "off" });
  expect(readRouting(first).hosts.has("limited")).toBe(true);
  expect(readRouting(second).hosts.has("limited")).toBe(false);
  expect(readRouting(second, undefined, true).hosts.has("limited")).toBe(true);
});
