import { layerCompression } from "../../../src/core/artifacts/profile-schema.ts";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { expect, test } from "vitest";
import { userDirectory } from "../../../src/core/storage/storage.ts";
import {
  imageProfileLock,
  imageProfileMaintenanceLock,
  imageProfileReceipt,
  preparedImageTag,
  parsePreparedTag,
  imageDisplayTag,
  localPreparedReference,
  imageProtection,
} from "../../../src/core/artifacts/image-contract.ts";

test.each(["x64", "arm64"])(
  "prepared %s identities round-trip with architecture-owned operation locks",
  (architecture) => {
    const inputs = "a".repeat(64),
      tag = preparedImageTag(architecture, inputs);
    expect(tag).toBe(`linux-${architecture}-${inputs}`);
    expect(parsePreparedTag(tag)).toEqual({ architecture, inputs });
    expect(imageDisplayTag(`ghcr.io:443/owner/project:${tag}`)).toBe(`linux-${architecture}-${"a".repeat(12)}`);
    const local = `workbench-prepared-${"b".repeat(24)}:${tag}`;
    expect(localPreparedReference(local)).toBe(true);
    expect(localPreparedReference(local + ":extra")).toBe(false);
    expect(imageProfileLock("/checkout", "guix", architecture)).toBe(
      join(
        userDirectory("cache"),
        "offline-profiles",
        createHash("sha256").update("/checkout").digest("hex"),
        `guix.${architecture}.operation`,
      ),
    );
  },
);
test("invalid prepared identities are rejected and protection codes retain distinct display messages", () => {
  expect(() => preparedImageTag("other", "a".repeat(64))).toThrow(/identity/);
  expect(() => preparedImageTag("x64", "short")).toThrow(/identity/);
  expect(parsePreparedTag("latest")).toBeUndefined();
  expect(imageDisplayTag("project:latest")).toBe("latest");
  expect(imageProtection("locked")).toEqual({
    blockedReason: "locked",
    blockedBy: "active or recovery-required preparation lock",
  });
  expect(imageProtection()).toEqual({});
});

test("accepted platform receipts and operation locks are independent", () => {
  const native = process.arch === "arm64" ? "arm64" : "x64",
    foreign = native === "arm64" ? "x64" : "arm64";
  expect(imageProfileReceipt("/checkout", "guix", native)).toBe(imageProfileMaintenanceLock("/checkout", "guix"));
  expect(imageProfileLock("/checkout", "guix", native)).not.toBe(imageProfileLock("/checkout", "guix", foreign));
  expect(imageProfileReceipt("/checkout", "guix", foreign)).not.toBe(imageProfileReceipt("/checkout", "guix", native));
  expect(() => imageProfileReceipt("/checkout", "guix", "invalid")).toThrow(/architecture/);
});

test("layer encoding settings are validated independently of prepared identities", () => {
  expect(layerCompression()).toEqual({ codec: "zstd", level: 3 });
  expect(layerCompression("zstd:0")).toEqual(layerCompression());
  for (const setting of ["zstd:-131072", "zstd:22", "gzip:9", "gzip:1"]) {
    const { codec, level } = layerCompression(setting);
    expect(codec + ":" + String(level)).toBe(setting);
  }
  for (const setting of ["gzip:0", "gzip:10", "zstd:23", "zstd:-131073", "zstd:01", "zstd:3:1", "lz4:1", 3])
    expect(() => layerCompression(setting)).toThrow(/layer_compression/);
});
