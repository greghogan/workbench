import { haskellCheckToolExecutable } from "../../../src/core/toolchains/native/haskell-check-tools.ts";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { expect, test, vi } from "vitest";
import { validateCabalPlan } from "../../../src/core/toolchains/cabal-plan.mts";
import { parseHackageLock } from "../../../src/core/toolchains/hackage-lock.mts";
import {
  cabalEnvironment,
  executeHaskellCabal,
  haskellFileBatches,
  haskellSources,
  scopedHaskellInstallation,
  selectedHaskellTools,
} from "../../../src/core/toolchains/haskell-cabal.ts";
import { resolveNativeTool } from "../../../src/core/toolchains/native/native-installation.ts";
import { standaloneTools } from "../../../src/core/toolchains/toolchains.ts";
import * as toolExecution from "../../../src/core/toolchains/tool-execution.ts";

const reference = resolve(import.meta.dirname, "../../../../examples/languages/haskell");
const indexState = "2026-02-01T00:00:00Z";

test("Cabal receives native cache and store paths including spaces", () => {
  const home = mkdtempSync(join(tmpdir(), "cabal home-"));
  try {
    const store = join(home, "package store");
    const env = cabalEnvironment(home, store, "repository workbench-hackage");
    const lines = readFileSync(env.CABAL_CONFIG, "utf8").split("\n");
    expect(lines).toContain(`remote-repo-cache: ${join(home, "packages")}`);
    expect(lines).toContain(`store-dir: ${store}`);
    expect(() => cabalEnvironment(home, "bad\npath", "")).toThrow("line breaks");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test.each([
  ["linux-x64", "artifact", "artifact"],
  ["linux-arm64", "hackage", "hackage"],
  ["darwin-arm64", "artifact", "hackage"],
  ["win32-x64", "artifact", "artifact"],
])("Haskell native check tools resolve on %s", (target, ormolu, hlint) => {
  const distribution = resolve(reference, "../../..");
  const pins = standaloneTools(reference);
  for (const [name, provider] of [
    ["ormolu", ormolu],
    ["hlint", hlint],
  ] as const) {
    const pin = pins.get(name);
    expect(pin).toBeDefined();
    const installation = resolveNativeTool(
      distribution,
      reference,
      { name, version: pin ?? "", source: ".tool-versions" },
      target,
    );
    expect(installation.provider).toBe(provider);
    expect(installation.destination).toBeDefined();
    if (installation.provider === "hackage") {
      const { root, bootstrap } = installation.build;
      const destination = mkdtempSync(join(tmpdir(), "wb-owned-tool-"));
      try {
        const local = { ...installation.build, destination };
        mkdirSync(join(destination, local.bin));
        const command = join(destination, local.bin, name);
        writeFileSync(command, "test binary");
        const receipt = join(destination, ".workbench-artifact");
        const selected = { name, version: pin ?? "", source: ".tool-versions" };
        writeFileSync(receipt, "unrelated");
        expect(() => haskellCheckToolExecutable(selected, local)).toThrow(/missing/);
        writeFileSync(receipt, local.sha256 + "\n");
        expect(haskellCheckToolExecutable(selected, local)).toBe(realpathSync(command));
        rmSync(command);
        expect(() => haskellCheckToolExecutable(selected, local)).toThrow(/missing/);
      } finally {
        rmSync(destination, { recursive: true, force: true });
      }
      expect(root).toMatchObject({ name, version: pin });
      expect(bootstrap.map(({ tool }) => [tool.name, tool.version])).toEqual([
        ["ghc", name === "ormolu" ? "9.14.2" : "9.12.4"],
        ["cabal", "3.16.1.0"],
      ]);
      expect(bootstrap.every(({ asset }) => Boolean(asset.checksums?.signature))).toBe(true);
    }
  }
});

function fixtureToolchain(directory: string) {
  mkdirSync(directory, { recursive: true });
  const tool = (name: string) => {
    const filename = join(directory, process.platform === "win32" ? name + ".exe" : name);
    writeFileSync(filename, "", { mode: 0o700 });
    return realpathSync(filename);
  };
  return { ghc: tool("ghc"), ghcPkg: tool("ghc-pkg"), cabal: tool("cabal") };
}

function localPackage(directory: string) {
  return {
    type: "configured",
    "pkg-name": "test-project",
    "pkg-version": "1.0",
    "pkg-src": { type: "local", path: directory },
    "component-name": "lib",
  };
}

test("Haskell tool selection uses pinned executables and binds GHC companions to that installation", () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-haskell-tools-"));
  try {
    const otherPath = join(directory, "other");
    const selectedPath = join(directory, "selected");
    const selected = fixtureToolchain(selectedPath);
    fixtureToolchain(otherPath);
    const env = {
      PATH: [".", otherPath, selectedPath].join(delimiter),
      WORKBENCH_GHC: selected.ghc,
      WORKBENCH_CABAL: selected.cabal,
    };
    expect(selectedHaskellTools(env)).toEqual(selected);
    expect(() => selectedHaskellTools({ ...env, WORKBENCH_CABAL: join(directory, "missing") })).toThrow(
      "selected cabal",
    );
    expect(selectedHaskellTools({ PATH: [".", "", selectedPath].join(delimiter) })).toEqual(selected);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Haskell format and lint roles select absolute native tools without a project dependency setup", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-haskell-check-tools-"));
  const execute = vi.spyOn(toolExecution, "executeOwnedTool").mockResolvedValue("");
  try {
    const selected = join(directory, "selected");
    mkdirSync(selected);
    const suffix = process.platform === "win32" ? ".exe" : "";
    const ormolu = join(selected, "ormolu" + suffix);
    const hlint = join(selected, "hlint" + suffix);
    writeFileSync(ormolu, "", { mode: 0o700 });
    writeFileSync(hlint, "", { mode: 0o700 });
    writeFileSync(join(directory, "Example.hs"), "module Example where\n");
    vi.stubEnv("WORKBENCH_ORMOLU", ormolu);
    vi.stubEnv("WORKBENCH_HLINT", hlint);
    vi.stubEnv("PATH", "");
    await executeHaskellCabal(directory, "format");
    await executeHaskellCabal(directory, "format-write");
    await executeHaskellCabal(directory, "lint");
    expect(execute.mock.calls.map(([file, args]) => [file, args])).toEqual([
      [realpathSync(ormolu), ["--mode", "check", "./Example.hs"]],
      [realpathSync(ormolu), ["--mode", "inplace", "./Example.hs"]],
      [realpathSync(hlint), ["./Example.hs"]],
    ]);
  } finally {
    execute.mockRestore();
    vi.unstubAllEnvs();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("Cabal verifies the locked revision digest and exact flags before accepting a resolved plan", () => {
  const lock = parseHackageLock(
    JSON.stringify({
      schema_version: 1,
      index_state: indexState,
      packages: [
        {
          name: "dependency",
          version: "2.0",
          revision: 2,
          archive_sha256: "a".repeat(64),
          cabal_sha256: "b".repeat(64),
          flags: { faster: false },
        },
      ],
    }),
  );
  const upstream = {
    type: "configured",
    "pkg-name": "dependency",
    "pkg-version": "2.0",
    "pkg-src": { type: "repo-tar", repo: { type: "local-repo-no-index", path: "repository" } },
    "pkg-src-sha256": "a".repeat(64),
    "pkg-cabal-sha256": "b".repeat(64),
    flags: { faster: false },
  };
  const validate = (entry: unknown) =>
    validateCabalPlan(
      JSON.stringify({ "install-plan": [localPackage(reference), entry] }),
      reference,
      lock,
      "repository",
    );
  expect(validate(upstream)).toEqual([]);
  const executable = { ...upstream, "component-name": "exe:dependency", "bin-file": "/store/bin/dependency" };
  expect(
    validateCabalPlan(
      JSON.stringify({ "install-plan": [localPackage(reference), executable] }),
      reference,
      lock,
      "repository",
      "dependency",
    ),
  ).toEqual([{ name: "dependency", file: "/store/bin/dependency" }]);
  expect(() => validate({ ...upstream, "pkg-cabal-sha256": "c".repeat(64) })).toThrow(/departs from the Hackage lock/);
  expect(() => validate({ ...upstream, flags: { faster: true } })).toThrow(/departs from the Hackage lock/);
  expect(() => validate({ ...upstream, type: "pre-existing" })).toThrow(/replaced locked package/);
});

test("Haskell warm preparation still resolves the current Cabal project", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-haskell-prepare-"));
  const execute = vi.spyOn(toolExecution, "executeOwnedTool");
  let failure: string | undefined;
  try {
    const tools = fixtureToolchain(join(root, "selected tools"));
    vi.stubEnv("WORKBENCH_GHC", tools.ghc);
    vi.stubEnv("WORKBENCH_CABAL", tools.cabal);
    vi.stubEnv("WORKBENCH_STORAGE_ROOT", join(root, "cache"));
    vi.stubEnv("WORKBENCH_BUILD_DIR", join(root, "build"));
    vi.stubEnv("WORKBENCH_CHECK_SCOPED", undefined);
    vi.stubEnv("WORKBENCH_CHECK_INPUTS", undefined);
    vi.stubEnv("WORKBENCH_CI_MANAGED_INPUTS", undefined);
    vi.stubEnv("WORKBENCH_OFFLINE", "1");

    writeFileSync(join(root, "cabal.project.freeze"), `index-state: ${indexState}\n`);
    writeFileSync(
      join(root, "hackage-lock.json"),
      JSON.stringify({ schema_version: 1, index_state: indexState, packages: [] }),
    );
    execute.mockImplementation((file, args) => {
      expect(file).toBe(tools.cabal);
      if (args.includes("--dry-run")) {
        if (failure) return Promise.reject(new Error(failure));
        const build = args.find((arg) => arg.startsWith("--builddir="))?.slice("--builddir=".length);
        if (!build) throw new Error("Missing test build directory");
        mkdirSync(join(build, "cache"), { recursive: true });
        writeFileSync(join(build, "cache", "plan.json"), JSON.stringify({ "install-plan": [localPackage(root)] }));
      }
      return Promise.resolve("");
    });

    await executeHaskellCabal(root, "prepare");
    const installation = await scopedHaskellInstallation(root, process.env);
    failure = "unlocked dependency in revised project";
    await expect(executeHaskellCabal(root, "prepare")).rejects.toThrow(failure);
    expect(await scopedHaskellInstallation(root, process.env)).toBe(installation);
    expect(execute.mock.calls.filter(([, args]) => args.includes("--dry-run"))).toHaveLength(2);
  } finally {
    execute.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

test("Haskell managed release rejects mismatched locked inputs before invoking Cabal", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-haskell-managed-"));
  try {
    for (const file of ["cabal.project", "cabal.project.freeze", "hackage-lock.json"])
      copyFileSync(join(reference, file), join(root, file));
    const inputs = join(root, "inputs");
    const output = join(root, "out");
    mkdirSync(join(inputs, "hackage"), { recursive: true });
    writeFileSync(join(inputs, "hackage", "split-0.2.5.tar.gz"), "different artifact");
    const result = spawnSync(
      process.execPath,
      [join(reference, "scripts", "managed-release.mts"), output, inputs, process.execPath, process.execPath],
      { cwd: root, encoding: "utf8", timeout: 10_000 },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Managed Hackage input does not match the lock: split-0.2.5.tar.gz");
    expect(existsSync(output)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Haskell tools keep long lists of source arguments complete and ordered", () => {
  const files = ["./test spec.hs", "./a.lhs", "./目录.hs"];
  expect([...haskellFileBatches(files, 22)]).toEqual([[files[0]], [files[1]], [files[2]]]);
  expect([...haskellFileBatches(files)]).toEqual([files]);
  expect(() => [...haskellFileBatches(files, 4)]).toThrow("path exceeds");
});

test("Haskell discovery follows literal component roots and falls back for implicit or conditional sources", () => {
  const root = mkdtempSync(join(tmpdir(), "wb-haskell-sources-"));
  try {
    for (const dir of ["source", "app", "custom-generated", "dist-newstyle"]) {
      mkdirSync(join(root, dir));
      writeFileSync(join(root, dir, "Main.hs"), "main=return ()");
    }
    const manifest = join(root, "app.cabal");
    writeFileSync(manifest, "library\n  hs-source-dirs: source\nexecutable demo\n  hs-source-dirs: app\n");
    expect(haskellSources(root)).toEqual(["./app/Main.hs", "./source/Main.hs"]);
    writeFileSync(join(root, "cabal.project"), "packages: .\n          custom-generated\n");
    expect(haskellSources(root)).toContain("./custom-generated/Main.hs");
    writeFileSync(join(root, "cabal.project"), "packages: .\n");
    for (const contents of [
      "library\n  hs-source-dirs: source\n  if flag(alt)\n    hs-source-dirs: custom-generated\n",
      "library\n  hs-source-dirs: source\n  executable nested\n",
      "library\n",
      "library\n  if flag(debug)\n    hs-source-dirs: source\n",
      "library\n  hs-source-dirs: source\n       app\n",
    ]) {
      writeFileSync(manifest, contents);
      expect(haskellSources(root)).toEqual(["./app/Main.hs", "./custom-generated/Main.hs", "./source/Main.hs"]);
    }
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
