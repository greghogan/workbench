import { collectionSnapshot, collectionOriginals } from "../../../src/core/collections/collection-snapshots.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { approveReview } from "../../../src/core/review/review-approval.js";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { consumer, provider, distribution, git } from "../../fixtures/adoption.mjs";
import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { readConfig } from "../../../src/core/projects/project-configuration.ts";
import { snapshotCIProject } from "../../../src/core/execution/ci/ci-workspace.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a consumer adopts, commits, clones offline, fetches, and reconciles a collection", async () => {
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const root = await consumer(),
    scratch = mkdtempSync(join(tmpdir(), "workbench-collection-workflow-"));
  temporary.push(root, scratch);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(scratch, "test-cache"));
  setConfiguration(root, "checks.allow_empty", "true");
  const source = provider(root, "company", "1", ["First rule.\n\nMiddle rule.\n\nLast rule."]);
  const environment = { ...process.env, PATH: [join(distribution, "bin"), process.env.PATH ?? ""].join(delimiter) };
  const invoke = (cwd: string, command: string, args: readonly string[]) =>
    spawnSync(command, args, { cwd, env: environment, encoding: "utf8" });
  const cli = (cwd: string, ...args: string[]) => {
    const result = invoke(cwd, process.execPath, [join(distribution, "bin/workbench.mjs"), ...args]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    return result.stdout;
  };
  const approve = (cwd: string) => {
    const digest = /Review digest: ([a-f0-9]{64})/.exec(cli(cwd, "review"))?.[1];
    expect(digest).toBeTruthy();
    approveReview(cwd, required(digest, "Fixture value digest"), true);
  };
  const gate = (cwd: string) => invoke(cwd, "git", ["hook", "run", "pre-commit"]);
  cli(root, "init", "--hooks", "--id", "consumer", "--no-workbench-collection");
  cli(root, "collection", "install", source.directory, "--commit", source.commit, "--sha256", source.pin.sha256);
  cli(root, "sync");
  cli(root, "validate");
  expect(git(root, "ls-files", "--stage")).toBe("");
  git(root, "add", ".");
  approve(root);
  const staged = gate(root);
  expect(staged.status, staged.stdout + staged.stderr).toBe(0);
  git(root, "commit", "-qm", "Adopt collection fixture");
  expect(git(root, "status", "--porcelain")).toBe("");

  const clone = join(scratch, "clone");
  git(root, "clone", "--quiet", "--no-local", "--no-recurse-submodules", root, clone);
  const pin = required(
    required(readConfig(clone).collections, "Expected fixture value: readConfig(clone).collections").sources,
    "Expected fixture value: readConfig(clone).collections.sources",
  )[0];
  cli(clone, "project", "add", clone);
  const cache = collectionSnapshot(source.pin.sha256);
  expect(collectionOriginals(required(pin, "Missing collection pin")).pin.revision).toBe(source.pin.revision);
  rmSync(cache, { recursive: true });
  expect(() => collectionOriginals(required(pin, "Missing collection pin"))).toThrow(/fetch/);
  const context = readFileSync(join(clone, "AGENTS.md"));
  const hidden = join(root, ".git/provider-fixtures/unavailable");
  renameSync(source.directory, hidden);
  try {
    cli(clone, "sync");
    cli(clone, "validate");
    expect(readFileSync(join(clone, "AGENTS.md"))).toEqual(context);
    expect(git(clone, "status", "--porcelain")).toBe("");
  } finally {
    renameSync(hidden, source.directory);
  }
  cli(clone, "collection", "fetch", "company");
  expect(JSON.parse(cli(clone, "collection", "changes", "company"))).toEqual([]);
  const policy = join(clone, "workbench/collections/company/decisions/ADR-00.md");
  writeFileSync(policy, readFileSync(policy, "utf8").replace("First rule.", "Project first rule."));
  const next = provider(root, "company", "2", ["First rule.\n\nMiddle rule.\n\nUpdated last rule."]);
  const index = git(clone, "write-tree");
  cli(clone, "collection", "update", "company", next.directory, "--commit", next.commit, "--sha256", next.pin.sha256);
  expect(git(clone, "write-tree")).toBe(index);
  expect(readFileSync(policy, "utf8")).toContain("Project first rule.");
  expect(readFileSync(policy, "utf8")).toContain("Updated last rule.");
  cli(clone, "sync");
  cli(clone, "validate");
  git(clone, "add", ".");
  git(clone, "commit", "-qm", "Reconcile collection fixture");
  expect(git(clone, "ls-files", "--stage")).not.toContain("160000 ");
  const snapshot = join(scratch, "snapshot");
  await snapshotCIProject(clone, snapshot);
  expect(existsSync(join(snapshot, ".gitmodules"))).toBe(false);
});
