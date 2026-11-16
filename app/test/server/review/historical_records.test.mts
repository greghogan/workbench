import { expect, test } from "vitest";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { historicalRecords } from "../../../src/server/review/historical-records.ts";
import { git } from "../../fixtures/adoption.mjs";
import { webServers } from "../../fixtures/web.mjs";

const fixtures = webServers();

test("historical inventories share record metadata only when the blob and scope still match", () => {
  const root = fixtures.project();
  const decision = join(root, "workbench/decisions/ADR-00.md");
  const charter = join(root, "workbench/CHARTER.md");
  const capture = () => historicalRecords(root, git(root, "rev-parse", "HEAD")).references;
  const previous = capture();
  const other = fixtures.project();
  historicalRecords(other, git(other, "rev-parse", "HEAD"));
  writeFileSync(decision, "# ADR-0: Edited decision\n");
  git(root, "commit", "-qam", "Edit the decision");
  const edited = capture();
  expect(edited.path(charter)).toBe(previous.path(charter));
  expect(edited.path(decision)).toMatchObject({ id: "demo:ADR-0", title: "ADR-0: Edited decision" });
  expect(previous.path(decision)?.title).toBe("ADR-0: Files");

  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="renamed"\npath="."\n');
  git(root, "commit", "-qam", "Rename the owning project scope");
  const renamed = capture();
  expect(renamed.path(decision)).toMatchObject({ id: "renamed:ADR-0", scope: "renamed" });
  expect(renamed.path(charter)).toMatchObject({ id: "renamed:CHARTER", scope: "renamed" });
  expect(edited.path(decision)?.id).toBe("demo:ADR-0");
});
