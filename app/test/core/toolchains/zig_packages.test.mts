import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeZigRole, scopedZigInstallation } from "../../../src/core/toolchains/zig-packages.ts";
import * as tools from "../../../src/core/toolchains/tool-execution.ts";

test("Zig fetches the entire graph once and only builds against verified offline packages", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "zig project ")));
  const compiler = join(root, "zig");
  const manifest = join(root, "build.zig.zon");
  const run = vi.spyOn(tools, "executeOwnedTool");
  try {
    writeFileSync(compiler, "tool", { mode: 0o700 });
    writeFileSync(manifest, ".{}");
    vi.stubEnv("PATH", root);
    vi.stubEnv("WORKBENCH_BUILD_DIR", join(root, "build"));
    vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
    vi.stubEnv("WORKBENCH_PACKAGE_DEPENDENCIES_DIR", join(root, "packages"));
    vi.stubEnv("WORKBENCH_CHECK_SCOPED", undefined);
    vi.stubEnv("WORKBENCH_PREPARED", undefined);

    run.mockImplementation((_, args) => {
      const at = args.indexOf("--pkg-dir");
      if (at !== -1) {
        const packageRoot = join(String(args[at + 1]), "locked-source");
        mkdirSync(packageRoot);
        writeFileSync(join(packageRoot, "lib.zig"), "one");
      }
      return Promise.resolve("");
    });
    const check = (role: string) => executeZigRole(root, role);
    await check("prepare");
    await check("prepare");
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]?.[1]).toContain("--fetch=all");
    const path = await scopedZigInstallation(root, process.env);
    vi.stubEnv("WORKBENCH_CHECK_SCOPED", "1");
    vi.stubEnv("WORKBENCH_CHECK_PREPARED_ZIG", path);
    await check("test");
    expect(run.mock.calls[1]?.[1]).toEqual([
      "build",
      "--system",
      join(path, "packages"),
      expect.stringMatching(/^-j[1-9]/),
      "test",
    ]);
    expect(run.mock.calls[1]?.[2].env?.ZIG_GLOBAL_CACHE_DIR).toBe(join(root, "build", "zig-global"));

    writeFileSync(join(path, "packages", "locked-source", "lib.zig"), "two");
    await expect(scopedZigInstallation(root, process.env)).rejects.toThrow(/missing or damaged/);
    writeFileSync(manifest, ".{.dependencies=.{}}");
    await expect(check("build")).rejects.toThrow(/missing or damaged/);
    expect(run).toHaveBeenCalledTimes(2);
  } finally {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});
