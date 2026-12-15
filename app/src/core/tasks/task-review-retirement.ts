import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { gitWorktrees } from "../git/worktrees.js";
import { DocumentReviewStore } from "../review/document-reviews.js";
import { gitBytes } from "../git/git-snapshot.js";
import { withLiveRecordReads } from "../records/record-observation.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { BoundedState } from "../storage/bounded-state.js";
import { readPlanApproval } from "./task-approval-store.js";
import { decodeState } from "./task-decision-state.js";
import {
  applyTaskDecisionChange,
  prepareTaskDecisionChange,
  readTaskDecisionStates,
  taskDecisionPath,
} from "./task-decisions.js";
import { readTaskGraph, type TaskRecord } from "./task-model.js";
import { readTaskQueue, withTaskLock } from "./task-queue.js";

export function retirementHint(task: TaskRecord) {
  if (
    task.metadata.status !== "Planned" ||
    !task.previouslyApproved ||
    task.approval?.current ||
    task.archived ||
    task.implementation
  )
    return;
  return `If this task number was reused after rewriting history, inspect workbench task retire-reviews ${task.reference} before requesting another review.`;
}

/** A rewritten repository can reuse a reference even though its earlier human decisions are still retained.
 * Never infer a replacement from changes to wording, a branch switch, or a missing file alone. */
export function retireTaskReviews(root: string, reference: string, expected?: string) {
  return withTaskLock(root, () =>
    withLiveRecordReads(() => {
      const task = readTaskGraph(root).require(reference);
      const decisions = readTaskDecisionStates(root);
      const prior = decisions.find((item) => item.reference === reference);
      const path = taskDecisionPath(root);
      if (!prior?.decisions.length || !path) throw new InvalidInput(`${reference}: no retained decisions to retire`);
      if (
        task.metadata.status !== "Planned" ||
        task.approval?.current ||
        task.archived ||
        task.implementation ||
        readTaskQueue(root).entries.some((entry) => entry.reference === reference)
      )
        throw new StateConflict(
          `${reference}: only a new, inactive Planned record with unrelated review evidence is eligible`,
        );

      const file = relative(root, task.path).replaceAll("\\", "/");
      if (gitBytes(root, ["log", "-1", "--format=%H", "HEAD", "--", file]).length)
        throw new StateConflict(`${reference}: already present in this branch's history; retain its reviews`);

      // Decisions are shared, even though each checkout owns its own queue.
      const worktrees = gitWorktrees(root).filter((entry) => !entry.bare);
      const checkout = realpathSync(root);
      for (const { directory } of worktrees) {
        if (!existsSync(directory))
          throw new StateConflict(`Cannot verify the task history of unavailable checkout ${directory}`);
        if (realpathSync(directory) === checkout) continue;
        if (
          existsSync(join(directory, file)) ||
          readTaskQueue(directory).entries.some((entry) => entry.reference === reference) ||
          gitBytes(directory, ["log", "-1", "--format=%H", "HEAD", "--", file]).length
        )
          throw new StateConflict(`${reference}: retain the reviews still associated with ${directory}`);
      }
      const branch = worktrees.find((entry) => realpathSync(entry.directory) === checkout)?.branch;
      const head = gitBytes(root, ["rev-parse", "HEAD"]).toString().trim();
      const unit = "working:" + (branch ?? head);
      const reviews = new DocumentReviewStore(root);
      const targets = [{ unit, target: file }];
      const impact = reviews.planImpact(targets);
      if (impact.documents.some((document) => document.draft) || impact.submitted.length)
        throw new StateConflict(`${reference}: finish or clear open document reviews before retiring decisions`);
      const history = prior.decisions.map((decision) => {
        const previous = readPlanApproval(path, decision);
        return {
          status: decision.status,
          updated: decision.updated,
          digest: decision.digest,
          title: previous?.contents
            .split("\n")
            .find((line) => line.startsWith("# "))
            ?.slice(2),
        };
      });
      const current = task.reviewDigest ?? task.digest;
      const token = createHash("sha256")
        .update(JSON.stringify({ checkout, head, unit, current, prior, impact }))
        .digest("hex");
      const archive = join(path + ".retired", token + ".json");
      if (expected !== undefined) {
        if (expected !== token)
          throw new StateConflict("The task or its review history changed. Preview retirement again.");
        // Write the original decisions before removing any active reference. Snapshots remain content-addressed.
        // A retry after interruption can safely repeat the same archival write.
        const retained = new BoundedState(
          () => archive,
          4 * 1024 * 1024,
          decodeState,
          () => prior,
        );
        retained.write(prior);
        reviews.retireTargets(targets, "retired-task:" + token);
        applyTaskDecisionChange(
          root,
          prepareTaskDecisionChange(root, reference, () => [], decisions),
        );
      }
      return { reference, title: task.title, history, impact, archive, token, retired: expected !== undefined };
    }),
  );
}
