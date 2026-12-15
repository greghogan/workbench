import { repositoryTemplate } from "../../fixtures/git-template.mts";
import { publicationStatus } from "../../../src/core/git/publication-status.ts";
import { checkPushPublication } from "../../../src/core/git/push-publication.ts";
import { fixtureToolTable } from "../../fixtures/project-pin.mts";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { Command } from "commander";
import { registerAgentReviewCommands } from "../../../src/cli/agent-review.ts";
import { afterEach, test, expect, vi } from "vitest";
import * as snapshot from "../../../src/core/git/git-snapshot.ts";
import * as history from "../../../src/core/git/commit-history.ts";
import { gitBytes, workingReviewTree } from "../../../src/core/git/git-snapshot.ts";
import {
  AgentReviewKind,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
  reviewPolicy,
  checkAgentCommit,
  checkAgentPush,
  checkAgentPublication,
  finishAgentCommit,
  receiptPath,
} from "../../../src/core/review/agent-review.ts";
import { authorizeProjectReview, changeTaskStatus } from "../../../src/core/tasks/task-service.ts";
import { readTaskGraph } from "../../../src/core/tasks/task-model.ts";
import { changeTaskQueue, readTaskQueue, taskQueuePath } from "../../../src/core/tasks/task-queue.ts";
import {
  applyTaskDecisionChange,
  prepareTaskDecisionChange,
  readTaskDecisions,
  taskDecisionPath,
} from "../../../src/core/tasks/task-decisions.ts";
import { changeExperimentStatus } from "../../../src/core/experiments/experiment-workflow.ts";
import { approveExperimentProtocol, readExperimentProtocol } from "../../../src/core/experiments/experiment-plans.ts";
import { requiredExperimentProtocol } from "../../../src/core/records/record-content.ts";
import { syncMaps } from "../../../src/core/records/maps.ts";
const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
const copyBaseline = repositoryTemplate();
function seedReview(root: string) {
  const git = (args: string[]) => gitBytes(root, args);
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  mkdirSync(join(root, "workbench/tasks"), { recursive: true });
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="demo"\npath="."\n');
  writeFileSync(
    join(root, "workbench/config.toml"),
    `schema_version=1\n${fixtureToolTable}[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[review]\nchanges=true\ntasks=true\ntask_approvals=true\n`,
  );
  writeFileSync(join(root, "workbench/CHARTER.md"), "# Charter\n\nTest-owned charter.\n");
  writeFileSync(join(root, "source.ts"), "export const value=1;\n");
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline"]);
}

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-agent-review-"));
  temporary.push(root);
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, ".git/local-state"));
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  copyBaseline(root, undefined, seedReview);
  const base = git(["rev-parse", "HEAD"]);
  const review = (
    kind = AgentReviewKind.Changes,
    options: { base?: string; amend?: boolean; tasks?: string[] } = {},
  ) => {
    const proposed = proposedAgentReview(root, kind, { ...options, staged: true });
    recordAgentReview(
      root,
      kind,
      { ...options, staged: true },
      {
        expected: reviewIdentity(proposed),
        summary: "Reviewed behavior and interactions; no unresolved findings",
        verification: "Focused regression tests passed",
      },
    );
    return proposed;
  };
  return { root, git, base, review };
}
function confirmPublication(f: Pick<ReturnType<typeof fixture>, "root" | "git">, revision: string): void {
  const branch = f.git(["branch", "--show-current"]);
  f.git(["config", "remote.origin.url", f.root]);
  f.git(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*"]);
  f.git(["config", `branch.${branch}.remote`, "origin"]);
  f.git(["config", `branch.${branch}.merge`, `refs/heads/${branch}`]);
  f.git(["update-ref", `refs/remotes/origin/${branch}`, revision]);
}
test("a concurrent task receipt survives change review cleanup", () => {
  const f = fixture();
  const stage = (version: number) => {
    writeFileSync(join(f.root, "source.ts"), `export const value=${String(version)};\n`);
    f.git(["add", "source.ts"]);
  };
  stage(2);
  const previous = f.review();
  stage(3);

  // Interleave a second writer while retention checks the older tree.
  const scan = vi.spyOn(history, "retainedProvisionalCommits").mockImplementationOnce(() => {
    f.review(AgentReviewKind.Task, { base: f.base });
    return [];
  });
  try {
    const latest = f.review();
    const receipts = readFileSync(receiptPath(f.root), "utf8");
    expect(receipts).toContain('"task"');
    expect(receipts).toContain('"changes"');
    expect(receipts).toContain(latest.tree);
    expect(receipts).not.toContain(previous.tree);
  } finally {
    scan.mockRestore();
  }
});

test("publication reports each task blocker without changing recorded evidence", () => {
  const f = fixture();
  for (const number of ["0", "1"]) {
    writeFileSync(
      join(f.root, `workbench/tasks/TSK-0${number}.md`),
      `---\nstatus: Approved\n---\n\n# TSK-${number}: Pending work\n`,
    );
  }
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Prepare two tasks"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  const receipts = readFileSync(receiptPath(f.root), "utf8");
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/demo:TSK-0:[^\n]*\ndemo:TSK-1:/u);
  expect(readFileSync(receiptPath(f.root), "utf8")).toBe(receipts);
});
test("change receipts bind the complete staged tree while preserving unstaged work", () => {
  const f = fixture();
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "source.ts"]);
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/Change review is required/);
  const reviewed = f.review();
  checkAgentCommit(f.root);
  writeFileSync(join(f.root, "source.ts"), "export const value=3;\n");
  checkAgentCommit(f.root);
  expect(f.git(["write-tree"])).toBe(reviewed.tree);
  f.git(["add", "source.ts"]);
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/Change review is required/);
  expect(readFileSync(join(f.root, "source.ts"), "utf8")).toBe("export const value=3;\n");
  expect(() => {
    recordAgentReview(
      f.root,
      AgentReviewKind.Changes,
      { staged: true },
      {
        expected: reviewIdentity(reviewed),
        summary: "old",
        verification: "old",
      },
    );
  }).toThrow(/Review snapshot changed/);
});

test("staged review preserves partial staging and another writer's index lock", () => {
  const f = fixture();
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "source.ts"]);
  const expected = f.git(["write-tree"]);
  writeFileSync(join(f.root, "source.ts"), "export const value=3;\n");
  writeFileSync(join(f.root, "future.ts"), "not staged\n");
  f.git(["add", "--intent-to-add", "future.ts"]);
  const indexPath = join(f.root, ".git/index"),
    index = readFileSync(indexPath),
    lockPath = `${indexPath}.lock`,
    owner = "another index writer\n";
  writeFileSync(lockPath, owner, { flag: "wx" });
  expect(proposedAgentReview(f.root, AgentReviewKind.Task, { staged: true, base: f.base }).tree).toBe(expected);
  expect(f.review().tree).toBe(expected);
  checkAgentCommit(f.root);
  expect(readFileSync(indexPath)).toEqual(index);
  expect(readFileSync(lockPath, "utf8")).toBe(owner);
  expect(readFileSync(join(f.root, "source.ts"), "utf8")).toBe("export const value=3;\n");
  expect(readFileSync(join(f.root, "future.ts"), "utf8")).toBe("not staged\n");
});

test("reviewing retained history preserves current staged and working review evidence", () => {
  const f = fixture();
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "source.ts"]);
  f.review();
  writeFileSync(join(f.root, "source.ts"), "export const value=3;\n");
  const working = proposedAgentReview(f.root, AgentReviewKind.Changes);
  recordAgentReview(
    f.root,
    AgentReviewKind.Changes,
    {},
    {
      expected: reviewIdentity(working),
      summary: "Reviewed current working changes",
      verification: "Fixture assertions",
    },
  );
  const historical = proposedAgentReview(f.root, AgentReviewKind.Task, { commit: f.base, base: f.base });
  recordAgentReview(
    f.root,
    AgentReviewKind.Task,
    { commit: f.base, base: f.base },
    {
      expected: reviewIdentity(historical),
      summary: "Reviewed retained history",
      verification: "Fixture assertions",
    },
  );
  checkAgentCommit(f.root);
  checkAgentCommit(f.root, workingReviewTree(f.root));
  expect(f.git(["show", ":source.ts"])).toBe("export const value=2;");
  expect(readFileSync(join(f.root, "source.ts"), "utf8")).toBe("export const value=3;\n");
});

test("snapshot gates allow retaining unfinished experiment records", () => {
  const f = fixture(),
    path = join(f.root, "workbench/experiments/EXP-00.md");
  mkdirSync(join(f.root, "workbench/experiments"));
  const protocol =
    "---\nstatus: Planned\nenvironment: null\n---\n\n# EXP-0: Compare lookup strategies\n\n" +
    requiredExperimentProtocol.map((heading) => `## ${heading}\n\nControlled comparison.\n`).join("\n");
  writeFileSync(path, protocol);
  approveExperimentProtocol(f.root, "demo:EXP-0", readExperimentProtocol(f.root, "demo:EXP-0").digest);
  changeExperimentStatus(f.root, "demo:EXP-0", "Running");
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Record an experiment in progress"]);
  writeFileSync(path, readFileSync(path, "utf8") + "\n## Evidence\n\nMeasured results.\n");
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  writeFileSync(path, readFileSync(path, "utf8").replace("Controlled comparison.", "Different workload."));
  // The unstaged protocol edit cannot invalidate evidence for the staged protocol.
  checkAgentCommit(f.root);
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
});
test("push review covers outgoing work after rebasing without collaborators' local receipts", () => {
  const f = fixture();
  // Simulate fetching a collaborator's commit: their receipt never exists in this clone.
  writeFileSync(join(f.root, "collaborator.ts"), "export const shared=1;\n");
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "collaborator"]);
  const upstream = f.git(["rev-parse", "HEAD"]);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "local work"]);
  finishAgentCommit(f.root);
  expect(() => {
    checkAgentPush(f.root, "HEAD", upstream);
  }).toThrow(/Accumulated work review/);
  f.review(AgentReviewKind.Task, { base: upstream });
  checkAgentPush(f.root, "HEAD", upstream);
  // Retry preserves evidence; updating the destination baseline invalidates it.
  checkAgentPush(f.root, "HEAD", upstream);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Accumulated work review/);
});
test("force-push review reads project ownership from a superseded registry", () => {
  const f = fixture();
  const registry = join(f.root, "workbench/projects.toml");
  const current = readFileSync(registry, "utf8");
  f.git(["checkout", "-b", "published"]);
  writeFileSync(registry, current + '\n[[language_root]]\nlanguage="cpp"\npath="."\ncompilers.retired={}\n');
  f.git(["commit", "-am", "previous toolchain configuration"]);
  f.git(["checkout", "--detach", f.base]);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["commit", "-am", "replacement history"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", "published");
  }).toThrow(/Accumulated work review/);
  f.review(AgentReviewKind.Task, { base: "published" });
  checkAgentPush(f.root, "HEAD", "published");
});

test("pending receipts replace superseded reviews and successful commits release change evidence", () => {
  const f = fixture();
  for (let index = 2; index <= 6; index++) {
    writeFileSync(join(f.root, "source.ts"), `export const value=${String(index)};\n`);
    f.git(["add", "."]);
    f.review();
    f.review(AgentReviewKind.Task, { base: f.base });
  }
  const stored = () =>
    JSON.parse(readFileSync(join(f.root, ".git/workbench/agent-reviews.json"), "utf8")) as {
      reviews: { kind: string }[];
    };
  expect(
    stored()
      .reviews.map((entry) => entry.kind)
      .sort(),
  ).toEqual(["changes", "task"]);
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "reviewed work"]);
  const cleanup = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../../../../bin/workbench.mjs"), "review", "finish-commit"],
    {
      cwd: f.root,
      env: process.env,
      encoding: "utf8",
    },
  );
  expect(cleanup.status, cleanup.stdout + cleanup.stderr).toBe(0);
  expect(stored().reviews.map((entry) => entry.kind)).toEqual(["task"]);
  checkAgentPush(f.root, "HEAD", f.base);
  // Preflight can use the remote's prior snapshot without mutating stored evidence.
  const published = f.git(["rev-parse", "HEAD"]);
  writeFileSync(join(f.root, "source.ts"), "export const value=7;\n");
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "next work"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", published);
  }).toThrow(/Accumulated work review/);
  expect(stored().reviews.map((entry) => entry.kind)).toEqual(["task"]);
  confirmPublication(f, published);
  finishAgentCommit(f.root);
  expect(stored().reviews).toEqual([]);
});
test("working review includes new files without modifying the user's index", () => {
  const f = fixture();
  const index = f.git(["write-tree"]);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  writeFileSync(join(f.root, "new.ts"), "export const added=true;\n");
  const proposed = proposedAgentReview(f.root, AgentReviewKind.Changes);
  expect(proposed.tree).not.toBe(index);
  recordAgentReview(
    f.root,
    AgentReviewKind.Changes,
    {},
    {
      expected: reviewIdentity(proposed),
      summary: "Reviewed all current files",
      verification: "Checks passed",
    },
  );
  expect(f.git(["write-tree"])).toBe(index);
  f.git(["add", "."]);
  checkAgentCommit(f.root);
});
test("disabling review requirements is itself reviewed under the previous policy", () => {
  const f = fixture();
  writeFileSync(
    join(f.root, "workbench/config.toml"),
    `schema_version=1\n${fixtureToolTable}[review]\nchanges=false\ntasks=false\ntask_approvals=false\n`,
  );
  f.git(["add", "."]);
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/Change review/);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "unreviewed policy removal"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Accumulated work review/);
  f.review(AgentReviewKind.Task, { base: f.base });
  checkAgentPush(f.root, "HEAD", f.base);
});
test("a provisional migration may remove retired review links only from the parent", () => {
  const f = fixture();
  const path = join(f.root, "workbench/tasks/TSK-00.md");
  const current = "---\nstatus: Approved\n---\n\n# TSK-0: Preserve the plan\n";
  const previous = current.replace("status: Approved", "status: Approved\nreview_records: [demo:ADR-0]");
  writeFileSync(path, previous);
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Earlier decision"]);
  writeFileSync(path, current);
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root, undefined, true);
  expect(f.git(["show", "HEAD:workbench/tasks/TSK-00.md"])).toContain("review_records");
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Migrate the plan"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Accumulated work review/);
  writeFileSync(path, current.replace("Preserve the plan", "Replace the plan"));
  f.git(["add", "."]);
  f.review();
  expect(() => {
    checkAgentCommit(f.root, undefined, true);
  }).toThrow(/approval/i);
  writeFileSync(path, previous);
  f.git(["add", "."]);
  expect(() => f.review()).toThrow(/review_records/);
});

test("human task decisions gate publication while allowing implementation commits before acceptance", () => {
  const f = fixture();
  const path = join(f.root, "workbench/tasks/TSK-00.md");
  writeFileSync(
    path,
    "---\nstatus: Planned\n---\n\n# TSK-0: Deliver behavior\n\n## Overview\n\nA precise outcome.\n\n## Details\n\n- [x] Verified.\n",
  );
  expect(() => {
    changeTaskStatus(f.root, "TSK-0", "Approved");
  }).toThrow(/Human confirmation/);
  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  changeTaskQueue(f.root, { action: "add", references: ["TSK-0"] });
  changeTaskQueue(f.root, { action: "start", reference: "TSK-0" });
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "implementation"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/human acceptance/i);
  changeTaskQueue(f.root, { action: "implemented", reference: "TSK-0", detail: "Tests passed" });
  const before = f.git(["write-tree"]);
  changeTaskStatus(f.root, "TSK-0", "Accepted", undefined, true);
  expect(f.git(["write-tree"])).toBe(before);
  expect(readTaskDecisions(f.root).find((decision) => decision.status === "Accepted")?.outcome).toBe(
    readTaskGraph(f.root).require("demo:TSK-0").reviewDigest,
  );
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.review(AgentReviewKind.Task, { base: f.base });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "accepted outcome"]);
  checkAgentPush(f.root, "HEAD", f.base);
  writeFileSync(join(f.root, "source.ts"), "export const value=3;\n");
  f.git(["add", "."]);
  f.review();
  f.review(AgentReviewKind.Task, { base: f.base });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "unrelated later work"]);
  checkAgentPush(f.root, "HEAD", f.base);
  writeFileSync(
    path,
    readFileSync(path, "utf8") + "\n## Implementation account\n\nFurther changes to the delivered outcome.\n",
  );
  f.git(["add", "."]);
  f.review();
  f.review(AgentReviewKind.Task, { base: f.base });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "changed outcome"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/acceptance does not cover/);
});

test("a squash preserves reviewed outcomes and requires fresh agent review of the replacement tree", () => {
  const f = fixture(),
    path = "workbench/tasks/TSK-00.md",
    sidecar = "workbench/tasks/TSK-00/results.txt";
  mkdirSync(join(f.root, "workbench/tasks/TSK-00"));
  writeFileSync(join(f.root, sidecar), "Observed the expected result.\n");
  writeFileSync(join(f.root, path), "---\nstatus: Planned\n---\n\n# TSK-0: Verify the result\n");
  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  changeTaskQueue(f.root, { action: "start", reference: "TSK-0" });
  changeTaskQueue(f.root, { action: "implemented", reference: "TSK-0", detail: "Verified behavior." });
  changeTaskStatus(f.root, "TSK-0", "Accepted", undefined, true);
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Accepted result"]);
  const tree = f.git(["rev-parse", "HEAD^{tree}"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  checkAgentPush(f.root, "HEAD", f.base);

  // Model a receipt issued before outcome digests were stored directly.
  const prior = prepareTaskDecisionChange(f.root, "demo:TSK-0", (decisions) =>
    decisions.map((decision) => {
      if (decision.status !== "Accepted") return decision;
      delete decision.outcome;
      return { ...decision, tree };
    }),
  );
  applyTaskDecisionChange(f.root, prior);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "source.ts"]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "--amend", "--no-edit"]);
  expect(f.git(["log", "--format=%T"]).split("\n")).not.toContain(tree);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Accumulated work review is required/);
  f.review(AgentReviewKind.Task, { base: f.base });
  checkAgentPush(f.root, "HEAD", f.base);
  expect(readTaskDecisions(f.root).find((decision) => decision.status === "Accepted")?.tree).toBe(tree);

  const acceptedRecord = readFileSync(join(f.root, path), "utf8");
  writeFileSync(
    join(f.root, path),
    acceptedRecord + "\n## Implementation account\n\nClarified the verification result.\n",
  );
  f.git(["add", path]);
  const revised = readTaskGraph(f.root).require("demo:TSK-0");
  expect(revised.approval?.current).toBe(true);
  expect(revised.acceptanceNeedsReview).toBe(true);
  f.review();
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/acceptance does not cover/);
  writeFileSync(join(f.root, path), acceptedRecord);
  f.git(["add", path]);

  // Supporting material is part of the human decision even when the Markdown record is unchanged.
  f.git(["update-index", "--chmod=+x", sidecar]);
  f.review();
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/human plan approval is required/);
  f.review(AgentReviewKind.Task, { base: f.base });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "--amend", "--no-edit"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/human plan approval is required/);
});

test("publication directs already accepted work without a human decision to outcome review", () => {
  const f = fixture();
  writeFileSync(join(f.root, "workbench/tasks/TSK-00.md"), "---\nstatus: Accepted\n---\n\n# TSK-0: Install tools\n");
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Record legacy delivery"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  const check = () => {
    checkAgentPublication(f.root, "HEAD", f.base, { finalizingTasks: new Set(["demo:TSK-0"]) });
  };

  expect(check).toThrow(/has no recorded human decision.*workbench task accept demo:TSK-0/);
  changeTaskStatus(f.root, "TSK-0", "Accepted", undefined, true);
  expect(check).not.toThrow();
});

test("a renewed plan for accepted work allows only provisional commits before outcome acceptance", () => {
  const f = fixture(),
    path = "workbench/tasks/TSK-00.md",
    record = join(f.root, path);
  writeFileSync(record, "---\nstatus: Planned\n---\n\n# TSK-0: Install tools\n");
  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  changeTaskQueue(f.root, { action: "start", reference: "TSK-0" });
  changeTaskQueue(f.root, { action: "implemented", reference: "TSK-0", detail: "Verified installation." });
  changeTaskStatus(f.root, "TSK-0", "Accepted", undefined, true);
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Accept tools"]);

  writeFileSync(record, readFileSync(record, "utf8") + "\nVerify the signed installation.\n");
  f.git(["add", path]);
  f.review();
  expect(() => {
    checkAgentCommit(f.root, undefined, true);
  }).toThrow(/human plan approval is required/);

  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  writeFileSync(record, readFileSync(record, "utf8") + "\n## Implementation account\n\nVerified signatures.\n");
  f.git(["add", path]);
  f.review();
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/acceptance does not cover/);
  expect(() => {
    checkAgentCommit(f.root, undefined, true);
  }).not.toThrow();
  const delivery = f.git(["commit-tree", f.git(["write-tree"]), "-p", "HEAD", "-m", "Verify signatures"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  expect(() => {
    checkAgentPush(f.root, delivery, f.base);
  }).toThrow(/acceptance does not cover/);
});

test("a developer-requested review can be committed within its scope before the developer accepts its outcome", () => {
  const f = fixture(),
    path = join(f.root, "workbench/tasks/TSK-00.md");
  const plan = "---\nstatus: Planned\n---\n\n# TSK-0: Review ownership\n\n## Review summary\n\nAudit note ownership.\n";
  writeFileSync(path, plan);
  const task = readTaskGraph(f.root).require("demo:TSK-0");
  authorizeProjectReview(f.root, task.reference, task.reviewDigest ?? task.digest);
  expect(readTaskDecisions(f.root)).toMatchObject([{ source: "developer-requested-review", status: "Approved" }]);
  const result =
    readFileSync(path, "utf8") +
    "\n## Implementation account\n\nFixed one stale path. A larger proposal awaits discussion.\n";
  writeFileSync(path, result);
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Review ownership"]);
  f.review(AgentReviewKind.Task, { base: f.base });
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/human acceptance/i);
  writeFileSync(path, result.replace("Audit note ownership.", "Replace the storage design."));
  f.git(["add", "."]);
  f.review();
  expect(() => {
    checkAgentCommit(f.root);
  }).toThrow(/scope changed/);
});

test("delegated work can use uncommitted project approval without inheriting execution state or accepting other source", () => {
  const f = fixture(),
    task = "workbench/tasks/TSK-00.md";
  writeFileSync(join(f.root, task), "---\nstatus: Planned\n---\n\n# TSK-0: Delegated work\n\n- [x] Verify behavior.\n");
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "planned work"]);
  const baseline = f.git(["rev-parse", "HEAD"]),
    staged = f.git(["write-tree"]);
  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  expect(f.git(["write-tree"])).toBe(staged);
  expect(readTaskQueue(f.root).entries.map((entry) => [entry.reference, entry.state])).toEqual([
    ["demo:TSK-0", "Queued"],
  ]);
  changeTaskQueue(f.root, { action: "add", references: ["TSK-0"] });
  changeTaskQueue(f.root, { action: "start", reference: "TSK-0" });
  const checkout = mkdtempSync(join(tmpdir(), "workbench-delegated-"));
  temporary.unshift(checkout);
  f.git(["worktree", "add", "--detach", checkout, baseline]);
  writeFileSync(join(checkout, task), readFileSync(join(f.root, task)));
  writeFileSync(join(checkout, "source.ts"), "export const value=2;\n");
  const command = (args: string[]) => gitBytes(checkout, args).toString().trim();
  const review = (kind = AgentReviewKind.Changes) => {
    const options = {
      staged: true,
      ...(kind === AgentReviewKind.Task ? { base: baseline } : {}),
    };
    const proposed = proposedAgentReview(checkout, kind, options);
    recordAgentReview(checkout, kind, options, {
      expected: reviewIdentity(proposed),
      summary: "Reviewed delegated work",
      verification: "Behavior verified",
    });
  };
  expect(taskDecisionPath(checkout)).toBe(taskDecisionPath(f.root));
  expect(taskQueuePath(checkout) !== undefined && existsSync(taskQueuePath(checkout) ?? "")).toBe(false);
  command(["add", "."]);
  review();
  checkAgentCommit(checkout);

  changeTaskQueue(f.root, { action: "implemented", reference: "TSK-0", detail: "Verified the parent checkout" });
  changeTaskStatus(f.root, "TSK-0", "Accepted", undefined, true);
  writeFileSync(
    join(checkout, task),
    readFileSync(join(f.root, task), "utf8") + "\n## Implementation account\n\nDelivered a different result.\n",
  );
  syncMaps(checkout);
  command(["add", "."]);
  review();
  expect(() => {
    checkAgentCommit(checkout);
  }).toThrow(/acceptance does not cover/);
  command(["-c", "core.hooksPath=/dev/null", "commit", "-m", "delegated implementation"]);
  review(AgentReviewKind.Task);
  expect(() => {
    checkAgentPush(checkout, "HEAD", baseline);
  }).toThrow(/acceptance does not cover/);
  changeTaskStatus(checkout, "TSK-0", "Accepted", undefined, true);
  checkAgentPush(checkout, "HEAD", baseline);
  expect(taskQueuePath(checkout) !== undefined && existsSync(taskQueuePath(checkout) ?? "")).toBe(false);

  // Accepting the delegated outcome preserves the parent's previously accepted version.
  f.git(["add", "."]);
  f.review();
  checkAgentCommit(f.root);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "parent implementation"]);
  f.review(AgentReviewKind.Task, { base: baseline });
  checkAgentPush(f.root, "HEAD", baseline);

  const other = fixture();
  vi.stubEnv("WORKBENCH_STATE_HOME", join(f.root, ".git/local-state"));
  writeFileSync(
    join(other.root, task),
    readFileSync(join(f.root, task), "utf8").replace("status: Accepted", "status: Approved"),
  );
  other.git(["add", "."]);
  other.review();
  expect(readTaskDecisions(other.root)).toEqual([]);
  expect(() => {
    checkAgentCommit(other.root);
  }).toThrow(/human plan approval/);
});

test("review CLI defaults to current files and permits only explicit staged selection", async () => {
  const f = fixture();
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  const staged = f.git(["write-tree"]);
  const current = workingReviewTree(f.root);
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  try {
    const command = () => {
      const review = new Command("review").exitOverride().configureOutput({ writeErr: () => undefined });
      registerAgentReviewCommands(review, f.root);
      return review;
    };
    for (const kind of ["changes", "task"]) {
      const args = kind === "task" ? [kind, "--base", f.base] : [kind];
      await command().parseAsync(args, { from: "user" });
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ tree: current });
      await command().parseAsync([...args, "--staged"], { from: "user" });
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ tree: staged });
      await expect(command().parseAsync([...args, "--working"], { from: "user" })).rejects.toThrow(/unknown option/);
    }
    expect(f.git(["write-tree"])).toBe(staged);
  } finally {
    output.mockRestore();
  }
});

test("explicit task associations survive consumed receipts and branch rebases until publication", () => {
  const f = fixture(),
    task = join(f.root, "workbench/tasks/TSK-00.md");
  writeFileSync(
    task,
    "---\nstatus: Planned\n---\n\n# TSK-0: Approved future work\n\n## Overview\n\nAn approved outcome.\n\n## Details\n\nImplementation details.\n",
  );
  changeTaskStatus(f.root, "TSK-0", "Approved", undefined, true);
  f.git(["add", "."]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "approved plan"]);
  const upstream = f.git(["rev-parse", "HEAD"]);
  f.git(["branch", "upstream"]);
  f.git(["checkout", "-b", "implementation"]);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "."]);
  f.review(AgentReviewKind.Changes, { tasks: ["demo:TSK-0"] });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "implement"]);
  finishAgentCommit(f.root);
  f.git(["checkout", "upstream"]);
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", "other developer"]);
  f.git(["checkout", "implementation"]);
  f.git(["-c", "core.hooksPath=/dev/null", "rebase", "upstream"]);
  const review = f.review(AgentReviewKind.Task, { base: "upstream" });
  expect(review.tasks).toContain("demo:TSK-0");
  expect(() => {
    checkAgentPush(f.root, "HEAD", "upstream");
  }).toThrow(/human acceptance/i);
  expect(readTaskQueue(f.root).entries.map((entry) => entry.state)).toEqual(["Queued"]);
  // Checking the same tip preserves evidence until the remote tracking ref confirms publication.
  checkAgentPush(f.root, "HEAD", "HEAD");
  expect(f.review(AgentReviewKind.Task, { base: "HEAD" }).tasks).toContain("demo:TSK-0");
  confirmPublication(f, f.git(["rev-parse", "HEAD"]));
  finishAgentCommit(f.root);
  expect(f.review(AgentReviewKind.Task, { base: "HEAD" }).tasks).not.toContain("demo:TSK-0");
  expect(upstream).not.toBe(f.git(["rev-parse", "HEAD"]));
});

test("reviewing one task on the outgoing tree does not attest to another task's work", () => {
  const f = fixture();
  const references = ["demo:TSK-0", "demo:TSK-1"];
  for (const [index, reference] of references.entries()) {
    writeFileSync(
      join(f.root, `workbench/tasks/TSK-0${String(index)}.md`),
      `---\nstatus: Planned\n---\n\n# TSK-${String(index)}: Task ${String(index)}\n\nReview this delivery.\n`,
    );
    changeTaskStatus(f.root, reference, "Approved", undefined, true);
  }
  f.git(["add", "workbench"]);
  f.review(AgentReviewKind.Changes, { tasks: references });
  f.git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "implement two tasks"]);
  finishAgentCommit(f.root);

  const first = f.review(AgentReviewKind.Task, { base: f.base, tasks: ["demo:TSK-0"] });
  expect(first.tasks).toEqual(["demo:TSK-0"]);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Accumulated work review is required for demo:TSK-1/);
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/Review range .*remote tip.*[0-9a-f]+ to HEAD/);

  f.review(AgentReviewKind.Task, { base: f.base, tasks: ["demo:TSK-1"] });
  expect(() => {
    checkAgentPush(f.root, "HEAD", f.base);
  }).toThrow(/human acceptance/i);
});

test("older receipt boundaries may occur in either traversal order after a rewrite", () => {
  const f = fixture(),
    task = "demo:TSK-0";
  writeFileSync(
    join(f.root, "workbench/tasks/TSK-00.md"),
    "---\nstatus: Planned\n---\n\n# TSK-0: Reviewed work\n\nVerify this change.\n",
  );
  changeTaskStatus(f.root, task, "Approved", undefined, true);
  f.git(["add", "."]);
  const receipt = f.review(AgentReviewKind.Task, { base: f.base, tasks: [task] });
  // Keep both reviewed trees only in the history before the publication boundary.
  const commit = (tree: string, parent?: string) =>
    f.git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "Fixture"]);
  const earlier = commit(receipt.tree);
  const restored = commit(receipt.base, earlier);
  writeFileSync(join(f.root, "source.ts"), "export const value=2;\n");
  f.git(["add", "."]);
  const remote = commit(f.git(["write-tree"]), restored);
  writeFileSync(join(f.root, "source.ts"), "export const value=3;\n");
  f.git(["add", "."]);
  const tip = commit(f.git(["write-tree"]), remote);
  // The accumulated review is covered. The independent human decision still blocks publication.
  expect(() => {
    checkAgentPublication(f.root, tip, remote, { finalizingTasks: new Set([task]) });
  }).toThrow(/^demo:TSK-0: human acceptance is required before publishing implementation\.$/);
});

test("a large backup branch defers cleanup while preserving exact staged review receipts", () => {
  const f = fixture();
  writeFileSync(join(f.root, "source.ts"), "export const first = 1;\n");
  f.git(["add", "source.ts"]);
  const first = f.review();
  const message = "backup\n\nWorkbench-Provisional: true\n";
  const history =
    Array.from(
      { length: 1001 },
      (_, i) =>
        `commit refs/heads/local-backup\ncommitter Test <test@example.invalid> ${String(1700000000 + i)} +0000\ndata ${String(Buffer.byteLength(message))}\n${message}${i === 0 ? `from ${f.base}\n` : ""}\n`,
    ).join("") + "done\n";
  const imported = spawnSync("git", ["fast-import", "--quiet"], { cwd: f.root, input: history, encoding: "utf8" });
  expect(imported.status, imported.stderr).toBe(0);
  writeFileSync(join(f.root, "source.ts"), "export const next = 2;\n");
  f.git(["add", "source.ts"]);
  const second = f.review();
  const receipts = readFileSync(receiptPath(f.root), "utf8");
  expect(receipts).toContain(first.tree);
  expect(receipts).toContain(second.tree);
});

test("review reads task blobs only for projects registered in the selected tree", () => {
  const { root, git } = fixture();
  const path = "examples/demo/workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "examples/demo/workbench/tasks"), { recursive: true });
  writeFileSync(join(root, path), "unrelated fixture");
  git(["add", path]);
  const unrelated = git(["rev-parse", ":" + path]);
  const reads = vi.spyOn(snapshot, "readGitObjects");
  try {
    expect(proposedAgentReview(root, AgentReviewKind.Changes, { staged: true }).tasks).toEqual([]);
    expect(reads.mock.calls.flatMap(([, oids]) => oids)).not.toContain(unrelated);
  } finally {
    reads.mockRestore();
  }
});

test("publication inspection reports independent blockers without recording decisions or transferring refs", async () => {
  const { git, root, base } = fixture();
  const receiver = join(root, ".git", "receiver");
  git(["init", "--bare", receiver]);
  git(["remote", "add", "origin", receiver]);
  git(["-c", "core.hooksPath=/dev/null", "push", "origin", "HEAD:refs/heads/main"]);
  const config = join(root, "workbench/config.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf8") + 'signed_commits=true\n[git.temporary_branch_prefixes]\norigin=["ci/"]\n',
  );
  // A cloned delivery can have an outstanding decision without any local task association.
  writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "---\nstatus: Approved\n---\n\n# TSK-0: Delivery\n");
  git(["add", "workbench/tasks"]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-am", "feat: deliver\n\nWorkbench-Provisional: true"]);
  const tip = git(["rev-parse", "HEAD"]);
  const before = git(["show-ref"]);
  for (const online of [false, true]) {
    const status = await publicationStatus(root, { online, to: "main" });
    expect(status.previous).toBe(base);
    expect(status.source).toBe(online ? "receiver" : "tracking");
    expect(status.issues.map((issue) => issue.kind)).toEqual(["review", "finalization", "signatures"]);
    expect(status.issues[0]?.tasks).toEqual(["demo:TSK-0"]);
    expect(status.issues[0]?.commands).toEqual([`workbench review task --base ${base} --commit ${tip}`]);
    expect(status.issues.every((issue) => issue.commits?.includes(tip))).toBe(true);
  }
  expect((await publicationStatus(root, { to: "ci/test" })).mode).toBe("temporary");
  expect(git(["show-ref"])).toBe(before);
  expect(existsSync(receiptPath(root))).toBe(false);
  git(["tag", "v1"]);
  expect((await publicationStatus(root, { ref: "refs/tags/v1" })).issues.length).toBeGreaterThan(0);
  git(["remote", "add", "other", join(root, "missing")]);
  const report = await publicationStatus(root, { remote: "other", online: true });
  expect(report.unknown.join(" ")).toContain("Receiver unavailable");
  expect(report.source).toBe("tracking");
  git(["remote", "set-url", "--add", "--push", "origin", receiver]);
  git(["remote", "set-url", "--add", "--push", "origin", root]);
  await expect(publicationStatus(root, { remote: "origin" })).rejects.toThrow(/one push URL/);
});

test("omitted review settings protect adopted work, while pre-adoption history contributes no requirements", () => {
  const { root, git } = fixture();
  const path = "workbench/config.toml";
  git(["rm", "-q", path]);
  const policy = () => reviewPolicy(root, git(["write-tree"]));
  expect(policy()).toEqual({ changes: false, tasks: false, task_approvals: false, serialized_tasks: false });
  writeFileSync(join(root, path), "schema_version=1\n");
  git(["add", path]);
  expect(policy()).toEqual({ changes: true, tasks: true, task_approvals: true, serialized_tasks: false });
  writeFileSync(join(root, path), "[review]\ntasks=false\n");
  git(["add", path]);
  expect(policy()).toEqual({ changes: true, tasks: false, task_approvals: true, serialized_tasks: false });
});

test("serialized publication starts at activation and reports outgoing merges in inspection and enforcement", async () => {
  const { git, root } = fixture();
  const branch = git(["branch", "--show-current"]);
  const commit = (name: string) => {
    git(["-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", name]);
    return git(["rev-parse", "HEAD"]);
  };
  const merge = (name: string) => {
    git(["switch", "-qc", name]);
    commit(name);
    git(["switch", "-q", branch]);
    git(["-c", "core.hooksPath=/dev/null", "merge", "--no-ff", "-m", "Merge " + name, name]);
    return git(["rev-parse", "HEAD"]);
  };
  const writePolicy = (enabled: boolean) => {
    writeFileSync(
      join(root, "workbench/config.toml"),
      `[review]\nchanges=false\ntasks=false\ntask_approvals=false\nserialized_tasks=${String(enabled)}\n`,
    );
    git(["add", "workbench/config.toml"]);
    return commit(enabled ? "Enable serialization" : "Leave serialization disabled");
  };
  const published = writePolicy(false);
  confirmPublication({ root, git }, published);
  merge("before-activation");
  expect((await publicationStatus(root)).issues).toEqual([]);

  writePolicy(true);
  expect((await publicationStatus(root)).issues).toEqual([]);
  const tip = merge("after-activation");
  writePolicy(false);
  const report = await publicationStatus(root);
  expect(report.issues).toEqual([expect.objectContaining({ kind: "task-history", commits: [tip] })]);
  expect(report.issues[0]?.message).toContain("is a merge");
  const ref = "refs/heads/" + branch;
  await expect(
    checkPushPublication(root, [{ localRef: ref, remoteRef: ref, tip, previous: published }], root),
  ).rejects.toThrow(report.issues[0]?.message ?? "Expected a task history blocker");

  confirmPublication({ root, git }, tip);
  expect((await publicationStatus(root)).issues).toEqual([]);
});

test("serialized publication groups deliveries and orders task numbers within each project", async () => {
  const { git, root } = fixture();
  const commit = (name: string) => {
    git(["add", "."]);
    git(["-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-qm", name]);
    return git(["rev-parse", "HEAD"]);
  };
  const task = (path: string, number: string, text: string, status = "Approved") => {
    const directory = join(root, path, "workbench/tasks");
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      join(directory, `TSK-${number.padStart(2, "0")}.md`),
      `---\nstatus: ${status}\n---\n\n# TSK-${number}: Task\n\n${text}\n`,
    );
  };
  writeFileSync(
    join(root, "workbench/config.toml"),
    "[review]\nchanges=false\ntasks=false\ntask_approvals=false\nserialized_tasks=true\n",
  );
  const projects = join(root, "workbench/projects.toml");
  writeFileSync(projects, readFileSync(projects, "utf8") + '[[project]]\nid="sub"\npath="sub"\n');
  const published = commit("Enable serialization");
  confirmPublication({ root, git }, published);

  const step = (a: string, b: string) => "## Delivery checklist\n\n- [" + a + "] Prepare.\n- [" + b + "] Verify.\n";
  task(".", "A", step("x", "x"));
  const skipped = commit("Skip the first delivery");
  expect((await publicationStatus(root)).issues[0]?.commits).toEqual([skipped]);
  git(["reset", "--hard", published]);
  task(".", "A", step("x", " "));
  commit("First delivery");
  task(".", "A", step("x", "x").replace("Verify.", "New scope."));
  const drift = commit("Replace the approved checklist");
  expect((await publicationStatus(root)).issues[0]?.commits).toEqual([drift]);
  git(["reset", "--hard", published]);
  task(".", "A", step("x", " "));
  commit("Prepare");
  task(".", "A", step("x", "x") + "\n## Implementation account\n\nBoth steps verified.");
  commit("Deliver");
  expect((await publicationStatus(root)).issues).toEqual([]);
  git(["reset", "--hard", published]);

  task(".", "A", "First step");
  const first = commit("Start A");
  task(".", "A", "Second step");
  const last = commit("Finish A");
  task("sub", "0", "Deliver subproject task");
  const sub = commit("Deliver subproject task");
  expect((await publicationStatus(root)).issues).toEqual([]);
  task(".", "A", "Third step");
  const repeated = commit("Resume A");
  expect((await publicationStatus(root)).issues).toEqual([
    expect.objectContaining({ kind: "task-history", tasks: ["demo:TSK-A"], commits: [repeated, last] }),
  ]);

  git(["reset", "--hard", sub]);
  task(".", "9", "Older task");
  const older = commit("Deliver task 9");
  expect((await publicationStatus(root)).issues).toEqual([
    expect.objectContaining({ kind: "task-history", tasks: ["demo:TSK-9", "demo:TSK-A"], commits: [older, last] }),
  ]);

  git(["reset", "--hard", first]);
  const taskless = commit("Standalone maintenance");
  task(".", "A", "Continue A");
  const interrupted = commit("Continue task A");
  expect((await publicationStatus(root)).issues[0]?.commits).toEqual([interrupted, first]);

  git(["reset", "--hard", taskless]);
  task(".", "A", "First step", "Accepted");
  task(".", "B", "Deliver a different task");
  commit("Record acceptance and deliver B");
  expect((await publicationStatus(root)).issues).toEqual([]);
  task(".", "C", "New task");
  task("sub", "1", "Another new task");
  const mixed = commit("Deliver two tasks");
  const issues = (await publicationStatus(root)).issues;
  expect(issues).toEqual([expect.objectContaining({ kind: "task-history", commits: [mixed] })]);
  expect(issues[0]?.tasks?.toSorted()).toEqual(["demo:TSK-C", "sub:TSK-1"]);
});
test("default push selection distinguishes upstream, automatic setup, forks and an unfetched destination", async () => {
  const { root, git } = fixture();
  const branch = git(["branch", "--show-current"]);
  const receiver = join(root, ".git/independent");
  git(["init", "-q", "-b", branch, receiver]);
  git([
    "-C",
    receiver,
    "-c",
    "user.email=test@example.invalid",
    "-c",
    "user.name=Test",
    "-c",
    "core.hooksPath=/dev/null",
    "commit",
    "--allow-empty",
    "-qm",
    "Unfetched",
  ]);
  git(["remote", "add", "origin", receiver]);
  git(["config", "push.default", "simple"]);
  await expect(publicationStatus(root)).rejects.toThrow(/upstream/);
  git(["config", "push.autoSetupRemote", "true"]);
  expect((await publicationStatus(root, { online: true })).unknown.join(" ")).toContain("Fetch the destination");
  git(["config", "push.autoSetupRemote", "false"]);
  git(["config", "branch." + branch + ".remote", "origin"]);
  git(["config", "branch." + branch + ".merge", "refs/heads/renamed"]);
  await expect(publicationStatus(root)).rejects.toThrow(/--to/);
  git(["remote", "add", "fork", join(root, "fork")]);
  git(["config", "branch." + branch + ".pushRemote", "fork"]);
  expect(await publicationStatus(root)).toMatchObject({ remote: "fork", remoteRef: "refs/heads/" + branch });
});
