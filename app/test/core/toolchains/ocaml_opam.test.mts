import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { registeredSwitches, registerShortSwitch } from "../../../src/core/storage/short-opam.ts";
import {
  resumeOpamSwitch,
  initOpamArgs,
  opamSwitchDirectory,
  ownedOcamlTool,
} from "../../../src/core/toolchains/ocaml-opam.ts";
import {
  freezeOpamManifest,
  opamManifestPlan,
  opamProjectManifests,
  readOpamLock,
} from "../../../src/core/toolchains/ocaml-opam-metadata.ts";

test("Windows opam switches keep a short stable prefix per dependency generation", () => {
  const root = mkdtempSync(join(tmpdir(), "opam cache-"));
  try {
    const env = {
      WORKBENCH_STORAGE_ROOT: root,
      WORKBENCH_PACKAGE_DEPENDENCIES_DIR: join(root, "dependencies", "a".repeat(110)),
    };
    const identity = "b".repeat(64);
    const windows = opamSwitchDirectory(identity, env, "win32");
    expect(windows).toBe(opamSwitchDirectory(identity, env, "win32"));
    expect(registerShortSwitch(root, env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, identity)).toBe(windows);
    writeFileSync(join(env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, ".workbench-dependencies.json"), "{}");
    expect(registeredSwitches(root, env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, "win32")).toEqual([]);
    mkdirSync(windows, { recursive: true });
    writeFileSync(join(windows, "owner"), identity + "\n");
    expect(registeredSwitches(root, env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, "win32")).toEqual([windows]);
    writeFileSync(join(windows, "owner"), "someone else");
    expect(() => registeredSwitches(root, env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, "win32")).toThrow(/unowned opam/);

    // opam copies Dune's test tree even when it only builds the compiler tools.
    const source = join(
      windows,
      "o",
      "wb",
      ".opam-switch",
      "sources",
      "dune-build-info.3.25.0",
      "test/blackbox-tests/test-cases/custom-cross-compilation/ppx-runtime-libraries-transitive.t/other-ppx/src/runtime/other_ppx_runtime.ml",
    );
    const hosted = join("C:/Users/runneradmin/AppData/Local/workbench/cache", source.slice(root.length));
    expect(hosted.length).toBeLessThan(260);
    expect(
      opamSwitchDirectory(identity, { ...env, WORKBENCH_PACKAGE_DEPENDENCIES_DIR: join(root, "other") }, "win32"),
    ).not.toBe(windows);
    expect(opamSwitchDirectory(identity, env, "linux")).toBe(
      join(env.WORKBENCH_PACKAGE_DEPENDENCIES_DIR, "package-managers", "ocaml", identity),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Windows opam init selects the existing MSYS2 installation providing GNU Make", () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench msys2-")));
  try {
    const bin = join(root, "usr", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "make.exe"), "", { mode: 0o755 });
    const env = { PATH: bin };
    expect(() => initOpamArgs("repo", env, "win32")).toThrow(/MSYS2/);
    writeFileSync(join(bin, "pacman.exe"), "");
    const flags = ["init", "--bare", "--yes", "--no-setup", "--no-opamrc"];
    expect(initOpamArgs("repo", env, "linux")).toEqual([...flags, "workbench", "repo"]);
    expect(initOpamArgs("repo", env, "win32")).toEqual([...flags, `--cygwin-location=${root}`, "workbench", "repo"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("OCaml discovery requires both Dune and opam metadata", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-ocaml-discovery-"));
  try {
    writeFileSync(join(root, "dune-project"), "(lang dune 3.11)\n");
    expect(opamProjectManifests(root)).toEqual([]);
    mkdirSync(join(root, "directory.opam"));
    writeFileSync(join(root, "sample.opam"), 'opam-version: "2.0"\n');
    expect(opamProjectManifests(root)).toEqual(["sample.opam"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("OCaml freezes the dependency-only solver result with the project's build metadata", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-ocaml-lock-"));
  try {
    const plan = join(root, "plan.json");
    const packageAction = (name: string, version: string) => ({ install: { name, version } });
    writeFileSync(
      plan,
      JSON.stringify({
        request: { install: ["deps-of-sample.0.1"] },
        solution: [
          packageAction("deps-of-sample", "0.1"),
          packageAction("ocaml", "4.14.5"),
          packageAction("dune", "3.25.0"),
        ],
      }),
    );
    const description = 'description: """\ndepends: ["example"]\n"""\n';
    const manifest =
      'opam-version: "2.0"\n' +
      description +
      'depends: [\n  # old list ]\n  "dune" {>= "3.11"}\n]\nbuild: [["dune" "build"]]\n';
    const frozen = freezeOpamManifest(manifest, opamManifestPlan(plan));
    const name = "sample.opam.locked";
    writeFileSync(join(root, name), frozen);
    expect(frozen).toContain(description);
    expect(frozen).toContain('build: [["dune" "build"]]');
    expect(readOpamLock(root, name).packages).toEqual([
      { name: "dune", version: "3.25.0" },
      { name: "ocaml", version: "4.14.5" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a damaged OCaml switch never falls back to ambient Dune", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-ocaml-owned-tool-"));
  const name = process.platform === "win32" ? "dune.exe" : "dune";
  try {
    const ambient = join(root, "ambient");
    const prefix = join(root, "switch");
    mkdirSync(ambient);
    mkdirSync(join(prefix, "bin"), { recursive: true });
    writeFileSync(join(ambient, name), "", { mode: 0o700 });
    const env = { PATH: ambient };
    expect(() => ownedOcamlTool(prefix, env, "dune")).toThrow(/lacks an owned dune executable/);
    const owned = join(prefix, "bin", name);
    writeFileSync(owned, "", { mode: 0o700 });
    expect(ownedOcamlTool(prefix, env, "dune")).toBe(realpathSync(owned));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opam recovery only clears an interrupted switch owned by the requested identity", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ocaml-interrupt-"));
  const payload = join(directory, process.platform === "win32" ? "o" : "opam");
  const signal = new AbortController().signal;
  try {
    mkdirSync(payload);
    const marker = join(payload, "prefix");
    writeFileSync(marker, "keep");
    const owner = join(directory, "owner");
    await expect(resumeOpamSwitch(directory, "profile", signal)).rejects.toThrow(/unrecognized/);
    writeFileSync(owner, "another");
    await expect(resumeOpamSwitch(directory, "profile", signal)).rejects.toThrow(/unrecognized/);
    writeFileSync(owner, "profile");
    await expect(resumeOpamSwitch(directory, "profile", AbortSignal.abort())).rejects.toThrow();
    expect(existsSync(marker)).toBe(true);
    expect(await resumeOpamSwitch(directory, "profile", signal)).toBe(false);
    expect(existsSync(payload)).toBe(false);
    expect(existsSync(owner)).toBe(true);
    expect(await resumeOpamSwitch(directory, "profile", signal)).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
