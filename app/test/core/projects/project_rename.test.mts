import { spawnSync } from "node:child_process";
import { required } from "../../../src/core/runtime/invariants.ts";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import {
  inspectProjectRename,
  recoverProjectRename,
  renameProjectScope,
} from "../../../src/core/projects/project-rename.ts";
import { registerConsumingProject } from "../../../src/core/projects/project-registration.ts";
import * as relocation from "../../../src/core/projects/project-relocation.ts";
import {
  canonicalProject,
  projectIdentity,
  projectRegistration,
  registeredProjects,
} from "../../../src/core/projects/project-registry.ts";
import { changeTaskQueue, readTaskQueue } from "../../../src/core/tasks/task-queue.ts";
import { readProjects } from "../../../src/core/projects/project-configuration.ts";
import { readTaskDecisionHistory } from "../../../src/core/tasks/task-decisions.ts";
import { changeTaskStatus } from "../../../src/core/tasks/task-service.ts";
import { checkSerializedTaskHistory } from "../../../src/core/git/serialized-tasks.ts";
import { treeTasks } from "../../../src/core/tasks/task-snapshot.ts";
import {
  AgentReviewKind,
  validateAgentReviewState,
  pendingTaskAssociation,
  receiptPath,
  checkAgentPublication,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
} from "../../../src/core/review/agent-review.ts";
import {
  approvePlanDraft,
  configurePlanning,
  savePlanDraft,
} from "../../../src/core/tasks/planning/planning-operations.ts";
import { checkpointPlans } from "../../../src/core/tasks/planning/planning-checkpoint.ts";
import { readPlans } from "../../../src/core/tasks/planning/planning-store.ts";
import { planIdentity, planningPaths } from "../../../src/core/tasks/planning/plan-model.ts";
import { deletePlan, planDeletion } from "../../../src/core/tasks/planning/plan-disposition.ts";
import { renamePlan } from "../../../src/core/tasks/planning/plan-rename.ts";
import { startPlan } from "../../../src/core/tasks/planning/plan-transfer.ts";
import { DocumentReviewStore, documentReviewKey, reviewHash } from "../../../src/core/review/document-reviews.ts";
import { distribution, git } from "../../fixtures/adoption.mjs";
import { recordProject } from "../../fixtures/record-project.mjs";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});

async function fixture(extra = "") {
  const root = recordProject(undefined, extra);
  const state = mkdtempSync(join(tmpdir(), "scope-rename-state-"));
  roots.push(root, state);
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  await registerConsumingProject(root);
  mkdirSync(join(root, "workbench/tasks"));
  return root;
}

function writeTask(root: string, id: number, content = "", status = "Approved") {
  const path = `workbench/tasks/TSK-0${String(id)}.md`;
  writeFileSync(
    join(root, path),
    `---\nstatus: ${status}\n---\n\n# TSK-${String(id)}: Deliver useful behavior\n\n${content}\n`,
  );
  return path;
}

function commit(root: string, message: string) {
  git(root, "add", ".");
  git(root, "commit", "-qm", message);
  return git(root, "rev-parse", "HEAD");
}

function preservePending(root: string, task: string) {
  writeFileSync(
    receiptPath(root),
    JSON.stringify({
      version: 3,
      reviews: [],
      pending: [{ scope: git(root, "symbolic-ref", "HEAD"), tip: git(root, "rev-parse", "HEAD"), tasks: [task] }],
    }),
  );
  validateAgentReviewState(root);
}

test("moves and renames a registered checkout, its task, saved plans, and reading baseline while preserving the index", async () => {
  const root = await fixture(),
    moved = root + "-moved",
    record = writeTask(
      root,
      0,
      "Refer to demo:adr-0 and leave demo prose alone. See https://example.invalid/?record=demo:ADR-0.",
    ),
    decision = "workbench/decisions/ADR-00.md";
  roots.push(moved);
  const id = projectIdentity(root);
  commit(root, "Add task");
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-0"] });
  preservePending(root, "demo:TSK-0");
  configurePlanning(root, { branch: "planning", auto_prune: false });
  const name = planIdentity("demo", "follow-up");
  savePlanDraft(root, name, "---\nstatus: Planned\n---\n\n# Follow-up\n\nSee demo:TSK-0.\n");
  checkpointPlans(root, [name]);
  const prior = readFileSync(join(root, record), "utf8");
  const version = {
    unit: "working:" + git(root, "symbolic-ref", "--short", "HEAD"),
    target: record,
    title: "Deliver useful behavior",
    scope: "demo",
    collection: "",
    location: "/records/demo:TSK-0?scope=demo",
    contents: prior,
    seen: Date.now(),
  };
  const reviews = new DocumentReviewStore(root);
  const draft = reviews.begin(version, undefined, [{ text: "Review the referenced ADR.", version: reviewHash(prior) }]);
  expect(draft.version.scope).toBe("demo");
  writeFileSync(
    join(root, decision),
    readFileSync(join(root, decision), "utf8") + "\nA staged edit refers to demo:TSK-0.\n",
  );
  git(root, "add", decision);
  const index = git(root, "ls-files", "--stage");
  renameSync(root, moved);

  const plan = inspectProjectRename(moved, "demo", "renamed", id);
  expect(plan).toMatchObject({
    previous: root,
    destination: moved,
    staged: [decision],
  });
  expect(plan.files).toContain(record);
  await renameProjectScope(moved, "demo", "renamed", plan.digest, id);
  expect(projectIdentity(moved)).toBe(id);
  expect(registeredProjects()).toMatchObject([{ id, path: moved, name: "renamed" }]);
  expect(git(moved, "ls-files", "--stage")).toBe(index);
  expect(readProjects(moved)[0]?.id).toBe("renamed");
  const contents = readFileSync(join(moved, record), "utf8");
  expect(contents).toContain("renamed:adr-0 and leave demo prose alone");
  expect(contents).toContain("https://example.invalid/?record=demo:ADR-0");
  expect(readTaskQueue(moved).entries[0]?.reference).toBe("renamed:TSK-0");
  expect(pendingTaskAssociation(moved).tasks).toEqual(["renamed:TSK-0"]);
  const [saved] = readPlans(moved);
  expect(saved?.reference).toBe("renamed:plan/follow-up");
  expect(saved?.contents).toContain("renamed:TSK-0");
  expect(new DocumentReviewStore(moved).draft(documentReviewKey(version))?.version).toMatchObject({
    scope: "renamed",
    location: "/records/renamed:TSK-0?scope=renamed",
    contents: prior,
  });
  await expect(recoverProjectRename(moved)).resolves.toBe(false);
});

test("repairs a scope with only decisions after a manual correction", async () => {
  const root = await fixture();
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="renamed"\npath="."\n');
  const corrected = commit(root, "Correct the scope before creating tasks");
  const plan = inspectProjectRename(root, "demo", "renamed");
  expect(plan).toMatchObject({ repair: true, files: [], plans: [] });
  await renameProjectScope(root, "demo", "renamed", plan.digest);
  expect(git(root, "rev-parse", "HEAD")).toBe(corrected);
  expect(registeredProjects()).toMatchObject([{ name: "renamed" }]);
});

test("verifies a previous ID for an already corrected project and repairs pending publication associations", async () => {
  const root = await fixture("[review]\nchanges=false\ntasks=true\ntask_approvals=true\n");
  const base = git(root, "rev-parse", "HEAD");
  writeTask(root, 0, "Retained delivery.", "Planned");
  changeTaskStatus(root, "demo:TSK-0", "Approved", undefined, true);
  const approved = commit(root, "Approve the work");
  preservePending(root, "demo:TSK-0");
  const selection = { base, commit: approved, tasks: ["demo:TSK-0"] };
  const review = proposedAgentReview(root, AgentReviewKind.Task, selection);
  recordAgentReview(root, AgentReviewKind.Task, selection, {
    expected: reviewIdentity(review),
    summary: "Reviewed the exact old scope's task.",
    verification: "Verified the original receipt stays attached to this task's bytes.",
  });
  const config = join(root, "workbench/projects.toml");
  writeFileSync(config, '[[project]]\nid="renamed"\npath="."\n');
  const corrected = commit(root, "Correct project scope");
  const plan = inspectProjectRename(root, "demo", "renamed");
  expect(plan).toMatchObject({ repair: true, files: [] });
  await renameProjectScope(root, "demo", "renamed", plan.digest);
  expect(git(root, "rev-parse", "HEAD")).toBe(corrected);
  expect(git(root, "status", "--porcelain")).toBe("");
  expect(pendingTaskAssociation(root).tasks).toEqual(["renamed:TSK-0"]);
  expect(readTaskDecisionHistory(root).map(({ reference }) => reference)).toEqual(["demo:TSK-0", "renamed:TSK-0"]);
  expect(() => {
    checkAgentPublication(root, corrected, approved);
  }).toThrow(/^renamed:TSK-0: human acceptance is required before publishing implementation\.$/);
  expect(() => inspectProjectRename(root, "unknown", "renamed")).toThrow(/Retained history/);
});

test("recovery resumes a moved registration and preserves a conflicting file edit", async () => {
  const root = await fixture();
  const moved = root + "-moved";
  roots.push(moved);
  const id = projectIdentity(root);
  const record = writeTask(root, 0, "Refer to demo:ADR-0.");
  commit(root, "Retain task before relocation");
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-0"] });
  const original = readFileSync(join(root, record), "utf8");
  renameSync(root, moved);
  const plan = inspectProjectRename(moved, "demo", "renamed", id);
  const relocate = relocation.relocateConsumingProject;
  const interrupted = vi.spyOn(relocation, "relocateConsumingProject").mockImplementationOnce(async (...args) => {
    await relocate(...args);
    throw new Error("Interrupted after moving the registration");
  });
  try {
    await expect(renameProjectScope(moved, "demo", "renamed", plan.digest, id)).rejects.toThrow(/Interrupted/);
  } finally {
    interrupted.mockRestore();
  }
  expect(projectIdentity(moved)).toBe(id);
  expect(readTaskQueue(moved).entries[0]?.reference).toBe("demo:TSK-0");
  writeFileSync(join(moved, record), original + "A concurrent edit.\n");
  await expect(recoverProjectRename(moved)).rejects.toThrow(/changed during rename/);
  expect(readFileSync(join(moved, record), "utf8")).toContain("A concurrent edit.");
  writeFileSync(join(moved, record), original);
  await expect(recoverProjectRename(moved)).resolves.toBe(true);
  await expect(recoverProjectRename(moved)).resolves.toBe(false);
  expect(readTaskQueue(moved).entries.map(({ reference }) => reference)).toEqual(["renamed:TSK-0"]);
  expect(readFileSync(join(moved, record), "utf8")).toContain("renamed:ADR-0");
});

test("scope rename reports a live transfer and preserves a pending deletion for checkpointing", async () => {
  const root = await fixture();
  const removed = planIdentity("demo", "obsolete");
  const transfer = planIdentity("demo", "important");
  configurePlanning(root, { branch: "future", auto_prune: false });
  savePlanDraft(root, removed, "---\nstatus: Planned\n---\n\n# Obsolete\n\nSee demo:ADR-0.\n");
  checkpointPlans(root, [removed]);
  deletePlan(root, removed, planDeletion(root, removed).digest);
  const draft = savePlanDraft(root, transfer, "---\nstatus: Planned\n---\n\n# Important\n\nPerform the work.\n");
  approvePlanDraft(root, transfer, draft.digest, true);
  expect(await startPlan(root, transfer.reference)).toBe("demo:TSK-0");

  expect(() => inspectProjectRename(root, "demo", "renamed")).toThrow(/important is linked to demo:TSK-0/);
  deletePlan(root, transfer, planDeletion(root, transfer).digest);
  const proposal = inspectProjectRename(root, "demo", "renamed");
  await renameProjectScope(root, "demo", "renamed", proposal.digest);
  expect(readPlans(root)).toEqual([]);
  checkpointPlans(root);
  expect(git(root, "ls-tree", "-r", "--name-only", "future")).not.toContain("obsolete");
});

test("serialized task history retains order across a scope-only change and detects real deliveries", async () => {
  const root = await fixture();
  const before = git(root, "rev-parse", "HEAD");
  const record = writeTask(root, 1, "See demo:ADR-0.");
  const attachment = record.slice(0, -3) + "/notes.md";
  mkdirSync(join(root, attachment, ".."));
  writeFileSync(join(root, attachment), "See demo:ADR-0.\n");
  const first = commit(root, "Deliver task one");
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="renamed"\npath="."\n');
  writeFileSync(join(root, record), readFileSync(join(root, record), "utf8").replace("demo:ADR-0", "renamed:ADR-0"));
  writeFileSync(join(root, attachment), "See renamed:ADR-0.\n");
  const renamed = commit(root, "Rename the project");
  writeTask(root, 2, "Additional delivery.");
  const ordered = commit(root, "Deliver task two");
  const row = (revision: string, parent: string) => ({
    commit: revision,
    contents: git(root, "rev-parse", revision + "^{tree}"),
    parentTrees: [git(root, "rev-parse", parent + "^{tree}")],
    serialized: true,
  });
  const empty = git(root, "rev-parse", before + "^{tree}");
  const read = (tree: string) => treeTasks(root, tree);
  const rows = [row(ordered, renamed), row(renamed, first), row(first, before)];
  expect(() => {
    checkSerializedTaskHistory(rows, empty, read);
  }).not.toThrow();
  writeTask(root, 0, "Out-of-order delivery.");
  const unordered = commit(root, "Deliver task zero");
  expect(() => {
    checkSerializedTaskHistory([row(unordered, ordered), ...rows], empty, read);
  }).toThrow(/Order task deliveries/);
  writeTask(root, 0, "Another change.");
  writeTask(root, 1, "A significant new result.");
  const mixed = commit(root, "Change two deliveries");
  expect(() => {
    checkSerializedTaskHistory([row(mixed, unordered)], empty, read);
  }).toThrow(/several tasks/);

  git(root, "switch", "--detach", first);
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="renamed"\npath="."\n');
  writeFileSync(join(root, record), readFileSync(join(root, record), "utf8").replace("demo:ADR-0", "renamed:ADR-0"));
  writeFileSync(join(root, attachment), "See renamed:ADR-0.\n");
  writeTask(root, 2, "Deliver new behavior with the rename.");
  const folded = commit(root, "Rename while delivering task two");
  expect(() => {
    checkSerializedTaskHistory([row(folded, first), row(first, before)], empty, read);
  }).not.toThrow();
});

test("a subproject rename leaves an older linked branch's declaration and references intact", async () => {
  const root = await fixture();
  const linked = root + "-linked";
  roots.push(linked);
  mkdirSync(join(root, "app/workbench/tasks"), { recursive: true });
  writeFileSync(join(root, "app/workbench/CHARTER.md"), "# Charter\n\nMaintain an example application.\n");
  writeFileSync(
    join(root, "app/workbench/tasks/TSK-00.md"),
    "---\nstatus: Approved\n---\n\n# TSK-0: Example\n\nRetain demo:ADR-0 and child-old:TSK-0.\n",
  );
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n\n[[project]]\nid="child-old"\npath="app"\n',
  );
  commit(root, "Add a subproject");
  git(root, "worktree", "add", "-qb", "linked-branch", linked);
  const scheduled = planIdentity("child-old", "follow-up");
  const draft = savePlanDraft(linked, scheduled, "---\nstatus: Planned\n---\n\n# Follow up\n");
  approvePlanDraft(linked, scheduled, draft.digest, true);
  expect(() => inspectProjectRename(root, "child-old", "child")).toThrow(/release and remove queued named plans/);
  changeTaskQueue(linked, { action: "remove", reference: scheduled.reference });
  expect(() => inspectProjectRename(root, "child-old", "demo")).toThrow(/already in use/);
  expect(() => inspectProjectRename(root, "child-old", "Invalid ID")).toThrow(/distinct project IDs/);
  const plan = inspectProjectRename(root, "child-old", "child");
  expect(plan.linked.map(canonicalProject)).toEqual([canonicalProject(linked)]);
  writeFileSync(
    join(root, "app/workbench/tasks/TSK-00.md"),
    "---\nstatus: Approved\n---\n\n# TSK-0: Example\n\nUse child-old:TSK-0 after an edit.\n",
  );
  await expect(renameProjectScope(root, "child-old", "child", plan.digest)).rejects.toThrow(/preview is stale/);
  await renameProjectScope(root, "child-old", "child", inspectProjectRename(root, "child-old", "child").digest);
  expect(readProjects(root).map(({ id }) => id)).toEqual(["demo", "child"]);
  expect(readProjects(linked).map(({ id }) => id)).toEqual(["demo", "child-old"]);
  expect(readFileSync(join(linked, "app/workbench/tasks/TSK-00.md"), "utf8")).toContain("child-old:TSK-0");
});

test("opening a project for task and review status leaves uninitialized Git identities absent", () => {
  const root = recordProject();
  const state = mkdtempSync(join(tmpdir(), "read-only-workbench-state-"));
  roots.push(root, state);
  vi.stubEnv("WORKBENCH_STATE_HOME", state);
  expect(readTaskQueue(root).entries).toEqual([]);
  expect(readTaskDecisionHistory(root)).toEqual([]);
  expect(new DocumentReviewStore(root).open()).toEqual([]);
  expect(existsSync(join(root, ".git/workbench/registration"))).toBe(false);
  expect(existsSync(join(root, ".git/workbench/repository-id"))).toBe(false);
});

test("registration follows the checkout marker when its old path is reused", async () => {
  const old = await fixture();
  const moved = old + "-original";
  roots.push(moved);
  renameSync(old, moved);
  git(moved, "clone", "-q", moved, old);
  expect(() => projectRegistration(old)).toThrow(/registered checkout identity is missing/);
  const inspected = spawnSync(process.execPath, [join(distribution, "bin/workbench.mjs"), "project", "status"], {
    cwd: old,
    encoding: "utf8",
  });
  expect(inspected.status, inspected.stderr).toBe(0);
  expect(inspected.stdout).toContain("registered checkout identity is missing");
  await expect(registerConsumingProject(old)).rejects.toThrow(/registered checkout identity is missing/);
  expect(existsSync(join(old, ".git/workbench/registration"))).toBe(false);
});

test("renaming back to a former scope retains separate reviewed plan versions", async () => {
  const root = await fixture();
  writeTask(root, 0, "An initial plan.", "Planned");
  changeTaskStatus(root, "demo:TSK-0", "Approved", undefined, true);
  commit(root, "Approve the initial plan");
  const sibling = root + "-sibling";
  roots.push(sibling);
  git(root, "worktree", "add", "-qb", "unchanged", sibling);
  const first = inspectProjectRename(root, "demo", "renamed");
  await renameProjectScope(root, "demo", "renamed", first.digest);
  commit(root, "Rename the scope");

  writeTask(root, 0, "A revised plan.", "Planned");
  changeTaskStatus(root, "renamed:TSK-0", "Approved", undefined, true);
  commit(root, "Approve the revised plan");
  const decisions = readTaskDecisionHistory(root);
  const original = decisions.find(({ reference }) => reference === "demo:TSK-0");
  const revised = decisions.find(({ reference }) => reference === "renamed:TSK-0");
  const second = inspectProjectRename(root, "renamed", "demo");
  await renameProjectScope(root, "renamed", "demo", second.digest);
  expect(readProjects(root)[0]?.id).toBe("demo");
  const retained = readTaskDecisionHistory(root).filter(({ reference }) => reference === "demo:TSK-0");
  expect(retained).toMatchObject([
    { digest: original?.digest },
    { digest: revised?.digest, recordedReference: "renamed:TSK-0" },
  ]);
  expect(retained.every(({ comparisonOnly }) => !comparisonOnly)).toBe(true);
  expect(readTaskGraph(sibling).require("demo:TSK-0").approval?.current).toBe(true);
  expect(readTaskGraph(root).require("demo:TSK-0").approval?.current).toBe(true);
});

test("renaming a shared plan moves its review draft in a sibling checkout", async () => {
  const root = await fixture();
  const sibling = root + "-sibling";
  roots.push(sibling);
  git(root, "worktree", "add", "-qb", "sibling", sibling);
  configurePlanning(root, { branch: "planning", auto_prune: false });
  const old = planIdentity("demo", "before");
  const next = planIdentity("demo", "after");
  const draft = savePlanDraft(root, old, "---\nstatus: Planned\n---\n\n# Shared follow-up\n");
  const store = new DocumentReviewStore(sibling);
  const version = {
    unit: "plan",
    target: old.reference,
    instance: required(draft.entries.get(planningPaths.instance), "Expected a new plan identity").oid,
    title: "Shared follow-up",
    scope: "demo",
    collection: "",
    location: "/projects/test/plans/demo:plan%2Fbefore?scope=demo",
    contents: draft.contents,
    seen: Date.now(),
  };
  const review = store.begin(version);
  renamePlan(root, old, next, draft.digest);
  expect(store.draft(documentReviewKey(version))).toBeUndefined();
  expect(store.draft(documentReviewKey({ ...version, target: next.reference }))).toMatchObject({
    id: review.id,
    version: { location: "/projects/test/plans/demo:plan%2Fafter?scope=demo" },
  });
});

test("retries review cleanup after plan deletion changed the Git refs", async () => {
  const root = await fixture();
  configurePlanning(root, { branch: "planning", auto_prune: false });
  const plan = planIdentity("demo", "cleanup");
  const saved = savePlanDraft(root, plan, "---\nstatus: Planned\n---\n\n# A future plan\n");
  const store = new DocumentReviewStore(root);
  const version = {
    unit: "plan",
    target: plan.reference,
    instance: required(saved.entries.get(planningPaths.instance), "Expected a new plan identity").oid,
    title: "A future plan",
    scope: "demo",
    collection: "",
    location: "/plans/" + encodeURIComponent(plan.reference),
    contents: saved.contents,
    seen: Date.now(),
  };
  const preview = planDeletion(root, plan);
  store.begin(version);
  expect(() => deletePlan(root, plan, preview.digest)).toThrow(/deletion changed/);
  const reviewed = planDeletion(root, plan);
  expect(reviewed.reviews[0]?.drafts).toEqual([plan.reference]);
  const failure = vi.spyOn(DocumentReviewStore.prototype, "retireTargets").mockImplementationOnce(() => {
    throw new Error("Review storage unavailable");
  });
  try {
    expect(() => deletePlan(root, plan, reviewed.digest)).toThrow("Review storage unavailable");
    expect(readPlans(root)).toHaveLength(0);
    expect(() => savePlanDraft(root, plan, saved.contents)).toThrow(/requires recovery/);
    expect(deletePlan(root, plan, reviewed.digest)).toMatch(/^refs\/workbench\/recovery\/plan-deletion\//);
    expect(store.draft(documentReviewKey(version))).toBeUndefined();
    expect(savePlanDraft(root, plan, saved.contents).reference).toBe(plan.reference);
  } finally {
    failure.mockRestore();
  }
});

test("a recreated plan does not inherit a review draft from an unavailable checkout", async () => {
  const root = await fixture();
  const sibling = root + "-sibling";
  const unavailable = sibling + "-unavailable";
  roots.push(sibling, unavailable);
  git(root, "worktree", "add", "-qb", "sibling", sibling);
  configurePlanning(root, { branch: "planning", auto_prune: false });
  const identity = planIdentity("demo", "follow-up");
  const contents = "---\nstatus: Planned\n---\n\n# Follow-up\n";
  const first = savePlanDraft(root, identity, contents);
  const version = {
    unit: "plan",
    target: identity.reference,
    instance: required(first.entries.get(planningPaths.instance), "Expected a new plan identity").oid,
    title: "Follow-up",
    scope: "demo",
    collection: "",
    location: "/plans/" + encodeURIComponent(identity.reference),
    contents,
    seen: Date.now(),
  };
  const store = new DocumentReviewStore(sibling);
  const review = store.begin(version);

  renameSync(sibling, unavailable);
  const deletion = planDeletion(root, identity);
  deletePlan(root, identity, deletion.digest);
  const second = savePlanDraft(root, identity, contents);
  renameSync(unavailable, sibling);

  const replacement = {
    ...version,
    instance: required(second.entries.get(planningPaths.instance), "Expected a new plan identity").oid,
  };
  expect(version.instance).toBeTruthy();
  expect(replacement.instance).toBeTruthy();
  expect(replacement.instance).not.toBe(version.instance);
  expect(store.draft(documentReviewKey(version))?.id).toBe(review.id);
  expect(store.draft(documentReviewKey(replacement))).toBeUndefined();
});
