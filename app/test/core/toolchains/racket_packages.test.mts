import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeRacketPackageRole, scopedRacketInstallation } from "../../../src/core/toolchains/racket-packages.ts";
import * as toolExecution from "../../../src/core/toolchains/tool-execution.ts";

test("Racket validates manifests on cold and warm preparation without changing a published scope", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-racket-"));
  const execute = vi.spyOn(toolExecution, "executeOwnedTool").mockResolvedValue("");
  try {
    const toolPath = join(root, "selected toolchain");
    mkdirSync(toolPath);
    const racketPath = join(toolPath, "racket");
    const racoPath = join(toolPath, "raco");
    writeFileSync(racketPath, "", { mode: 0o700 });
    writeFileSync(racoPath, "", { mode: 0o700 });
    const racket = realpathSync(racketPath);
    const raco = realpathSync(racoPath);
    vi.stubEnv("PATH", ["", ".", toolPath].join(delimiter));
    vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
    vi.stubEnv("WORKBENCH_STORAGE_ROOT", join(root, "cache"));
    vi.stubEnv("WORKBENCH_PACKAGE_DEPENDENCIES_DIR", join(root, "dependencies"));
    vi.stubEnv("WORKBENCH_BUILD_DIR", join(root, "build"));
    vi.stubEnv("WORKBENCH_CHECK_SCOPED", undefined);
    vi.stubEnv("WORKBENCH_CHECK_INPUTS", undefined);
    vi.stubEnv("WORKBENCH_CI_MANAGED_INPUTS", undefined);
    writeFileSync(join(root, "info.rkt"), "#lang info\n");
    writeFileSync(join(root, "racket.lock.json"), JSON.stringify({ schema_version: 1, packages: [] }));

    execute.mockResolvedValueOnce("").mockRejectedValueOnce(new Error("missing project dependency"));
    await expect(executeRacketPackageRole(root, "prepare")).rejects.toThrow("missing project dependency");
    await expect(scopedRacketInstallation(root, process.env)).rejects.toThrow(/missing or damaged/);
    await executeRacketPackageRole(root, "prepare");
    const installation = await scopedRacketInstallation(root, process.env);

    execute.mockRejectedValueOnce(new Error("environment now requires a missing dependency"));
    await expect(executeRacketPackageRole(root, "prepare")).rejects.toThrow(
      "environment now requires a missing dependency",
    );
    expect(await scopedRacketInstallation(root, process.env)).toBe(installation);
    await executeRacketPackageRole(root, "prepare");

    const manifestCalls = execute.mock.calls.filter(([, args]) => args[1]?.includes("(pkg-install"));
    expect(manifestCalls).toHaveLength(4);
    for (const [, args] of manifestCalls) {
      expect(args[1]).toContain("(with-pkg-lock/read-only");
      expect(args[1]).toContain("#:update-implies? #f");
      expect(args[1]).toContain("#:dry-run? #t");
    }
    expect(manifestCalls.map(([, args]) => args.slice(5))).toEqual([
      [expect.stringMatching(/^file:\/\//)],
      [expect.stringMatching(/^file:\/\//)],
      [],
      [],
    ]);

    await executeRacketPackageRole(root, "format");
    const invoked = execute.mock.lastCall;
    expect(invoked?.slice(0, 2)).toEqual([racket, ["scripts/check.rkt", "format"]]);
    expect(invoked?.[2]?.env).toMatchObject({ WORKBENCH_RACKET: racket, WORKBENCH_RACO: raco });
  } finally {
    execute.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
