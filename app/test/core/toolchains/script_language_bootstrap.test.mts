import { fixtureToolAsset } from "../../fixtures/tool-asset.mjs";
import * as nativeAssets from "../../../src/core/toolchains/native/native-assets.ts";
vi.mock("../../../src/core/toolchains/tool-execution.ts", () => ({
  execute: vi.fn<typeof import("../../../src/core/toolchains/tool-execution.ts").execute>(),
}));
import { promised } from "../../fixtures/promised.mjs";
import { required } from "../../../src/core/runtime/invariants.ts";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { download, extractArchive } from "../../../src/core/toolchains/tool-downloads.ts";
import { execute } from "../../../src/core/toolchains/tool-execution.ts";
import { executeBundler } from "../../../src/core/toolchains/ruby-manager.ts";
import { executeComposer } from "../../../src/core/toolchains/php-manager.ts";
import { executePhpCoverage } from "../../../src/core/toolchains/php-coverage.ts";
import { buildRuby, buildPhp } from "../../../src/core/artifacts/runtime-builds.ts";
vi.mock("../../../src/core/toolchains/tool-downloads.ts", async (original) => ({
  ...(await original<typeof import("../../../src/core/toolchains/tool-downloads.ts")>()),
  download: vi.fn<typeof import("../../../src/core/toolchains/tool-downloads.ts").download>(),
  extractArchive: vi.fn<typeof import("../../../src/core/toolchains/tool-downloads.ts").extractArchive>(),
}));
const repository = resolve(import.meta.dirname, "../../../..");
const temporary: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-script-bootstrap-"));
  temporary.push(root);
  return root;
}

function installBundlerFixture(args: string[]): void {
  const install = args.indexOf("--install-dir");
  if (install < 0) return;
  const directory = required(args[install + 1], "Expected Bundler staging directory");
  const executables = join(directory, "gems/bundler-4.0.23/exe");
  mkdirSync(executables, { recursive: true });
  writeFileSync(join(executables, "bundle"), "# fixture Bundler executable\n");
}

beforeEach(() => {
  vi.resetAllMocks();
  const original = nativeAssets.assetFor;
  vi.spyOn(nativeAssets, "assetFor").mockImplementation((distribution, tool, directory, platform) =>
    ["bundler", "composer"].includes(tool.name)
      ? fixtureToolAsset(tool.name, tool.version)
      : original(distribution, tool, directory, platform),
  );
  vi.stubEnv("WORKBENCH_CACHE_HOME", fixture());
  vi.stubEnv("WORKBENCH_CPUS", "4");
  // These unit tests exercise the manager inside its prepared console; the console boundary has integration coverage.
  vi.stubEnv("WORKBENCH_NATIVE_UTF8_CONSOLE", "1");
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("verified Bundler bootstrap installs and checks its version once per runtime", async () => {
  const root = fixture();
  writeFileSync(join(root, "Gemfile.lock"), "\nCHECKSUMS\n\nBUNDLED WITH\n   4.0.23\n");
  vi.mocked(download).mockResolvedValue("/verified/bundler.gem");
  let runtime = "ruby:4.0.7:linux";
  vi.mocked(execute).mockImplementation((_cmd, args) => {
    installBundlerFixture(args);
    return args.includes(`print [RUBY_ENGINE, RUBY_VERSION, RUBY_PLATFORM, RbConfig::CONFIG.fetch("prefix")].join(':')`)
      ? runtime
      : args.includes("--version")
        ? "4.0.23"
        : "";
  });
  await executeBundler(root, repository, ["install"]);
  await executeBundler(root, repository, ["check"]);
  expect(download).toHaveBeenCalledTimes(1);
  expect(vi.mocked(execute).mock.calls.filter(([, args]) => args.includes("--version"))).toHaveLength(1);
  expect(download).toHaveBeenCalledWith(fixtureToolAsset("bundler", "4.0.23"));
  expect(execute).toHaveBeenCalledWith("ruby", expect.arrayContaining(["--local", "/verified/bundler.gem"]));
  const invocation = vi.mocked(execute).mock.calls.at(-1);
  expect(
    required(
      required(required(invocation, "Expected fixture value: invocation")[2], "Expected fixture value: invocation[2]")
        .env,
      "Expected fixture value: invocation[2].env",
    ).BUNDLE_FROZEN,
  ).toBe("true");
  expect(
    required(
      required(required(invocation, "Expected fixture value: invocation")[2], "Expected fixture value: invocation[2]")
        .env,
      "Expected fixture value: invocation[2].env",
    ).BUNDLE_DISABLE_CHECKSUM_VALIDATION,
  ).toBe("false");
  expect(
    required(
      required(required(invocation, "Expected fixture value: invocation")[2], "Expected fixture value: invocation[2]")
        .env,
      "Expected fixture value: invocation[2].env",
    ).BUNDLE_GLOBAL_GEM_CACHE,
  ).toBe("true");
  const firstPath = required(
    required(required(invocation, "Expected fixture value: invocation")[2], "Expected fixture value: invocation[2]")
      .env,
    "Expected fixture value: invocation[2].env",
  ).BUNDLE_PATH;
  const firstDownloads = required(
    required(required(invocation, "Expected fixture value: invocation")[2], "Expected fixture value: invocation[2]")
      .env,
    "Expected fixture value: invocation[2].env",
  ).BUNDLE_USER_CACHE;
  runtime = "ruby:3.3.12:linux";
  await executeBundler(root, repository, ["check"]);
  expect(download).toHaveBeenCalledTimes(2);
  expect(
    required(
      required(
        required(
          vi.mocked(execute).mock.calls.at(-1),
          "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)",
        )[2],
        "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)[2]",
      ).env,
      "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)[2].env",
    ).BUNDLE_PATH,
  ).not.toBe(firstPath);
  expect(
    required(
      required(
        required(
          vi.mocked(execute).mock.calls.at(-1),
          "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)",
        )[2],
        "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)[2]",
      ).env,
      "Expected fixture value: vi.mocked(execute).mock.calls.at(-1)[2].env",
    ).BUNDLE_USER_CACHE,
  ).not.toBe(firstDownloads);
  runtime = "ruby:3.3.12:linux:/different-sdk";
  await executeBundler(root, repository, ["check"]);
  expect(download).toHaveBeenCalledTimes(3);
});

test("a failed bootstrap leaves no partial installation and can retry", async () => {
  const root = fixture();
  writeFileSync(join(root, "Gemfile.lock"), "\nCHECKSUMS\n\nBUNDLED WITH\n   4.0.23\n");
  vi.mocked(download).mockResolvedValue("/verified/bundler.gem");
  vi.mocked(execute).mockImplementation((_cmd, args) => {
    installBundlerFixture(args);
    if (args.includes("install")) throw new Error("fixture install failed");
    return "ruby:4.0.7:linux";
  });
  await expect(executeBundler(root, repository, ["check"])).rejects.toThrow(/fixture install/);
  const parent = join(
    required(process.env.WORKBENCH_CACHE_HOME, "Expected fixture value"),
    "package-managers/bundler/4.0.23",
  );
  expect(readdirSync(parent)).toEqual([]);
  let version = "4.0.21";
  vi.mocked(execute).mockImplementation((_cmd, args) => {
    installBundlerFixture(args);
    return args.includes("--version") ? version : "ruby:4.0.7:linux";
  });
  await expect(executeBundler(root, repository, ["check"])).rejects.toThrow(/expected Bundler 4\.0\.23/);
  expect(readdirSync(parent)).toEqual([]);

  version = "4.0.23";
  await executeBundler(root, repository, ["check"]);
  expect(readdirSync(parent)).toHaveLength(1);
  const installation = join(parent, required(readdirSync(parent)[0], "Expected Bundler installation"));
  expect(readdirSync(installation).sort()).toEqual([".workbench-bootstrap", "gems"]);
  rmSync(join(installation, "gems/bundler-4.0.23/exe/bundle"));
  await expect(executeBundler(root, repository, ["check"])).rejects.toThrow(/incomplete Bundler bootstrap/);
});

test("Composer bootstrap follows a root pin and refuses an incorrect executable version", async () => {
  const root = fixture();
  mkdirSync(join(root, "tools"));
  writeFileSync(join(root, ".composer-version"), "2.10.3\n");
  vi.mocked(download).mockResolvedValue("/verified/composer.phar");
  vi.mocked(execute).mockReturnValue("Composer version 2.10.3 2026-08-27");
  await executeComposer(join(root, "tools"), repository, ["install", "--prefer-dist"]);
  expect(download).toHaveBeenCalledWith(fixtureToolAsset("composer", "2.10.3"));
  expect(execute).toHaveBeenLastCalledWith(
    "php",
    ["/verified/composer.phar", "install", "--prefer-dist"],
    expect.objectContaining({ cwd: join(root, "tools") }),
  );
  vi.mocked(execute).mockReturnValue("Composer version 2.9.0");
  await expect(executeComposer(root, repository, [])).rejects.toThrow(/expected Composer/);
});

test("runtime source builds use all allotted CPUs and stage installs with the final prefix", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    vi.stubEnv("LIBRARY_PATH", "/caller/libraries");
    vi.stubEnv("PKG_CONFIG_PATH", "/caller/pkgconfig");
    for (const build of [buildRuby, buildPhp]) {
      const stage = fixture();
      const destination = join(fixture(), "runtime");
      const source = fixture();
      const image = await build(source, stage, destination, {
        query: execute,
        run: (command, args, options) => Promise.resolve(execute(command, args, options)),
      });
      for (const [, , options] of vi.mocked(execute).mock.calls) {
        expect(options?.env).toBeDefined();
        expect(options?.env?.LIBRARY_PATH).toBeUndefined();
        expect(options?.env?.PKG_CONFIG_PATH).toBeUndefined();
      }

      expect(image).toBe(join(stage, "image", destination));
      expect(execute).toHaveBeenCalledWith(
        join(source, "configure"),
        expect.arrayContaining([`--prefix=${destination}`]),
        expect.objectContaining({ cwd: join(stage, "compile") }),
      );
      expect(execute).toHaveBeenCalledWith(
        "make",
        [`-j${String(Math.min(4, availableParallelism()))}`],
        expect.anything(),
      );
    }
  } finally {
    Object.defineProperty(process, "platform", required(platform, "Expected fixture value"));
  }
});

test("Xdebug builds once for the selected PHP executable, verifies receipts, and passes coverage settings", async () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { ...platform, value: "linux" });
  try {
    const root = fixture();
    writeFileSync(join(root, ".xdebug-version"), "3.5.3\n");
    vi.mocked(download).mockResolvedValue("/verified/xdebug.tgz");
    vi.mocked(extractArchive).mockImplementation((_archive, stage) =>
      promised(() => {
        const source = join(stage, "xdebug-3.5.3");
        mkdirSync(source);
        writeFileSync(join(source, "config.m4"), "source");
        mkdirSync(join(source, "modules"));
        writeFileSync(join(source, "modules/xdebug.so"), "verified-build");
        return stage;
      }),
    );
    vi.mocked(execute).mockImplementation((cmd, args) =>
      args.includes("echo PHP_BINARY;") ? "/runtime/bin/php" : cmd.endsWith("php-config") ? "--prefix=/runtime" : "",
    );
    await executePhpCoverage(root, repository, ["suite.php"]);
    await executePhpCoverage(root, repository, ["suite.php"]);
    expect(download).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenLastCalledWith(
      "/runtime/bin/php",
      expect.arrayContaining(["-d", "xdebug.mode=coverage", "suite.php"]),
      expect.anything(),
    );
    const parent = join(
      required(process.env.WORKBENCH_CACHE_HOME, "Expected fixture value"),
      "toolchains",
      "xdebug",
      "3.5.3",
    );
    const extension = join(
      parent,
      required(
        readdirSync(parent).find((name) => /^[a-f0-9]{64}$/.test(name)),
        "Expected fixture value",
      ),
    );
    expect(readFileSync(join(extension, ".workbench-extension"), "utf8")).toMatch(/^[a-f0-9]{64}$/);
    writeFileSync(join(extension, ".workbench-extension"), "changed");
    await expect(executePhpCoverage(root, repository, ["suite.php"])).rejects.toThrow(/incomplete/);
  } finally {
    Object.defineProperty(process, "platform", required(platform, "Expected fixture value"));
  }
});

test("ordinary Bundler use rejects a lock without archive checksum authority before downloading", async () => {
  const root = fixture();
  writeFileSync(join(root, "Gemfile.lock"), "\nBUNDLED WITH\n   4.0.23\n");
  await expect(executeBundler(root, repository, ["install"])).rejects.toThrow(/require a CHECKSUMS/);
  expect(download).not.toHaveBeenCalled();
});
