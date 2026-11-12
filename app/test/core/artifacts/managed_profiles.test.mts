import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { buildPaths } from "../../../src/core/artifacts/builds.ts";
import {
  guixProfileRegistrations,
  managedProfilePath,
  prepareManagedProfile,
  releaseGuixProfiles,
} from "../../../src/core/artifacts/managed-profiles.ts";

const scratch: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of scratch.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "workbench-guix-profiles-")));
  scratch.push(root);
  mkdirSync(join(root, "workbench"));
  writeFileSync(join(root, "workbench/config.toml"), "schema_version=1\n");
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="probe"\npath="."\n');
  const state = join(root, "guix");
  vi.stubEnv("GUIX_STATE_DIRECTORY", state);
  vi.stubEnv("WORKBENCH_STORAGE_ROOT", join(root, "cache"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", resolve(import.meta.dirname, "../../../.."));
  const paths = buildPaths(root, root, "guix");
  mkdirSync(paths.dependencies, { recursive: true });
  const target = join(root, "store-profile");
  mkdirSync(target);
  return { root, state, paths, target };
}

test.skipIf(process.platform === "win32")("compact Guix roots preserve checkout and architecture ownership", () => {
  const { root, state, paths, target } = fixture();
  const profile = managedProfilePath(paths, "runtime");
  expect(dirname(profile)).toBe(join(state, "profiles/per-user", userInfo().username));
  expect(profile).toMatch(/\/workbench-[0-9a-z]{19}-runtime$/);
  const other = buildPaths(root, root, "guix", { architecture: process.arch === "arm64" ? "x64" : "arm64" });
  expect(managedProfilePath(other, "runtime")).not.toBe(profile);

  prepareManagedProfile(paths, profile, "runtime");
  symlinkSync(target, profile);
  prepareManagedProfile(paths, profile, "runtime");
  expect(guixProfileRegistrations(paths.dependencies)).toEqual([{ role: "runtime", path: profile }]);
  const marker = join(dirname(profile), `.${basename(profile)}.owner`);
  const identity = readFileSync(marker);
  writeFileSync(marker, "another cache");
  expect(() => {
    releaseGuixProfiles(paths.dependencies);
  }).toThrow(/another dependency cache/);
  expect(readlinkSync(profile)).toBe(target);
  writeFileSync(marker, identity);
  releaseGuixProfiles(paths.dependencies);
  expect(existsSync(profile)).toBe(false);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(target)).toBe(true);
});

test.skipIf(process.platform === "win32")(
  "Guix profile migration keeps the old root until registration succeeds",
  () => {
    const { root, paths, target } = fixture();
    const current = managedProfilePath(paths, "runtime");
    const digest = createHash("sha256").update(paths.dependencies).digest("hex");
    const previous = join(dirname(current), `workbench-${digest}-runtime`);
    mkdirSync(dirname(current), { recursive: true });
    symlinkSync(target, previous);
    const receipt = join(paths.dependencies, ".workbench-guix-runtime-root.json");
    writeFileSync(receipt, JSON.stringify({ path: previous }) + "\n");

    const bin = join(root, "bin");
    mkdirSync(bin);
    const guix = join(bin, "guix");
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    vi.stubEnv("PROBE_LEGACY_GUIX_ROOT", previous);
    writeFileSync(guix, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    expect(() => {
      prepareManagedProfile(paths, current, "runtime");
    }).toThrow(/could not register/);
    expect(readlinkSync(previous)).toBe(target);
    expect(readlinkSync(current)).toBe(target);
    expect(guixProfileRegistrations(paths.dependencies).map(({ path }) => path)).toEqual([previous, current]);

    writeFileSync(guix, '#!/bin/sh\ntest "$3" = register-root && test -L "$4" && test -L "$PROBE_LEGACY_GUIX_ROOT"\n');
    prepareManagedProfile(paths, current, "runtime");
    expect(existsSync(previous)).toBe(false);
    expect(readlinkSync(current)).toBe(target);
    expect(guixProfileRegistrations(paths.dependencies)).toEqual([{ role: "runtime", path: current }]);
  },
);
