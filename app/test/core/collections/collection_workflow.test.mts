import { collectionSnapshot, collectionOriginals } from "../../../src/core/collections/collection-snapshots.ts";
import { reviewStagedFixture } from "../../fixtures/review-units.mts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { provider, git } from "../../fixtures/adoption.mjs";
import { readConfig } from "../../../src/core/projects/project-configuration.ts";

import { collectionWorkflowFixtures } from "../../fixtures/collection-workflow.mjs";
import { validate } from "../../../src/core/records/validation.ts";

const { prepare } = collectionWorkflowFixtures();

test("a consumer adopts, clones offline, fetches, and reconciles a collection", async () => {
  const { root, scratch, source, cli, approve, gate } = await prepare();
  expect(git(root, "ls-files", "--stage")).toBe("");
  git(root, "add", ".");
  approve(root);
  reviewStagedFixture(root);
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
  // A clone of the project can reuse the original without its own submodule or a network fetch.
  expect(collectionOriginals(required(pin, "Fixture value pin")).pin.revision).toBe(source.pin.revision);
  rmSync(cache, { recursive: true });
  expect(() => collectionOriginals(required(pin, "Fixture value pin"))).toThrow(/fetch/);
  const context = readFileSync(join(clone, "AGENTS.md"));
  const hidden = join(root, ".git/provider-fixtures/unavailable");
  renameSync(source.directory, hidden);
  try {
    cli(clone, "sync");
    await validate(clone);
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
  await validate(clone);
  git(clone, "add", ".");
  reviewStagedFixture(clone);
  git(clone, "commit", "-qm", "Reconcile collection fixture");
  expect(git(clone, "ls-files", "--stage")).not.toContain("160000 ");
  expect(existsSync(join(clone, ".gitmodules"))).toBe(false);
});

test("updating a collection preserves unrelated submodules and staged work", async () => {
  const { root, source, cli } = await prepare();
  const modules = '[submodule "unrelated"]\n  path = vendor/lib\n  url = https://example.org/lib.git\n';
  writeFileSync(join(root, ".gitmodules"), modules);
  writeFileSync(join(root, "unrelated.txt"), "staged work\n");
  git(root, "add", "unrelated.txt");
  const index = git(root, "write-tree");
  cli(root, "collection", "update", "company", source.directory, "--commit", source.commit);
  expect(readFileSync(join(root, ".gitmodules"), "utf8")).toBe(modules);
  expect(git(root, "write-tree")).toBe(index);
  expect(git(root, "show", ":unrelated.txt")).toBe("staged work");
  expect(existsSync(join(root, ".workbench/collections/alpha"))).toBe(false);
});
