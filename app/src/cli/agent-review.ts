import { workbenchCommand } from "../core/distribution/launcher-identity.js";
import type { Command } from "commander";
import {
  AgentReviewKind,
  checkAgentPush,
  finishAgentCommit,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
} from "../core/review/agent-review.js";
import { taskReference } from "../core/tasks/task-model.js";
import { wakeFinalization } from "../core/git/finalization-requests.js";
import { publishedReceiverCommits } from "../core/git/push-signatures.js";
import { trustedPreviousRef } from "../core/git/temporary-branches.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../core/diagnostics/diagnostics.mjs";

export function registerAgentReviewCommands(review: Command, root: string): void {
  for (const kind of Object.values(AgentReviewKind))
    review
      .command(kind)
      .description(
        kind === AgentReviewKind.Changes
          ? "Inspect or record agent review of current project files"
          : "Inspect or record accumulated work review (task records are optional)",
      )
      .option("--base <revision>", "Start of the reviewed accumulated work")
      .option("--staged", "Review the Git index instead, for a partial commit")
      .option("--amend", "Review the proposed amended commit")
      .option(
        "--commit <revision>",
        kind === AgentReviewKind.Task
          ? "Review the retained revision against --base"
          : "Review one retained commit against its own parent",
      )
      .option(
        "--task <reference>",
        "Optionally associate a task record with this review (repeatable)",
        (value: string, previous: string[]) => [...previous, value],
        [],
      )
      .option("--record", "Record the completed agent review")
      .option("--expected <digest>", "Identity of the inspected review snapshot")
      .option("--summary <text>", "Review scope, findings resolved, and remaining limitations")
      .option("--verification <text>", "Verification performed and its result")
      .action(
        (options: {
          commit?: string;
          base?: string;
          amend?: boolean;
          staged?: boolean;
          task: string[];
          record?: boolean;
          expected?: string;
          summary?: string;
          verification?: string;
        }) => {
          const selection = { ...options, tasks: options.task.map((value) => taskReference(root, value)) };
          if (options.record) {
            if (!options.expected || !options.summary?.trim() || !options.verification?.trim())
              throw new Error(
                "Recording review requires --expected, --summary, and --verification after inspecting the snapshot",
              );
            const pending = recordAgentReview(root, kind, selection, {
              expected: options.expected,
              summary: options.summary,
              verification: options.verification,
            });
            console.log(`Recorded ${kind} review for ${pending.tree}.`);
            void wakeFinalization(root);
          } else {
            const pending = proposedAgentReview(root, kind, selection);
            console.log(
              JSON.stringify(
                {
                  kind,
                  base: pending.base,
                  tree: pending.tree,
                  parentTrees: pending.parentTrees,
                  tasks: pending.tasks,
                  digest: reviewIdentity(pending),
                },
                null,
                2,
              ),
            );
          }
        },
      );
  review.command("finish-commit", { hidden: true }).action(async () => {
    await finishCommit(root);
  });
  review
    .command("check-push", { hidden: true })
    .argument("<repository>")
    .argument("<tip>")
    .argument("<remote>")
    .action((repository: string, tip: string, remote: string) => {
      const endpoint = process.env.WORKBENCH_PUSH_REMOTE_URL ?? "";
      const ref = process.env.WORKBENCH_PUSH_REMOTE_REF ?? "";
      const trusted = trustedPreviousRef(repository, endpoint, ref, tip, remote);
      checkAgentPush(repository, tip, trusted, () => publishedReceiverCommits(repository, endpoint, tip, remote));
    });
}

export async function finishCommit(root: string, expected?: string): Promise<void> {
  finishAgentCommit(root, expected);
  try {
    const { finishPlanTransfers } = await import("../core/tasks/planning/plan-retirement.js");
    finishPlanTransfers(root);
  } catch (error) {
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Degraded,
      {},
      error,
      `Commit saved; finish the planning handoff with ${workbenchCommand(root)} task plan recover`,
    );
  }
  await wakeFinalization(root);
}
