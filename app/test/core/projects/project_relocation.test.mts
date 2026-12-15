import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { registerConsumingProject } from "../../../src/core/projects/project-registration.ts";
import { inspectProjectRelocation, relocateConsumingProject } from "../../../src/core/projects/project-relocation.ts";
import { registeredProjects } from "../../../src/core/projects/project-registry.ts";
import { recordTaskImplementation, taskImplementationPath } from "../../../src/core/tasks/task-implementations.ts";
import { taskDecisionPath } from "../../../src/core/tasks/task-decisions.ts";
import { changeTaskQueue, taskQueuePath } from "../../../src/core/tasks/task-queue.ts";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { DocumentReviewStore, documentReviewKey } from "../../../src/core/review/document-reviews.ts";
import { git } from "../../fixtures/adoption.mjs";
import { recordProject } from "../../fixtures/record-project.mjs";
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("relocation retains local state and a fresh clone at the old path starts with separate stores", async () => {
  const root = recordProject(),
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
  await relocateConsumingProject(root, moved, inspectProjectRelocation(root, moved).digest);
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

test("relocation selects a saved name, path, or ID and binds confirmation to the destination", async () => {
  const root = recordProject(),
    state = mkdtempSync(join(tmpdir(), "workbench-relocation-")),
    moved = root + "-moved";
  roots.push(root, state, moved);
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
  await registerConsumingProject(root);
  const [registration] = registeredProjects();
  if (!registration) throw new Error("Missing test registration");
  renameSync(root, moved);
  const plan = inspectProjectRelocation("demo", moved);
  expect(inspectProjectRelocation(root, moved)).toEqual(plan);
  expect(inspectProjectRelocation(registration.id, moved)).toEqual(plan);
  expect(plan).toMatchObject({ previous: root, destination: moved, oldScope: "demo", newScope: "demo" });
  git(moved, "commit", "--allow-empty", "-qm", "Change the current revision");
  await expect(relocateConsumingProject("demo", moved, plan.digest)).rejects.toThrow(/preview is stale/);
  expect(registeredProjects().map(({ path }) => path)).toEqual([root]);
  await relocateConsumingProject(registration.id, moved, inspectProjectRelocation(root, moved).digest);
  expect(registeredProjects()).toMatchObject([{ id: registration.id, path: moved }]);
});

test("checkout markers distinguish registered clones of the same revision", async () => {
  const root = recordProject(),
    state = mkdtempSync(join(tmpdir(), "workbench-relocation-")),
    clone = root + "-clone",
    moved = root + "-moved",
    wrong = clone + "-moved";
  roots.push(root, state, clone, moved, wrong);
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
  git(root, "clone", "-q", ".", clone);
  await registerConsumingProject(root);
  const [first] = registeredProjects();
  if (!first) throw new Error("Missing first registration");
  renameSync(root, moved);
  expect(() => inspectProjectRelocation(root, clone)).toThrow(/no checkout registration marker/);

  await registerConsumingProject(clone);
  const other = registeredProjects().find(({ path }) => path === clone);
  if (!other) throw new Error("Missing clone registration");
  expect(() => inspectProjectRelocation("demo", moved)).toThrow(new RegExp(first.id + "[\\s\\S]+" + other.id));
  expect(() => inspectProjectRelocation(first.id, clone)).toThrow(/already has its own registration/);
  renameSync(clone, wrong);
  expect(() => inspectProjectRelocation(first.id, wrong)).toThrow(/different checkout registration/);
  expect(() => inspectProjectRelocation(other.id, moved)).toThrow(/different checkout registration/);
  expect(registeredProjects().map(({ id }) => id)).toEqual([first.id, other.id]);
});
