import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { executeRacketPackageRole, scopedRacketInstallation } from "../../../src/core/toolchains/racket-packages.ts";
import * as downloads from "../../../src/core/toolchains/tool-downloads.ts";
import * as toolExecution from "../../../src/core/toolchains/tool-execution.ts";

function racketFixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-racket-"));
  const execute = vi.spyOn(toolExecution, "executeOwnedTool").mockResolvedValue("");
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
  return { root, execute, racket, raco };
}

function cleanup(root: string) {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
}

test("Racket validates manifests on cold and warm preparation without changing a published scope", async () => {
  const { root, execute, racket, raco } = racketFixture();
  try {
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
    cleanup(root);
  }
});

test("Racket installs long package lists in one invocation through stdin", async () => {
  const { root, execute, racket } = racketFixture();
  try {
    const names = Array.from({ length: 80 }, (_, index) => `locked-package-${String(index)}`);
    const packages = names.map((name) => ({
      name,
      url: `https://example.org/${name}.zip`,
      catalog: "https://example.org/catalog",
      revision: "1",
      catalog_checksum: "a".repeat(40),
      sha256: "b".repeat(64),
      format: "zip",
    }));
    writeFileSync(join(root, "racket.lock.json"), JSON.stringify({ schema_version: 1, packages }));
    vi.stubEnv("WORKBENCH_OFFLINE", "0");
    vi.stubEnv("WORKBENCH_CHECK_ENVIRONMENT", "native");
    vi.spyOn(downloads, "download").mockResolvedValue("archive");
    vi.spyOn(downloads, "stageVerifiedPackageArchive").mockResolvedValue("verified");
    vi.spyOn(downloads, "extractArchive").mockImplementation((_archive, destination) => Promise.resolve(destination));

    await executeRacketPackageRole(root, "prepare");

    expect(execute).toHaveBeenCalledTimes(4);
    const install = execute.mock.calls[1];
    expect(install?.[0]).toBe(racket);
    expect(install?.[1]).toEqual(["-N", "raco", "-e", expect.stringContaining("(dynamic-require 'raco/main")]);
    expect(install?.[2].input).toBe(
      JSON.stringify([
        "pkg",
        "install",
        "--user",
        "--deps",
        "fail",
        "--ignore-implies",
        "--catalog",
        execute.mock.calls[2]?.[1][5],
        "--copy",
        "--batch",
        "--no-setup",
        ...names,
      ]),
    );
  } finally {
    cleanup(root);
  }
});
