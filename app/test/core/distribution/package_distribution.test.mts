import { required } from "../../../src/core/runtime/invariants.ts";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { bundleBuildReceipt } from "../../../src/core/distribution/bundle-layout.mts";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { gunzipSync } from "node:zlib";
import tar from "tar-stream";
import { afterEach, expect, test, vi } from "vitest";
import { prepareWorkbenchPackage } from "../../../src/core/artifacts/package.ts";
import {
  archiveInstallationEnvironment,
  launchdNativeHelper,
  readDistributionSource,
} from "../../../src/core/distribution/distribution-identity.ts";
import {
  installArchiveRelease,
  pruneInstalledReleases,
  recoverArchiveRelease,
  updateArchiveRelease,
  type ReleaseActivation,
} from "../../../src/core/distribution/installed-release.ts";
import type { PathOrFileDescriptor } from "fs";
import { publicationTemporaryGlob, stageFile } from "../../../src/core/runtime/file-publication.mjs";

const temporary: string[] = [];
const repository = "https://example.invalid/workbench.git";
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "workbench-package-test-")));
  temporary.push(base);
  const root = join(base, "source");
  for (const path of ["bin", "docs", "references", "tests", "examples"])
    mkdirSync(join(root, path), { recursive: true });
  writeFileSync(join(root, "bin/workbench.mjs"), "#!/usr/bin/env node\nconsole.log('fixture');\n");
  chmodSync(join(root, "bin/workbench.mjs"), 0o755);
  for (const name of ["docs/readme.md", "references/reference.ts", "tests/reference.test.mjs", "examples/example.mjs"])
    writeFileSync(join(root, name), `Reference: ${name}\n`);
  chmodSync(join(root, "docs/readme.md"), 0o640);
  writeFileSync(join(root, "LICENSE"), "Fixture license\n");
  writeFileSync(join(root, ".gitignore"), "docs/ignored.txt\n");
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "@workbench/fixture",
      version: "0.1.0",
      license: "Apache-2.0",
      repository: { type: "git", url: repository },
      files: ["bin", "docs", "references", "tests", "examples", "LICENSE"],
      devDependencies: { absent: "1.0.0" },
      scripts: { unused: "must not execute" },
    }),
  );
  vi.stubEnv("WORKBENCH_RELEASE_OUTPUT", join(base, "output"));
  return { base, root };
}
function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}
function commit(root: string) {
  git(root, "init", "--quiet");
  git(root, "add", ".");
  if (process.platform === "win32") git(root, "update-index", "--chmod=+x", "bin/workbench.mjs");
  git(
    root,
    "-c",
    "user.name=Package test",
    "-c",
    "user.email=package@example.invalid",
    "commit",
    "--quiet",
    "-m",
    "Fixture",
  );
  return git(root, "rev-parse", "HEAD");
}
async function unpack(path: PathOrFileDescriptor) {
  const extract = tar.extract();
  const entries = new Map<string, { header: tar.Header; bytes: Buffer }>();
  extract.on("entry", (header, stream, next) => {
    const chunks: Buffer[] = [];
    stream.on("data", (chunk) => {
      if (!Buffer.isBuffer(chunk)) throw new Error("Expected archive bytes");
      chunks.push(chunk);
    });
    stream.on("end", () => {
      entries.set(header.name, { header, bytes: Buffer.concat(chunks) });
      next();
    });
  });
  await pipeline(Readable.from(gunzipSync(readFileSync(path))), extract);
  return entries;
}

test("the portable archive retains the verified macOS helper as executable alongside portable bundles", async () => {
  const { root } = fixture();
  const source = commit(root);
  const helper = Buffer.from("native helper fixture");
  const script = Buffer.from("portable bundle fixture");
  const built = await prepareWorkbenchPackage(root, {
    generated: [
      { path: launchdNativeHelper, contents: helper, executable: true },
      { path: "bundle/launcher.cjs", contents: script },
    ],
  });
  const files = await unpack(built.archive);
  expect(built.source?.revision).toBe(source);
  expect(files.get(`workbench/${launchdNativeHelper}`)).toMatchObject({ header: { mode: 0o755 }, bytes: helper });
  expect(files.get("workbench/bundle/launcher.cjs")).toMatchObject({ header: { mode: 0o644 }, bytes: script });
});

test.skipIf(process.platform === "win32")(
  "the failing service update retains package permissions under a private umask",
  async () => {
    const { base, root } = fixture();
    const main = Buffer.from("console.log('fixture');");
    const path = "bundle/main.cjs";
    const receipt = { outputs: { [path]: createHash("sha256").update(main).digest("hex") } };
    const built = await prepareWorkbenchPackage(root, {
      generated: [
        { path: launchdNativeHelper, contents: Buffer.from("helper"), executable: true },
        { path, contents: main },
        { path: bundleBuildReceipt, contents: Buffer.from(JSON.stringify(receipt)) },
      ],
    });
    const variant = join(base, "update.tar.gz");
    execFileSync("sh", [
      "-c",
      'umask 077; exec "$@"',
      "sh",
      process.execPath,
      resolve(import.meta.dirname, "../../../../scripts/service-update-fixture.mts"),
      built.archive,
      variant,
      "posix-fail",
    ]);
    const files = await unpack(variant);
    expect(files.get(`workbench/${launchdNativeHelper}`)).toMatchObject({
      header: { mode: 0o755 },
      bytes: Buffer.from("helper"),
    });
    expect(files.get(`workbench/${path}`)?.header.mode).toBe(0o644);
    expect(files.get(`workbench/${path}`)?.bytes.toString()).toContain("process.exit(69)");
  },
);

test("archive installation switches only verified releases and restores the launcher selection when activation fails", async () => {
  const { base, root } = fixture();
  const bin = join(base, "bin");
  writeFileSync(
    join(root, "bin/workbench.mjs"),
    `#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const source = JSON.parse(readFileSync(new URL("../workbench-source.json", import.meta.url)));
console.log(JSON.stringify({
  version: 1, repository: source.repository, revision: source.revision,
  directory: fileURLToPath(new URL("..", import.meta.url)),
  node: { executable: process.execPath, version: process.versions.node }
}));
`,
  );
  const firstRevision = commit(root);
  const first = await prepareWorkbenchPackage(root);
  const firstDigest = createHash("sha256").update(readFileSync(first.archive)).digest("hex");
  writeFileSync(join(root, "docs/readme.md"), "Updated release documentation\n");
  const secondRevision = commit(root);
  vi.stubEnv("WORKBENCH_RELEASE_OUTPUT", join(base, "second-output"));
  const second = await prepareWorkbenchPackage(root);
  const secondDigest = createHash("sha256").update(readFileSync(second.archive)).digest("hex");
  await installArchiveRelease(bin, first.archive, firstDigest);
  const installation = join(bin, ".workbench-installation");
  vi.stubEnv(archiveInstallationEnvironment, installation);
  const entry = join(bin, process.platform === "win32" ? "workbench.cjs" : "workbench");
  const healthyLauncher = readFileSync(entry);
  const selected = () =>
    JSON.parse(
      execFileSync(process.execPath, [entry, "executable", "--json"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ) as {
      revision: string;
      directory: string;
    };
  const initial = selected();
  expect(initial.revision).toBe(firstRevision);
  const activate = ({ select }: ReleaseActivation) => {
    select();
  };
  await expect(
    updateArchiveRelease(initial.directory, { source: second.archive, sha256: firstDigest }, activate),
  ).rejects.toThrow("checksum mismatch");
  await expect(
    updateArchiveRelease(initial.directory, { source: second.archive, sha256: secondDigest }, ({ select }) => {
      select();
      throw new Error("Replacement service did not become ready");
    }),
  ).rejects.toThrow("did not become ready");
  expect(selected().revision).toBe(firstRevision);
  await updateArchiveRelease(initial.directory, { source: second.archive, sha256: secondDigest }, activate);
  const updated = selected();
  expect(updated.revision).toBe(secondRevision);
  const original = join(installation, "releases", firstDigest, "docs/readme.md");
  const clean = readFileSync(original);
  writeFileSync(original, "Changed after installation\n");
  await expect(updateArchiveRelease(updated.directory, "rollback", activate)).rejects.toThrow(
    "differ from their verified receipt",
  );
  expect(selected().revision).toBe(secondRevision);
  writeFileSync(original, clean);
  await updateArchiveRelease(updated.directory, "rollback", activate);
  expect(selected().revision).toBe(firstRevision);

  const service = {
    manager: "systemd" as const,
    scope: "user" as const,
    path: join(base, "workbench.service"),
    digest: "d".repeat(64),
  };
  await expect(
    updateArchiveRelease(initial.directory, { source: second.archive, sha256: secondDigest }, (transition) => {
      transition.begin(service);
      transition.select();
      throw new Error("Interrupted service handoff");
    }),
  ).rejects.toThrow("Interrupted service handoff");
  expect(() => selected()).toThrow("A Workbench update is pending");
  await expect(pruneInstalledReleases(updated.directory)).rejects.toThrow("before removing inactive releases");

  const originalHeader = healthyLauncher.toString().split("\n", 2).join("\n");
  const damaged = Buffer.from(originalHeader + "\nprocess.exit(77);\n");
  writeFileSync(entry, damaged);
  await expect(installArchiveRelease(bin, second.archive, secondDigest, true)).rejects.toThrow(
    "previous verified archive",
  );
  expect(readFileSync(entry)).toEqual(damaged);
  await installArchiveRelease(bin, first.archive, firstDigest, true);
  expect(readFileSync(entry)).toEqual(healthyLauncher);
  const backup = join(
    installation,
    "repair",
    `${basename(entry)}-${createHash("sha256").update(damaged).digest("hex")}`,
  );
  expect(readFileSync(backup)).toEqual(damaged);
  expect(() => selected()).toThrow("A Workbench update is pending");

  // An independent change must leave recovery evidence intact for a later safe retry.
  const selection = join(installation, "active.json");
  const replacement = readFileSync(selection);
  writeFileSync(selection, Buffer.concat([replacement, Buffer.from(" ")]));
  await expect(
    recoverArchiveRelease(() => {
      throw new Error("Recovery should have stopped before launching the service");
    }),
  ).rejects.toThrow("changed independently");
  writeFileSync(selection, replacement);
  const recoveryEntry: unknown = JSON.parse(
    execFileSync(process.execPath, [entry, "update", "--recover"], { encoding: "utf8" }),
  );
  expect(recoveryEntry).toMatchObject({ revision: firstRevision });
  const recovered = await recoverArchiveRelease(async (launcher, restore, registration, previous) => {
    expect(launcher).toBe(entry);
    expect(registration).toEqual(service);
    expect(realpathSync(previous)).toBe(realpathSync(initial.directory));
    await Promise.resolve();
    restore();
  });
  expect(recovered.revision).toBe(firstRevision);
  expect(selected().revision).toBe(firstRevision);
  writeFileSync(entry, "another executable in this directory\n");
  await expect(installArchiveRelease(bin, first.archive, firstDigest, true)).rejects.toThrow(
    "preserving the existing installation entry",
  );
  expect(readFileSync(entry, "utf8")).toBe("another executable in this directory\n");
  unlinkSync(entry);
  await installArchiveRelease(bin, first.archive, firstDigest, true);
  expect(selected().revision).toBe(firstRevision);
  const inactive = join(installation, "releases", secondDigest, "docs/readme.md");
  const inactiveContents = readFileSync(inactive);
  writeFileSync(original, "Damaged active release\n");
  await expect(pruneInstalledReleases(initial.directory)).rejects.toThrow("differ from their verified receipt");
  expect(existsSync(inactive)).toBe(true);
  writeFileSync(original, clean);
  writeFileSync(inactive, "Changed after installation\n");
  await expect(pruneInstalledReleases(initial.directory)).rejects.toThrow("differ from their verified receipt");
  expect(existsSync(inactive)).toBe(true);
  writeFileSync(inactive, inactiveContents);
  await expect(pruneInstalledReleases(initial.directory)).resolves.toBe(1);
  expect(existsSync(inactive)).toBe(false);
  expect(selected().revision).toBe(firstRevision);
  await expect(pruneInstalledReleases(initial.directory)).resolves.toBe(0);
  await expect(updateArchiveRelease(initial.directory, "rollback", activate)).rejects.toThrow(
    "No previous Workbench release",
  );
});

test("a clean source package excludes ignored development JavaScript and retains runnable consumer helpers", async () => {
  const { root } = fixture();
  mkdirSync(join(root, "scripts/maintenance"), { recursive: true });
  for (const [path, contents] of [
    ["scripts/test-coverage.mts", "export const development: boolean = true;\n"],
    ["scripts/test-coverage.mjs", "export const development = true;\n"],
    ["scripts/maintenance/main.mts", "export const maintenance: boolean = true;\n"],
    ["scripts/maintenance/main.mjs", "export const maintenance = true;\n"],
    ["scripts/clean.mts", "export const runtime: boolean = true;\n"],
    ["scripts/clean.mjs", "export const runtime = true;\n"],
  ] as const)
    writeFileSync(join(root, path), contents);
  const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
  metadata.files.push("scripts");
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(
    join(root, ".gitignore"),
    `scripts/test-coverage.mjs\nscripts/maintenance/*.mjs\n${publicationTemporaryGlob}\n`,
  );
  const revision = commit(root);
  const unpublished = stageFile(join(root, "scripts/clean.mjs"), "unpublished replacement");
  try {
    const prepared = await prepareWorkbenchPackage(root);
    expect(readDistributionSource(prepared.directory)).toEqual({ repository, revision });
    const archive = await unpack(prepared.archive);
    for (const path of ["scripts/test-coverage.mjs", "scripts/maintenance/main.mjs"])
      expect(archive.has(`workbench/${path}`)).toBe(false);
    for (const path of [
      "scripts/test-coverage.mts",
      "scripts/maintenance/main.mts",
      "scripts/clean.mts",
      "scripts/clean.mjs",
      "bin/workbench.mjs",
    ])
      expect(archive.get(`workbench/${path}`)?.bytes).toEqual(readFileSync(join(root, path)));
    expect(archive.has(`workbench/scripts/${basename(unpublished.temporary)}`)).toBe(false);
  } finally {
    unpublished.discard();
  }
});

test("a committed package preserves references and modes with a reproducible archive and exact source identity", async () => {
  const { base, root } = fixture();
  if (process.platform !== "win32") symlinkSync("workbench.mjs", join(root, "bin/alias"));
  const revision = commit(root);
  const first = await prepareWorkbenchPackage(root);
  expect(readDistributionSource(first.directory)).toEqual({ repository, revision });
  const metadata = JSON.parse(readFileSync(join(first.directory, "package.json"), "utf8")) as Record<string, unknown>;
  expect(metadata.devDependencies).toBeUndefined();
  expect(metadata.scripts).toBeUndefined();
  expect(metadata.license).toBe("Apache-2.0");
  expect(metadata.workbenchSourceCommittedAt).toBe(
    new Date(git(root, "show", "-s", "--format=%cI", revision)).toISOString(),
  );
  const bytes = readFileSync(first.archive);
  expect(bytes[9]).toBe(255);
  expect(readFileSync(join(base, "output/workbench-artifacts/SHA256SUMS"), "utf8")).toBe(
    `${createHash("sha256").update(bytes).digest("hex")}  workbench.tar.gz\n`,
  );
  const entries = await unpack(first.archive);
  for (const name of ["LICENSE", "references/reference.ts", "tests/reference.test.mjs", "examples/example.mjs"])
    expect(required(entries.get(`workbench/${name}`), "Expected fixture value").bytes).toEqual(
      readFileSync(join(root, name)),
    );
  expect(required(entries.get("workbench/bin/workbench.mjs"), "Expected fixture value").header.mode).toBe(0o755);
  expect(required(entries.get("workbench/docs/readme.md"), "Expected fixture value").header.mode).toBe(0o644);
  if (process.platform !== "win32") {
    expect(required(entries.get("workbench/bin/alias"), "Expected fixture value").header).toMatchObject({
      type: "symlink",
      linkname: "workbench.mjs",
    });
  }
  for (const { header } of entries.values()) {
    expect(required(header.mtime, "Expected fixture value").getTime()).toBe(0);
    expect(header.uid).toBe(0);
    expect(header.gid).toBe(0);
  }
  utimesSync(join(root, "docs/readme.md"), new Date(), new Date());
  if (process.platform !== "win32") {
    chmodSync(join(root, "docs/readme.md"), 0o600);
    chmodSync(join(root, "docs"), 0o700);
  }
  vi.stubEnv("WORKBENCH_RELEASE_OUTPUT", join(base, "again"));
  const second = await prepareWorkbenchPackage(root);
  expect(readFileSync(second.archive)).toEqual(bytes);
});

test("verified source packages receive generated bundles without copying stale local outputs", async () => {
  const { root } = fixture();
  const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
  metadata.files.push("bundle");
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  writeFileSync(join(root, ".gitignore"), "/bundle/\n");
  const revision = commit(root);
  mkdirSync(join(root, "bundle"));
  writeFileSync(join(root, "bundle/main.cjs"), "stale cached output");
  writeFileSync(join(root, "bundle/obsolete.cjs"), "obsolete output");
  const bytes = Buffer.from("module.exports = 42;\n");
  const result = await prepareWorkbenchPackage(root, { generated: [{ path: "bundle/main.cjs", contents: bytes }] });
  expect(result.source).toEqual({ repository, revision });
  const entries = await unpack(result.archive);
  expect(entries.get("workbench/bundle/main.cjs")?.bytes).toEqual(bytes);
  expect(entries.has("workbench/bundle/obsolete.cjs")).toBe(false);
  expect(readFileSync(join(root, "bundle/main.cjs"), "utf8")).toBe("stale cached output");
  await expect(prepareWorkbenchPackage(root, { generated: [{ path: "../outside", contents: bytes }] })).rejects.toThrow(
    /generated package file: unsafe relative path/,
  );
});

test("ignored maintainer emissions do not enter a package from an otherwise clean checkout", async () => {
  const { root } = fixture();
  const metadata = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { files: string[] };
  metadata.files.push("scripts");
  writeFileSync(join(root, "package.json"), JSON.stringify(metadata));
  mkdirSync(join(root, "scripts/maintenance"), { recursive: true });
  writeFileSync(join(root, "scripts/maintenance/adapters.mts"), "export const maintained = true;\n");
  writeFileSync(join(root, ".gitignore"), "scripts/maintenance/*.mjs\n");
  const revision = commit(root);
  writeFileSync(join(root, "scripts/maintenance/adapters.mjs"), "export const generated = true;\n");
  expect(git(root, "status", "--porcelain")).toBe("");
  const result = await prepareWorkbenchPackage(root);
  expect(readDistributionSource(result.directory)?.revision).toBe(revision);
  expect(existsSync(join(result.directory, "scripts/maintenance/adapters.mjs"))).toBe(false);
  expect(readFileSync(join(result.directory, "scripts/maintenance/adapters.mts"), "utf8")).toBe(
    "export const maintained = true;\n",
  );
});

test.each(["uncommitted", "modified", "staged", "untracked"])(
  "%s source produces a usable development package without claiming a commit",
  async (state) => {
    const { root } = fixture();
    if (state !== "uncommitted") commit(root);
    if (state === "modified" || state === "staged") writeFileSync(join(root, "docs/readme.md"), "Changed\n");
    if (state === "staged") git(root, "add", "docs/readme.md");
    if (state === "untracked") writeFileSync(join(root, "new.txt"), "Uncommitted work\n");
    const result = await prepareWorkbenchPackage(root);
    expect(readDistributionSource(result.directory)).toBeUndefined();
    expect((await unpack(result.archive)).has("workbench/workbench-source.json")).toBe(false);
  },
);

test("ignored payload files cannot acquire the surrounding checkout's identity", async () => {
  const { root } = fixture();
  commit(root);
  writeFileSync(join(root, "docs/ignored.txt"), "Untracked contents\n");
  expect(git(root, "status", "--porcelain")).toBe("");
  await expect(prepareWorkbenchPackage(root)).rejects.toThrow(/not a committed file/);
});

test.each(["development", "committed"])("%s packages omit Python build metadata", async (state) => {
  const { root } = fixture();
  writeFileSync(join(root, ".gitignore"), "*.egg-info/\n");
  if (state === "committed") commit(root);
  const metadata = join(root, "examples/python/src/reference.egg-info");
  mkdirSync(metadata, { recursive: true });
  writeFileSync(join(metadata, "PKG-INFO"), "Generated by the Python dependency setup\n");
  const result = await prepareWorkbenchPackage(root);
  const entries = await unpack(result.archive);
  expect([...entries.keys()].some((name) => name.includes(".egg-info"))).toBe(false);
  expect(existsSync(join(result.directory, "examples/python/src/reference.egg-info"))).toBe(false);
  expect(required(entries.get("workbench/references/reference.ts"), "Expected fixture value").bytes).toEqual(
    readFileSync(join(root, "references/reference.ts")),
  );
  expect(Boolean(readDistributionSource(result.directory))).toBe(state === "committed");
});

test("assume-unchanged does not let changed payload bytes acquire a commit identity", async () => {
  const { root } = fixture();
  commit(root);
  git(root, "update-index", "--assume-unchanged", "docs/readme.md");
  writeFileSync(join(root, "docs/readme.md"), "Hidden working-tree change\n");
  expect(git(root, "status", "--porcelain")).toBe("");
  await expect(prepareWorkbenchPackage(root)).rejects.toThrow(/differs from its committed bytes/);
});

test.skipIf(process.platform === "win32")(
  "untracked executable-mode changes fail committed-input verification",
  async () => {
    const { root } = fixture();
    commit(root);
    git(root, "config", "core.filemode", "false");
    chmodSync(join(root, "bin/workbench.mjs"), 0o644);
    expect(git(root, "status", "--porcelain")).toBe("");
    await expect(prepareWorkbenchPackage(root)).rejects.toThrow(/executable mode/);
  },
);

test.skipIf(process.platform === "win32")("escaping links cannot replace a previously prepared package", async () => {
  const { base, root } = fixture();
  const first = await prepareWorkbenchPackage(root);
  const bytes = readFileSync(first.archive);
  writeFileSync(join(base, "outside"), "Outside package\n");
  symlinkSync("../../outside", join(root, "docs/escape"));
  await expect(prepareWorkbenchPackage(root)).rejects.toThrow(/link escapes/);
  expect(existsSync(join(first.directory, "docs/escape"))).toBe(false);
  expect(readFileSync(first.archive)).toEqual(bytes);
});

test.each([
  null,
  [],
  {},
  { schema_version: 2, repository, revision: "a".repeat(40) },
  { schema_version: 1, repository, revision: "main" },
  { schema_version: 1, repository, revision: "a".repeat(40), extra: true },
])("malformed package identity is rejected instead of falling back: %j", (value) => {
  const { root } = fixture();
  writeFileSync(join(root, "workbench-source.json"), JSON.stringify(value));
  expect(() => readDistributionSource(root)).toThrow(/source identity/);
});

test.skipIf(process.platform === "win32")("source identity cannot be redirected through a symbolic link", () => {
  const { base, root } = fixture();
  writeFileSync(join(base, "source.json"), JSON.stringify({ schema_version: 1, repository, revision: "a".repeat(40) }));
  symlinkSync("../source.json", join(root, "workbench-source.json"));
  expect(() => readDistributionSource(root)).toThrow(/source identity/);
});
