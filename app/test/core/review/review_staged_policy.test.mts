import {
  AgentReviewKind,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
} from "../../../src/core/review/agent-review.ts";
import { fixtureToolTable } from "../../fixtures/project-pin.mts";
import { promised } from "../../fixtures/promised.mjs";
import { required } from "../../../src/core/runtime/invariants.ts";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { expect, test, vi } from "vitest";
import { checkReview } from "../../../src/core/review/review-check.js";
import { distribution } from "../../fixtures/adoption.mjs";
import { approveLocalPolicy, reviewLocalPolicy } from "../../../src/core/collections/local-policy.ts";
import { policyCompatibility } from "../../../src/core/collections/policy-compatibility.ts";
import { withStagedPolicyReview } from "../../../src/core/review/review-policy.ts";
import { reviewFixtures } from "../../fixtures/review-interaction.mjs";
import { approveReviewFiles, reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";

const state = vi.hoisted(() => ({
  answers: [] as string[],
  question: vi.fn<(prompt: string) => Promise<string>>(),
  close: vi.fn(),
  terminal: true,
  documents: [] as string[],
}));

vi.mock("../../../src/cli/terminal/terminal-choice.js", () => ({ terminalAvailable: () => state.terminal }));

vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question: state.question, close: state.close, on: vi.fn() }),
}));

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn(
      (command: string, args: readonly string[] = [], options?: import("node:child_process").SpawnSyncOptions) => {
        if (options?.stdio !== "inherit") return actual.spawnSync(command, args, options);
        const result = actual.spawnSync(command, args, { encoding: "utf8" });
        state.documents.push(result.stdout);
        return result;
      },
    ),
  };
});

const fixture = reviewFixtures(state);

test.each(["project", "decision", "local"])(
  "compatibility acknowledgment rejects policies changed since inspection: %s",
  async (kind) => {
    const { base, receipt } = await fixture.localFixture();
    await expect(
      withStagedPolicyReview(fixture.root, (review) =>
        promised(() => {
          if (kind === "project") {
            const path = join(fixture.root, "workbench/projects.toml");
            writeFileSync(path, readFileSync(path, "utf8").replace('id = "demo"', 'id = "renamed"'));
            fixture.git("add", path);
          } else if (kind === "decision") {
            const path = join(fixture.root, "workbench/decisions/ADR-00.md");
            writeFileSync(path, readFileSync(path, "utf8").replace("Use the scheduler.", "Changed policy."));
            fixture.git("add", path);
          } else {
            const draft = join(base, ".drafts/machine/workbench/decisions/ADR-00.md");
            writeFileSync(draft, readFileSync(draft, "utf8").replace("substantial work", "all builds"));
            approveLocalPolicy(base, "machine", reviewLocalPolicy(base, "machine").digest, true);
          }
          review.acknowledge(review.status.digest, true);
        }),
      ),
    ).rejects.toThrow(/changed during review/);
    expect(existsSync(receipt)).toBe(false);
    expect(() => {
      checkReview(fixture.root);
    }).toThrow(/human review/);
  },
);

test("compatibility status exposes checkout paths and excludes independent exports", async () => {
  await fixture.localFixture();
  const exported = join(fixture.root, "exports/company/workbench/decisions/ADR-00.md");
  mkdirSync(join(exported, ".."), { recursive: true });
  writeFileSync(exported, "Not project policy.\n");
  fixture.git("add", ".");
  await withStagedPolicyReview(fixture.root, (review) => {
    expect(review.status.project).toBe(policyCompatibility(fixture.root).project);
    expect(review.status.project_sources).toEqual([
      { id: "demo", scopes: ["."], decision_map: join(fixture.root, "workbench/decision-map.md") },
    ]);
    expect(Object.hasOwn(review, "directory")).toBe(false);
  });
});

test("unrelated code and configuration staging do not invalidate compatibility review", async () => {
  const { receipt } = await fixture.localFixture();
  await withStagedPolicyReview(fixture.root, (review) => {
    writeFileSync(join(fixture.root, "implementation.txt"), "Unrelated code.\n");
    const path = join(fixture.root, "workbench/config.toml");
    writeFileSync(path, `${readFileSync(path, "utf8")}\n# Unrelated formatting\n`);
    fixture.git("add", ".");
    review.acknowledge(review.status.digest, true);
    review.check();
  });
  expect((JSON.parse(readFileSync(receipt, "utf8")) as { digest: string }).digest).toBe(
    policyCompatibility(fixture.root).digest,
  );
});

test("the CLI acknowledges reviewed staged policies independently of unstaged policy and human approval", async () => {
  const { decision, receipt } = await fixture.localFixture();
  const stagedProject = policyCompatibility(fixture.root).project;
  writeFileSync(decision, readFileSync(decision, "utf8").replace("Use the scheduler.", "Unstaged policy."));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [join(distribution, "bin/workbench.mjs"), "collection", "compatibility", ...args], {
      cwd: fixture.root,
      encoding: "utf8",
    });
  const inspection = run("--staged");
  expect(inspection.status, inspection.stderr).toBe(0);
  const status = JSON.parse(inspection.stdout) as {
    project: string;
    selection: string;
    digest: string;
    project_sources: { decision_map: string }[];
  };
  expect(status.project).toBe(stagedProject);
  expect(status.selection).toBe("staged");
  expect(required(status.project_sources[0], "Expected fixture value").decision_map).toBe(
    join(fixture.root, "workbench/decision-map.md"),
  );
  expect(run("acknowledge", "--staged", "--digest", status.digest).status).not.toBe(0);
  expect(existsSync(receipt)).toBe(false);
  const acknowledgment = run("acknowledge", "--staged", "--digest", status.digest, "--reviewed");
  expect(acknowledgment.status, acknowledgment.stderr).toBe(0);
  expect((JSON.parse(readFileSync(receipt, "utf8")) as { project: string }).project).toBe(stagedProject);
  expect(policyCompatibility(fixture.root).status).toBe("review-required");
  expect(run("check", "--staged").status).toBe(0);
  expect(run("--staged", "check").status).toBe(0);
  expect(run("check").status).not.toBe(0);
  await withStagedPolicyReview(fixture.root, (review) =>
    promised(() => {
      expect(review.status.status).toBe("current");
    }),
  );
  expect(() => {
    checkReview(fixture.root);
  }).toThrow(/human review/);
});

test.each([false, true])("staged compatibility snapshots are removed after callback failure %s", async (fail) => {
  await fixture.localFixture();
  const scratch = join(fixture.root, ".git", "policy-scratch");
  mkdirSync(scratch);
  for (const name of ["TMPDIR", "TEMP", "TMP"]) vi.stubEnv(name, scratch);
  const run = () =>
    withStagedPolicyReview(fixture.root, () => {
      expect(readdirSync(scratch)).toHaveLength(1);
      if (fail) throw new Error("review interrupted");
    });
  if (fail) await expect(run()).rejects.toThrow("review interrupted");
  else await run();
  expect(readdirSync(scratch)).toEqual([]);
});

test("commit message hooks use staged policy and configuration while preserving Git settings", async () => {
  const { decision } = await fixture.localFixture();
  const config = join(fixture.root, "workbench/config.toml");
  const stagedConfig = `schema_version=1\n${fixtureToolTable}[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[commit]\nstyle="conventional"\n`;
  writeFileSync(config, stagedConfig);
  const hook = join(fixture.root, ".githooks/commit-msg");
  mkdirSync(join(hook, ".."), { recursive: true });
  copyFileSync(join(distribution, ".githooks/commit-msg"), hook);
  copyFileSync(join(distribution, ".githooks/verify-staged.mjs"), join(fixture.root, ".githooks/verify-staged.mjs"));
  chmodSync(hook, 0o755);
  fixture.git("config", "core.hooksPath", ".githooks");
  fixture.git("config", "core.commentChar", ";");
  fixture.git("add", ".");
  const stagedDecision = readFileSync(decision, "utf8");
  await withStagedPolicyReview(fixture.root, (review) => {
    review.acknowledge(review.status.digest, true);
  });
  const pending = reviewStatus(fixture.root, ReviewSource.Staged);
  approveReviewFiles(
    fixture.root,
    pending.changes.map((change) => ({ path: change.path, digest: change.digest })),
    false,
  );
  writeFileSync(decision, stagedDecision.replace("Use the scheduler.", "Unstaged policy."));
  expect(policyCompatibility(fixture.root).status).toBe("review-required");
  const selected = { staged: true };
  const staged = proposedAgentReview(fixture.root, AgentReviewKind.Changes, selected);
  recordAgentReview(fixture.root, AgentReviewKind.Changes, selected, {
    expected: reviewIdentity(staged),
    summary: "Reviewed staged conventional policy",
    verification: "Staged policy and protected records acknowledged",
  });
  const message = "fix: preserve staged policy\n\n; ignored Git comment\n";
  const messageFile = join(fixture.root, ".git/COMMIT_EDITMSG");
  const scratch = join(fixture.root, ".git/message-scratch");
  mkdirSync(scratch);
  const run = (...args: string[]) =>
    spawnSync("git", ["-C", fixture.root, ...args], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: [join(distribution, "bin"), process.env.PATH ?? ""].join(delimiter),
        TMPDIR: scratch,
      },
    });
  for (const workingConfig of [
    stagedConfig.replace('style="conventional"', 'style="area"\nprefixes=["other"]'),
    "invalid TOML [\n",
  ]) {
    writeFileSync(config, workingConfig);
    writeFileSync(messageFile, message);
    const accepted = run("hook", "run", "commit-msg", "--", ".git/COMMIT_EDITMSG");
    expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0);
    expect(readFileSync(messageFile, "utf8")).toBe(message);
    expect(readFileSync(config, "utf8")).toBe(workingConfig);
    expect(readdirSync(scratch)).toEqual([]);
    writeFileSync(messageFile, "Invalid unprefixed subject\n");
    const rejected = run("hook", "run", "commit-msg", "--", ".git/COMMIT_EDITMSG");
    expect(rejected.status).not.toBe(0);
    expect(rejected.stderr).toMatch(/Conventional Commit/);
    expect(readdirSync(scratch)).toEqual([]);
  }
  writeFileSync(messageFile, message);
  const committed = run(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "--quiet",
    "--cleanup=verbatim",
    "-F",
    messageFile,
  );
  expect(committed.status, committed.stdout + committed.stderr).toBe(0);
  expect(run("show", "HEAD:workbench/decisions/ADR-00.md").stdout).toBe(stagedDecision);
  expect(readFileSync(decision, "utf8")).not.toBe(stagedDecision);
});
