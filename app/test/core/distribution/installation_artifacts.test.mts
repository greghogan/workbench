import { applicationWorkerFile } from "../../../src/core/distribution/bundle-layout.mts";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";
import {
  distributionInputHash,
  inspectDistribution,
  sealDistribution,
} from "../../../src/core/distribution/distribution-manifest.ts";
import { materializeDistribution } from "../../../src/core/distribution/runtime-distribution.ts";
import { sourceCheckoutPathIncluded } from "../../../src/core/execution/snapshots/source-checkout.mjs";
import { readReleaseChecksum, stageReleaseArchive } from "../../../src/core/distribution/release-archive.ts";
import { prepareWorkbenchPackage } from "../../../src/core/artifacts/package.ts";
import { buildWorkbenchPin } from "../../../src/core/distribution/workbench-pin-acquisition.ts";
import { distribution, git } from "../../fixtures/adoption.mjs";
import { installationFixtures, pin } from "../../fixtures/installations.mjs";
import { goCountFixture } from "../../fixtures/go-starter.mjs";

const { fixture } = installationFixtures();

test.each(["sha1", "sha256"])("a pinned source build checks out the requested %s commit", async (format) => {
  const source = fixture();
  const scratch = fixture();
  git(source, "init", "--quiet", `--object-format=${format}`);
  mkdirSync(join(source, "scripts"));
  writeFileSync(join(source, ".node-version"), process.versions.node);
  writeFileSync(join(source, "scripts/setup-development.mjs"), "");
  writeFileSync(
    join(source, "scripts/package-workbench.mjs"),
    'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[3], "built");',
  );
  git(source, "add", "--force", ".");
  git(source, "commit", "--quiet", "-m", "Pinned build fixture");
  const revision = git(source, "rev-parse", "HEAD");
  git(source, "commit", "--quiet", "--allow-empty", "-m", "Newer revision");
  const archive = await buildWorkbenchPin({ repository: source, revision }, scratch, new AbortController().signal);
  expect(git(join(scratch, "source"), "rev-parse", "HEAD")).toBe(revision);
  expect(readFileSync(archive.archive, "utf8")).toBe("built");
});

test("artifact seals permit omitted reference sources while rejecting unsealed files", () => {
  const root = fixture();
  for (const name of ["bin", "bundle", "languages", "workbench", "app/src"])
    mkdirSync(join(root, name), { recursive: true });
  for (const name of [
    "bin/workbench.mjs",
    "bundle/main.cjs",
    `bundle/${applicationWorkerFile}`,
    "languages/index.toml",
    "workbench/projects.toml",
    "app/src/reference.ts",
  ])
    writeFileSync(join(root, name), "fixture\n");
  const sealed = sealDistribution(root, pin.revision);
  expect(inspectDistribution(root, sealed).pin).toEqual(sealed);
  const digest = distributionInputHash(root, "app/src/reference.ts");
  rmSync(join(root, "app"), { recursive: true });
  expect(distributionInputHash(root, "app/src/reference.ts")).toBe(digest);
  writeFileSync(join(root, "extra"), "unexpected");
  expect(() => inspectDistribution(root, sealed)).toThrow(/unsealed/);
});

test("artifact seals reject changed bytes, renamed paths, permissions, and redirected links", () => {
  const root = fixture();
  for (const name of ["bin", "bundle", "languages", "workbench"]) mkdirSync(join(root, name));
  for (const name of [
    "bin/workbench.mjs",
    "bundle/main.cjs",
    `bundle/${applicationWorkerFile}`,
    "languages/index.toml",
    "workbench/projects.toml",
  ])
    writeFileSync(join(root, name), "sealed bytes\n", { mode: 0o644 });
  const file = join(root, "bundle/main.cjs");
  const alias = join(root, "bundle/alias.cjs");
  if (process.platform !== "win32") symlinkSync("main.cjs", alias);
  const sealed = sealDistribution(root, pin.revision);
  writeFileSync(file, "changed bytes\n");
  expect(() => inspectDistribution(root, sealed)).toThrow(/main\.cjs: distribution content differs/);
  writeFileSync(file, "sealed bytes\n");
  if (process.platform !== "win32") {
    chmodSync(file, 0o755);
    expect(() => inspectDistribution(root, sealed)).toThrow(/executable permission differs/);
    chmodSync(file, 0o644);
    rmSync(alias);
    symlinkSync("../bin/workbench.mjs", alias);
    expect(() => inspectDistribution(root, sealed)).toThrow(/distribution link differs/);
    rmSync(alias);
    symlinkSync("main.cjs", alias);
  }
  renameSync(file, file + ".renamed");
  expect(() => inspectDistribution(root, sealed)).toThrow(/unsealed/);
  renameSync(file + ".renamed", file);
  expect(inspectDistribution(root, sealed).pin).toEqual(sealed);
});

test("runtime snapshots and executable packages include hooks and exclude personal direnv state", async () => {
  const root = fixture(),
    source = join(root, "source"),
    project = join(root, "project"),
    output = join(root, "artifacts");
  mkdirSync(project);
  mkdirSync(join(source, "examples/app/.direnv"), { recursive: true });
  writeFileSync(join(source, "package.json"), JSON.stringify({ name: "fixture", files: ["examples"] }));
  const hook = "export ROOT_SETTING=example\n",
    personal = "export PERSONAL=private\n";
  writeFileSync(join(source, "examples/app/.envrc"), hook);
  writeFileSync(join(source, "examples/app/.envrc.local"), personal);
  writeFileSync(join(source, "examples/app/.direnv/cache"), "personal state\n");
  const copied = materializeDistribution(project, join(root, "snapshot"), source);
  await prepareWorkbenchPackage(source, { output });
  for (const destination of [copied, join(output, "workbench")]) {
    expect(readFileSync(join(destination, "examples/app/.envrc"), "utf8")).toBe(hook);
    expect(existsSync(join(destination, "examples/app/.envrc.local"))).toBe(false);
    expect(existsSync(join(destination, "examples/app/.direnv"))).toBe(false);
  }
  expect(readFileSync(join(source, "examples/app/.envrc.local"), "utf8")).toBe(personal);
  expect(readFileSync(join(source, "examples/app/.direnv/cache"), "utf8")).toBe("personal state\n");
});

test("the executable package verifies independent adoption and includes references without development dependencies", async () => {
  const root = fixture(),
    source = join(root, "source"),
    output = join(root, "artifacts");
  let start = performance.now();
  const mark = (phase: string) => {
    if (process.env.WORKBENCH_PROFILE_PACKAGE_VERIFY === "1")
      console.log(JSON.stringify({ phase, milliseconds: performance.now() - start }));
    start = performance.now();
  };
  const metadata = readFileSync(join(distribution, "package.json"));
  const files = (JSON.parse(metadata.toString()) as { files: string[] }).files;
  for (const path of files.filter((path) => path !== "bundle")) {
    const input = join(distribution, path);
    cpSync(input, join(source, path), {
      recursive: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (candidate) => sourceCheckoutPathIncluded(relative(distribution, candidate)),
    });
  }
  writeFileSync(join(source, "package.json"), metadata);
  const testSource = join(source, "app/test/core/distribution/installations.test.mts");
  mkdirSync(join(testSource, ".."), { recursive: true });
  writeFileSync(testSource, "export const developmentOnly = true;\n");
  copyFileSync(goCountFixture, join(source, "examples/languages/go/count.go"));
  const generated = readdirSync(join(distribution, "bundle"))
    .filter((name) => !name.startsWith("."))
    .map((name) => ({ path: `bundle/${name}`, contents: readFileSync(join(distribution, "bundle", name)) }));
  mark("copy inputs");
  git(source, "init", "--quiet");
  git(source, "add", "--force", ".");
  git(source, "commit", "--quiet", "-m", "Package fixture");
  mark("commit inputs");
  await prepareWorkbenchPackage(source, { output, generated });
  mark("package");
  const packaged = join(output, "workbench");
  const manifest = JSON.parse(readFileSync(join(packaged, "package.json"), "utf8")) as Record<string, unknown>;
  expect(
    readFileSync(join(packaged, "workbench-source-manifest.json")).equals(
      readFileSync(join(distribution, "package.json")),
    ),
    "workbench-source-manifest.json",
  ).toBe(true);
  expect(manifest.devDependencies).toBeUndefined();
  expect(manifest.license).toBe("Apache-2.0");
  expect(readFileSync(join(packaged, "LICENSE")).equals(readFileSync(join(distribution, "LICENSE"))), "LICENSE").toBe(
    true,
  );
  expect(existsSync(join(packaged, "node_modules"))).toBe(false);
  expect(existsSync(join(packaged, "app/src/core/records/records.ts"))).toBe(false);
  expect(existsSync(join(packaged, "app/test/core/distribution/installations.test.mts"))).toBe(false);
  for (const reference of [
    "LICENSE",
    "README.md",
    "docs/records.md",
    "bundle/main.cjs",
    `bundle/${applicationWorkerFile}`,
    "app/resources/verification/CHARTER.md",
    "examples/languages/python/pyproject.toml",
  ])
    expect(readFileSync(join(packaged, reference)).equals(readFileSync(join(distribution, reference))), reference).toBe(
      true,
    );
  // Verification must execute the archive even when the staging directory no longer exists.
  rmSync(packaged, { recursive: true });
  mark("inspect and remove staging");
  const verified = spawnSync(process.execPath, [join(distribution, "scripts/check-release.mjs"), output, source], {
    cwd: distribution,
    env: { ...process.env, WORKBENCH_PROJECT_ROOT: distribution },
    encoding: "utf8",
  });
  mark("execute archive");
  expect(verified.status, verified.stdout + verified.stderr).toBe(0);
  if (process.env.WORKBENCH_PROFILE_PACKAGE_VERIFY === "1") console.log(verified.stdout);
  const artifacts = join(output, "workbench-artifacts");
  const archive = join(artifacts, "workbench.tar.gz");
  writeFileSync(archive, Buffer.concat([readFileSync(archive), Buffer.from("changed archive")]));
  await expect(stageReleaseArchive(archive, readReleaseChecksum(artifacts), root)).rejects.toThrow(
    "release archive checksum mismatch",
  );
  mark("detect tampering");
});

test("executable packaging leaves independent providers and local policy outside the distribution", async () => {
  const root = fixture();
  for (const directory of ["bin", "collections/company", "workbench/.local-collections/company"])
    mkdirSync(join(root, directory), { recursive: true });
  writeFileSync(join(root, "bin/runner.mjs"), "export const fixture = true;\n");
  for (const directory of ["collections/company", "workbench/.local-collections/company"])
    writeFileSync(join(root, directory, "policy.md"), "Independent provider policy.\n");
  const files = (JSON.parse(readFileSync(join(distribution, "package.json"), "utf8")) as { files: string[] }).files;
  expect(files).not.toContain("collections");
  expect(files).not.toContain("workbench");
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "fixture", version: "1", files: ["bin"] }));
  const output = join(root, "dist");
  await prepareWorkbenchPackage(root, { output });
  expect(
    readFileSync(join(output, "workbench/bin/runner.mjs")).equals(readFileSync(join(root, "bin/runner.mjs"))),
    "bin/runner.mjs",
  ).toBe(true);
  for (const directory of ["collections", "workbench"])
    expect(existsSync(join(output, "workbench", directory))).toBe(false);
  expect(readFileSync(join(root, "collections/company/policy.md"), "utf8")).toBe("Independent provider policy.\n");
});
