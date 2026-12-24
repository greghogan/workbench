import * as cacheOperations from "../../../src/core/storage/cache-operations.ts";
import {
  chmodSync,
  readFileSync,
  appendFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  toolFingerprints,
  preparedPackageDirectory,
  preparedReceipt,
  verifiedInstallation,
  prepareDependencies,
  stagePreparedTree,
  preparedTreeReady,
  writePreparedTreeReceipt,
} from "../../../src/core/toolchains/prepared-tree.ts";

test("prepared containers retain the mounted package cache when build storage changes", () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-prepared-mount-"));
  try {
    expect(
      preparedPackageDirectory("racket", "verified", {
        WORKBENCH_PREPARED: "1",
        WORKBENCH_CACHE_HOME: join(directory, "cache"),
        WORKBENCH_STORAGE_ROOT: join(directory, "outputs"),
        WORKBENCH_PACKAGE_DEPENDENCIES_DIR: join(directory, "build-generation"),
      }),
    ).toBe(join(directory, "cache", "package-managers", "racket", "verified"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test("prepared dependencies distinguish metadata, missing files, and changed bytes", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-prepared-tree-"));
  try {
    const payload = join(directory, "payload"),
      receipt = join(directory, "receipt");
    mkdirSync(payload);
    const file = join(payload, "dependency");
    writeFileSync(file, "one");
    writeFileSync(join(payload, "empty"), "");
    await writePreparedTreeReceipt(receipt, payload, "identity");
    expect(preparedReceipt(receipt, payload, "different")).toBeUndefined();
    expect(await preparedTreeReady(receipt, payload, "identity", "content")).toBe(true);
    if (process.platform !== "win32") {
      chmodSync(file, 0o755);
      expect(await preparedTreeReady(receipt, payload, "identity", "shape")).toBe(false);
      chmodSync(file, 0o644);
    }
    await expect(
      verifiedInstallation(receipt, payload, "identity", { mount: "verified" }, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(await verifiedInstallation(receipt, payload, "identity", { mount: "verified" })).toBe(true);
    appendFileSync(receipt, "extra");
    expect(await verifiedInstallation(receipt, payload, "identity", { mount: "verified" })).toBe(false);
    expect(preparedReceipt(receipt, payload, "identity")).toBeUndefined();
    await writePreparedTreeReceipt(receipt, payload, "identity");
    writeFileSync(file, "two");
    expect(await preparedTreeReady(receipt, payload, "identity", "shape")).toBe(true);
    expect(await preparedTreeReady(receipt, payload, "identity", "content")).toBe(false);
    rmSync(file);
    expect(await preparedTreeReady(receipt, payload, "identity", "shape")).toBe(false);
    writeFileSync(receipt, "identity");
    expect(preparedReceipt(receipt, payload, "identity")).toBeUndefined();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "a prepared dependency cannot be replaced by a link to identical bytes",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "workbench-prepared-links-"));
    try {
      const payload = join(directory, "payload"),
        receipt = join(directory, "receipt");
      const dependency = join(payload, "installed");
      const original = join(directory, "outside");
      mkdirSync(payload);
      writeFileSync(dependency, "same");
      writeFileSync(original, "same");
      await writePreparedTreeReceipt(receipt, payload, "identity");
      rmSync(dependency);
      symlinkSync(original, dependency);
      expect(await preparedTreeReady(receipt, payload, "identity", "shape")).toBe(false);
      expect(await preparedTreeReady(receipt, payload, "identity", "content")).toBe(false);
      await expect(writePreparedTreeReceipt(join(directory, "rejected"), payload, "identity")).rejects.toThrow(
        /Unexpected entry/,
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

test("a damaged cross-volume copy cannot certify itself", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-prepared-copy-"));
  const source = join(directory, "original");
  const copy = vi.spyOn(cacheOperations, "stageOwnedCacheTree").mockImplementationOnce((_source, target) => {
    mkdirSync(target);
    writeFileSync(join(target, "dependency"), "two");
    return Promise.resolve("copy");
  });
  try {
    mkdirSync(source);
    writeFileSync(join(source, "dependency"), "one");
    await expect(
      stagePreparedTree(source, directory, "candidate", "receipt", "identity", "fixture", new AbortController().signal),
    ).rejects.toThrow(/inventory verification/);
    expect(await preparedTreeReady(join(directory, "receipt"), source, "identity", "content")).toBe(true);
  } finally {
    copy.mockRestore();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("ordinary reuse skips acquisition, explicit preparation refreshes inputs, and cancellation prevents activation", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-prepared-"));
  try {
    const controller = new AbortController();
    const acquire = vi.fn(() => Promise.resolve("locked"));
    const build = vi.fn(() => Promise.resolve());
    const ready = vi.fn(() => Promise.resolve(true));
    const opts = {
      cache: "test",
      destination: join(root, "install"),
      signal: controller.signal,
      refresh: false,
      ready,
      acquire,
      build,
    };
    await prepareDependencies(opts);
    expect(ready).toHaveBeenCalledWith("content");
    const verifyInputs = vi.fn(() => {
      throw new Error("Manifest changed");
    });
    await expect(prepareDependencies({ ...opts, verifyInputs })).rejects.toThrow("Manifest changed");
    expect(verifyInputs).toHaveBeenCalledOnce();
    expect(acquire).not.toHaveBeenCalled();
    await prepareDependencies({ ...opts, refresh: true });
    expect(ready).toHaveBeenLastCalledWith("content");
    expect(acquire).toHaveBeenCalledOnce();
    // Cancellation during validation must also reject warm hits.
    const other = new AbortController();
    const canceled = prepareDependencies({
      ...opts,
      signal: other.signal,
      ready: () => {
        other.abort();
        return Promise.resolve(true);
      },
    });
    await expect(canceled).rejects.toThrow();
    expect(acquire).toHaveBeenCalledOnce();
    ready.mockResolvedValueOnce(false);
    acquire.mockImplementationOnce(() => {
      controller.abort();
      return Promise.resolve("locked");
    });
    await expect(prepareDependencies(opts)).rejects.toThrow();
    expect(build).not.toHaveBeenCalled();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === "win32")(
  "compiler switches bind internal aliases to their inventoried targets",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "wb-switch-"));
    try {
      const tree = join(root, "prefix"),
        file = join(tree, "compiler"),
        alias = join(tree, "cc"),
        proof = join(root, "ready");
      mkdirSync(tree);
      writeFileSync(file, "one");
      writeFileSync(join(tree, "compiler2"), "one");
      symlinkSync("compiler", alias);
      const signal = new AbortController().signal;
      const ready = () => preparedTreeReady(proof, tree, "key", "content", signal, "internal");
      await writePreparedTreeReceipt(proof, tree, "key", signal, "internal");
      expect(await ready()).toBe(true);
      writeFileSync(file, "two");
      expect(await ready()).toBe(false);
      writeFileSync(file, "one");
      rmSync(alias);
      symlinkSync("compiler2", alias);
      expect(await ready()).toBe(false);
      rmSync(alias);
      symlinkSync("../ready", alias);
      expect(await ready()).toBe(false);
      rmSync(file);
      expect(await ready()).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("a cancelled inventory cannot replace a ready proof", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-cancel-"));
  try {
    const proof = join(root, "ready"),
      tree = join(root, "payload");
    mkdirSync(tree);
    writeFileSync(join(tree, "file"), "old");
    await writePreparedTreeReceipt(proof, tree, "old");
    await expect(writePreparedTreeReceipt(proof, tree, "new", AbortSignal.abort())).rejects.toThrow();
    expect(await preparedTreeReady(proof, tree, "old", "content")).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("tool fingerprints share one binary per selection and detect replacement at the same path", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-probes-"));
  try {
    const bin = join(root, "compiler");
    writeFileSync(bin, "abc");
    await expect(toolFingerprints([bin], AbortSignal.abort())).rejects.toThrow();
    const initial = await toolFingerprints([bin, bin]);
    expect(initial[0]).toEqual(initial[1]);
    writeFileSync(join(root, "main.ml"), "print_endline");
    expect(await toolFingerprints([bin, bin])).toEqual(initial);
    writeFileSync(bin, "xyz");
    expect(await toolFingerprints([bin, bin])).not.toEqual(initial);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a lock change during staging leaves the current generation intact", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-prepared-input-"));
  const destination = join(root, "install");
  try {
    mkdirSync(destination);
    writeFileSync(join(destination, "package"), "old");
    let revision = 1;
    await expect(
      prepareDependencies({
        cache: "test",
        destination,
        signal: new AbortController().signal,
        refresh: false,
        ready: () => Promise.resolve(false),
        acquire: () => Promise.resolve("new"),
        verifyInputs: () => {
          if (revision !== 1) throw new Error("lock changed");
        },
        build: async (input, _work, publish) => {
          await publish(
            (staging) => {
              writeFileSync(join(staging, "package"), input);
              revision++;
              return undefined;
            },
            { mode: "replace-owned" },
          );
        },
      }),
    ).rejects.toThrow("lock changed");
    expect(readFileSync(join(destination, "package"), "utf8")).toBe("old");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
