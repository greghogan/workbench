import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { prepareVcpkg, vcpkgInstallation } from "../../../src/core/toolchains/vcpkg.ts";
import { execute } from "../../../src/core/toolchains/tool-execution.ts";
import { buildPaths, prepareBuild } from "../../../src/core/artifacts/builds.ts";

let temporary: string;
afterEach(() => {
  vi.unstubAllEnvs();
  if (temporary) rmSync(temporary, { recursive: true, force: true });
});

test("vcpkg refuses mutable recipes and unsafe build paths without altering the checkout", async () => {
  temporary = mkdtempSync(join(tmpdir(), "workbench-vcpkg-"));
  const root = join(temporary, "project");
  mkdirSync(root);
  const cache = join(temporary, "cache");
  vi.stubEnv("WORKBENCH_DATA_HOME", join(temporary, "data"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
  const paths = buildPaths(root, root, "native");
  prepareBuild(paths);
  vi.stubEnv("WORKBENCH_BUILD_DIR", paths.directory);
  const source = join(root, "source");
  mkdirSync(source);
  const git = (args: string[]) => execute("git", args, { cwd: source, capture: true });
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  writeFileSync(join(source, "recipe"), "pinned");
  git(["add", "recipe"]);
  git(["commit", "-m", "fixture"]);
  const revision = git(["rev-parse", "HEAD"]).trim();
  const installation = join(cache, "toolchains/vcpkg", revision, `${process.platform}-${process.arch}`);
  execute("git", ["clone", source, installation], { capture: true });
  if (process.platform === "win32")
    execute("git", ["config", "--local", "core.longpaths", "false"], { cwd: installation });
  writeFileSync(join(installation, process.platform === "win32" ? "vcpkg.exe" : "vcpkg"), "fixture");
  const build = join(paths.directory, "debug");
  writeFileSync(join(root, ".vcpkg-version"), "latest");
  await expect(prepareVcpkg(root, build)).rejects.toThrow(/complete Git commit/);
  writeFileSync(join(root, ".vcpkg-version"), revision);
  writeFileSync(join(root, "vcpkg.json"), JSON.stringify({ "builtin-baseline": "latest" }));
  await expect(prepareVcpkg(root, build)).rejects.toThrow(/immutable default-registry baseline/);
  writeFileSync(join(root, "vcpkg.json"), JSON.stringify({ "builtin-baseline": revision }));
  await expect(prepareVcpkg(root, root)).rejects.toThrow(/child/);
  await expect(prepareVcpkg(root, join(root, "../outside"))).rejects.toThrow(/child/);
  mkdirSync(join(root, "outside"));
  symlinkSync(join(root, "outside"), build, process.platform === "win32" ? "junction" : "dir");
  await expect(prepareVcpkg(root, build)).rejects.toThrow(/symlink/);
  rmSync(build);
  writeFileSync(join(installation, "recipe"), "unreviewed changes");
  await expect(prepareVcpkg(root, build)).rejects.toThrow(/modified or incomplete/);
  expect(readFileSync(join(installation, "recipe"), "utf8")).toBe("unreviewed changes");
  expect(existsSync(build)).toBe(false);
  writeFileSync(join(installation, "recipe"), "pinned");
  const bin = join(root, "bin");
  mkdirSync(bin);
  for (const name of ["clang", "clang++", "gcc", "g++", "rc", "mt"]) {
    const path = join(bin, process.platform === "win32" ? `${name}.exe` : name);
    writeFileSync(path, "fixture");
    chmodSync(path, 0o755);
  }
  vi.stubEnv("PATH", `${bin}${delimiter}${String(process.env.PATH)}`);
  await prepareVcpkg(root, build);
  await prepareVcpkg(root, build);
  expect(readFileSync(join(build, "workbench-compiler.cmake"), "utf8")).toContain("clang++");
  vi.stubEnv("WORKBENCH_COMPILER", "clang");
  const selectedCC = join(bin, process.platform === "win32" ? "clang.exe" : "clang");
  const selectedCXX = join(bin, process.platform === "win32" ? "clang++.exe" : "clang++");
  vi.stubEnv("WORKBENCH_CC", selectedCC);
  vi.stubEnv("WORKBENCH_CXX", selectedCXX);
  await prepareVcpkg(root, build);
  const chainload = readFileSync(join(build, "workbench-compiler.cmake"), "utf8");
  expect(chainload).toContain(selectedCC.replaceAll("\\", "/"));
  expect(chainload).toContain(selectedCXX.replaceAll("\\", "/"));
  if (process.platform === "win32") {
    vi.stubEnv("WORKBENCH_MSVC_IDENTITY", "fixture-selected-sdk");
    expect(chainload).toContain("CMAKE_RC_COMPILER");
    expect(chainload).toContain(join(bin, "rc.exe").replaceAll("\\", "/"));
    expect(
      execute("git", ["config", "--local", "--get", "core.longpaths"], { cwd: installation, capture: true }).trim(),
    ).toBe("true");
    const port = join(build, "bt", "versioning_", "versions", "a".repeat(80), "b".repeat(80));
    const globalConfig = join(temporary, "empty-gitconfig");
    writeFileSync(globalConfig, "");
    mkdirSync(port, { recursive: true });
    // Git resolves its working directory before loading local config; test long output paths after startup.
    execute(
      "git",
      [
        "--git-dir",
        join(installation, ".git"),
        "--work-tree",
        installation,
        "checkout-index",
        "-af",
        `--prefix=${port.replaceAll("\\", "/")}/`,
      ],
      {
        capture: true,
        env: { ...process.env, GIT_CONFIG_COUNT: "0", GIT_CONFIG_GLOBAL: globalConfig, GIT_CONFIG_NOSYSTEM: "1" },
      },
    );
    expect(readFileSync(join(port, "recipe"), "utf8")).toBe("pinned");
    expect(chainload).toContain('set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL")');
    expect(chainload).not.toContain("toolchains/windows.cmake");
    expect(readFileSync(join(build, "workbench-vcpkg.cmake"), "utf8")).toContain("VCPKG_KEEP_ENV_VARS");
    const sanitized = join(paths.directory, "sanitized");
    await prepareVcpkg(root, sanitized, "clang", true);
    expect(readFileSync(join(sanitized, "x64-clang-a.cmake"), "utf8")).toContain("set(VCPKG_LOAD_VCVARS_ENV OFF)");
    expect(readFileSync(join(sanitized, "workbench-compiler.cmake"), "utf8")).toContain("-fsanitize=address");
    expect(readFileSync(join(sanitized, "workbench-vcpkg.cmake"), "utf8")).toContain("x64-clang-a");
  }
  const gccBuild = join(paths.directory, "gcc");
  await prepareVcpkg(root, gccBuild, "gcc");
  const gcc = readFileSync(join(gccBuild, "workbench-compiler.cmake"), "utf8");
  expect(gcc).toContain("g++");
  expect(gcc).not.toContain("clang");
  expect(readFileSync(join(gccBuild, "workbench-vcpkg.cmake"), "utf8")).toMatch(
    /^set\(VCPKG_TARGET_TRIPLET [\w-]+-gcc(?:-[\w-]+)? CACHE STRING/m,
  );
  vi.stubEnv("WORKBENCH_COMPILER", "gcc");
  vi.stubEnv("WORKBENCH_CXX", join(bin, "g++"));
  vi.stubEnv("WORKBENCH_CXX_STANDARD", "23");
  const analysis = join(paths.directory, "analysis");
  await prepareVcpkg(root, analysis, "clang");
  const analyzer = readFileSync(join(analysis, "workbench-compiler.cmake"), "utf8");
  expect(analyzer).toContain("clang++");
  expect(analyzer).toContain("--gcc-toolchain=");
  expect(analyzer).not.toContain("CMAKE_CXX_STANDARD");
  expect(analyzer).not.toContain("CMAKE_C_STANDARD");
  expect(existsSync(join(build, "workbench-vcpkg.cmake"))).toBe(true);
  expect(execute("git", ["status", "--porcelain", "--untracked-files=no"], { cwd: installation, capture: true })).toBe(
    "",
  );
});

test.skipIf(process.platform === "win32")(
  "parallel consumers bootstrap a cold pinned vcpkg checkout once",
  async () => {
    temporary = mkdtempSync(join(tmpdir(), "workbench-vcpkg-cold-"));
    const root = join(temporary, "project"),
      source = join(temporary, "origin");
    const calls = join(temporary, "bootstrap-calls");
    mkdirSync(root);
    mkdirSync(source);
    const git = (args: string[]) => execute("git", args, { cwd: source, capture: true }).trim();
    git(["init", "-q"]);
    writeFileSync(join(source, "bootstrap-vcpkg.sh"), 'echo run >> "$VCPKG_TEST_BOOTSTRAPS"\nprintf fixture > vcpkg\n');
    git(["add", "."]);
    git([
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "Bootstrap",
    ]);
    const revision = git(["rev-parse", "HEAD"]);
    writeFileSync(join(root, ".vcpkg-version"), revision + "\n");
    writeFileSync(join(root, "vcpkg.json"), JSON.stringify({ "builtin-baseline": revision }));
    const gitConfig = join(temporary, "gitconfig");
    writeFileSync(
      gitConfig,
      `[url "${pathToFileURL(source).href}"]
  insteadOf = https://github.com/microsoft/vcpkg.git
`,
    );
    for (const [key, value] of Object.entries({
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "0",
      WORKBENCH_STORAGE_EXTERNAL: "true",
      WORKBENCH_CACHE_HOME: join(temporary, "cache"),
      WORKBENCH_DATA_HOME: join(temporary, "data"),
      WORKBENCH_OFFLINE: "0",
      WORKBENCH_COMPILER: "clang",
      WORKBENCH_CC: process.execPath,
      WORKBENCH_CXX: process.execPath,
      VCPKG_TEST_BOOTSTRAPS: calls,
    }))
      vi.stubEnv(key, value);
    const paths = buildPaths(root, root, "native");
    prepareBuild(paths);
    vi.stubEnv("WORKBENCH_BUILD_DIR", paths.directory);
    await Promise.all(["first", "second"].map((name) => prepareVcpkg(root, join(paths.directory, name), "clang")));
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual(["run"]);
    expect(readFileSync(join(vcpkgInstallation(root).installation, "vcpkg"), "utf8")).toBe("fixture");
  },
);
