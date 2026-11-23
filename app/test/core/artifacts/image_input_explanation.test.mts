import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { imageHash } from "../../../src/core/artifacts/image-contract.ts";
import { explainImageInputs, retainedInputManifest } from "../../../src/core/artifacts/image-input-explanation.ts";
import type { offlineInputManifest } from "../../../src/core/artifacts/offline-profiles.ts";

type Manifest = ReturnType<typeof offlineInputManifest>;
const digest = (value: Manifest) => imageHash(JSON.stringify(value));
const manifest: Manifest = {
  profile: { builder: "nix", kind: undefined, paths: ["app"], toolchain: undefined },
  native: undefined,
  platform: "linux-arm64",
  files: [
    ["pin", "a".repeat(64), 0],
    ["build", "b".repeat(64), 0],
    ["obsolete", "c".repeat(64), 0],
  ],
};

test("recipe differences use the verified digest and distinguish settings, executable modes and file membership", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-image-inputs-"));
  try {
    const receipt = {
      version: 1,
      platform: manifest.platform,
      profile: "tools",
      inputs: digest(manifest),
      verified: "2026-01-01T00:00:00Z",
      image: `sha256:${"1".repeat(64)}`,
    };
    const path = join(root, "receipt.json");
    const current: Manifest = {
      ...manifest,
      profile: { ...manifest.profile, paths: ["lib"] },
      files: [
        ["new", "d".repeat(64), 0],
        ["build", "b".repeat(64), 0o111],
        ["pin", "e".repeat(64), 0o111],
      ],
    };
    const explain = (input = current) => explainImageInputs(path, "tools", input, digest(input), "example:current");
    const save = (extra: object = {}) => {
      writeFileSync(path, JSON.stringify({ ...receipt, ...extra }));
    };
    expect(explain().status).toBe("unavailable");
    save();
    expect(explain(manifest)).toMatchObject({ status: "unchanged", baseline: { inputs: receipt.inputs } });
    expect(explain().status).toBe("changed");
    expect(explain().reason).toMatch(/only the recipe digest/);
    save({ inputManifest: retainedInputManifest(manifest) });
    expect(explain().changes).toEqual([
      { kind: "file", name: "new", change: "added" },
      { kind: "file", name: "build", change: "changed", detail: "executable mode" },
      { kind: "file", name: "pin", change: "changed", detail: "contents and executable mode" },
      { kind: "file", name: "obsolete", change: "removed" },
      { kind: "setting", name: "profile.paths", change: "changed", before: ["app"], after: ["lib"] },
    ]);
    save({ inputManifest: current });
    expect(explain().reason).toMatch(/cannot be verified/);
    const oversized = retainedInputManifest({ ...manifest, files: [["p".repeat(256 * 1024), "f".repeat(64), 0]] });
    expect(oversized).toBeNull();
    save({ inputManifest: oversized });
    expect(explain().reason).toMatch(/storage limit/);
    save({ platform: "linux-x64" });
    expect(explain().status).toBe("unavailable");
    writeFileSync(path, "invalid JSON");
    expect(explain().status).toBe("unavailable");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("language roots sharing a directory retain their identities when a compiler and their relative order change", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-image-root-order-"));
  try {
    const c = { path: "lib", language: "c", compiler: "clang" as const };
    const cpp = { ...c, language: "cpp" };
    const previous: Manifest = {
      ...manifest,
      native: { roots: [c, cpp], toolchains: undefined, ciToolchains: undefined },
    };
    const next: Manifest = {
      ...previous,
      native: { roots: [{ ...cpp, compiler: "gcc" }, c], toolchains: undefined, ciToolchains: undefined },
    };
    const path = join(root, "receipt.json");
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        platform: manifest.platform,
        profile: "tools",
        inputs: digest(previous),
        inputManifest: previous,
        verified: new Date(0).toISOString(),
        image: `sha256:${"2".repeat(64)}`,
      }),
    );
    expect(explainImageInputs(path, "tools", next, digest(next), "example:current").changes).toEqual([
      { kind: "setting", name: "native.roots[cpp@lib].compiler", change: "changed", before: "clang", after: "gcc" },
      {
        kind: "setting",
        name: "native.roots",
        change: "reordered",
        before: ["c@lib", "cpp@lib"],
        after: ["cpp@lib", "c@lib"],
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
