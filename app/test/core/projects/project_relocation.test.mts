import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { registerConsumingProject, relocateConsumingProject } from "../../../src/core/projects/project-registration.ts";
import { recordTaskImplementation, taskImplementationPath } from "../../../src/core/tasks/task-implementations.ts";
import { taskDecisionPath } from "../../../src/core/tasks/task-decisions.ts";
import { changeTaskQueue, taskQueuePath } from "../../../src/core/tasks/task-queue.ts";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { DocumentReviewStore, documentReviewKey } from "../../../src/core/review/document-reviews.ts";
import { git } from "../../fixtures/adoption.mjs";
import { webFixture } from "../../fixtures/web.mjs";
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("relocation retains local state and a fresh clone at the old path starts with separate stores", async () => {
  const root = webFixture(),
    state = mkdtempSync(join(tmpdir(), "workbench-relocation-")),
    moved = root + "-moved";
  roots.push(root, moved, state);
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(
    join(root, "workbench/tasks/TSK-00.md"),
    "---\nstatus: Approved\n---\n\n# TSK-0: Deliver work\n\n## Overview\n\nDeliver useful behavior.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Approved plan");
  await registerConsumingProject(root);
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-0"] });
  recordTaskImplementation(root, readTaskGraph(root).require("demo:TSK-0"), "Verified behavior.");
  const queue = taskQueuePath(root);
  const decisions = taskDecisionPath(root);
  const implementation = taskImplementationPath(root);
  if (!implementation) throw new Error("Missing evidence catalogue");
  const original = readFileSync(implementation, "utf8");
  const review = {
    unit: "working:main",
    target: "workbench/tasks/TSK-00.md",
    title: "Deliver work",
    scope: "demo",
    collection: "",
    location: "/records/demo:TSK-0",
    contents: "The draft for the original checkout.",
    seen: 100,
  };
  const draft = new DocumentReviewStore(root).begin(review);
  const key = documentReviewKey(review);
  renameSync(root, moved);
  await relocateConsumingProject(root, moved);
  expect(taskQueuePath(moved)).toBe(queue);
  expect(taskDecisionPath(moved)).toBe(decisions);
  expect(taskImplementationPath(moved)).toBe(implementation);
  expect(readFileSync(implementation, "utf8")).toBe(original);
  expect(new DocumentReviewStore(moved).draft(key)).toEqual(draft);

  git(moved, "clone", "-q", ".", root);
  await registerConsumingProject(root);
  expect(taskQueuePath(root)).not.toBe(queue);
  expect(taskDecisionPath(root)).not.toBe(decisions);
  expect(taskImplementationPath(root)).not.toBe(implementation);
  expect(new DocumentReviewStore(root).draft(key)).toBeUndefined();
});
