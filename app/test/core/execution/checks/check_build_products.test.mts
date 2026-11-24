import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, expect } from "vitest";
import {
  checkBuildProducts,
  checkBuildProductIdentity,
} from "../../../../src/core/execution/checks/check-build-products.ts";

test("a multi-output build restores verified copies and rolls back an interrupted activation", async () => {
  const root = mkdtempSync(join(tmpdir(), "wb-product-"));
  try {
    const key = "b".repeat(64),
      entry = join(root, ".workbench-check-products", key);
    const outputs = ["headers", "library"].map((name) => join(root, name));
    const reset = () => {
      for (const path of outputs) {
        rmSync(path, { recursive: true, force: true });
        mkdirSync(path);
      }
    };
    const products = checkBuildProducts(root, key, outputs);
    reset();
    expect(products.restore()).toBeUndefined();
    expect(() => checkBuildProducts(root, "../escape", outputs)).toThrow("identity");
    for (const path of outputs) writeFileSync(join(path, "output"), path);
    const digest = await products.retain();
    expect(checkBuildProductIdentity(root, key)).toBe(digest);
    reset();
    const occupied = join(root, "library", "existing");
    writeFileSync(occupied, "keep");
    expect(products.restore()).toBeUndefined();
    expect(readdirSync(join(root, "headers"))).toEqual([]);
    expect(readFileSync(occupied, "utf8")).toBe("keep");
    reset();
    expect(products.restore()).toBe(digest);
    for (const path of outputs) expect(readFileSync(join(path, "output"), "utf8")).toBe(path);
    reset();
    writeFileSync(join(entry, "1", "output"), "tampered");
    expect(products.restore()).toBeUndefined();
    for (const path of outputs) expect(readdirSync(path)).toEqual([]);
    expect(readdirSync(root).some((name) => name.startsWith(".workbench-build-restore-"))).toBe(false);
    writeFileSync(join(entry, "sha256"), "invalid");
    expect(checkBuildProductIdentity(root, key)).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
