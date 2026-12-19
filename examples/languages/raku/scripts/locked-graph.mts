import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const launcher = resolve(process.argv[2] ?? "");
assert.ok(process.argv[2], "Specify the Workbench launcher");
const scratch = mkdtempSync(join(tmpdir(), "raku-lock-"));
const project = join(scratch, "consumer");
const inputs = join(scratch, "inputs");
const cache = join(scratch, "cache");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  WORKBENCH_PROJECT_ROOT: resolve(dirname(launcher), ".."),
  WORKBENCH_CHECK_INPUTS: inputs,
  WORKBENCH_CHECK_SCOPED: "0",
  WORKBENCH_CACHE_HOME: cache,
};
delete env.WORKBENCH_CHECK_PREPARED_RAKU;
delete env.WORKBENCH_RAKU_RUNTIME;
const write = (file: string, contents: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
};
const sha256 = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const metadata = (name: string, depends: string[] = []) => ({
  name,
  version: "1.0.0",
  auth: "zef:workbench-fixture",
  api: "",
  depends,
});

try {
  write(
    join(project, "META6.json"),
    JSON.stringify({
      ...metadata("FixtureApp", ["FixtureMiddle"]),
      "test-depends": ["Test", "NativeCall::Types", "Pod::To::Text"],
    }),
  );
  write(join(project, "t/count.rakutest"), "use Test; use FixtureMiddle; is total(), 3; done-testing;\n");
  const archives = [
    { name: "FixtureLeaf", depends: [], module: "unit module FixtureLeaf; sub leaf() is export { 2 }" },
    {
      name: "FixtureMiddle",
      depends: ["FixtureLeaf"],
      module: "unit module FixtureMiddle; use FixtureLeaf; sub total() is export { leaf() + 1 }",
    },
  ].map(({ name, depends, module }) => {
    const source = join(scratch, name);
    const provides = { [name]: `lib/${name}.rakumod` };
    write(join(source, "META6.json"), JSON.stringify({ ...metadata(name, depends), provides }));
    write(join(source, `lib/${name}.rakumod`), module + "\n");
    const destination = `raku/${name}.tar.gz`;
    const archive = join(inputs, destination);
    mkdirSync(dirname(archive), { recursive: true });
    execFileSync("tar", ["-czf", archive, "-C", scratch, name]);
    return { ...metadata(name), url: `https://example.invalid/${name}.tar.gz`, sha256: sha256(archive), destination };
  });
  const lock = {
    schema_version: 1,
    distributions: archives.map(({ name, version, auth, api, url, sha256 }) => ({
      name,
      version,
      auth,
      api,
      url,
      sha256,
      authentication_unavailable: { reason: "Locally generated test fixture", source: "https://example.invalid/" },
    })),
  };
  write(join(project, "raku.lock.json"), JSON.stringify(lock));
  write(
    join(inputs, "manifest.json"),
    JSON.stringify({
      schema_version: 1,
      source_hashes: Object.fromEntries(
        ["META6.json", "raku.lock.json"].map((file) => [file, sha256(join(project, file))]),
      ),
      inputs: archives.map(({ url, sha256, destination }) => ({
        url,
        destination,
        hash: "sha256-" + Buffer.from(sha256, "hex").toString("base64"),
      })),
    }),
  );
  const run = (cwd: string, operation: string, overrides: NodeJS.ProcessEnv = {}) => {
    const result = spawnSync(process.execPath, [launcher, "raku-check-exec", "--", operation], {
      cwd,
      env: { ...env, ...overrides },
      encoding: "utf8",
    });
    if (result.error) throw result.error;
    return result;
  };
  const cold = run(project, "prepare");
  assert.equal(cold.status, 0, cold.stderr);
  const relocated = join(scratch, "moved consumer");
  renameSync(project, relocated);
  const warm = run(relocated, "prepare");
  assert.equal(warm.status, 0, warm.stderr);
  const tests = run(relocated, "test");
  assert.equal(tests.status, 0, tests.stderr);
  const installations = join(cache, "package-managers", "raku");
  const [identity, ...extra] = readdirSync(installations).filter((name) => /^[a-f0-9]{64}$/.test(name));
  assert.ok(identity && extra.length === 0, "Warm preparation must reuse the original installation");
  const prepared = join(installations, identity);
  const mismatch = run(relocated, "test", {
    WORKBENCH_CHECK_SCOPED: "1",
    WORKBENCH_RAKU_RUNTIME: "a".repeat(64),
    WORKBENCH_CHECK_PREPARED_RAKU: prepared,
  });
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /dependencies need preparation/);
  const [firstArchive] = archives;
  assert.ok(firstArchive, "The fixture must provide a locked archive");
  write(join(inputs, firstArchive.destination), "altered archive");
  const corrupt = run(relocated, "prepare", { WORKBENCH_CACHE_HOME: join(scratch, "fresh cache") });
  assert.notEqual(corrupt.status, 0);
  assert.match(corrupt.stderr, /integrity verification failed/);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
