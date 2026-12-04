import { materializeDistribution } from "../../../src/core/distribution/runtime-distribution.ts";
import { withExecutionEnvironment } from "../../../src/core/execution/environments/execution-context.ts";
import { afterEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { createSourceSnapshot } from "../../../src/core/execution/snapshots/source-snapshot.mts";
import { stageFile } from "../../../src/core/runtime/file-publication.mjs";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), "workbench-source-capture-test-"));
  temporary.push(parent);
  const source = join(parent, "source");
  mkdirSync(join(source, "app/src/cli"), { recursive: true });
  return { parent, source, destination: join(parent, "snapshot") };
}
const git = (root: string, ...args: string[]) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Source fixture",
      "-c",
      "user.email=source@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=disabled-hooks",
      "-C",
      root,
      ...args,
    ],
    { encoding: "utf8" },
  );

test("a rehearsal uses its materialized distribution for nested image build snapshots", () => {
  const { parent, source, destination } = fixture();
  const original = join(parent, "original");
  for (const root of [original, source]) {
    mkdirSync(join(root, "languages"), { recursive: true });
    mkdirSync(join(root, "bundle"), { recursive: true });
    writeFileSync(join(root, "languages/index.toml"), "");
    writeFileSync(join(root, "bundle/launcher.cjs"), root);
    writeFileSync(join(root, "bundle/.workbench-build.json"), root);
    mkdirSync(join(root, "scripts"));
    writeFileSync(join(root, "scripts/check-pgo.mjs"), root);
  }
  const alias = join(parent, "source-alias");
  symlinkSync(source, alias, process.platform === "win32" ? "junction" : "dir");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", original);
  withExecutionEnvironment({ ...process.env, WORKBENCH_DISTRIBUTION_ROOT: source }, () => {
    expect(materializeDistribution(alias, destination, "")).toBe(destination);
  });
  expect(readFileSync(join(destination, "bundle/launcher.cjs"), "utf8")).toBe(source);
  expect(readFileSync(join(destination, "bundle/.workbench-build.json"), "utf8")).toBe(source);
  expect(readFileSync(join(destination, "scripts/check-pgo.mjs"), "utf8")).toBe(source);
});

test("source capture includes working and new source files without changing the caller's staged contents or refs", async () => {
  const { source, destination } = fixture();
  writeFileSync(join(source, "app/src/cli/main.ts"), 'export const value = "committed";\n');
  writeFileSync(join(source, ".gitignore"), "node_modules\nscripts/test-coverage.mjs\n");
  git(source, "init", "--quiet");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "Fixture");
  writeFileSync(join(source, "app/src/cli/main.ts"), 'export const value = "staged";\n');
  git(source, "add", "app/src/cli/main.ts");
  writeFileSync(join(source, "app/src/cli/main.ts"), 'export const value = "working";\n');
  writeFileSync(join(source, "app/src/new.ts"), "export const added = true;\n");
  mkdirSync(join(source, "scripts"));
  writeFileSync(join(source, "scripts/test-coverage.mts"), "export {};\n");
  writeFileSync(join(source, "scripts/test-coverage.mjs"), "generated helper must not be borrowed");
  const before = git(source, "ls-files", "--stage", "-z"),
    head = git(source, "rev-parse", "HEAD");
  const candidate = stageFile(join(source, "app/src/cli/main.ts"), "unpublished source");
  const snapshot = await createSourceSnapshot({
    source,
    destination,
    environment: process.env,
    signal: new AbortController().signal,
  });
  expect(snapshot.tree).toMatch(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
  expect(readFileSync(join(destination, "app/src/cli/main.ts"), "utf8")).toBe('export const value = "working";\n');
  expect(readFileSync(join(destination, "app/src/new.ts"), "utf8")).toBe("export const added = true;\n");
  expect(existsSync(join(destination, "scripts/test-coverage.mjs"))).toBe(false);
  expect(git(destination, "status", "--porcelain").trim()).toBe("");
  expect(git(source, "ls-files", "--stage", "-z")).toBe(before);
  expect(git(source, "rev-parse", "HEAD")).toBe(head);
  expect(git(source, "show", ":app/src/cli/main.ts")).toContain('"staged"');
  expect(existsSync(join(destination, relative(source, candidate.temporary)))).toBe(false);
  candidate.discard();
});

test("already materialized source can be captured without original Git metadata or generated installations", async () => {
  const { source, destination } = fixture();
  writeFileSync(join(source, "app/src/cli/main.ts"), "export {};\n");
  mkdirSync(join(source, "node_modules"));
  writeFileSync(join(source, "node_modules/dependency"), "installation");
  await createSourceSnapshot({ source, destination, environment: process.env, signal: new AbortController().signal });
  expect(readFileSync(join(destination, "app/src/cli/main.ts"), "utf8")).toBe("export {};\n");
  expect(existsSync(join(destination, "node_modules"))).toBe(false);
});

test("a committed rehearsal keeps the selected revision even when the source checkout is dirty", async () => {
  const { source, destination } = fixture();
  const path = "app/src/cli/main.ts";
  writeFileSync(join(source, path), "export const version = 1;\n");
  writeFileSync(join(source, ".gitattributes"), "*.ts text eol=crlf\n");
  git(source, "init", "--quiet");
  git(source, "add", ".");
  git(source, "commit", "--quiet", "-m", "Fixture");
  const revision = git(source, "rev-parse", "HEAD").trim();
  rmSync(join(source, path));
  writeFileSync(join(source, "app/src/new.ts"), "export {};\n");
  await createSourceSnapshot({
    source,
    destination,
    revision,
    environment: process.env,
    signal: new AbortController().signal,
  });
  expect(readFileSync(join(destination, path), "utf8")).toBe("export const version = 1;\n");
  expect(existsSync(join(destination, "app/src/new.ts"))).toBe(false);
});

test("capture rejects an existing destination and removes owned partial output after cancellation", async () => {
  const { source, destination } = fixture();
  writeFileSync(join(source, "app/src/cli/main.ts"), "export {};\n");
  mkdirSync(destination);
  writeFileSync(join(destination, "user-work"), "preserve");
  await expect(
    createSourceSnapshot({ source, destination, environment: process.env, signal: new AbortController().signal }),
  ).rejects.toThrow();
  expect(readFileSync(join(destination, "user-work"), "utf8")).toBe("preserve");
  const cancelled = new AbortController();
  cancelled.abort();
  const output = destination + "-cancelled";
  await expect(
    createSourceSnapshot({ source, destination: output, environment: process.env, signal: cancelled.signal }),
  ).rejects.toThrow();
  expect(existsSync(output)).toBe(false);
});

test("rehearsal distribution includes the demo and isolates writable copies", () => {
  const { parent, source, destination } = fixture();
  const project = join(parent, "consumer");
  mkdirSync(project);
  mkdirSync(destination);
  mkdirSync(join(destination, ".git"));
  mkdirSync(join(source, "demo"));
  mkdirSync(join(source, "app/src/node_modules"));
  writeFileSync(join(source, "package.json"), JSON.stringify({ files: ["demo", "app/src"] }));
  writeFileSync(join(source, "demo/fixture"), "original");
  writeFileSync(join(source, "app/src/node_modules/unwanted"), "excluded");
  const copy = materializeDistribution(project, destination, source);
  expect(readFileSync(join(copy, "demo/fixture"), "utf8")).toBe("original");
  expect(existsSync(join(copy, "app/src/node_modules"))).toBe(false);
  writeFileSync(join(copy, "demo/fixture"), "changed");
  expect(readFileSync(join(source, "demo/fixture"), "utf8")).toBe("original");
});
