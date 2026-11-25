import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { git } from "../../fixtures/adoption.mjs";
import { snapshotCIProject } from "../../../src/core/execution/ci/ci-workspace.ts";
import { collectionWorkflowFixtures } from "../../fixtures/collection-workflow.mjs";

const { prepare } = collectionWorkflowFixtures();

test("a CI snapshot carries configuration and adopted text without a collection checkout", async () => {
  const { root, scratch, source } = await prepare();
  git(root, "add", ".");
  git(root, "commit", "-qm", "Pin the fixture collection");
  const snapshot = join(scratch, "snapshot");
  await snapshotCIProject(root, snapshot);
  expect(git(snapshot, "ls-files", "--stage")).not.toContain("160000 ");
  expect(existsSync(join(snapshot, ".gitmodules"))).toBe(false);
  expect(existsSync(join(snapshot, "workbench/collections/company/decisions/ADR-00.md"))).toBe(true);
  expect(readFileSync(join(snapshot, "workbench/config.toml"), "utf8")).toContain(source.commit);
});
