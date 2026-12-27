import { toolProbes } from "../../../src/core/toolchains/tool-probes.ts";
import { createZigVerifier } from "../../../src/core/toolchains/acquisition/zig-signature.ts";
import { listNativeTools } from "../../../src/cli/native-tool-output.ts";
import { resolveNativeTool } from "../../../src/core/toolchains/native/native-installation.ts";
import { fixtureToolAsset } from "../../fixtures/tool-asset.mjs";
import { promised } from "../../fixtures/promised.mjs";
import {
  type ArchiveFilter,
  acquisitionIdentity,
  acquisitionProvenance,
  filterIdentity,
} from "../../../src/core/toolchains/acquisition/artifact-policy.ts";
import { type ToolAsset, download, installAsset } from "../../../src/core/toolchains/tool-downloads.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  cpSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { archivePath } from "../../../src/core/toolchains/acquisition/archive-paths.ts";

import { execute } from "../../../src/core/toolchains/tool-execution.ts";
import {
  installNativeTools,
  nativeEnvironment,
  nativeToolInspection,
} from "../../../src/core/toolchains/native/native-tools.ts";
import { nativeTools, assetFor, toolDirectory } from "../../../src/core/toolchains/native/native-assets.ts";
import { ciMatrix } from "../../../src/core/execution/ci/ci.ts";
import { userDirectory } from "../../../src/core/storage/storage.ts";

import * as core from "../../../src/core/runtime/files.ts";
import { assertAssetHost } from "../../../src/core/toolchains/tool-host.ts";
import type { BinaryLike } from "crypto";

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "workbench-install-"));
  temporary.push(root);
  vi.stubEnv("WORKBENCH_DATA_HOME", join(root, "data"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, "state"));
  return root;
}

test("read-only tool inspection exposes SDK tools such as javap without executing or preparing them", () => {
  const root = fixture();
  const distribution = resolve(import.meta.dirname, "../../../..");
  const describe = () =>
    required(
      nativeToolInspection(distribution, "examples/languages/java").find((entry) => entry.tool === "java"),
      "Java SDK plan",
    );
  const before = describe();
  expect(before.state).toBe("not installed");
  expect(before.executables).toEqual([]);
  expect("directory" in before).toBe(true);
  if (!("directory" in before)) throw new Error("Expected artifact-backed SDK");
  const tool = { name: "java", version: before.version, source: "fixture" };
  const pinned = required(assetFor(distribution, tool), "Java SDK metadata");
  const bin = join(before.directory, pinned.bin);
  mkdirSync(bin, { recursive: true });
  const name = process.platform === "win32" ? "javap.exe" : "javap";
  writeFileSync(join(bin, name), "This deliberately cannot execute", { mode: 0o755 });
  expect(describe().state).toBe("incomplete installation");
  expect(describe().executables).toEqual([]);
  writeFileSync(join(before.directory, ".workbench-artifact"), "unverified receipt");
  expect(describe().state).toBe("receipt mismatch");
  expect(describe().executables).toEqual([]);
  writeFileSync(join(before.directory, ".workbench-artifact"), pinned.sha256);
  mkdirSync(join(bin, "directory"));
  writeFileSync(join(bin, "NOTICE"), "Documentation, not an executable", { mode: 0o644 });
  if (process.platform !== "win32") {
    symlinkSync(join(bin, name), join(bin, "java-alias"));
    symlinkSync(join(bin, "missing"), join(bin, "broken"));
    const outside = join(root, "outside-sdk");
    writeFileSync(outside, "outside installation", { mode: 0o755 });
    symlinkSync(outside, join(bin, "outside"));
  }
  const after = describe();
  expect(after.state).toBe("installed");
  expect(after.binPaths).toEqual([bin]);
  expect(after.executables).toContainEqual({ name, path: realpathSync(join(bin, name)) });
  if (process.platform !== "win32")
    expect(after.executables).toContainEqual({
      name: "java-alias",
      path: realpathSync(join(bin, name)),
      invocationPath: join(bin, "java-alias"),
    });
  expect(after.executables.map((entry) => entry.name)).toEqual(
    process.platform === "win32" ? [name] : ["java-alias", name],
  );
  expect(after.environment).toBe("native");
  expect(after.version).toBe(before.version);
});
function asset(bytes: BinaryLike, extra: Partial<ToolAsset> = {}): ToolAsset {
  return {
    url: "https://tools.example/tool",
    sha256: createHash("sha256").update(bytes).digest("hex"),
    format: "binary",
    bin: ".",
    strip: 0,
    executable: "checker",
    authenticationUnavailable: {
      reason: "Unsigned local test fixture",
      source: "https://tools.example/tool",
      checked: "2026-10-09",
    },
    ...extra,
  };
}
function serve(bytes: ConstructorParameters<typeof Response>[0]) {
  const fetcher = vi.fn(() => Promise.resolve(new Response(bytes)));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}
// Construct small ustar fixtures so archive checks test real extractors without external downloads.
function tar(entries: readonly { name: string; content?: string; type?: string; link?: string | undefined }[]) {
  const blocks = [];
  for (const { name, content = "", type = "0", link = "" } of entries) {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write("0000755\0", 100);
    header.write("0000000\0", 108);
    header.write("0000000\0", 116);
    header.write(`${content.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("00000000000\0", 136);
    header.fill(32, 148, 156);
    header.write(type, 156);
    header.write(link, 157, 100);
    header.write("ustar\0", 257);
    header.write("00", 263);
    header.write(
      `${header
        .reduce((sum, value) => sum + value, 0)
        .toString(8)
        .padStart(6, "0")}\0 `,
      148,
    );
    blocks.push(header);
    if (content) {
      const body = Buffer.alloc(Math.ceil(content.length / 512) * 512);
      body.write(content);
      blocks.push(body);
    }
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

test("verified downloads are reusable; corrupt responses and caches never become installations", async () => {
  const root = fixture();
  const bytes = "#!/bin/sh\nprintf 'ready'\n";
  const pinned = asset(bytes);
  const fetcher = serve(bytes);
  const path = await download(pinned);
  expect(readFileSync(path, "utf8")).toBe(bytes);
  expect(await download(pinned)).toBe(path);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const installation = join(root, "installed");
  await installAsset(installation, pinned);
  expect(readFileSync(join(installation, "checker"), "utf8")).toBe(bytes);
  await installAsset(installation, pinned);
  writeFileSync(join(installation, ".workbench-artifact"), "different");
  await expect(installAsset(installation, pinned)).rejects.toThrow(/receipt/);
  writeFileSync(path, "corrupted");
  await expect(download(pinned)).rejects.toThrow(/cached artifact checksum/);
  rmSync(path);
  serve("wrong response");
  await expect(installAsset(join(root, "rejected"), pinned)).rejects.toThrow(/checksum/);
  expect(existsSync(join(root, "rejected"))).toBe(false);
  expect(readdirSync(join(root, "cache/downloads"))).toEqual([]);
  mkdirSync(join(root, "foreign"));
  await expect(installAsset(join(root, "foreign"), pinned)).rejects.toThrow(/refusing to overwrite/);
});

test.each([404, 408, 410, 429, 500, 502, 503, 504])(
  "artifact availability failure %s uses a pinned backup and reuses verified bytes",
  async (status) => {
    fixture();
    const pinned = asset("verified bytes", { backupUrls: ["https://backup.example/tool"] });
    const response = new Response("unavailable", { status });
    const cancel = vi.spyOn(required(response.body, "Expected fixture value"), "cancel");
    const fetcher = vi.fn().mockResolvedValueOnce(response).mockResolvedValueOnce(new Response("verified bytes"));
    vi.stubGlobal("fetch", fetcher);
    const warning = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const path = await download(pinned);
    expect(readFileSync(path, "utf8")).toBe("verified bytes");
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      pinned.url,
      ...required(pinned.backupUrls, "Backup URLs"),
    ]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(warning.mock.calls.map(([text]) => String(text)).join("")).toMatch(
      /trying\s+backup\s+https:\/\/backup\.example\/tool/,
    );
    expect(await download(pinned)).toBe(path);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(acquisitionIdentity(pinned)).toBe(acquisitionIdentity({ ...pinned, backupUrls: [] }));
    expect(acquisitionProvenance(pinned).backupUrls).toEqual(pinned.backupUrls);
  },
);

test.each([401, 403])("authentication failure %s never selects a backup", async (status) => {
  fixture();
  const fetcher = vi.fn().mockResolvedValue(new Response("denied", { status }));
  vi.stubGlobal("fetch", fetcher);
  await expect(download(asset("verified", { backupUrls: ["https://backup.example/tool"] }))).rejects.toThrow(
    String(status),
  );
  expect(fetcher).toHaveBeenCalledOnce();
});

test("multiple backups are ordered, deduplicated, and cannot bypass a checksum failure", async () => {
  const root = fixture();
  const pinned = asset("verified", {
    backupUrls: ["https://backup.example/tool", "https://backup.example/tool", "https://last.example/tool"],
  });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(new Response("missing", { status: 410 }))
    .mockResolvedValueOnce(new Response("corrupt"));
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  await expect(download(pinned)).rejects.toThrow(/checksum mismatch/);
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
    pinned.url,
    required(pinned.backupUrls, "Expected fixture value")[0],
    required(pinned.backupUrls, "Expected fixture value")[2],
  ]);
  expect(readdirSync(join(root, "cache/downloads"))).toEqual([]);
  fetcher.mockReset().mockResolvedValueOnce(new Response("corrupt"));
  await expect(download(pinned)).rejects.toThrow(/checksum mismatch/);
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([["http://insecure.example/tool"], "https://not-a-list.example", [42]])(
  "invalid backup configuration %j fails before acquisition",
  async (backupUrls) => {
    fixture();
    const fetcher = serve("verified");
    await expect(download(Object.assign(asset("verified"), { backupUrls }))).rejects.toThrow(/HTTPS|backup URLs/);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test("cached artifact bytes do not bypass backup URL validation", async () => {
  fixture();
  const pinned = asset("verified");
  const fetcher = serve("verified");
  await download(pinned);
  await expect(download({ ...pinned, backupUrls: ["http://insecure.example/tool"] })).rejects.toThrow(/HTTPS/);
  expect(fetcher).toHaveBeenCalledOnce();
});

test("binary SDK libc requirements fail before acquisition or cache activation", async () => {
  const root = fixture();
  const pinned = asset("fixture", { glibcMinimum: "2.35" });
  for (const glibc of ["2.35", "2.36", "3.0"])
    expect(() => {
      assertAssetHost(pinned, { platform: "linux", glibc });
    }).not.toThrow();
  for (const glibc of [undefined, "unknown", "2.9", "2.34"])
    expect(() => {
      assertAssetHost(pinned, { platform: "linux", ...(glibc === undefined ? {} : { glibc }) });
    }).toThrow(/requires Linux with glibc >=2.35/);
  expect(() => {
    assertAssetHost(pinned, { platform: "darwin", glibc: "2.35" });
  }).toThrow(/requires Linux/);
  expect(() => {
    assertAssetHost({ ...pinned, glibcMinimum: "2" });
  }).toThrow(/major.minor/);
  expect(() => {
    assertAssetHost(asset("source"), { platform: "linux" });
  }).not.toThrow();
  expect(acquisitionIdentity(pinned)).not.toBe(acquisitionIdentity({ ...pinned, glibcMinimum: "2.36" }));
  const fetcher = serve("fixture");
  vi.spyOn(process.report, "getReport").mockReturnValue({ header: { glibcVersionRuntime: "2.34" } });
  const destination = join(root, "rejected");
  await expect(installAsset(destination, pinned)).rejects.toThrow(/glibc >=2.35/);
  mkdirSync(destination);
  writeFileSync(join(destination, ".workbench-artifact"), pinned.sha256);
  await expect(installAsset(destination, pinned)).rejects.toThrow(/glibc >=2.35/);
  expect(fetcher).not.toHaveBeenCalled();
});

test.skipIf(process.platform !== "linux")(
  "Debian runtimes retain libraries and licenses without cross-package documentation links",
  async () => {
    const root = fixture();
    writeFileSync(join(root, "debian-binary"), "2.0\n");
    writeFileSync(join(root, "control.tar.gz"), gzipSync(tar([])));
    const payload = (link: string | undefined) =>
      gzipSync(
        tar([
          { name: "./usr/lib/fixture/libxml2.so.2.9", content: "library" },
          { name: "./usr/lib/fixture/libxml2.so.2", type: "2", link },
          { name: "./usr/share/doc/libxml2/copyright", content: "license" },
          { name: "./usr/share/doc/libxml2/NEWS.gz", type: "2", link: "../libxml2-dev/NEWS.gz" },
        ]),
      );
    for (const [name, link] of [
      ["valid", "libxml2.so.2.9"],
      ["dangling", "missing-library"],
      ["escape", "../../../../outside"],
    ] as const) {
      writeFileSync(join(root, "data.tar.gz"), payload(link));
      const archive = join(root, `${name}.deb`);
      execute("ar", ["rc", archive, "debian-binary", "control.tar.gz", "data.tar.gz"], { cwd: root });
      const bytes = readFileSync(archive);
      serve(bytes);
      const destination = join(root, required(name, "Expected fixture value"));
      const installation = installAsset(destination, asset(bytes, { format: "deb", bin: "usr/lib/fixture" }));
      if (name === "valid") {
        await installation;
        expect(readFileSync(join(destination, "usr/lib/fixture/libxml2.so.2"), "utf8")).toBe("library");
        expect(readFileSync(join(destination, "usr/share/doc/libxml2/copyright"), "utf8")).toBe("license");
        expect(
          lstatSync(join(destination, "usr/share/doc/libxml2/NEWS.gz"), { throwIfNoEntry: false }),
        ).toBeUndefined();
      } else {
        await expect(installation).rejects.toThrow();
        expect(existsSync(destination)).toBe(false);
      }
      expect(readdirSync(root).some((entry) => entry.endsWith(".partial"))).toBe(false);
    }
  },
);

test("downloads reject transport downgrades, redirect loops, and interrupted streams", async () => {
  const root = fixture();
  const pinned = asset("payload");
  await expect(download({ ...pinned, sha256: "wrong" })).rejects.toThrow(/SHA-256/);
  await expect(download({ ...pinned, url: "http://tools.example/tool" })).rejects.toThrow(/HTTPS/);
  vi.stubGlobal("fetch", () =>
    promised(() => new Response(null, { status: 302, headers: { location: "http://tools.example/tool" } })),
  );
  await expect(download(pinned)).rejects.toThrow(/HTTPS/);
  vi.stubGlobal("fetch", () => promised(() => new Response(null, { status: 302, headers: { location: "/again" } })));
  await expect(download(pinned)).rejects.toThrow(/too many/);
  vi.stubGlobal("fetch", () => promised(() => new Response(null, { status: 302 })));
  await expect(download(pinned)).rejects.toThrow(/no location/);
  vi.stubGlobal("fetch", () => promised(() => new Response("missing", { status: 404 })));
  await expect(download(pinned)).rejects.toThrow(/404/);
  vi.stubGlobal("fetch", () =>
    promised(
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.error(new Error("connection lost"));
            },
          }),
        ),
    ),
  );
  await expect(download(pinned)).rejects.toThrow(/connection lost/);
  expect(readdirSync(join(root, "cache/downloads"))).toEqual([]);
});

test("archive installation preserves valid content and rejects escapes before publication", async () => {
  const root = fixture();
  vi.stubEnv("LC_ALL", "C");
  const good = tar([
    { name: "tool/bin/checker", content: "hello" },
    { name: "tool/test/Þfoo.go", content: "test" },
    { name: "tool/bin/alias", type: "2", link: "checker" },
  ]);
  serve(good);
  await installAsset(join(root, "valid"), asset(good, { format: "tar", strip: 1, bin: "bin" }));
  expect(readFileSync(join(root, "valid/bin/checker"), "utf8")).toBe("hello");
  expect(readFileSync(join(root, "valid/test/Þfoo.go"), "utf8")).toBe("test");
  expect(readFileSync(join(root, "valid/bin/alias"), "utf8")).toBe("hello");
  symlinkSync(root, join(root, "checkout-alias"), "junction");
  await installAsset(join(root, "checkout-alias/aliased"), asset(good, { format: "tar", strip: 1, bin: "bin" }));
  expect(readFileSync(join(root, "aliased/bin/alias"), "utf8")).toBe("hello");
  for (const entries of [
    [{ name: "../escaped", content: "bad" }],
    [{ name: "tool/escape", type: "2", link: "../../escaped" }],
    [{ name: "tool/escape", type: "1", link: "../escaped" }],
    [{ name: "tool/pipe", type: "6" }],
    [
      { name: "tool/dir", type: "2", link: "target" },
      { name: "tool/dir/file", content: "bad" },
    ],
    [
      { name: "tool/file", content: "first" },
      { name: "tool/./file", content: "duplicate" },
    ],
    [{ name: "one/file" }, { name: "two/file" }],
  ] as const) {
    const bytes = tar(entries);
    serve(bytes);
    await expect(installAsset(join(root, "invalid"), asset(bytes, { format: "tar", strip: 1 }))).rejects.toThrow();
    expect(existsSync(join(root, "invalid"))).toBe(false);
    expect(existsSync(join(root, "escaped"))).toBe(false);
    expect(readdirSync(root).some((name) => name.endsWith(".partial"))).toBe(false);
  }
  for (const unsafe of ["/absolute", "a/../b", "C:drive", "a\\b", "line\nbreak", ""])
    expect(() => archivePath(unsafe)).toThrow(/unsafe/);
});

test("public installation honors declared pins and checks before altering unsupported roots", async () => {
  const root = fixture();
  const distribution = join(root, "distribution");
  mkdirSync(join(distribution, "scripts"), { recursive: true });
  mkdirSync(join(distribution, "languages"), { recursive: true });
  writeFileSync(join(distribution, "languages/index.toml"), "schema_version=1\nlanguages=[]\n");
  mkdirSync(join(root, "workbench"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\n',
  );
  writeFileSync(join(root, ".node-version"), "9.8.7");
  const bytes = "#!/bin/sh\nprintf 'v9.8.7\\n'\n";
  const pinned = asset(bytes, { executable: "node" });
  const metadata = { node: { "9.8.7": { [`${process.platform}-${process.arch}`]: pinned } } };
  writeFileSync(join(distribution, "scripts/native-assets.json"), JSON.stringify(metadata));
  const fetcher = serve(bytes);
  const host = join(root, "matching-host");
  mkdirSync(host);
  writeFileSync(join(host, process.platform === "win32" ? "node.exe" : "node"), bytes, { mode: 0o755 });
  vi.stubEnv("PATH", host + delimiter + String(process.env.PATH));
  const before = process.env.PATH;
  expect(() => nativeEnvironment(root, distribution)).toThrow(/not installed.*managed cache/);
  if (process.platform === "win32") {
    // A worker can carry both keys, while Windows children accept only the first one.
    vi.stubEnv("Path", before);
    expect(
      Object.keys(nativeEnvironment(root, distribution, {}, process.env, undefined, true)).filter(
        (key) => key.toUpperCase() === "PATH",
      ),
    ).toEqual(["PATH"]);
  }
  // Tests use POSIX executable fixtures, as do the project's other shell contracts.
  if (process.platform !== "win32") {
    await installNativeTools(root);
    const env = nativeEnvironment(root, distribution);
    expect(execute("node", ["--version"], { env, capture: true }).trim()).toBe("v9.8.7");
    expect(required(env.PATH, "Expected fixture value: env.PATH").split(delimiter)[0]).toContain(
      join(userDirectory("cache"), "toolchains", "node"),
    );
    expect(existsSync(join(userDirectory("data"), "toolchains"))).toBe(false);
    expect(process.env.PATH).toBe(before);

    const toolsFile = join(root, ".tool-versions");
    writeFileSync(toolsFile, "actionlint 1.7.12\n");
    expect(() => nativeEnvironment(root, distribution)).toThrow(/Pinned actionlint/);
    const containerEnv = nativeEnvironment(root, distribution, { onlyTool: "node" });
    expect(execute("node", ["--version"], { env: containerEnv, capture: true }).trim()).toBe("v9.8.7");
    rmSync(toolsFile);

    fetcher.mockClear();
    rmSync(userDirectory("cache"), { recursive: true });
    expect(() => nativeEnvironment(root, distribution)).toThrow(/not installed.*managed cache/);
    expect(fetcher).not.toHaveBeenCalled();
    await installNativeTools(root);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(execute("node", ["--version"], { env: nativeEnvironment(root, distribution), capture: true }).trim()).toBe(
      "v9.8.7",
    );
  }
  if (process.platform !== "win32") {
    writeFileSync(join(distribution, "scripts/native-assets.json"), "{}");
    expect(execute("node", ["--version"], { env: nativeEnvironment(root, distribution), capture: true }).trim()).toBe(
      "v9.8.7",
    );
    const selected = resolveNativeTool(distribution, root, { name: "node", version: "9.8.7", source: ".node-version" });
    if (selected.provider !== "artifact") throw new Error("Expected the retained managed installation");
    rmSync(join(selected.destination, "node"));
    expect(() => nativeEnvironment(root, distribution)).toThrow(/Managed installation.*node/);
  }
  writeFileSync(join(root, ".node-version"), "9.8.8");
  fetcher.mockClear();
  await expect(installNativeTools(root)).rejects.toThrow(/no verified node 9.8.8 artifact/);
  expect(fetcher).not.toHaveBeenCalled();
  await expect(installNativeTools(root, "missing")).rejects.toThrow(/registered language root/);
  writeFileSync(join(root, ".tool-versions"), "node 9.8.8\n");
  expect(() => nativeTools(root)).toThrow(/duplicate native authority/);
});

test.skipIf(process.platform === "win32")(
  "selected installs probe their authenticated executable without requiring unrelated tools",
  async () => {
    const root = fixture();
    const distribution = join(root, "distribution");
    mkdirSync(join(distribution, "scripts"), { recursive: true });
    mkdirSync(join(distribution, "languages"), { recursive: true });
    writeFileSync(join(distribution, "languages/index.toml"), "schema_version=1\nlanguages=[]\n");
    mkdirSync(join(root, "workbench"));
    writeFileSync(join(distribution, ".node-version"), "9.8.7");
    vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
    writeFileSync(
      join(root, "workbench/projects.toml"),
      '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="python"\npath="."\n',
    );
    writeFileSync(join(root, ".python-version"), "3.14.8");
    writeFileSync(join(root, ".tool-versions"), "uv 1.2.3\n");
    const hostBin = join(root, "host-bin");
    mkdirSync(hostBin);
    writeFileSync(join(hostBin, "uv"), '#!/bin/sh\nprintf "uv 1.2.3\\n"\n', { mode: 0o755 });
    vi.stubEnv("PATH", `${hostBin}${delimiter}${String(process.env.PATH)}`);
    for (const actual of ["1.2.3", "1.2.4"]) {
      const bytes = `#!/bin/sh\n[ "$1" != python ] || exit 1\nprintf 'uv ${actual}\\n'\n`;
      const pinned = asset(bytes, { executable: "uv" });
      writeFileSync(
        join(distribution, "scripts/native-assets.json"),
        JSON.stringify({ uv: { "1.2.3": { [`${process.platform}-${process.arch}`]: pinned } } }),
      );
      const fetcher = serve(bytes);
      if (actual === "1.2.3") await installNativeTools(root, ".", {}, "uv");
      else await expect(installNativeTools(root, ".", {}, "uv")).rejects.toThrow(/expected 1.2.3/);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(existsSync(join(userDirectory("cache"), "toolchains", "node"))).toBe(false);
    }
    writeFileSync(join(root, ".tool-versions"), "unknown-package 1.2.3\n");
    await expect(installNativeTools(root, ".", {}, "unknown-package")).rejects.toThrow(
      /no explicit verification probes/,
    );
  },
);

test("a project Node pin requires its verified installation even when the running interpreter matches", () => {
  const root = fixture();
  writeFileSync(join(root, ".node-version"), process.versions.node);
  vi.stubEnv("WORKBENCH_COMPATIBILITY_RUNTIME", undefined);
  vi.stubEnv("WORKBENCH_COMPATIBILITY_VERSION", undefined);
  expect(existsSync(process.execPath)).toBe(true);
  expect(() => nativeEnvironment(root, resolve(import.meta.dirname, "../../../.."))).toThrow(
    /Pinned node .*fallback is disabled/,
  );
});

test("provisioning selection preserves user defaults and separates native LLVM from managed headers", () => {
  const root = fixture();
  const distribution = resolve(import.meta.dirname, "../../../..");
  writeFileSync(join(root, "rust-toolchain.toml"), '[toolchain]\nchannel="1.99.0"\n');
  vi.stubEnv("RUSTUP_TOOLCHAIN", "user-default");
  const rust = nativeEnvironment(root, distribution, {}, process.env, undefined, true);
  expect(rust.RUSTUP_TOOLCHAIN).toBe("1.99.0");
  expect(process.env.RUSTUP_TOOLCHAIN).toBe("user-default");
  writeFileSync(join(root, ".llvm-version"), "23.1.3");
  const llvm = required(
    (
      JSON.parse(readFileSync(join(distribution, "scripts/llvm-assets.json"), "utf8")) as Record<
        string,
        Record<string, ToolAsset>
      >
    )["23.1.3"],
    "Expected fixture value",
  )[`${process.platform}-${process.arch}`];
  if (llvm) {
    const filter = JSON.parse(
      readFileSync(join(distribution, "languages/c/llvm-filter.json"), "utf8"),
    ) as ArchiveFilter;
    if (process.platform === "win32") filter.required = filter.required.map((path: string) => `${path}.exe`);
    const location = join(
      userDirectory("cache"),
      "toolchains/llvm/23.1.3",
      `${process.platform}-${process.arch}`,
      `${llvm.sha256.slice(0, 16)}-${filterIdentity(filter).slice(0, 16)}-${acquisitionIdentity(required(assetFor(distribution, { name: "llvm", version: "23.1.3", source: "fixture" }, root), "Expected fixture value")).slice(0, 16)}`,
    );
    mkdirSync(location, { recursive: true });
    writeFileSync(join(location, ".workbench-artifact"), llvm.sha256);
    const runtime = join(location, "lib/clang/23/lib/windows");
    mkdirSync(runtime, { recursive: true });
    vi.stubEnv("CPATH", ["/gnu/store/managed/include", "/chosen/include"].join(delimiter));
    const selected = nativeEnvironment(root, distribution, {}, process.env, undefined, true);
    expect(selected.CPATH).toBe("/chosen/include");
    expect(required(selected.PATH, "Expected fixture value: selected.PATH").split(delimiter).includes(runtime)).toBe(
      process.platform === "win32",
    );
  }
  vi.stubEnv("WORKBENCH_DATA_HOME", "relative");
  expect(() => userDirectory("data")).toThrow(/absolute/);
});

test("LLVM filters belong to the selected complete language definition", () => {
  const root = fixture();
  const distribution = resolve(import.meta.dirname, "../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  mkdirSync(join(root, "workbench/languages"), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="c"\npath="."\n',
  );
  writeFileSync(join(root, ".llvm-version"), "23.1.3");
  const local = join(root, "workbench/languages/c");
  cpSync(join(distribution, "languages/c"), local, { recursive: true });
  const filterPath = join(local, "llvm-filter.json");
  const filter = JSON.parse(readFileSync(filterPath, "utf8")) as ArchiveFilter;
  filter.revision += 1;
  writeFileSync(filterPath, JSON.stringify(filter));
  if (process.platform === "win32") filter.required = filter.required.map((path: string) => `${path}.exe`);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    listNativeTools(root);
    expect(log.mock.calls.flat().join("\n")).toContain(`-${filterIdentity(filter).slice(0, 16)}`);
    rmSync(filterPath);
    expect(() => {
      listNativeTools(root);
    }).toThrow(/llvm-filter.json/);
  } finally {
    log.mockRestore();
  }
});

test("LLVM discovery separates archive and filter identities and exposes missing or mismatched installations", () => {
  const root = fixture();
  const distribution = resolve(import.meta.dirname, "../../../..");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="c"\npath="."\n',
  );
  writeFileSync(join(root, ".llvm-version"), "23.1.3");
  const platform = `${process.platform}-${process.arch}`;
  const pinned = required(
    (
      JSON.parse(readFileSync(join(distribution, "scripts/llvm-assets.json"), "utf8")) as Record<
        string,
        Record<string, ToolAsset>
      >
    )["23.1.3"],
    "Expected fixture value",
  )[platform];
  const filter = JSON.parse(readFileSync(join(distribution, "languages/c/llvm-filter.json"), "utf8")) as ArchiveFilter;
  if (process.platform === "win32") filter.required = filter.required.map((path: string) => `${path}.exe`);
  const parent = join(userDirectory("cache"), "toolchains/llvm/23.1.3", platform);
  const current = toolDirectory(
    { name: "llvm", version: "23.1.3", source: "fixture" },
    required(
      assetFor(distribution, { name: "llvm", version: "23.1.3", source: "fixture" }, root),
      "Expected fixture value",
    ),
  );
  const stale = [
    join(
      userDirectory("data"),
      "toolchains/llvm/23.1.3",
      platform,
      required(current.split(/[\\/]/).at(-1), "Expected fixture value"),
    ),
    join(parent, "0".repeat(16)),
    join(parent, required(pinned, "Expected fixture value").sha256.slice(0, 16)),
    join(parent, `${required(pinned, "Expected fixture value").sha256.slice(0, 16)}-${"0".repeat(16)}`),
  ];
  for (const directory of stale) {
    mkdirSync(join(directory, "bin"), { recursive: true });
    writeFileSync(join(directory, ".workbench-artifact"), required(pinned, "Expected fixture value").sha256);
  }
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const status = () => {
    log.mockClear();
    listNativeTools(root);
    return log.mock.calls
      .flat()
      .map((line: unknown) => String(line))
      .find((line) => line.includes("llvm 23.1.3"));
  };
  try {
    expect(status()).toContain(`${current} [not installed]`);
    expect(() => nativeEnvironment(root, distribution)).toThrow(/not installed.*managed cache/);
    const paths = required(
      nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
      "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
    ).split(delimiter);
    for (const directory of stale) expect(paths).not.toContain(join(directory, "bin"));
    mkdirSync(join(current, "bin"), { recursive: true });
    expect(status()).toContain("[incomplete installation]");
    writeFileSync(join(current, ".workbench-artifact"), "0".repeat(64));
    expect(status()).toContain("[receipt mismatch]");
    expect(
      required(
        nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
        "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
      ).split(delimiter),
    ).not.toContain(join(current, "bin"));
    writeFileSync(join(current, ".workbench-artifact"), required(pinned, "Expected fixture value").sha256);
    expect(status()).toContain("[installed]");
    expect(
      required(
        nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
        "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
      ).split(delimiter)[0],
    ).toBe(join(current, "bin"));
    vi.stubEnv("WORKBENCH_DATA_HOME", join(root, "other-data"));
    expect(
      required(
        nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
        "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
      ).split(delimiter)[0],
    ).toBe(join(current, "bin"));
    const cache = userDirectory("cache");
    vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "other-cache"));
    expect(status()).toContain("[not installed]");
    expect(
      required(
        nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
        "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
      ).split(delimiter),
    ).not.toContain(join(current, "bin"));
    vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
    rmSync(current, { recursive: true });
    expect(status()).toContain("[not installed]");
    expect(
      required(
        nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH,
        "Expected fixture value: nativeEnvironment(root, distribution, {}, process.env, undefined, true).PATH",
      ).split(delimiter),
    ).not.toContain(join(current, "bin"));
  } finally {
    log.mockRestore();
  }
});

test("installer failures preserve exit status with inherited output and captured diagnostics", () => {
  for (const capture of [false, true]) {
    expect(() => execute(process.execPath, ["-e", "process.exit(23)"], { capture })).toThrow(/status=23/);
  }
  expect(() =>
    execute(process.execPath, ["-e", 'process.stderr.write("acquisition failed"); process.exit(23)'], {
      capture: true,
    }),
  ).toThrow(/acquisition failed/);
  expect(execute(process.execPath, ["-e", "process.exit(0)"])).toBe("");
});

test.skipIf(process.platform !== "linux")(
  "source build paths ignore Linux host release labels and retain image prefixes",
  () => {
    const second = 'PRETTY_NAME="Amazon Linux 2023.12.20261215"\nVARIANT_ID=server\nVERSION_ID=2023\nID=amzn\n';
    let osRelease = 'ID=amzn\nVERSION_ID="2023"\nVARIANT_ID=server\nPRETTY_NAME="Amazon Linux 2023.12.20261211"\n';
    const read = core.readText;
    vi.spyOn(core, "readText").mockImplementation((path) => (path === "/etc/os-release" ? osRelease : read(path)));
    vi.stubEnv("WORKBENCH_DEVCONTAINER", "0");
    const tool = { name: "ruby", version: "4.0.10", source: "fixture" };
    const asset: ToolAsset = { ...fixtureToolAsset(tool.name, tool.version, "linux-x64"), build: "ruby" };
    const installed = toolDirectory(tool, asset);

    osRelease = second;
    expect(toolDirectory(tool, asset)).toBe(installed);
    for (const [before, after] of [
      ["ID=amzn", "ID=ubuntu"],
      ["VERSION_ID=2023", "VERSION_ID=2027"],
      ["VARIANT_ID=server", "VARIANT_ID=minimal"],
    ] as const) {
      osRelease = second.replace(before, after);
      expect(toolDirectory(tool, asset)).not.toBe(installed);
    }
    osRelease = second.replace("VERSION_ID=2023\n", "");
    const unversioned = toolDirectory(tool, asset);
    osRelease = osRelease.replace("20261215", "20261216");
    expect(toolDirectory(tool, asset)).not.toBe(unversioned);

    vi.stubEnv("WORKBENCH_DEVCONTAINER", "1");
    osRelease = second;
    expect(toolDirectory(tool, asset)).toMatch(
      new RegExp(`-${createHash("sha256").update(second).digest("hex").slice(0, 12)}$`),
    );
  },
);

test("Linux ARM64 C/C++ installation resolves every required artifact and selects isolated compiler paths", async () => {
  const readText = core.readText;
  vi.spyOn(core, "readText").mockImplementation((path) =>
    path === "/etc/os-release" ? "ID=fixture\n" : readText(path),
  );
  const root = fixture();
  const distribution = fixture();
  cpSync(join(resolve(import.meta.dirname, "../../../.."), "languages"), join(distribution, "languages"), {
    recursive: true,
  });
  mkdirSync(join(distribution, "scripts/keys"), { recursive: true });
  writeFileSync(join(distribution, ".node-version"), "28.1.2\n");
  writeFileSync(join(distribution, "scripts/keys/llvm.asc"), "fixture key metadata");
  writeFileSync(join(distribution, "scripts/keys/roots.jsonl"), "fixture trust metadata");
  const platforms = ["linux-x64", "linux-arm64"];
  const catalog: Record<string, Record<string, Record<string, ToolAsset>>> = {};
  for (const [name, versions] of Object.entries({
    node: ["28.1.2"],
    "llvm-runtime": ["70.1-2"],
    cmake: ["4.4.4"],
    ninja: ["1.13.2"],
    gcc: ["14.4.0", "15.3.0", "16.2.0"],
  })) {
    catalog[name] = {};
    for (const version of versions) {
      const selected: Record<string, ToolAsset> = {};
      for (const platform of platforms) {
        const metadata = fixtureToolAsset(name, version, platform);
        if (name === "gcc") {
          delete metadata.authenticationUnavailable;
          metadata.url = `https://tools.example.test/gcc-${version}-${platform}.tar.zst`;
          metadata.sha256 = createHash("sha256").update(metadata.url).digest("hex");
          metadata.glibcMinimum = "2.28";
          metadata.attestation = {
            url: metadata.url + ".jsonl",
            signer: "https://tools.example.test/build",
            subject: `gcc-${version}-${platform}.tar.zst`,
            roots: "scripts/keys/roots.jsonl",
          };
        }
        selected[platform] = metadata;
      }
      catalog[name][version] = selected;
    }
  }
  writeFileSync(join(distribution, "scripts/native-assets.json"), JSON.stringify(catalog));
  writeFileSync(
    join(distribution, "scripts/llvm-assets.json"),
    JSON.stringify({
      "23.1.3": {
        "linux-arm64": {
          name: "LLVM-23.1.3-linux-arm64.tar.xz",
          runtimeLibraries: ["llvm-runtime"],
          sha256: fixtureToolAsset("llvm", "23.1.3", "linux-arm64").sha256,
          signers: ["A".repeat(40)],
        },
      },
    }),
  );
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  const assets = JSON.parse(readFileSync(join(distribution, "scripts/native-assets.json"), "utf8")) as Record<
    string,
    Record<string, Record<string, ToolAsset>>
  >;
  const llvm = JSON.parse(readFileSync(join(distribution, "scripts/llvm-assets.json"), "utf8")) as Record<
    string,
    Record<string, ToolAsset>
  >;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const arch = Object.getOwnPropertyDescriptor(process, "arch");
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="cpp"\npath="."\n' +
      'standard="20"\ncompiler="clang"\ncompilers.clang={minimum="21.1.8",ci_versions=["21.1.8"]}\n' +
      'compilers.gcc={minimum="14.4.0",ci_versions=["14.4.0","15.3.0","16.2.0"],ci_architectures=["x64","arm64"]}\n',
  );
  writeFileSync(join(root, ".llvm-version"), "23.1.3");
  writeFileSync(join(root, ".tool-versions"), "cmake 4.4.4\nninja 1.13.2\n");
  const fetcher = vi.fn(() => {
    throw new Error("unexpected network access");
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    Object.defineProperty(process, "arch", { ...arch, value: "arm64" });
    const getReport = vi
      .spyOn(process.report, "getReport")
      .mockReturnValue({ header: { glibcVersionRuntime: "2.34" } });
    const filter = JSON.parse(
      readFileSync(join(distribution, "languages/cpp/llvm-filter.json"), "utf8"),
    ) as ArchiveFilter;
    const location = (name: string, version: string) =>
      toolDirectory(
        { name, version, source: "fixture" },
        required(assetFor(distribution, { name, version, source: "fixture" }, root), "Expected fixture value"),
      );
    for (const tool of nativeTools(root, distribution)) {
      const pinned =
        tool.name === "llvm"
          ? required(llvm[tool.version], "Expected fixture value")["linux-arm64"]
          : required(required(assets[tool.name], "Tool inventory")[tool.version], "Version inventory")["linux-arm64"];
      const directory = location(tool.name, tool.version);
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, ".workbench-artifact"), required(pinned, "Expected fixture value").sha256);
      if (tool.name === "llvm") {
        const entries = filter.required.map((path: string) => {
          mkdirSync(join(directory, "bin"), { recursive: true });
          writeFileSync(join(directory, path), "");
          return {
            path,
            mode: lstatSync(join(directory, path)).mode & 0o777,
            bytes: 0,
            sha256: createHash("sha256").digest("hex"),
            type: "file",
          };
        });
        const fullAsset = assetFor(distribution, tool, root);
        const manifest = JSON.stringify({
          source: required(pinned, "Expected fixture value").sha256,
          filter: filterIdentity(filter),
          policy: acquisitionIdentity(required(fullAsset, "Expected fixture value")),
          provenance: acquisitionProvenance(required(fullAsset, "Expected fixture value")),
          entries,
        });
        writeFileSync(join(directory, ".workbench-manifest.json"), manifest);
        writeFileSync(
          join(directory, ".workbench-manifest.sha256"),
          createHash("sha256").update(manifest).digest("hex"),
        );
      }
    }
    for (const version of ["14.4.0", "15.3.0", "16.2.0"]) {
      const pinned = assetFor(distribution, { name: "gcc", version, source: "fixture" }, root, "linux-arm64");
      expect(pinned?.sha256).toBe(
        required(required(assets.gcc, "GCC fixture inventory")[version], "GCC fixture version")["linux-arm64"]?.sha256,
      );
      expect(required(pinned, "Expected fixture value").sha256).not.toBe(
        required(
          required(required(assets.gcc, "GCC inventory")[version], "GCC version")["linux-x64"],
          "GCC x64 artifact",
        ).sha256,
      );
      expect(required(pinned, "Expected fixture value").build).toBeUndefined();
      expect(required(pinned, "Expected fixture value").glibcMinimum).toBe("2.28");
      expect(required(required(pinned, "Expected fixture value").attestation, "GCC attestation").subject).toBe(
        `gcc-${version}-linux-arm64.tar.zst`,
      );
      const directory = location("gcc", version);
      mkdirSync(directory, { recursive: true });
      const selection = { compiler: "gcc", compilerVersion: version };
      await expect(installNativeTools(root, ".", selection)).rejects.toThrow(/foreign installation/);
      writeFileSync(join(directory, ".workbench-artifact"), required(pinned, "Expected fixture value").sha256);
      getReport.mockReturnValueOnce({ header: { glibcVersionRuntime: "2.27" } });
      expect(() => nativeEnvironment(root, distribution, selection)).toThrow(/glibc >=2.28/);
      const env = nativeEnvironment(root, distribution, selection, process.env, undefined, true);
      expect(env.WORKBENCH_CC).toBe(join(directory, "bin/gcc"));
      expect(env.WORKBENCH_CXX).toBe(join(directory, "bin/g++"));
      expect(required(env.PATH, "Expected fixture value: env.PATH").split(delimiter)[0]).toBe(join(directory, "bin"));
      expect(required(env.LD_LIBRARY_PATH, "Expected fixture value: env.LD_LIBRARY_PATH").split(delimiter)).toContain(
        join(directory, "lib"),
      );
    }
    expect(fetcher).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(process, "platform", required(platform, "Expected fixture value"));
    Object.defineProperty(process, "arch", required(arch, "Expected fixture value"));
  }
});

test("every native CI platform resolves the declared native tool pins", () => {
  const readText = core.readText;
  vi.spyOn(core, "readText").mockImplementation((path) =>
    path === "/etc/os-release" ? "ID=fixture\n" : readText(path),
  );
  const distribution = resolve(import.meta.dirname, "../../../..");
  const assets = JSON.parse(readFileSync(join(distribution, "scripts/native-assets.json"), "utf8")) as Record<
    string,
    Record<string, Record<string, ToolAsset>>
  >;
  const llvm = JSON.parse(readFileSync(join(distribution, "scripts/llvm-assets.json"), "utf8")) as Record<
    string,
    Record<string, ToolAsset>
  >;
  const bootstrap = JSON.parse(readFileSync(join(distribution, "scripts/bootstrap-tools.json"), "utf8")) as Record<
    string,
    string
  >;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const arch = Object.getOwnPropertyDescriptor(process, "arch");
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    for (const target of ciMatrix(distribution).native.include) {
      const os = { linux: "linux", macos: "darwin", windows: "win32" }[target.os];
      Object.defineProperty(process, "platform", { ...platform, value: os });
      Object.defineProperty(process, "arch", { ...arch, value: target.architecture });
      listNativeTools(distribution, target.path);
      const key = `${String(os)}-${target.architecture}`;
      for (const tool of nativeTools(resolve(distribution, target.path), distribution)) {
        if (tool.name === "python" || tool.name === "miri") continue;
        if (tool.name === "msvc") {
          expect(os).toBe("win32");
          expect(tool.version).toBe(readFileSync(join(distribution, target.path, ".msvc-version"), "utf8").trim());
          continue; // Installed Microsoft SDKs are selected by pin rather than downloaded as archives.
        }
        const name = tool.name === "rust" ? "rustup-init" : tool.name;
        const version = tool.name === "rust" ? required(bootstrap[name], "Bootstrap version") : tool.version;
        const pinned =
          name === "llvm"
            ? required(llvm[version], "Expected fixture value")[key]
            : required(required(assets[name], "Tool inventory")[version], "Version inventory")[key];
        if (pinned) expect(pinned.sha256).toMatch(/^[a-f0-9]{64}$/);
        else {
          const installation = resolveNativeTool(distribution, resolve(distribution, target.path), tool, key);
          expect(installation.provider, `${target.path}: ${name} ${version} on ${key}`).toBe("hackage");
          if (installation.provider === "hackage") {
            expect(installation.build.root).toMatchObject({ name, version });
            expect(installation.build.bootstrap.map(({ tool }) => tool.name)).toEqual(["ghc", "cabal"]);
            expect(installation.build.bootstrap.every(({ asset }) => asset.checksums?.signature)).toBe(true);
          }
        }
      }
    }
    expect(log.mock.calls.flat().join("\n")).not.toContain("no bundled installer");
  } finally {
    log.mockRestore();
    Object.defineProperty(process, "platform", required(platform, "Expected fixture value"));
    Object.defineProperty(process, "arch", required(arch, "Expected fixture value"));
  }
});

test("Zig pins require exact compiler probes and prehashed publisher proofs on every native host", () => {
  const distribution = resolve(import.meta.dirname, "../../../..");
  const tool = { name: "zig", version: "0.17.1", source: ".tool-versions" };
  expect(toolProbes(tool)).toMatchObject([
    { executable: "zig", args: ["version"], expected: tool.version, match: "exact" },
  ]);
  for (const platform of ["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"]) {
    const asset = required(assetFor(distribution, tool, undefined, platform), "Zig archive");
    const proof = required(asset.minisign, "Zig signature");
    expect(toolDirectory(tool, asset, platform)).not.toBe(
      toolDirectory(tool, { ...asset, minisign: proof.slice(1) }, platform),
    );
    const verifier = createZigVerifier(proof);
    verifier.update(Buffer.from("changed download"));
    expect(() => {
      verifier.verify();
    }).toThrow(/signature verification failed/);
    expect(() => createZigVerifier(proof.slice(1))).toThrow(/signature or publisher/);
  }
});
