import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { openPromise } from "yauzl";
import { packZipPaths, unpackReleaseDirectory } from "../../../src/core/artifacts/release-directory.js";
import { hashFileAsync } from "../../../src/core/runtime/file-reads.js";
import { removeOwnedTree } from "../../../src/core/runtime/owned-scratch.mjs";
import { captureOwnedChild } from "../../../src/core/runtime/owned-child.mjs";

const tar =
  process.platform === "win32"
    ? join(process.env.SystemRoot ?? "C:/Windows", "System32/tar.exe")
    : process.platform === "darwin"
      ? "/usr/bin/tar"
      : "bsdtar";
const available = spawnSync(tar, ["--version"]).status === 0;

async function archiveEntries(file: string) {
  const zip = await openPromise(file, { autoClose: false, lazyEntries: true });
  try {
    const entries = [];
    for await (const entry of zip.eachEntry())
      entries.push({
        name: entry.fileName,
        bytes: entry.uncompressedSize,
        mode: entry.externalFileAttributes,
        modifiedAt: entry.getLastModDate().getTime(),
        compression: entry.compressionMethod,
        crc: entry.crc32,
      });
    return entries;
  } finally {
    zip.close();
  }
}

test.skipIf(!available)(
  "ZIP streaming preserves the native packer's metadata and extraction",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-zip-"));
    const signal = AbortSignal.timeout(60_000);
    try {
      const source = join(root, "release");
      mkdirSync(source);
      const files = ["empty", "résumé", "data"];
      writeFileSync(join(source, "empty"), "");
      writeFileSync(join(source, "résumé"), "Unicode path\n", { mode: 0o755 });
      writeFileSync(join(source, "data"), randomBytes(16 * 1024 ** 2));
      for (const path of [source, ...files.map((file) => join(source, file))]) utimesSync(path, 1700000000, 1700000000);
      const options = { cwd: root, env: process.env, signal, stopDescendantsOnExit: true };
      await captureOwnedChild(tar, ["--version"], options);

      for (const format of ["zip", "uncompressed.zip"] as const) {
        const baseline = join(root, `baseline.${format}`);
        const candidate = join(root, `candidate.${format}`);
        const started = performance.now();
        const direct = await captureOwnedChild(
          tar,
          [
            "--format",
            "zip",
            "--options",
            format === "zip" ? "zip:compression=deflate" : "zip:compression=store",
            "--no-mac-metadata",
            "-cf",
            baseline,
            "--",
            "release",
          ],
          options,
        );
        expect(direct.status, direct.stderr).toBe(0);
        const baselineDigest = await hashFileAsync(baseline, signal);
        const baselineMs = performance.now() - started;
        const streaming = performance.now();
        const packed = await packZipPaths(root, candidate, ["release"], format, signal);
        const streamingMs = performance.now() - streaming;
        expect(packed.bytes).toBe(statSync(candidate).size);
        expect(await hashFileAsync(candidate, signal)).toBe(packed.sha256);
        expect(await archiveEntries(candidate)).toEqual(await archiveEntries(baseline));
        const output = join(root, `extracted-${format}`);
        mkdirSync(output);
        await unpackReleaseDirectory(candidate, output, format, packed.sha256, signal);
        for (const file of files) {
          const restored = join(output, file);
          expect(await hashFileAsync(restored, signal)).toBe(await hashFileAsync(join(source, file), signal));
          if (process.platform !== "win32" && file === "résumé") expect(statSync(restored).mode & 0o111).toBe(0o111);
        }
        console.log(
          `${format}: baseline ${statSync(baseline).size} bytes, streamed ${packed.bytes} bytes, matching entries, ${baselineDigest === packed.sha256 ? "identical bytes" : "different bytes"}, direct plus hash ${baselineMs.toFixed(1)} ms, streaming ${streamingMs.toFixed(1)} ms`,
        );
      }
      const limited = join(root, "limited.zip");
      await expect(packZipPaths(root, limited, ["release"], "zip", signal, { maximum: 128 })).rejects.toThrow(
        /byte limit/,
      );
      expect(() => statSync(limited)).toThrow(/ENOENT/);
      const cancelled = join(root, "cancelled.zip");
      await expect(packZipPaths(root, cancelled, ["release"], "zip", AbortSignal.abort())).rejects.toThrow();
      expect(() => statSync(cancelled)).toThrow(/ENOENT/);
    } finally {
      removeOwnedTree(root);
    }
  },
  90_000,
);
