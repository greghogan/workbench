import { afterEach, expect, test, vi } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { cp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import {
  cacheOperationsDirectory,
  inspectCacheOperations,
  recoverCacheDestination,
  recoverCacheDestinationSync,
  recoverCacheOperation,
  removeOwnedCache,
  stageOwnedCacheTree,
  publishCacheInstallation,
} from "../../../src/core/storage/cache-operations.ts";
import { measureCacheSize } from "../../../src/core/storage/cache-size.ts";
import { startLogRun, finishLogRun, pruneLogRuns } from "../../../src/core/storage/logs/log-storage.ts";
import { createHash, randomUUID } from "node:crypto";
import { userDirectory } from "../../../src/core/storage/storage.ts";
import { LogCompressionPreference } from "../../../src/core/diagnostics/diagnostic-contract.mjs";
import { required } from "../../../src/core/runtime/values.mjs";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, cp: vi.fn(actual.cp), rm: vi.fn(actual.rm) };
});
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const remove = vi.mocked(rm).getMockImplementation();
const rename = required(vi.mocked(renameSync).getMockImplementation(), "Filesystem rename implementation");
const copy = required(vi.mocked(cp).getMockImplementation(), "Filesystem copy implementation");
const roots: string[] = [];
afterEach(() => {
  if (remove) vi.mocked(rm).mockImplementation(remove);
  vi.mocked(renameSync).mockReset().mockImplementation(rename);
  vi.mocked(cp).mockReset().mockImplementation(copy);
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-cache-operation-"));
  roots.push(root);
  const directory = join(root, "asset");
  mkdirSync(directory);
  writeFileSync(join(directory, "value"), "old generated files");
  return { root, directory };
}
async function interrupted() {
  const value = fixture();
  vi.mocked(rm).mockImplementationOnce((path) => {
    for (const name of readdirSync(path)) rmSync(join(String(path), name), { recursive: true });
    return Promise.reject(Object.assign(new Error("Injected partial deletion"), { code: "EIO" }));
  });
  await expect(removeOwnedCache(value.directory)).rejects.toMatchObject({ code: "EIO" });
  const entry = inspectCacheOperations(value.root)[0];
  if (!entry) throw new Error("Missing interrupted cache operation");
  return { ...value, entry };
}
test("partial deletion retains external ownership evidence and recovery preserves a replacement destination", async () => {
  const { root, directory, entry } = await interrupted();
  expect(existsSync(directory)).toBe(false);
  expect(entry).toMatchObject({ action: "delete", state: "pending", target: directory });
  mkdirSync(directory);
  writeFileSync(join(directory, "value"), "new successful build");
  await recoverCacheDestination(directory);
  expect(readFileSync(join(directory, "value"), "utf8")).toBe("new successful build");
  expect(inspectCacheOperations(root)).toEqual([]);
  expect(readdirSync(root)).toEqual(["asset"]);
});
test("cache retirement retries a read-only owned payload and clears its receipt", async () => {
  const { root, directory } = fixture();
  vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error("Read-only payload"), { code: "ENOTEMPTY" }));
  await removeOwnedCache(directory);
  expect(existsSync(directory)).toBe(false);
  expect(inspectCacheOperations(root)).toEqual([]);
  expect(readdirSync(root)).toEqual([]);
});
test("a changed or malformed receipt needs fresh explicit confirmation and cannot select another target", async () => {
  const { root, entry } = await interrupted();
  const valuable = join(root, "authoritative");
  writeFileSync(valuable, "preserve this");
  writeFileSync(
    join(entry.directory, "operation.json"),
    JSON.stringify({ version: 1, action: "delete", target: "../../authoritative" }),
  );
  await expect(recoverCacheOperation(entry, entry.digest)).rejects.toThrow(/changed/);
  const current = inspectCacheOperations(root)[0];
  if (!current) throw new Error("Missing uncertain operation");
  expect(current.state).toBe("uncertain");
  await expect(recoverCacheOperation(current)).rejects.toThrow(/confirmation/);
  await expect(
    publishCacheInstallation(join(root, "next-asset"), (staging) => {
      writeFileSync(join(staging, "value"), "next");
    }),
  ).rejects.toThrow(/inspection and explicit confirmation before reuse/);
  await recoverCacheOperation(current, current.digest);
  expect(readFileSync(valuable, "utf8")).toBe("preserve this");
  expect(inspectCacheOperations(root)).toEqual([]);
});
test("active installation refuses cleanup while unrelated assets can install", async () => {
  const { root, directory } = fixture();
  rmSync(directory, { recursive: true });
  let release!: () => void, started!: () => void;
  const ready = new Promise<void>((resolve) => {
    started = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const installation = publishCacheInstallation(directory, async (staging) => {
    writeFileSync(join(staging, "value"), "verified installation");
    const observed = await measureCacheSize({ directory: staging, state: "pending" }, true);
    expect(observed.state).toBe("pending");
    expect(observed.bytes).toBeUndefined();
    started();
    await waiting;
  });
  try {
    await ready;
    const entry = inspectCacheOperations(root)[0];
    if (!entry) throw new Error("Missing active installation");
    expect(entry.state).toBe("active");
    await expect(recoverCacheOperation(entry, entry.digest)).rejects.toThrow(/active/);
    const other = join(root, "another");
    await publishCacheInstallation(other, (staging) => {
      writeFileSync(join(staging, "value"), "independent");
    });
    expect(readFileSync(join(other, "value"), "utf8")).toBe("independent");
  } finally {
    release();
    await installation;
  }
  expect(readFileSync(join(directory, "value"), "utf8")).toBe("verified installation");
  expect(inspectCacheOperations(root)).toEqual([]);
});

test("verification failure leaves the previous cache installation available", async () => {
  const { root, directory } = fixture();
  const file = join(directory, "value");
  writeFileSync(file, "previous");
  await expect(
    publishCacheInstallation(directory, (staging) => {
      writeFileSync(join(staging, "value"), "incomplete");
      throw new Error("replacement verification failed");
    }),
  ).rejects.toThrow("replacement verification failed");
  expect(readFileSync(file, "utf8")).toBe("previous");

  await publishCacheInstallation(
    directory,
    (staging) => {
      writeFileSync(join(staging, "value"), "verified");
    },
    { mode: "replace-owned" },
  );
  expect(readFileSync(file, "utf8")).toBe("verified");
  expect(inspectCacheOperations(root)).toEqual([]);
});

test("a create-only publication selects an owned subtree and preserves an existing installation", async () => {
  const { root } = fixture();
  const destination = join(root, "selected");
  await publishCacheInstallation(
    destination,
    (stage) => {
      mkdirSync(join(stage, "next"));
      writeFileSync(join(stage, "next", "tool"), "verified tool");
      writeFileSync(join(stage, "download"), "temporary input");
      return "next";
    },
    { mode: "create" },
  );
  expect(readdirSync(destination)).toEqual(["tool"]);
  await expect(
    publishCacheInstallation(
      destination,
      (stage) => {
        writeFileSync(join(stage, "tool"), "different tool");
      },
      { mode: "create" },
    ),
  ).rejects.toThrow(/already exists/);
  expect(readFileSync(join(destination, "tool"), "utf8")).toBe("verified tool");
  expect(inspectCacheOperations(root)).toEqual([]);
});

function filesystemError(code: string) {
  return Object.assign(new Error(`Injected ${code}`), { code });
}

test.each([true, false])(
  "a failed publication preserves the previous installation (restore immediately: %s)",
  async (restore) => {
    const { root, directory } = fixture();
    const file = join(directory, "value");
    vi.mocked(renameSync).mockImplementation((from, to) => {
      if (to === directory && (!restore || existsSync(join(String(from), "new")))) throw filesystemError("EIO");
      rename(from, to);
    });
    await expect(
      publishCacheInstallation(
        directory,
        (staging) => {
          writeFileSync(join(staging, "new"), "verified replacement");
        },
        { mode: "replace-owned" },
      ),
    ).rejects.toThrow(restore ? "Injected EIO" : "Cache activation and restoration failed");
    if (!restore) {
      expect(existsSync(directory)).toBe(false);
      expect(inspectCacheOperations(root)).toMatchObject([{ action: "replace", target: directory, state: "pending" }]);
      vi.mocked(renameSync).mockImplementation(rename);
      await recoverCacheDestination(directory);
    }
    expect(readFileSync(file, "utf8")).toBe("old generated files");
    expect(inspectCacheOperations(root)).toEqual([]);
  },
);

test("a cache copy failure retains the rename and copy errors", async () => {
  const { root, directory } = fixture();
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw filesystemError("EXDEV");
  });
  vi.mocked(cp).mockImplementationOnce(() => {
    throw filesystemError("EIO");
  });
  await expect(stageOwnedCacheTree(directory, join(root, "stage"), "fixture")).rejects.toMatchObject({
    errors: [{ code: "EXDEV" }, { code: "EIO" }],
  });
  expect(readFileSync(join(directory, "value"), "utf8")).toBe("old generated files");
});

test("cancelled cache staging leaves the current installation available", async () => {
  const { root, directory } = fixture();
  const source = join(root, "incoming");
  mkdirSync(source);
  writeFileSync(join(source, "value"), "new generated files");
  const cancellation = new AbortController();
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw filesystemError("EXDEV");
  });
  vi.mocked(cp).mockImplementationOnce(async (...args) => {
    await copy(...args);
    cancellation.abort(new Error("Build stopped"));
  });

  const prepare = vi.fn();
  await expect(publishCacheInstallation(directory, prepare, { source, signal: cancellation.signal })).rejects.toThrow(
    "Build stopped",
  );
  expect(prepare).not.toHaveBeenCalled();
  expect(readFileSync(join(directory, "value"), "utf8")).toBe("old generated files");
  expect(inspectCacheOperations(root)).toEqual([]);
});

test.skipIf(process.platform === "win32")(
  "a copied cache still resolves relative links after its source is removed",
  async () => {
    const { root, directory } = fixture();
    const staging = join(root, "stage");
    symlinkSync("value", join(directory, "link"));
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw filesystemError("EXDEV");
    });
    await expect(stageOwnedCacheTree(directory, staging, "fixture")).resolves.toBe("copy");
    rmSync(directory, { recursive: true });
    expect(readlinkSync(join(staging, "link"))).toBe("value");
    expect(readFileSync(join(staging, "link"), "utf8")).toBe("old generated files");
  },
);

test.skipIf(process.platform !== "win32").each(["rename", "copy"] as const)(
  "a Windows denial gets one retry before a cache tree uses %s",
  async (method) => {
    const { root, directory } = fixture();
    const staging = join(root, "stage");
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw filesystemError("EPERM");
    });
    if (method === "copy")
      vi.mocked(renameSync).mockImplementationOnce(() => {
        throw filesystemError("EPERM");
      });
    await expect(stageOwnedCacheTree(directory, staging, "fixture")).resolves.toBe(method);
    expect(vi.mocked(renameSync)).toHaveBeenCalledTimes(2);
    expect(existsSync(directory)).toBe(method === "copy");
    expect(readFileSync(join(staging, "value"), "utf8")).toBe("old generated files");
  },
);

test.each([
  { externalWriters: false, orphanedLock: false },
  { externalWriters: true, orphanedLock: false },
  { externalWriters: false, orphanedLock: true },
])(
  "process interruption leaves discoverable installation work with conservative writer recovery (%j)",
  async ({ externalWriters, orphanedLock }) => {
    const { root, directory } = fixture();
    rmSync(directory, { recursive: true });
    const worker = join(root, "operation.mjs");
    const operationSource = fileURLToPath(new URL("../../../src/core/storage/cache-operations.ts", import.meta.url));
    const lockSource = fileURLToPath(new URL("../../../src/core/storage/cache-lock.ts", import.meta.url));
    const installerSource = fileURLToPath(new URL("../../../src/core/toolchains/tool-downloads.ts", import.meta.url));
    await build({
      stdin: {
        resolveDir: dirname(operationSource),
        contents: `export * from ${JSON.stringify(operationSource)}; export { withCacheLock } from ${JSON.stringify(lockSource)}; export { installAsset } from ${JSON.stringify(installerSource)};`,
      },
      outfile: worker,
      bundle: true,
      platform: "node",
      format: "esm",
      banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
      logLevel: "silent",
    });
    const source = `import { publishCacheInstallation, withCacheLock } from ${JSON.stringify(pathToFileURL(worker).href)};
    import { writeFileSync, rmSync } from 'node:fs'; import { join, dirname } from 'node:path';
    await withCacheLock(process.argv[1], () => publishCacheInstallation(process.argv[1], async staging => {
      writeFileSync(join(staging, 'value'), 'incomplete installation');
      if (${String(orphanedLock)}) rmSync(dirname(staging), { recursive: true });
      process.exit(23);
    }, { externalWriters: ${String(externalWriters)} }));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", source, directory], {
      encoding: "utf8",
      timeout: 60000,
    });
    expect(child.error, child.stdout + child.stderr).toBeUndefined();
    expect(child.status, child.stdout + child.stderr).toBe(23);
    const entry = inspectCacheOperations(root)[0];
    if (!entry) throw new Error("Missing crashed installation");
    expect(entry.state).toBe(externalWriters ? "uncertain" : "pending");
    if (externalWriters) {
      await expect(recoverCacheDestination(directory)).rejects.toThrow(/confirmation/);
      await recoverCacheOperation(entry, entry.digest);
    } else await recoverCacheDestination(directory);
    const bytes = "complete installation",
      sha256 = createHash("sha256").update(bytes).digest("hex");
    const downloads = join(userDirectory("cache"), "downloads");
    mkdirSync(downloads, { recursive: true });
    writeFileSync(join(downloads, sha256 + "-fixture"), bytes);
    const asset = {
      url: "https://example.invalid/fixture",
      sha256,
      format: "binary",
      strip: 0,
      bin: ".",
      executable: "value",
    };
    const installer = `import { installAsset } from ${JSON.stringify(pathToFileURL(worker).href)}; await installAsset(process.argv[1], JSON.parse(process.argv[2]));`;
    const installed = spawnSync(
      process.execPath,
      ["--input-type=module", "-e", installer, directory, JSON.stringify(asset)],
      { encoding: "utf8", timeout: 60000 },
    );
    expect(installed.error, installed.stdout + installed.stderr).toBeUndefined();
    expect(installed.status, installed.stdout + installed.stderr).toBe(0);
    expect(readFileSync(join(directory, "value"), "utf8")).toBe("complete installation");
    expect(inspectCacheOperations(root)).toEqual([]);
  },
);

test("log retention coordinates size publication while preserving newer complete evidence", async () => {
  const { root } = fixture();
  const policy = { maxAgeDays: 0, maxBytes: 0, compression: LogCompressionPreference.None };
  const old = join(root, randomUUID()),
    recent = join(root, randomUUID());
  for (const path of [old, recent]) {
    mkdirSync(path);
    startLogRun(path);
    writeFileSync(join(path, "group-0.log"), "complete evidence");
    await finishLogRun(path, policy, [], false);
  }
  const before = await measureCacheSize({ directory: old, state: "pending" });
  let concurrent: Awaited<ReturnType<typeof measureCacheSize>> | undefined;
  vi.mocked(rm).mockImplementationOnce(async (directory) => {
    expect(directory).toBe(old);
    for (const name of readdirSync(old)) rmSync(join(old, name), { recursive: true });
    concurrent = await measureCacheSize(before, true);
    rmdirSync(old);
  });
  expect(await pruneLogRuns(root, { ...policy, maxBytes: 1 }, { newest: recent })).toMatchObject({
    removed: 1,
    uncertain: 0,
  });
  expect(concurrent).toMatchObject({ state: "stale", bytes: before.bytes });
  expect(existsSync(old)).toBe(false);
  expect(readFileSync(join(recent, "group-0.log"), "utf8")).toBe("complete evidence");
});

test("recovery never follows a redirected payload, including explicitly confirmed cleanup", async () => {
  const { root, entry } = await interrupted();
  const outside = join(root, "project-files");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep"), "authoritative data");
  rmSync(join(entry.directory, "payload"), { recursive: true });
  symlinkSync(outside, join(entry.directory, "payload"), process.platform === "win32" ? "junction" : "dir");
  const current = inspectCacheOperations(root)[0];
  if (!current) throw new Error("Missing redirected operation");
  expect(current.state).toBe("uncertain");
  await expect(recoverCacheOperation(current)).rejects.toThrow(/confirmation/);
  await recoverCacheOperation(current, current.digest);
  expect(readFileSync(join(outside, "keep"), "utf8")).toBe("authoritative data");
});
test("a crash after payload and receipt removal leaves only safely recoverable empty metadata", async () => {
  const { root, entry } = await interrupted();
  rmSync(join(entry.directory, "payload"), { recursive: true });
  rmSync(join(entry.directory, "operation.json"));
  const current = inspectCacheOperations(root)[0];
  if (!current) throw new Error("Missing empty operation");
  expect(current).toMatchObject({ action: "unknown", state: "pending", bytes: 0 });
  await recoverCacheOperation(current);
  expect(inspectCacheOperations(root)).toEqual([]);
});
test("recovering an asset leaves a sibling operation room to publish its receipt", async () => {
  const { root, directory } = fixture();
  const pending = join(root, cacheOperationsDirectory, randomUUID());
  mkdirSync(pending, { recursive: true });
  await recoverCacheDestination(directory);
  recoverCacheDestinationSync(directory);
  expect(readdirSync(pending)).toEqual([]);
});
test("installation failure and cleanup failure both remain diagnosable and recoverable", async () => {
  const { root, directory } = fixture();
  rmSync(directory, { recursive: true });
  vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error("cleanup storage I/O failure"), { code: "EIO" }));
  await expect(
    publishCacheInstallation(directory, (staging) => {
      writeFileSync(join(staging, "value"), "partial");
      throw new Error("installation failed");
    }),
  ).rejects.toThrow(/Installation and temporary cache cleanup failed/);
  const entry = inspectCacheOperations(root)[0];
  if (!entry) throw new Error("Missing failed installation");
  expect(entry.state).toBe("pending");
  await recoverCacheDestination(directory);
  expect(existsSync(directory)).toBe(false);
  expect(inspectCacheOperations(root)).toEqual([]);
});
