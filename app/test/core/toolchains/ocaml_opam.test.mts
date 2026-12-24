import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { initOpamArgs, ownedOcamlTool } from "../../../src/core/toolchains/ocaml-opam.ts";
import {
  freezeOpamManifest,
  opamManifestPlan,
  opamProjectManifests,
  readOpamLock,
} from "../../../src/core/toolchains/ocaml-opam-metadata.ts";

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
