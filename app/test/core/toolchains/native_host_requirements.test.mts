import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  linuxImageSdkPackages,
  nativeHostLanguages,
  nativeHostRequirements,
} from "../../../src/core/toolchains/native/native-host-requirements.mts";

test("Linux image SDKs include the focused language prerequisites without duplicates", () => {
  for (const architecture of ["x64", "arm64"]) {
    const image = linuxImageSdkPackages(architecture, true);
    expect(image).toEqual(
      expect.arrayContaining(
        nativeHostRequirements(["haskell", "php", "ocaml", "browser"], "linux", architecture).packages,
      ),
    );
    expect(new Set(image).size).toBe(image.length);
    expect(linuxImageSdkPackages(architecture)).not.toContain("libnss3");
  }
});

test("Windows OCaml uses the MinGW64 SDK selected by its system-mingw lock", () => {
  const sdk = nativeHostRequirements(["ocaml"], "win32");
  expect(sdk.commands).toEqual(["gcc", "make", "pacman", "unzip", "rsync"]);
  expect(sdk.packages).toEqual(expect.arrayContaining(["mingw-w64-x86_64-gcc", "unzip", "rsync"]));
  expect(sdk.packages).not.toContain("mingw-w64-ucrt-x86_64-gcc");
});

test("Windows Go checks retain the compiler provided by their host SDK preparation", () => {
  const windows = nativeHostRequirements(["go"], "win32");
  expect(windows.commands).toEqual(["gcc"]);
  expect(windows.packages).toContain("mingw-w64-ucrt-x86_64-gcc");
  for (const platform of ["linux", "darwin"] as const) {
    expect(nativeHostRequirements(["go"], platform).commands).toEqual([]);
    expect(nativeHostRequirements(["go"], platform).packages).toEqual([]);
  }
  expect(nativeHostRequirements(["typescript"], "win32").commands).toEqual([]);
});

test("host requirements preserve native library preparation and explicit Rust linker selection", () => {
  for (const language of ["ruby", "php"]) {
    expect(nativeHostRequirements([language], "linux").packages).toContain("build-essential");
    const mac = nativeHostRequirements([language], "darwin");
    expect(mac.packages).toEqual(expect.arrayContaining(mac.pkgConfigPackages));
    expect(nativeHostRequirements([language], "win32").packages).toContain("make");
  }
  expect(nativeHostRequirements(["rust"], "win32").msvcLinker).toBe(true);
  expect(nativeHostRequirements(["rust"], "linux").msvcLinker).toBe(false);
});

test("host preparation discovers all selected roots and the supported runtime override", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-host-requirements-"));
  try {
    const go = join(root, "go");
    const rust = join(root, "rust");
    mkdirSync(go);
    mkdirSync(rust);
    writeFileSync(join(go, ".go-version"), "fixture");
    writeFileSync(join(rust, "rust-toolchain.toml"), "fixture");
    expect(nativeHostLanguages([go, rust], "ruby").sort()).toEqual(["go", "ruby", "rust"]);
    expect(nativeHostLanguages([], "php")).toEqual(["php"]);
    expect(nativeHostLanguages([], "go")).toEqual([]);
    expect(nativeHostRequirements([], "freebsd").packages).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only projects declaring browser checks require Linux browser libraries", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-browser-host-"));
  try {
    expect(nativeHostLanguages([root])).toEqual([]);
    writeFileSync(join(root, ".tool-versions"), "# chromium-headless-shell is not enabled\nshfmt 3.14.1\n");
    expect(nativeHostLanguages([root])).toEqual([]);
    writeFileSync(join(root, ".tool-versions"), "  chromium-headless-shell\t156.0.8078.4 # pinned engine\n");
    expect(nativeHostLanguages([root])).toEqual(["browser"]);
    expect(nativeHostRequirements(["browser"], "linux").packages).toEqual(
      expect.arrayContaining(["libnss3", "libgbm1", "fonts-liberation"]),
    );
    for (const platform of ["darwin", "win32"] as const)
      expect(nativeHostRequirements(["browser"], platform).packages).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a standalone Cabal package receives the same host SDK as a Cabal project", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-cabal-host-"));
  try {
    writeFileSync(join(root, "example.cabal"), "name: example\n");
    expect(nativeHostLanguages([root])).toEqual(["haskell"]);
    writeFileSync(join(root, "cabal.project"), "packages: .\n");
    expect(nativeHostLanguages([root])).toEqual(["haskell"]);
    expect(nativeHostRequirements(["haskell"], "linux").packages).toEqual(
      expect.arrayContaining(["build-essential", "libgmp-dev", "libffi-dev", "libncurses-dev"]),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
