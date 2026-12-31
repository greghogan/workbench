import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { reviewDelivery } from "../../fixtures/review-units.mts";
import {
  captureCommittedReview,
  committedReview,
  pendingCommitReviews,
} from "../../../src/core/review/review-units.ts";
import { mkdtempSync, rmSync, renameSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { once } from "node:events";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { distribution, git } from "../../fixtures/adoption.mjs";
import {
  approveReviewFiles,
  approveCapturedReviews,
  reviewStatus,
  ReviewSource,
  reviewedBaselines,
} from "../../../src/core/review/review-service.ts";
import { receiptPath } from "../../../src/core/review/agent-review.ts";
import { GitSnapshot } from "../../../src/core/git/git-snapshot.ts";
import {
  checkProvisionalPush,
  provisionalCommits,
  removeProvisionalTrailer,
  provisionalCommitRequested,
  provisionalEnvironment,
  provisionalMessage,
  reviewedCommit,
} from "../../../src/core/git/commit-history.ts";
import { checkCommitReview } from "../../../src/cli/commit-workflow.ts";
import { provisionalFixtures } from "../../fixtures/provisional-commits.mjs";
import { configureGitHooks } from "../../../src/core/projects/projects.ts";

const { fixture, project } = provisionalFixtures();

test.skipIf(process.platform === "win32")(
  "a pinned commit finishes its own review while direct Git uses PATH",
  async () => {
    const f = await fixture();
    f.run("config", "set", "--scope", "project", "checks.allow_empty", "true");
    f.run("sync");
    configureGitHooks(f.root, f.runtime);
    git(f.root, "add", ".");
    f.review();
    const marker = join(f.state, "wrong-launcher");
    const cli = join(f.runtime, "bin/workbench.mjs");
    writeFileSync(
      join(f.state, "workbench"),
      `#!/bin/sh
if [ "$1 $2" = "review finish-commit" ]; then
  : > "$WRONG_LAUNCHER"
  exit 17
fi
exec node "$PINNED_CLI" "$@"
`,
      { mode: 0o755 },
    );
    const env = [
      `PATH=${f.state}${delimiter}${process.env.PATH ?? ""}`,
      `WRONG_LAUNCHER=${marker}`,
      `PINNED_CLI=${cli}`,
    ];
    const saved = f.invoke("env", [...env, process.execPath, cli, "commit", "--provisional", "-m", "feat: save draft"]);
    expect(saved.status, saved.stdout + saved.stderr).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(git(f.root, "log", "-1", "--format=%B")).toContain("Workbench-Provisional: true");

    const direct = f.invoke("env", [...env, "git", "hook", "run", "post-commit"]);
    expect(existsSync(marker)).toBe(true);
    expect(direct.status).not.toBe(0);
    expect(direct.stderr).toMatch(/Commit saved.*workbench review finish-commit/);
  },
);

test.skipIf(process.platform === "win32")(
  "a failed handoff reports the saved commit and can be retried without committing again",
  async () => {
    const { f } = await project();
    f.review();
    // A chained hook damages the review state after Git has advanced HEAD.
    const post = join(f.root, ".githooks", "post-commit");
    renameSync(post, post + ".original");
    writeFileSync(
      post,
      `#!/bin/sh
set -eu
bash "$ORIGINAL_HOOK"
mv "$RECEIPTS" "$RECEIPTS.before"
printf 'invalid' > "$RECEIPTS"
`,
      { mode: 0o755 },
    );
    const receipts = receiptPath(f.root);
    const result = f.invoke("env", [
      `ORIGINAL_HOOK=${post}.original`,
      `RECEIPTS=${receipts}`,
      process.execPath,
      join(f.runtime, "bin/workbench.mjs"),
      "commit",
      "--provisional",
      "-m",
      "feat: persist before bookkeeping",
    ]);
    const saved = git(f.root, "rev-parse", "HEAD");
    expect(git(f.root, "log", "-1", "--format=%s")).toBe("feat: persist before bookkeeping");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(saved.slice(0, 12));
    expect(result.stderr.replace(/\s+/g, " ")).toContain("workbench review finish-commit");
    renameSync(receipts + ".before", receipts);
    f.run("review", "finish-commit");
    expect(git(f.root, "rev-parse", "HEAD")).toBe(saved);
  },
);

test.skipIf(process.platform !== "linux")(
  "records-only commit hooks run with a machine jobserver socket present",
  async () => {
    const f = await fixture();
    f.run("config", "set", "--scope", "project", "checks.allow_empty", "true");
    f.run("sync");
    configureGitHooks(f.root, distribution);
    git(f.root, "add", ".");
    f.review();
    git(f.root, "commit", "-qm", "Records-only baseline");

    const runtime = join(f.state, "unused-system-runtime");
    mkdirSync(runtime);
    const server = createServer();
    server.listen(join(runtime, "jobs.sock"));
    await once(server, "listening");
    const marker = join(f.state, "bwrap-called");
    writeFileSync(join(f.state, "bwrap"), '#!/bin/sh\n: > "$WORKBENCH_TEST_BWRAP"\nexit 1\n', { mode: 0o755 });
    try {
      const result = f.invoke("env", [
        `PATH=${f.state}${delimiter}${join(f.runtime, "bin")}${delimiter}${process.env.PATH ?? ""}`,
        `WORKBENCH_TEST_BWRAP=${marker}`,
        "git",
        "hook",
        "run",
        "pre-commit",
      ]);
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout + result.stderr).toContain("structural checks only");
      expect(existsSync(marker)).toBe(false);
    } finally {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
  },
);

test("provisional commits retain review baselines and stay local until reviewed publication", async () => {
  const { f, base, path, stage } = await project();
  git(f.root, "branch", "-M", "feature");
  const remote = join(f.state, "remote.git");
  git(f.root, "init", "--bare", "--quiet", remote);
  git(f.root, "remote", "add", "origin", remote);
  git(remote, "fetch", "--quiet", f.root, `${base}:refs/heads/main`);
  f.review();
  f.run("commit", "--provisional", "-m", "feat: record draft");
  expect(git(f.root, "log", "-1", "--format=%B")).toContain("Workbench-Provisional: true");
  expect(reviewedCommit(f.root, "HEAD")).toBe(base);
  expect(new GitSnapshot(f.root).head).toBe(git(f.root, "rev-parse", "HEAD"));
  expect(reviewStatus(f.root, ReviewSource.Working).changes).toEqual([]);
  expect(pendingCommitReviews(f.root)[0]?.changes).toEqual([expect.objectContaining({ path, approved: false })]);
  stage("Revised draft");
  f.review();
  const piped = f.invoke(
    process.execPath,
    [join(f.runtime, "bin/workbench.mjs"), "commit", "--provisional", "--file", "-"],
    "refactor: refine draft\n",
  );
  expect(piped.status, piped.stdout + piped.stderr).toBe(0);
  approveCapturedReviews(f.root, captureCommittedReview(f.root, "HEAD").captured, false);
  stage("Further refinement");
  f.review();
  const message = join(f.state, "commit-message"),
    parent = git(f.root, "rev-parse", "HEAD^");
  writeFileSync(message, "fix: refine proposed decision\n");
  f.run("commit", "--provisional", "--amend", "--file", message);
  expect(git(f.root, "rev-parse", "HEAD^")).toBe(parent);
  expect(reviewedBaselines(f.root).get(path)).toBeUndefined();
  expect(committedReview(f.root, "HEAD").changes[0]?.approved).toBe(false);
  git(f.root, "checkout", "-b", "integration", base);
  expect(f.invoke("git", ["merge", "--ff-only", "feature"]).status).toBe(0);
  const pushed = f.invoke("git", ["push", "origin", "HEAD:main"]);
  expect(pushed.status).not.toBe(0);
  expect(pushed.stderr).toContain("provisional commits");
  expect(git(remote, "rev-parse", "refs/heads/main")).toBe(base);
  git(f.root, "reset", "--soft", base);
  const final = reviewStatus(f.root, ReviewSource.Staged);
  approveReviewFiles(
    f.root,
    final.changes.map((change) => ({ path: change.path, digest: change.digest })),
    false,
  );
  f.review();
  f.run("commit", "-m", "feat: accept reviewed result");
  expect(git(f.root, "log", "-1", "--format=%B")).not.toContain("Workbench-Provisional");
  reviewDelivery(f.root, base);
  const published = f.invoke("git", ["push", "origin", "HEAD:main"]);
  expect(published.status, published.stdout + published.stderr).toBe(0);
  expect(reviewStatus(f.root, ReviewSource.Working).changes).toEqual([]);
});

test("an entirely provisional history retains an empty baseline and cannot reach a new remote", async () => {
  const f = await fixture();
  git(f.root, "add", ".");
  git(f.root, "commit", "-qm", "Initial draft\n\nWorkbench-Provisional: true");
  expect(reviewedCommit(f.root, "HEAD")).toBe("");
  const snapshot = new GitSnapshot(f.root);
  expect(snapshot.committed.size).toBeGreaterThan(0);
  expect(snapshot.staged.has("workbench/CHARTER.md")).toBe(true);
  expect(pendingCommitReviews(f.root)[0]?.changes.some((change) => change.charter)).toBe(true);
  expect(() => {
    checkProvisionalPush(f.root, "HEAD", "0".repeat(40));
  }).toThrow(/provisional commit/);
  const original = git(f.root, "rev-parse", "HEAD"),
    replacement = git(f.root, "commit-tree", git(f.root, "write-tree"), "-m", "Unmarked replacement");
  git(f.root, "replace", original, replacement);
  expect(reviewedCommit(f.root, original)).toBe("");
  expect(() => {
    checkProvisionalPush(f.root, "HEAD", "0".repeat(40));
  }).toThrow(/provisional commit/);
});

test("the message hook binds provisional intent to the final trailer and exact staged snapshot", async () => {
  const f = await fixture(),
    path = join(f.state, "message"),
    tree = git(f.root, "write-tree");
  writeFileSync(path, "Draft\n\nWorkbench-Provisional: true\n");
  expect(() => {
    checkCommitReview(f.root, path, tree);
  }).toThrow(/workbench commit --provisional/);
  vi.stubEnv(provisionalEnvironment, tree);
  checkCommitReview(f.root, path, tree);
  writeFileSync(
    path,
    "Draft\n\nWorkbench-Provisional: true\n\n# ------------------------ >8 ------------------------\n" +
      "diff --git a/file b/file\n+" +
      "x".repeat(2 * 1024 * 1024) +
      "\n\nWorkbench-Provisional: false\n",
  );
  checkCommitReview(f.root, path, tree);
  writeFileSync(path, "Draft\n");
  expect(() => {
    checkCommitReview(f.root, path, tree);
  }).toThrow(/requires the Workbench-Provisional/);
  expect(() => provisionalCommitRequested("a".repeat(40))).toThrow(/snapshot changed/);
  for (const message of [
    "Draft\n\nWorkbench-Provisional: false\n",
    "Draft\n\nWorkbench-Provisional: true\nWorkbench-Provisional: true\n",
  ])
    expect(() => provisionalMessage(f.root, message)).toThrow(/reserved/);
});

test("Git markers are counted after parsing across history pages", ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-markers-"));
  onTestFinished(() => {
    rmSync(root, { recursive: true, force: true });
  });
  git(root, "init", "-q");
  const range = (name: string, body: string) => {
    const commits = Array.from({ length: 1001 }, (_, i) => {
      const message = `Example ${String(i)}\n\n${body}\n`;
      return `commit refs/heads/${name}\ncommitter Test <test@example.invalid> ${String(1700000000 + i)} +0000\ndata ${String(Buffer.byteLength(message))}\n${message}\n`;
    });
    execFileSync("git", ["-C", root, "fast-import", "--quiet"], { input: commits.join("") + "done\n" });
    return git(root, "rev-parse", name).trim();
  };
  const quoted = range("quoted", "Workbench-Provisional: true\n\nExample only.");
  expect(provisionalCommits(root, quoted)).toEqual([]);
  checkProvisionalPush(root, quoted, "0".repeat(40));
  const actual = range("marked", "WorkBench-Provisional : true");
  expect(() => provisionalCommits(root, actual)).toThrow(/at most 1000/);
  expect(() => {
    checkProvisionalPush(root, actual, "0".repeat(40));
  }).toThrow(/1001 provisional/);
  expect(reviewedCommit(root, actual)).toBe("");
  const message = "Example\n\nWorkBench-Provisional :\n true\nSigned-off-by: Author\n";
  expect(removeProvisionalTrailer(root, message)).toBe("Example\n\nSigned-off-by: Author\n");
});
