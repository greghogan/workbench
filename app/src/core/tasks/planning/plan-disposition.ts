import { workbenchCommand } from "../../distribution/launcher-identity.js";
import { createHash, randomUUID } from "node:crypto";
import { replaceRecordStatus } from "../../records/record-document.js";
import { withRepositoryOperation } from "../../git/repository-state.js";
import { withCacheLocksSync } from "../../storage/cache-lock.js";
import { InvalidInput, StateConflict } from "../../runtime/input-errors.js";
import { planningCheckouts } from "./planning-retention.js";
import { readTaskGraph } from "../task-model.js";
import {
  clearApprovalRequest,
  withTaskLock,
  writeTaskQueue,
  changeTaskQueue,
  readTaskQueue,
  ensureTaskQueuePath,
} from "../task-queue.js";
import { preparePlanDraftUpdates, savePlanDraft } from "./planning-operations.js";
import { findCapturedPlan, planningWork, readPlan, readPlans } from "./planning-store.js";
import {
  discardPlanClaim,
  preparePlanOperation,
  readPlanOperations,
  removePlanOperation,
  type StoredPlanOperation,
} from "./plan-operation-store.js";
import { parsePlanReference, type PlanIdentity } from "./plan-model.js";
import { transaction } from "./plan-git.js";
import { planReviewImpact, planReviewTargets } from "./plan-reviews.js";
import { captureCheckoutOwner, requireCheckoutOwner } from "../../projects/checkout-owner.js";
import { readGitTree } from "../../git/git-snapshot.js";
import { gitRevision } from "../../git/refs.js";
import { DocumentReviewStore } from "../../review/document-reviews.js";

function forgetRequest(root: string, reference: string) {
  const queue = readTaskQueue(root);
  if (!queue.approvalRequests?.includes(reference)) return;
  clearApprovalRequest(queue, reference);
  writeTaskQueue(root, queue);
}

export function canceledContents(contents: string, reason: string): string {
  if (reason.length > 16384) throw new InvalidInput("Cancellation reason exceeds 16,384 characters");
  const canceled = replaceRecordStatus(contents, "Canceled").trimEnd();
  return reason.trim() ? canceled + `\n\n## Cancellation\n\n${reason.trim()}\n` : canceled + "\n";
}
export function cancelPlan(root: string, identity: PlanIdentity, expected: string, reason: string) {
  const view = readPlan(root, identity);
  if (view.digest !== expected) throw new StateConflict("Plan changed; inspect it before canceling");
  const checkouts = planningCheckouts(root);
  for (const checkout of checkouts)
    if (
      readTaskQueue(checkout).entries.some(
        (entry) => entry.reference === identity.reference && entry.state === "Active",
      )
    )
      throw new StateConflict("Release active work before canceling its plan");
  const result =
    view.document?.metadata.status === "Canceled"
      ? view
      : savePlanDraft(root, identity, canceledContents(view.contents, reason), { expected });
  withRepositoryOperation(
    root,
    () => {
      if (readPlan(root, identity).digest !== result.digest)
        throw new StateConflict("The plan changed after cancellation; preserving its current queue selections");
      for (const checkout of checkouts) {
        withTaskLock(checkout, () => {
          forgetRequest(checkout, identity.reference);
        });
        if (readTaskQueue(checkout).entries.some((entry) => entry.reference === identity.reference))
          changeTaskQueue(checkout, { action: "remove", reference: identity.reference });
      }
    },
    "planning",
  );
  return result;
}
function inspectPlanDeletion(root: string, identity: PlanIdentity, checkouts = planningCheckouts(root)) {
  const { captured, claims } = planningWork(root);
  const plans = readPlans(root, undefined, captured);
  const view = plans.find(({ reference }) => reference === identity.reference);
  if (!view) throw new InvalidInput("Plan not found");
  const reviewTargets = planReviewTargets(view.reference, view.entries);
  const reviews = planReviewImpact(checkouts, reviewTargets);
  const claim = claims.get(identity.reference),
    // The execution graph can already translate a saved reference to its implementation task.
    incoming = [
      ...readTaskGraph(root)
        .tasks.filter((task) => task.parent === identity.reference || task.dependencies.includes(identity.reference))
        .map(({ reference }) => reference),
      ...plans
        .filter(({ document }) => {
          const metadata = document?.metadata;
          return metadata?.parent === identity.reference || metadata?.depends_on?.includes(identity.reference);
        })
        .map(({ reference }) => reference),
    ].sort(),
    queued = checkouts.filter((checkout) =>
      readTaskQueue(checkout).entries.some((entry) => entry.reference === identity.reference),
    ),
    problems = [
      ...(view.conflict ? ["Resolve concurrent edits before deleting the plan"] : []),
      ...(claim && !claim.operation.operation.completed ? ["Recover the interrupted transfer before deleting"] : []),
      ...(incoming.length ? [`Preserve incoming relationships first: ${incoming.join(", ")}`] : []),
      ...(queued.length ? [`Remove the plan from its execution queues first: ${queued.join(", ")}`] : []),
    ],
    digest = createHash("sha256")
      .update(JSON.stringify([view.reference, view.digest, incoming, queued, claim?.operation.tree, problems, reviews]))
      .digest("hex");
  return { view, claim, digest, problems, reviews };
}
export function planDeletion(root: string, identity: PlanIdentity) {
  const { view, claim, digest, problems, reviews } = inspectPlanDeletion(root, identity);
  return {
    reference: identity.reference,
    title: view.document?.title ?? view.name,
    digest,
    problems,
    files: [...view.entries.keys()],
    version: view.digest,
    reviews: reviews.map(({ checkout, documents, submitted }) => ({
      checkout,
      drafts: documents.filter(({ draft }) => draft).map(({ target }) => target),
      comparisons: documents.filter(({ baseline }) => baseline).map(({ target }) => target),
      submitted,
    })),
    ...(claim ? { linkedTask: claim.task } : {}),
  };
}
function finishDeletion(root: string, stored: StoredPlanOperation, checkouts: readonly string[]): string {
  const { operation } = stored;
  if (operation.kind !== "delete") throw new InvalidInput("Plan deletion not found");
  requireCheckoutOwner(root, operation, "this plan deletion");
  const { scope, name, reference } = parsePlanReference(operation.payload.reference);
  const recovery = `refs/workbench/recovery/plan-deletion/${operation.id}/${scope}/${name}`;
  if (gitRevision(root, recovery) !== operation.payload.tree)
    throw new StateConflict("The retained plan deletion snapshot is unavailable");
  if (findCapturedPlan(root, { scope, name, reference }))
    throw new StateConflict("The saved plan still exists. Reconcile its Git references before resuming deletion.");
  const targets = planReviewTargets(reference, readGitTree(root, operation.payload.tree));
  for (const checkout of checkouts) {
    forgetRequest(checkout, reference);
    new DocumentReviewStore(checkout).retireTargets(targets, "retired-plan:" + operation.id);
  }
  removePlanOperation(root, stored);
  return recovery;
}

export function resumePlanDeletion(root: string, id: string): string {
  return withRepositoryOperation(
    root,
    () => {
      const stored = readPlanOperations(root).find(({ operation }) => operation.id === id);
      if (!stored) throw new InvalidInput("Plan deletion not found");
      return finishDeletion(root, stored, planningCheckouts(root));
    },
    "plan-operation",
  );
}

export function deletePlan(root: string, identity: PlanIdentity, expected: string): string {
  return withRepositoryOperation(
    root,
    () => {
      const operations = readPlanOperations(root);
      const checkouts = planningCheckouts(root);
      const pending = operations.find(
        ({ operation }) => operation.kind === "delete" && operation.payload.reference === identity.reference,
      );
      if (pending?.operation.kind === "delete") {
        if (pending.operation.payload.expected !== expected)
          throw new StateConflict(`Finish the interrupted deletion with ${workbenchCommand(root)} task plan recover`);
        return finishDeletion(root, pending, checkouts);
      }
      if (operations.some(({ operation }) => !operation.completed))
        throw new StateConflict(
          `Finish the pending planning operation with ${workbenchCommand(root)} task plan recover`,
        );
      return withCacheLocksSync(checkouts.map(ensureTaskQueuePath), () => {
        const { view, claim, digest, problems } = inspectPlanDeletion(root, identity, checkouts);
        if (digest !== expected) throw new StateConflict("Plan deletion changed; inspect it again");
        if (problems.length) throw new StateConflict(problems.join("\n"));
        const id = randomUUID();
        const recovery = `refs/workbench/recovery/plan-deletion/${id}/${identity.scope}/${identity.name}`;
        const commands = preparePlanDraftUpdates(
          root,
          [{ identity, expected: view.digest }],
          claim?.operation.ref,
          operations,
        );
        if (claim) commands.push(...discardPlanClaim(root, claim, recovery));
        const stored = preparePlanOperation(
          root,
          {
            version: 1,
            id,
            kind: "delete",
            ...captureCheckoutOwner(root),
            completed: false,
            payload: { reference: view.reference, expected, tree: view.tree },
          },
          new Map(),
        );
        transaction(root, [`create ${recovery} ${view.tree}`, `create ${stored.ref} ${stored.tree}`, ...commands]);
        return finishDeletion(root, stored, checkouts);
      });
    },
    "plan-operation",
  );
}
