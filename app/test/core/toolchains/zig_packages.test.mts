import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeZigRole, scopedZigInstallation } from "../../../src/core/toolchains/zig-packages.ts";
import * as tools from "../../../src/core/toolchains/tool-execution.ts";

test.each(["directory", "archive", "both"])(
  "Zig freezes the complete graph for offline checks (%s)",
  async (layout) => {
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

      run.mockImplementation(async (_, args, context) => {
        const at = args.indexOf("--pkg-dir");
        if (at !== -1) {
          if (layout !== "archive") {
            const packageRoot = join(String(args[at + 1]), "locked-source");
            mkdirSync(packageRoot);
            writeFileSync(join(packageRoot, "lib.zig"), "one");
          }
          if (layout !== "directory") {
            // Zig 0.16 fetches into p/ even when given --pkg-dir.
            const global = String(context.env?.ZIG_GLOBAL_CACHE_DIR);
            expect(global).not.toBe(join(root, "build", "zig-global"));
            const archives = join(global, "p");
            mkdirSync(archives, { recursive: true });
            const pack = tar.pack();
            pack.entry({ name: "locked-source/lib.zig" }, "one");
            pack.finalize();
            writeFileSync(join(archives, "locked-source.tar.gz"), gzipSync(await buffer(pack)));
          }
        }
        return "";
      });
      const check = (role: Parameters<typeof executeZigRole>[1]) => executeZigRole(root, role);
      mkdirSync(join(root, "vendor"));
      rmSync(manifest);
      await check("format");
      await expect(check("prepare")).rejects.toThrow(/build.zig.zon/);
      writeFileSync(manifest, ".{}");
      expect(run.mock.calls[0]?.[1]).toContain("vendor");
      run.mockClear();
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

      // Packaging gives each variant its own stage under the shared distribution root.
      const stage = join(root, "archive stage");
      vi.stubEnv("WORKBENCH_DIST_DIR", join(root, "dist"));
      vi.stubEnv("WORKBENCH_RELEASE_OUTPUT", stage);
      await check("release");
      expect(run.mock.calls[2]?.[1]).toContain("--release=safe");
      expect(run.mock.calls[2]?.[1].slice(-2)).toEqual(["--prefix", stage]);

      const child = join(root, "child");
      mkdirSync(child);
      writeFileSync(join(child, "build.zig.zon"), ".{}");
      await expect(check("build")).rejects.toThrow(/missing or damaged/);
      rmSync(join(child, "build.zig.zon"));
      writeFileSync(join(path, "packages", "locked-source", "lib.zig"), "two");
      await expect(scopedZigInstallation(root, process.env)).rejects.toThrow(/missing or damaged/);
      writeFileSync(manifest, ".{.dependencies=.{}}");
      await expect(check("build")).rejects.toThrow(/missing or damaged/);
      expect(run).toHaveBeenCalledTimes(3);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
