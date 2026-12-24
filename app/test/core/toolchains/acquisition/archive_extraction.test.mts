import { zipFootprint } from "../../../../../scripts/inspect-tool-zip.mts";
import { zip } from "../../../fixtures/zip.mts";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gzipSync, zstdCompressSync } from "node:zlib";
import tar from "tar-stream";
import { afterEach, expect, test, vi } from "vitest";
import { boundTarArchive, extractZipArchive } from "../../../../src/core/toolchains/acquisition/archive-extraction.ts";
import { acquisitionProvenance } from "../../../../src/core/toolchains/acquisition/artifact-policy.ts";
import { artifactLimits } from "../../../../src/core/toolchains/acquisition/artifact-streams.ts";
import { extractArchive, installAsset } from "../../../../src/core/toolchains/tool-downloads.ts";
import { extractVerifiedTar } from "../../../../src/core/toolchains/filtered-artifacts.ts";
import { packReleaseDirectory, unpackReleaseDirectory } from "../../../../src/core/artifacts/release-directory.ts";
import { buildRakudo, rakudoStarSource } from "../../../../src/core/artifacts/runtime-builds.ts";
import { createHash } from "node:crypto";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  temporary.splice(0).forEach((root) => {
    rmSync(root, { recursive: true, force: true });
  });
});
function fixture(bytes: string | Buffer<ArrayBuffer> | NodeJS.ArrayBufferView, extension = ".zip") {
  const root = mkdtempSync(join(tmpdir(), "workbench-archive-bounds-"));
  temporary.push(root);
  const archive = join(root, `archive${extension}`);
  writeFileSync(archive, bytes);
  const destination = join(root, "content");
  mkdirSync(destination);
  return { root, archive, destination };
}
async function tarBytes() {
  const pack = tar.pack();
  pack.entry({ name: "bin/tool", mode: 0o755 }, "hello");
  pack.entry({ name: "share/readme" }, "world");
  pack.finalize();
  const chunks = [];
  for await (const chunk of pack) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

test("ZIP extraction preserves executable content and supports the declared top directory", async () => {
  const { archive, destination } = fixture(zip([{ name: "tool/bin/checker", content: "ready" }]));
  const content = await extractZipArchive(archive, destination, 1, artifactLimits);
  expect(content).toBe(join(destination, "tool"));
  expect(readFileSync(join(content, "bin/checker"), "utf8")).toBe("ready");
});

test.skipIf(process.platform !== "linux")(
  "Rakudo Star builds the bundled compilers and Zef from selected inputs",
  async () => {
    const pack = tar.pack();
    const compilers = ["moarvm-2026.11/MoarVM-2026.11", "nqp-2026.11/nqp-2026.11", "rakudo-2026.11/rakudo-2026.11"];
    for (const source of compilers) pack.entry({ name: `star/src/${source}/Configure.pl` }, "configure");
    pack.entry({ name: "star/src/rakudo-star-modules/zef/bin/zef" }, "zef");
    pack.entry({ name: "star/src/rakudo-star-modules/App::Zef-Deps/META6.json" }, "ignored");
    pack.finalize();
    const chunks: Buffer[] = [];
    for await (const chunk of pack) {
      if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const { root, archive, destination } = fixture(bytes, ".tar");
    const asset = {
      url: "https://tools.example/rakudo-star.tar",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      format: "tar" as const,
      strip: 1,
      bin: "bin",
      build: "rakudo" as const,
    };
    const content = await extractArchive(archive, destination, asset, rakudoStarSource);
    expect(readdirSync(join(content, "src/rakudo-star-modules"))).toEqual(["zef"]);
    const buildDirectories: string[] = [];
    await buildRakudo(content, root, join(root, "runtime"), {
      query: () => "",
      run(command, _args, { cwd }) {
        if (command !== "make") buildDirectories.push(relative(join(content, "src"), cwd));
        return Promise.resolve();
      },
    });
    expect(buildDirectories).toEqual([...compilers, "rakudo-star-modules/zef"]);
  },
);

test("streaming release tar extraction preserves empty directories and executable files", async () => {
  const pack = tar.pack();
  pack.entry({ name: "release/empty", type: "directory", mode: 0o755 });
  pack.entry({ name: "release/bin/tool", mode: 0o755, mtime: new Date(1_000) }, "verified");
  pack.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of pack) {
    if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  const { archive, destination } = fixture(bytes, ".tar");
  const content = await extractVerifiedTar(
    archive,
    destination,
    { sha256: createHash("sha256").update(bytes).digest("hex"), strip: 1 },
    [],
  );
  expect(readdirSync(join(content, "empty"))).toEqual([]);
  const executable = join(content, "bin/tool");
  expect(readFileSync(executable, "utf8")).toBe("verified");
  expect(statSync(executable).mtimeMs).toBe(1_000);
  if (process.platform !== "win32") expect(statSync(executable).mode & 0o100).toBe(0o100);
  expect(readdirSync(content).sort()).toEqual(["bin", "empty"]);
});

test("streaming release TAR returns the digest of the compressed archive", async () => {
  const { root, destination } = fixture("");
  const source = join(root, "release");
  mkdirSync(source);
  writeFileSync(join(source, "readme.txt"), "verified");
  const archive = join(root, "package.tar.gz");
  const signal = AbortSignal.timeout(15_000);
  const digest = await packReleaseDirectory(source, archive, "tar.gz", signal);
  const expected = createHash("sha256").update(readFileSync(archive)).digest("hex");
  expect(digest).toEqual({ sha256: expected, bytes: statSync(archive).size });
  const extracted = await unpackReleaseDirectory(archive, destination, "tar.gz", expected, signal);
  expect(readFileSync(join(extracted, "readme.txt"), "utf8")).toBe("verified");
});

test.each([
  [[{ name: "../outside" }], /unsafe|invalid relative path/],
  [[{ name: "link", mode: 0o120777, content: "outside" }], /only unencrypted files and directories/],
  [[{ name: "device", mode: 0o020600 }], /only unencrypted files and directories/],
  [[{ name: "tool" }, { name: "./tool" }], /duplicate/],
  [[{ name: "tool", content: "too much data", size: 1 }], /size|byte limit|too many bytes/],
])("ZIP rejects unsafe entries or false size declarations: %j", async (entries, error) => {
  const { archive, destination } = fixture(zip(entries));
  await expect(extractZipArchive(archive, destination, 0, artifactLimits)).rejects.toThrow(error);
});

test.each([
  [{ compressed: 10 }, /byte limit/],
  [{ file: 4 }, /size limit/],
  [{ retained: 9 }, /retained byte limit/],
  [{ decompressed: 9 }, /retained byte limit/],
  [{ entries: 1 }, /entry limit/],
  [{ metadata: 2 }, /metadata/],
])("ZIP independently enforces resource bound %j", async (override, error) => {
  const { archive, destination } = fixture(
    zip([
      { name: "one", content: "hello" },
      { name: "two", content: "world" },
    ]),
  );
  await expect(extractZipArchive(archive, destination, 0, { ...artifactLimits, ...override })).rejects.toThrow(error);
});

test("ZIP installation failures remove private extraction data without activating content", async () => {
  const bytes = zip([{ name: "tool", content: "expanded payload", size: 1 }]);
  const { root } = fixture(bytes);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  vi.stubGlobal("fetch", () => Promise.resolve(new Response(bytes)));
  await expect(
    installAsset(join(root, "installed"), {
      url: "https://tools.example/tool.zip",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      format: "zip",
      strip: 0,
      bin: ".",
    }),
  ).rejects.toThrow(/size|byte limit|too many bytes/);
  expect(readdirSync(root).sort()).toEqual(["archive.zip", "cache", "content"]);
});

test.each([
  [".tar", (bytes: Buffer) => bytes],
  [".tar.gz", gzipSync],
  [".tar.zst", zstdCompressSync],
])("ordinary tar preflight supports %s without writing extracted files", async (extension, compress) => {
  const { archive, destination } = fixture(compress(await tarBytes()), extension);
  await boundTarArchive(archive, artifactLimits);
  expect(readdirSync(destination)).toEqual([]);
});

test.each([
  [{ compressed: 10 }, /byte limit/],
  [{ decompressed: 100 }, /decompressed byte limit/],
  [{ file: 4 }, /size limit/],
  [{ retained: 9 }, /retained byte limit/],
  [{ entries: 1 }, /entry limit/],
])("ordinary tar independently enforces resource bound %j", async (override, error) => {
  const { archive } = fixture(await tarBytes(), ".tar");
  await expect(boundTarArchive(archive, { ...artifactLimits, ...override })).rejects.toThrow(error);
});

test("entry overrides reject values outside the declared hard cap before any download", async () => {
  const { root } = fixture(Buffer.alloc(0));
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await expect(
    installAsset(join(root, "installed"), {
      url: "https://tools.example/tool.tar",
      sha256: "a".repeat(64),
      format: "tar",
      strip: 0,
      bin: ".",
      archiveLimits: { entries: 400001 },
    }),
  ).rejects.toThrow(/entry override/);
  expect(fetcher).not.toHaveBeenCalled();
});

test("a pinned ZIP byte allowance applies during extraction and in the installation evidence", async () => {
  const { archive, destination } = fixture(zip([{ name: "tool", content: "ready" }]));
  const asset = {
    url: "https://tools.example/tool.zip",
    sha256: "a".repeat(64),
    format: "zip" as const,
    strip: 0,
    bin: ".",
    archiveLimits: { entries: 10, retained: 4 },
  };
  await expect(extractArchive(archive, destination, asset)).rejects.toThrow(/retained byte limit/);
  expect(acquisitionProvenance(asset).limits.retained).toBe(4);
  expect(() => acquisitionProvenance({ ...asset, format: "tar" })).toThrow(/require a ZIP/);
  expect(() =>
    acquisitionProvenance({ ...asset, archiveLimits: { entries: 10, retained: 5 * 1024 ** 3 + 1 } }),
  ).toThrow(/5 GiB/);
  expect(artifactLimits.retained).toBe(4 * 1024 ** 3);
});

test("expired ZIP extraction deadlines reject and release the archive", async () => {
  const { archive, destination } = fixture(zip([{ name: "tool", content: "ready" }]));
  await expect(extractZipArchive(archive, destination, 0, { ...artifactLimits, milliseconds: 0 })).rejects.toThrow(
    /deadline|cancel|abort/i,
  );
});

test("tar extended metadata and overridden entry sizes remain bounded before platform extraction", async () => {
  const cases: [Record<string, string>, Partial<typeof artifactLimits>, RegExp][] = [
    [{ comment: "x".repeat(100) }, { metadata: 16 }, /metadata/],
    [{ size: "1000000" }, { file: 1024 }, /size limit/],
  ];
  for (const [pax, override, expected] of cases) {
    const pack = tar.pack();
    const header: Partial<tar.Header> & Pick<tar.Header, "name"> & { pax: Record<string, string> } = {
      name: "tool",
      pax,
    };
    pack.entry(header, "hello");
    pack.finalize();
    const chunks = [];
    for await (const chunk of pack) {
      if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
      chunks.push(chunk);
    }
    const { archive } = fixture(Buffer.concat(chunks), ".tar");
    await expect(boundTarArchive(archive, { ...artifactLimits, ...override })).rejects.toThrow(expected);
  }
});

test("a PAX size supplies the file length when the TAR size field is zero", async () => {
  const pack = tar.pack();
  const content = Buffer.alloc(1_300, 0xff);
  const header: Partial<tar.Header> & Pick<tar.Header, "name"> & { pax: Record<string, string> } = {
    name: "layer",
    pax: { size: String(content.length) },
  };
  pack.entry(header, content);
  pack.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of pack as AsyncIterable<Buffer>) chunks.push(chunk);
  const archiveBytes = Buffer.concat(chunks);
  // The short PAX header and its padded body occupy the first two blocks.
  const fileHeader = archiveBytes.subarray(1024, 1536);
  fileHeader.write("00000000000\0", 124, "ascii");
  fileHeader.fill(32, 148, 156);
  const checksum = fileHeader.reduce((sum, byte) => sum + byte, 0);
  fileHeader.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, "ascii");
  const { archive } = fixture(archiveBytes, ".tar");
  await expect(boundTarArchive(archive, { ...artifactLimits, entries: 2 })).resolves.toMatchObject([
    { name: "layer", type: "file" },
  ]);
});

test("PECL .tgz sources receive bounded gzip decoding", async () => {
  const { archive } = fixture(gzipSync(await tarBytes()), ".tgz");
  await expect(boundTarArchive(archive, artifactLimits)).resolves.toMatchObject([
    { name: "bin/tool", type: "file" },
    { name: "share/readme", type: "file" },
  ]);
  await expect(boundTarArchive(archive, { ...artifactLimits, decompressed: 512 })).rejects.toThrow(/byte limit/);
});

test.each([
  { useRelative: false, long: false },
  { useRelative: true, long: false },
  { useRelative: false, long: true },
])("ordinary tar extraction supports Unicode archive and destination paths (%j)", async ({ useRelative, long }) => {
  const { extractArchive } = await import("../../../../src/core/toolchains/tool-downloads.ts");
  const bytes = await tarBytes();
  const { root } = fixture(bytes, ".tar");
  const archive = join(root, "archive with spaces 雪.tar");
  writeFileSync(archive, bytes);
  const directory = "runtime with spaces 雪";
  const destination = long ? join(root, ...Array<string>(12).fill(directory)) : join(root, directory);
  if (long) expect(destination.length).toBeGreaterThan(260);
  mkdirSync(destination, { recursive: true });
  await extractArchive(
    useRelative ? relative(process.cwd(), archive) : archive,
    useRelative ? relative(process.cwd(), destination) : destination,
    {
      url: "https://tools.example/tool.tar",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      format: "tar",
      strip: 0,
      bin: "bin",
    },
    (name) => name === "bin/tool",
    long && process.platform === "win32" ? new AbortController().signal : undefined,
  );
  expect(readFileSync(join(destination, "bin/tool"), "utf8")).toBe("hello");
  expect(readdirSync(destination)).toEqual(["bin"]);
});

test.skipIf(process.platform === "win32")(
  "ZIP accepts only reviewed in-root links and resolves them after regular files",
  async () => {
    const { archive, destination } = fixture(
      zip([
        { name: "tool/current", mode: 0o120777, content: "versions/release" },
        { name: "tool/versions/release/program", content: "verified bytes" },
      ]),
    );
    const content = await extractZipArchive(archive, destination, 1, artifactLimits, {
      "tool/current": "versions/release",
    });
    expect(readFileSync(join(content, "current/program"), "utf8")).toBe("verified bytes");
  },
);
test
  .skipIf(process.platform === "win32")
  .each([{ "tool/link": "unexpected" }, { "tool/link": "../outside" }, { "tool/missing": "safe" }])(
  "ZIP refuses mismatched, escaping and absent reviewed links: %j",
  async (links) => {
    const { archive, destination } = fixture(zip([{ name: "tool/link", mode: 0o120777, content: "../outside" }]));
    await expect(extractZipArchive(archive, destination, 1, artifactLimits, links)).rejects.toThrow(
      /symbolic link|unsafe|only unencrypted/,
    );
  },
);

test.skipIf(process.platform === "win32")("release ZIP restores relative links within the package", async () => {
  const { archive, destination } = fixture(
    zip([
      { name: "release/bin/tool", mode: 0o100755, content: "packaged tool" },
      { name: "release/links/tool", mode: 0o120777, content: "../bin/tool" },
    ]),
  );
  const content = await extractZipArchive(archive, destination, 1, artifactLimits, "contained");
  expect(readFileSync(join(content, "links/tool"), "utf8")).toBe("packaged tool");
});

test.skipIf(process.platform === "win32")(
  "release ZIP rejects links that escape or introduce a linked parent",
  async () => {
    const prefix = [{ name: "release/bin/tool", content: "packaged tool" }];
    const escaping = fixture(zip([...prefix, { name: "release/link", mode: 0o120777, content: "../outside" }]));
    await expect(
      extractZipArchive(escaping.archive, escaping.destination, 1, artifactLimits, "contained"),
    ).rejects.toThrow(/escapes the retained root/);
    const nested = fixture(
      zip([
        ...prefix,
        { name: "release/link", mode: 0o120777, content: "bin" },
        { name: "release/link/other", mode: 0o120777, content: "../bin/tool" },
      ]),
    );
    await expect(extractZipArchive(nested.archive, nested.destination, 1, artifactLimits, "contained")).rejects.toThrow(
      /another link as its parent/,
    );
  },
);
test("ZIP refresh evidence accounts for the retained prefix without writing a tool", async () => {
  const { archive, destination } = fixture(
    zip([
      { name: "app/a", content: "abc" },
      { name: "app/lib/tool.exe", content: "version 1" },
    ]),
  );
  const stats = await zipFootprint(archive, 1);
  expect(stats).toEqual({ entries: 2, retained: 12, maxFile: 9, longest: "lib/tool.exe", pathUnits: 12 });
  expect(readdirSync(destination)).toEqual([]);
  await expect(zipFootprint(archive, -1)).rejects.toThrow(/strip count/);
  await expect(zipFootprint(archive, 1, AbortSignal.abort())).rejects.toThrow();
});
