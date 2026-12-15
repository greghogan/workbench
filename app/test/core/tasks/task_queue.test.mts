import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { recordProject } from "../../fixtures/record-project.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { changeTaskStatus, replanTask } from "../../../src/core/tasks/task-service.ts";
import { readTaskDecisions } from "../../../src/core/tasks/task-decisions.ts";
import {
  changeTaskQueue,
  inspectTaskQueue,
  readTaskQueue,
  taskQueuePath,
  ensureTaskQueuePath,
  withTaskLock,
} from "../../../src/core/tasks/task-queue.ts";
import { renderMap } from "../../../src/core/records/maps.ts";
import { readProjects } from "../../../src/core/projects/project-configuration.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { validateRelationships } from "../../../src/core/records/records.ts";
import {
  recordTaskImplementation,
  taskImplementationPath,
  type TaskCheckEvidence,
  taskVerificationApplies,
  taskVerificationObservation,
} from "../../../src/core/tasks/task-implementations.ts";
import { workingReviewTree } from "../../../src/core/git/git-snapshot.ts";

let root: string;
beforeEach(() => {
  root = recordProject();
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, ".git/local-state"));
  mkdirSync(join(root, "workbench/tasks"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
function task(
  number: number,
  status = "Approved",
  fields = "",
  body = "## Overview\n\nA useful outcome.\n\n## Details\n\n- [x] Verify behavior.\n",
) {
  const path = join(root, `workbench/tasks/TSK-${number.toString(36).toUpperCase().padStart(2, "0")}.md`);
  writeFileSync(
    path,
    `---\n# Preserve this comment.\nstatus: ${status} # Human decision\n${fields}---\n\n# TSK-${String(number)}: Task ${String(number)}\n\n${body}`,
  );
  return path;
}
const queue = (action: Parameters<typeof changeTaskQueue>[1]) => changeTaskQueue(root, action);

test("task approval, execution, acceptance, and cancellation work without a Git checkout", () => {
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, "private-state"));
  task(0, "Planned");
  const config = join(root, "workbench/config.toml");
  writeFileSync(config, readFileSync(config, "utf8") + "\n[review]\ntask_approvals=true\n");
  rmSync(join(root, ".git"), { recursive: true });
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  expect(readTaskGraph(root).require("demo:TSK-0").metadata.status).toBe("Approved");
  expect(readTaskDecisions(root)).toMatchObject([{ reference: "demo:TSK-0", status: "Approved" }]);
  expect(readTaskQueue(root).entries.map((entry) => [entry.reference, entry.state])).toEqual([
    ["demo:TSK-0", "Queued"],
  ]);
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified the result in a non-Git project." });
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  expect(readTaskGraph(root).require("demo:TSK-0").metadata.status).toBe("Accepted");
  task(1, "Planned");
  changeTaskStatus(root, "TSK-1", "Canceled");
  expect(readTaskGraph(root).require("demo:TSK-1").metadata.status).toBe("Canceled");
});

test("queue selection, ordering and execution survive restart without changing task files", () => {
  const first = task(0),
    second = task(1);
  const original = [readFileSync(first, "utf8"), readFileSync(second, "utf8")];
  expect(taskQueuePath(root) !== undefined && existsSync(taskQueuePath(root) ?? "")).toBe(false);
  expect(readTaskQueue(root).entries).toEqual([]);
  expect(taskQueuePath(root) !== undefined && existsSync(taskQueuePath(root) ?? "")).toBe(false);
  queue({ action: "add", references: ["TSK-0", "demo:TSK-1"] });
  queue({ action: "move", reference: "TSK-1", before: "TSK-0" });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-1", "demo:TSK-0"]);
  queue({ action: "start", reference: "TSK-1" });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0"]);
  expect(() => queue({ action: "remove", reference: "TSK-1" })).toThrow(/active/i);
  queue({ action: "implemented", reference: "TSK-1", detail: "All acceptance tests passed." });
  expect(readTaskQueue(root).entries[0]?.state).toBe("Implemented");
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0"]);
  expect([readFileSync(first, "utf8"), readFileSync(second, "utf8")]).toEqual(original);
});

test("only approved work can enter the queue and a failed batch never partially publishes", () => {
  task(0);
  task(1, "Planned");
  expect(() => queue({ action: "add", references: ["TSK-0", "TSK-1"] })).toThrow(/approve/);
  expect(readTaskQueue(root).entries).toEqual([]);
  expect(() => queue({ action: "add", references: ["TSK-9"] })).toThrow(/not found/);
});

test("started work remains queued for revised approval and resumes ahead of unstarted work", () => {
  task(0);
  const path = task(1, "Planned");
  queue({ action: "add", references: ["TSK-0"] });
  changeTaskStatus(root, "TSK-1", "Approved", undefined, true);
  queue({ action: "start", reference: "TSK-1" });
  writeFileSync(path, readFileSync(path, "utf8").replace("A useful outcome.", "A different outcome."));
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0"]);
  expect(() => queue({ action: "implemented", reference: "TSK-1", detail: "Tests passed." })).toThrow(/revoked/);
  changeTaskStatus(root, "TSK-1", "Approved", undefined, true);
  expect(inspectTaskQueue(root).entries.map((entry) => entry.reference)).toEqual(["demo:TSK-0", "demo:TSK-1"]);
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-1", "demo:TSK-0"]);
  queue({ action: "start", reference: "TSK-1" });
  queue({ action: "release", reference: "TSK-1" });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-1", "demo:TSK-0"]);
});

test("local verified dependencies unlock a batch, but acceptance requires shared accepted dependencies", () => {
  task(0);
  task(1, "Approved", "depends_on: [demo:TSK-0]\n");
  queue({ action: "add", references: ["TSK-1", "TSK-0"] });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0"]);
  expect(() => queue({ action: "start", reference: "TSK-1" })).toThrow(/Waiting/);
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Tests passed." });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-1"]);
  queue({ action: "start", reference: "TSK-1" });
  queue({ action: "implemented", reference: "TSK-1", detail: "Integration passed." });
  expect(() => {
    changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  }).toThrow(/Waiting/);
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  expect(inspectTaskQueue(root).ready).toEqual([]);
});

test("the queue tracks independent active work without choosing agent execution policy", () => {
  task(0);
  task(1);
  queue({ action: "add", references: ["TSK-0", "TSK-1"] });
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0", "demo:TSK-1"]);
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "start", reference: "TSK-1" });
  expect(readTaskQueue(root)).not.toHaveProperty("mode");
  expect(() => queue({ action: "start", reference: "TSK-0" })).toThrow(/Already active/);
  queue({ action: "block", reference: "TSK-1", detail: "Needs a human answer." });
  expect(inspectTaskQueue(root).entries[1]?.blockers.map((item) => item.message)).toContain("Needs a human answer.");
  queue({ action: "release", reference: "TSK-1" });
});

test("stale queue forms and overlapping writers cannot overwrite another action", () => {
  task(0);
  const expected = inspectTaskQueue(root).digest;
  queue({ action: "add", references: ["TSK-0"] });
  expect(() => changeTaskQueue(root, { action: "start", reference: "TSK-0" }, expected)).toThrow(/changed/);
  withTaskLock(root, () => {
    expect(() => queue({ action: "start", reference: "TSK-0" })).toThrow(/lock|busy/i);
    expect(() => {
      changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
    }).toThrow(/lock|busy/i);
  });
  expect(readTaskQueue(root).entries[0]?.state).toBe("Queued");
});

test("human transitions preserve comments and body, reject stale approval and incomplete acceptance", () => {
  const path = task(0, "Planned"),
    before = readFileSync(path, "utf8");
  const digest = required(readTaskGraph(root).tasks[0], "task").digest;
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/Cannot change/);
  changeTaskStatus(root, "TSK-0", "Approved", digest, true);
  expect(readFileSync(path, "utf8")).toBe(before.replace("status: Planned", "status: Approved"));
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", digest, true);
  }).toThrow(/changed/);
  task(0, "Approved", "", "- [ ] Still unverified.\n");
  expect(() => queue({ action: "start", reference: "TSK-0" })).toThrow(/approve the current plan/);
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  const unverified = readFileSync(path, "utf8");
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Implementation checked; checklist remains incomplete." });
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/unchecked/);
  expect(readFileSync(path, "utf8")).toBe(unverified);
});

test("acceptance rejects an implementation changed since its verification", () => {
  const path = task(0);
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  expect(() => queue({ action: "implemented", reference: "TSK-0", detail: " " })).toThrow(/evidence/);
  queue({ action: "implemented", reference: "TSK-0", detail: "Tests passed." });
  writeFileSync(path, readFileSync(path, "utf8") + "\nChanged the plan.\n");
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/Verify/);
  expect(
    inspectTaskQueue(root)
      .entries[0]?.blockers.map((item) => item.message)
      .join(" "),
  ).toMatch(/changed after verification/);
  changeTaskStatus(root, "TSK-0", "Planned");
  expect(readTaskQueue(root).entries[0]?.evidence).toBeUndefined();
  expect(readTaskQueue(root).entries).toMatchObject([{ reference: "demo:TSK-0", state: "Queued", started: true }]);
  expect(inspectTaskQueue(root).ready).toEqual([]);
});

test("a verified committed outcome remains acceptable while later work changes shared files", () => {
  const record = task(0);
  const source = join(root, "shared.ts");
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  writeFileSync(source, "export const value = 1;\n");
  git(root, "add", record, source);
  git(root, "commit", "-qm", "Deliver first task\n\nWorkbench-Provisional: true");
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified the retained delivery." });

  const next = task(1);
  writeFileSync(source, "export const value = 2;\n");
  expect(inspectTaskQueue(root).entries[0]?.blockers.map((item) => item.message)).toEqual([
    "Awaiting developer acceptance",
  ]);
  git(root, "add", next, source);
  git(root, "commit", "-qm", "Deliver later work\n\nWorkbench-Provisional: true");
  writeFileSync(source, "export const value = 3;\n");
  git(root, "add", source);
  writeFileSync(source, "export const value = 4;\n");

  expect(inspectTaskQueue(root).entries[0]?.blockers.map((item) => item.message)).toEqual([
    "Awaiting developer acceptance",
  ]);
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  expect(readTaskGraph(root).require("demo:TSK-0").metadata.status).toBe("Accepted");
  expect(git(root, "show", ":shared.ts")).toBe("export const value = 3;");
  expect(readFileSync(source, "utf8")).toBe("export const value = 4;\n");
});

test("a new delivery for the same task needs its own verification", () => {
  const record = task(0);
  const source = join(root, "first-output.ts");
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  writeFileSync(source, "export const first = true;\n");
  git(root, "add", record, source);
  git(root, "commit", "-qm", "First task delivery\n\nWorkbench-Provisional: true");
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified the first delivery." });
  git(root, "commit", "--amend", "-qm", "Reword unchanged delivery");
  expect(inspectTaskQueue(root).entries[0]?.acceptanceReady).toBe(true);
  const approvedPlan = readTaskGraph(root).require("demo:TSK-0").planDigest;

  const additional = join(root, "additional-output.ts");
  writeFileSync(additional, "export const additional = true;\n");
  writeFileSync(record, readFileSync(record, "utf8") + "\n## Implementation account\n\nAdded the additional output.\n");
  git(root, "add", record, additional);
  git(root, "commit", "-qm", "Extend the same task delivery\n\nWorkbench-Provisional: true");

  expect(readTaskGraph(root).require("demo:TSK-0").planDigest).toBe(approvedPlan);
  expect(inspectTaskQueue(root).entries[0]?.blockers.map((item) => item.message)).toContain(
    "The task record or its supporting files changed; reverify the task and run workbench queue implemented demo:TSK-0 --evidence <result>",
  );
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/Verify the task again/);
});

test("retained verification tolerates generated reports and numbering while protecting archive state and source", () => {
  const state = "workbench/state.toml";
  const report = "coverage/coverage-summary.json";
  const source = "delivered.ts";
  mkdirSync(join(root, "coverage"));
  const writeState = (next: string, archive: string) => {
    writeFileSync(join(root, state), `[next]\nTSK = "${next}"\n[archive]\nrevision = "${archive}"\n`);
  };
  writeState("1", "old");
  writeFileSync(join(root, report), "{}");
  writeFileSync(join(root, source), "export const version = 1;\n");
  const proof = { tree: workingReviewTree(root), paths: [state, report, source] };

  writeState("2", "old");
  writeFileSync(join(root, report), '{"total": {}}');
  expect(taskVerificationApplies(root, proof)).toBe(true);
  writeState("2", "new");
  expect(taskVerificationApplies(root, proof)).toBe(false);
  writeState("2", "old");
  writeFileSync(join(root, source), "export const version = 2;\n");
  expect(taskVerificationApplies(root, proof)).toBe(false);
});

test("shared verification compares each task with its own delivered contents", () => {
  const source = "delivery.txt",
    independent = "other-delivery.txt";
  writeFileSync(join(root, source), "first delivery\n");
  writeFileSync(join(root, independent), "independent delivery\n");
  const first = { tree: workingReviewTree(root), paths: [source] };
  writeFileSync(join(root, source), "later delivery\n");
  const second = { tree: workingReviewTree(root), paths: [source, independent] };

  const verify = taskVerificationObservation(root, [first, second]);
  expect([verify(first), verify(second)]).toEqual([false, true]);
  writeFileSync(join(root, source), "first delivery\n");
  const refreshed = taskVerificationObservation(root, [first, second]);
  expect([refreshed(first), refreshed(second)]).toEqual([true, false]);
});

test("reverification refreshes the retained delivery without claiming edits from another task", () => {
  task(0);
  const owner = join(root, "delivered.ts");
  writeFileSync(owner, "export const value = 1;\n");
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Initial verified delivery." });
  writeFileSync(owner, "export const value = 2;\n");
  writeFileSync(join(root, "separate-work.ts"), "export const unrelated = true;\n");
  expect(inspectTaskQueue(root).entries[0]?.blockers.map((item) => item.message)).toContain(
    "The delivered source changed; reverify the task and run workbench queue implemented demo:TSK-0 --evidence <result>",
  );
  queue({ action: "implemented", reference: "TSK-0", detail: "Reverified the changed delivery." });
  expect(inspectTaskQueue(root).entries[0]?.blockers.map((item) => item.message)).toEqual([
    "Awaiting developer acceptance",
  ]);
  expect(readTaskQueue(root).entries[0]?.verification?.paths).toEqual(["delivered.ts"]);
});

test.each(["linux-x64", "win32-x64", "darwin-arm64"])(
  "task check evidence binds passed outcomes to its captured source on %s",
  (platform) => {
    task(0, "Approved");
    const selected = readTaskGraph(root).require("demo:TSK-0");
    const checks: TaskCheckEvidence = {
      sourceTree: workingReviewTree(root),
      inputs: "a".repeat(64),
      platform,
      reports: [
        {
          id: "verified-run",
          finished: new Date().toISOString(),
          checks: [{ name: "Test", role: "test", environment: "native", root: "." }],
        },
      ],
    };
    expect(recordTaskImplementation(root, selected, "Native checks passed.", undefined, undefined, checks)?.tree).toBe(
      checks.sourceTree,
    );
    const saved: unknown = JSON.parse(readFileSync(required(taskImplementationPath(root), "Task evidence"), "utf8"));
    expect(saved).toMatchObject({ entries: [{ checks }] });
    mkdirSync(join(root, "coverage"));
    writeFileSync(join(root, "coverage/coverage-summary.json"), "{}");
    expect(recordTaskImplementation(root, selected, "Native checks passed.", undefined, undefined, checks)?.tree).toBe(
      workingReviewTree(root),
    );
    writeFileSync(join(root, "source.txt"), "Changed after the checks.");
    expect(() =>
      recordTaskImplementation(root, selected, "Native checks passed.", undefined, undefined, checks),
    ).toThrow("Check inputs changed");
  },
);

test("renewing acceptance uses retained delivery paths even if a prior receipt captured unrelated edits", () => {
  const record = task(0, "Accepted");
  const baseline = git(root, "rev-parse", "HEAD");
  const source = "delivered.ts";
  const unrelated = "other-task.ts";
  writeFileSync(join(root, source), "export const delivered = true;\n");
  git(root, "add", record, source);
  git(root, "commit", "-qm", "Deliver verified behavior");
  writeFileSync(join(root, unrelated), "export const draft = true;\n");
  const oldProof = { tree: workingReviewTree(root), paths: [source, unrelated] };
  const retainedTask = readTaskGraph(root).require("demo:TSK-0");
  const proof = required(
    recordTaskImplementation(
      root,
      { ...retainedTask, acceptanceNeedsReview: true },
      "Reverified the retained task.",
      baseline,
      oldProof,
    ),
    "retained verification",
  );

  writeFileSync(join(root, unrelated), "export const draft = false;\n");
  expect(proof.paths).toEqual([source]);
  expect(taskVerificationApplies(root, proof)).toBe(true);
  writeFileSync(join(root, source), "export const delivered = false;\n");
  expect(taskVerificationApplies(root, proof)).toBe(false);
});

test("renewing verification skips recreated ignored outputs and still checks tracked files", () => {
  const record = task(0, "Accepted");
  const generated = "verify preparation.mjs",
    source = "source.mjs";
  writeFileSync(join(root, generated), "originally tracked\n");
  writeFileSync(join(root, source), "retained source\n");
  git(root, "add", "--", record, generated, source);
  git(root, "commit", "-qm", "Deliver the task");
  writeFileSync(join(root, ".gitignore"), "*.mjs\n");
  git(root, "rm", "--cached", "--", generated);
  git(root, "add", "--", ".gitignore");
  git(root, "commit", "-qm", "Generate the preparation script locally");

  const retained = readTaskGraph(root).require("demo:TSK-0");
  const proof = required(
    recordTaskImplementation(root, { ...retained, acceptanceNeedsReview: true }, "Reverified the retained task."),
    "retained verification",
  );
  expect(proof.tree).toBe(git(root, "rev-parse", "HEAD^{tree}"));
  writeFileSync(join(root, generated), "regenerated locally\n");
  expect(taskVerificationApplies(root, proof)).toBe(true);
  writeFileSync(join(root, source), "changed tracked source\n");
  expect(taskVerificationApplies(root, proof)).toBe(false);
  writeFileSync(join(root, source), "retained source\n");
  writeFileSync(join(root, ".gitignore"), "*.mjs\n!verify preparation.mjs\n");
  expect(taskVerificationApplies(root, proof)).toBe(false);
});

test("parents aggregate children without inventing execution dependencies or flattening maps", () => {
  const parent = task(0, "Approved", "", "- [ ] demo:TSK-1: Child\n");
  task(1, "Approved", "parent: demo:TSK-0\n");
  const graph = readTaskGraph(root);
  expect(graph.forest()[0]?.children[0]?.task.reference).toBe("demo:TSK-1");
  const map = renderMap(root, required(readProjects(root)[0], "project"), "TSK");
  expect(map).toMatch(/\n {2}- \[demo:TSK-1\]/);
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/child tasks/);
  changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  expect(readFileSync(parent, "utf8")).toContain("- [x] demo:TSK-1 (Accepted): Child");
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  expect(() => {
    changeTaskStatus(root, "TSK-1", "Planned");
  }).toThrow(/Reopen parent/);
});

test("missing relationships, combined cycles, and canceled dependencies remain blocking", () => {
  task(0, "Approved", "depends_on: [demo:TSK-1]\n");
  expect(() => readTaskGraph(root).tasks).toThrow(/not found/);
  task(1, "Approved", "parent: demo:TSK-0\ndepends_on: [demo:TSK-0]\n");
  expect(() => readTaskGraph(root).tasks).toThrow(/cycle/);
  task(1, "Canceled");
  queue({ action: "add", references: ["TSK-0"] });
  expect(inspectTaskQueue(root).ready).toEqual([]);
  expect(
    inspectTaskQueue(root)
      .entries[0]?.blockers.map((item) => item.message)
      .join(" "),
  ).toContain("Canceled");
});

test("accepted dependencies are validated for edited files and reopening cannot invalidate accepted outcomes", () => {
  task(0, "Approved");
  task(1, "Accepted", "depends_on: [demo:TSK-0]\n");
  expect(validateRelationships(root).join(" ")).toContain("accepted task has unaccepted dependency demo:TSK-0");
  task(0, "Accepted");
  expect(validateRelationships(root)).toEqual([]);
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Planned");
  }).toThrow(/Reopen accepted dependent/);
  changeTaskStatus(root, "TSK-1", "Planned");
  changeTaskStatus(root, "TSK-0", "Planned");
  expect(validateRelationships(root)).toEqual([]);
});

test("unknown queue fields, oversized evidence, and invalid reorder targets fail without discarding state", () => {
  task(0);
  queue({ action: "add", references: ["TSK-0"] });
  const before = readFileSync(required(taskQueuePath(root), "Expected an initialized task queue"), "utf8");
  expect(() => queue({ action: "move", reference: "TSK-0", before: "TSK-9" })).toThrow(/different queued task/);
  queue({ action: "start", reference: "TSK-0" });
  expect(() => queue({ action: "implemented", reference: "TSK-0", detail: "x".repeat(16385) })).toThrow(
    /Invalid queue evidence/,
  );
  expect(readTaskQueue(root).entries[0]?.state).toBe("Active");
  writeFileSync(
    required(taskQueuePath(root), "Expected an initialized task queue"),
    before.replace('"version": 1,', '"version": 1, "mystery": true,'),
  );
  expect(() => readTaskQueue(root)).toThrow(/Unknown task queue field/);
});

test("linked child acceptance does not stale a parent's verified result", () => {
  task(0, "Approved", "", "- [ ] demo:TSK-1: Child\n");
  task(1, "Approved", "parent: demo:TSK-0\n");
  queue({ action: "add", references: ["TSK-1", "TSK-0"] });
  for (const reference of ["TSK-1", "TSK-0"]) {
    queue({ action: "start", reference });
    queue({ action: "implemented", reference, detail: "Verified the outcome." });
  }
  changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  expect(readTaskGraph(root).tasks.map((task) => task.metadata.status)).toEqual(["Accepted", "Accepted"]);
});

test("shared transitions retain CRLF body bytes and preserve independent blockers through approval", () => {
  const path = task(0, "Planned"),
    original = readFileSync(path, "utf8").replaceAll("\n", "\r\n");
  writeFileSync(path, original);
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  expect(readFileSync(path, "utf8")).toBe(original.replace("status: Planned", "status: Approved"));
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Planned");
  }).toThrow(/Pause active implementation/);
  queue({ action: "block", reference: "TSK-0", detail: "Required test host is down." });
  changeTaskStatus(root, "TSK-0", "Planned");
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  expect(inspectTaskQueue(root).entries).toMatchObject([
    {
      reference: "demo:TSK-0",
      state: "Blocked",
      ready: false,
      blockers: [{ kind: "blocked", message: "Required test host is down." }],
    },
  ]);
});

test("replanning paused work returns it to its queue position when the revised plan is approved", () => {
  task(0);
  const path = task(1, "Planned");
  queue({ action: "add", references: ["TSK-0"] });
  changeTaskStatus(root, "TSK-1", "Approved", undefined, true);
  queue({ action: "start", reference: "TSK-1" });
  replanTask(root, "TSK-1");
  expect(inspectTaskQueue(root).entries).toMatchObject([
    { reference: "demo:TSK-0", position: 1, ready: true },
    { reference: "demo:TSK-1", position: 2, status: "Planned", state: "Queued", started: true, ready: false },
  ]);
  writeFileSync(path, readFileSync(path, "utf8").replace("A useful outcome.", "A revised outcome."));
  changeTaskStatus(root, "TSK-1", "Approved", undefined, true);
  expect(inspectTaskQueue(root)).toMatchObject({
    ready: ["demo:TSK-1", "demo:TSK-0"],
    entries: [
      { reference: "demo:TSK-0", position: 1, ready: true },
      { reference: "demo:TSK-1", position: 2, status: "Approved", state: "Queued", ready: true },
    ],
  });
});

test("acceptance validates CRLF checklists and synchronization retains their original line endings", () => {
  const parent = task(0, "Approved", "", "- [ ] demo:TSK-1: Child\n");
  const child = task(1, "Approved", "parent: demo:TSK-0\n", "- [ ] Verify delivery.\n");
  for (const path of [parent, child]) writeFileSync(path, readFileSync(path, "utf8").replaceAll("\n", "\r\n"));
  const before = readFileSync(child, "utf8");
  expect(() => {
    changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  }).toThrow(/unchecked/);
  expect(readFileSync(child, "utf8")).toBe(before);
  writeFileSync(child, before.replace("[ ]", "[x]"));
  changeTaskStatus(root, "TSK-1", "Accepted", undefined, true);
  expect(readFileSync(parent, "utf8")).toContain("- [x] demo:TSK-1 (Accepted): Child\r\n");
  expect(readFileSync(parent, "utf8").replaceAll("\r\n", "")).not.toContain("\n");
});

test("a queue recovers a proven dead local writer while preserving uncertain ownership and all task data", () => {
  const path = task(0),
    contents = readFileSync(path, "utf8");
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import {mkdirSync,writeFileSync} from 'node:fs';
    import {dirname} from 'node:path';
    import {hostname} from 'node:os';
    import {randomUUID} from 'node:crypto';
    const lock=process.argv[1]+'.lock';
    mkdirSync(dirname(lock),{recursive:true}); mkdirSync(lock);
    writeFileSync(lock+'/owner.json',JSON.stringify({pid:process.pid,host:hostname(),token:randomUUID(),started:new Date().toISOString()}));
  `,
      ensureTaskQueuePath(root),
    ],
    { encoding: "utf8" },
  );
  expect(child.status, child.stderr).toBe(0);
  queue({ action: "add", references: ["TSK-0"] });
  expect(readTaskQueue(root).entries[0]?.reference).toBe("demo:TSK-0");
  expect(existsSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".lock")).toBe(false);
  mkdirSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".lock");
  writeFileSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".lock/owner.json", "{}\n");
  expect(() => queue({ action: "start", reference: "TSK-0" })).toThrow(/busy|recovery/);
  expect(readFileSync(path, "utf8")).toBe(contents);
  expect(readTaskQueue(root).entries[0]?.state).toBe("Queued");
  expect(existsSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".lock/owner.json")).toBe(
    true,
  );
});

test("a failed map publication preserves queue evidence and is recovered before the next mutation", () => {
  task(0);
  queue({ action: "add", references: ["TSK-0"] });
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified before reopening" });
  const before = readTaskQueue(root);
  const map = join(root, "workbench/task-map.md");
  rmSync(map, { force: true });
  mkdirSync(map);
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Planned");
  }).toThrow();
  expect(readTaskQueue(root)).toEqual(before);
  expect(existsSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".transition.json")).toBe(
    true,
  );
  rmSync(map, { recursive: true });
  withTaskLock(root, () => undefined);
  expect(readTaskGraph(root).tasks[0]?.metadata.status).toBe("Planned");
  expect(readTaskQueue(root).entries).toMatchObject([{ reference: "demo:TSK-0", state: "Queued", started: true }]);
  expect(readTaskQueue(root).entries[0]?.evidence).toBeUndefined();
  expect(existsSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".transition.json")).toBe(
    false,
  );
});

test("recovery refuses to overwrite edits made after an interrupted transition", () => {
  const path = task(0);
  const map = join(root, "workbench/task-map.md");
  mkdirSync(map);
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Planned");
  }).toThrow();
  writeFileSync(path, readFileSync(path, "utf8") + "\nNew human notes.\n");
  rmSync(map, { recursive: true });
  expect(() => {
    withTaskLock(root, () => undefined);
  }).toThrow(/recovery conflicts/);
  expect(readFileSync(path, "utf8")).toContain("New human notes.");
  expect(existsSync(required(taskQueuePath(root), "Expected an initialized task queue") + ".transition.json")).toBe(
    true,
  );
});

test("changed supporting requirements need renewed approval and verification before dependent work can start", () => {
  task(0, "Planned");
  task(1, "Planned", "depends_on: [demo:TSK-0]\n");
  mkdirSync(join(root, "workbench/tasks/TSK-00"));
  const support = join(root, "workbench/tasks/TSK-00/requirements.md");
  writeFileSync(support, "Install for one user.\n");
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  changeTaskStatus(root, "TSK-1", "Approved", undefined, true);
  queue({ action: "add", references: ["TSK-0", "TSK-1"] });
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified user service." });
  writeFileSync(support, "Install for all users.\n");
  expect(() => queue({ action: "start", reference: "TSK-1" })).toThrow(/Waiting/);
  expect(() => {
    changeTaskStatus(root, "TSK-0", "Accepted", undefined, true);
  }).toThrow(/approve the current plan/);
  changeTaskStatus(root, "TSK-0", "Approved", undefined, true);
  expect(() => queue({ action: "start", reference: "TSK-1" })).toThrow(/Waiting/);
  expect(inspectTaskQueue(root).ready).toEqual(["demo:TSK-0"]);
  queue({ action: "start", reference: "TSK-0" });
  queue({ action: "implemented", reference: "TSK-0", detail: "Verified revised service." });
  queue({ action: "start", reference: "TSK-1" });
  expect(readTaskQueue(root).entries[1]?.state).toBe("Active");
});
