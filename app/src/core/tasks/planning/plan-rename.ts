import { randomUUID } from "node:crypto";
import { readGitTree, type GitEntry } from "../../git/git-snapshot.js";
import { withRepositoryOperation } from "../../git/repository-state.js";
import { InvalidInput, StateConflict } from "../../runtime/input-errors.js";
import { parsePlanReference, type PlanIdentity } from "./plan-model.js";
import { DocumentReviewStore } from "../../review/document-reviews.js";
import { preparePlanDraftUpdates, type PlanDraftUpdate } from "./planning-operations.js";
import { readPlan, readPlans, type PlanView } from "./planning-store.js";
import { planClaims, readPlanOperations, removePlanOperation, writePlanOperation } from "./plan-operation-store.js";
import { rewrittenPlanEntries, updatePlanQueueReferences } from "./plan-updates.js";
import { captureCheckoutOwner, requireCheckoutOwner } from "../../projects/checkout-owner.js";
import { transaction } from "./plan-git.js";
import { planningCheckouts } from "./planning-retention.js";
import { planReviewMoves, planReviewTargets } from "./plan-reviews.js";

function reviewMoves(before: PlanIdentity, after: PlanIdentity, paths: Iterable<string>) {
  return planReviewMoves(
    planReviewTargets(before.reference, paths),
    (target) => after.reference + target.slice(before.reference.length),
    (location) => {
      const url = new URL(location, "http://workbench.invalid");
      const segments = url.pathname.split("/");
      const route = segments.findIndex((segment, index) => {
        const next = segments[index + 1];
        return segment === "plans" && next !== undefined && decodeURIComponent(next) === before.reference;
      });
      if (route === -1) return location;
      segments[route + 1] = encodeURIComponent(after.reference).replaceAll("%3A", ":");
      return segments.join("/") + url.search + url.hash;
    },
  );
}

export function renamePlan(
  root: string,
  before: PlanIdentity,
  after: PlanIdentity,
  expected: string,
  options: { onRecorded?: () => void; onApplied?: () => void } = {},
): PlanView {
  const stored = withRepositoryOperation(
    root,
    (operations) => {
      if (before.scope !== after.scope || before.reference === after.reference)
        throw new InvalidInput("Rename to a different plan name in the same project scope");
      const views = readPlans(root),
        selected = views.find((view) => view.reference === before.reference);
      if (selected?.digest !== expected) throw new StateConflict("Plan changed; inspect it before renaming");
      if (selected.conflict) throw new StateConflict("Resolve concurrent plan edits before renaming");
      const claimed = new Set(planClaims(root, operations).map(({ reference }) => reference));
      if (views.some((view) => view.reference === after.reference) || claimed.has(after.reference))
        throw new StateConflict("The new plan name is already in use");
      const moves = reviewMoves(before, after, selected.entries.keys());
      for (const checkout of planningCheckouts(root)) new DocumentReviewStore(checkout).checkRekeys(moves);
      const mapping = new Map([[before.reference, after.reference]]),
        attachments = new Map<string, GitEntry>(),
        changes: { reference: string; expected?: string; content?: string }[] = [];
      const record = (identity: PlanIdentity, view?: PlanView, entries?: ReadonlyMap<string, GitEntry>) => {
        if (view?.conflict) throw new StateConflict(`Resolve concurrent edits to ${view.reference} before renaming`);
        if (claimed.has(identity.reference))
          throw new StateConflict(`Edit the implementation task for ${identity.reference}`);
        const index = changes.length;
        if (entries) for (const [path, entry] of entries) attachments.set(`changes/${String(index)}/${path}`, entry);
        changes.push({
          reference: identity.reference,
          ...(view ? { expected: view.digest } : {}),
          ...(entries ? { content: `changes/${String(index)}/` } : {}),
        });
      };
      record(before, selected);
      record(after, undefined, rewrittenPlanEntries(root, selected.entries, mapping) ?? selected.entries);
      for (const view of views) {
        if (view.reference === before.reference) continue;
        const entries = rewrittenPlanEntries(root, view.entries, mapping);
        if (entries) record(view, view, entries);
      }
      return writePlanOperation(
        root,
        {
          version: 1,
          id: randomUUID(),
          kind: "rename",
          ...captureCheckoutOwner(root),
          completed: false,
          payload: { before: before.reference, after: after.reference, changes },
        },
        attachments,
      );
    },
    "planning",
  );
  options.onRecorded?.();
  resumePlanRename(root, stored.operation.id, options);
  return readPlan(root, after);
}

export function resumePlanRename(root: string, id: string, options: { onApplied?: () => void } = {}): string {
  return withRepositoryOperation(
    root,
    () => {
      const operations = readPlanOperations(root);
      const stored = operations.find((entry) => entry.operation.id === id);
      if (stored?.operation.kind !== "rename") throw new InvalidInput("Plan rename not found");
      requireCheckoutOwner(root, stored.operation, "this plan rename");
      const before = parsePlanReference(stored.operation.payload.before),
        after = parsePlanReference(stored.operation.payload.after);
      const files = readGitTree(root, stored.tree),
        changes = stored.operation.payload.changes.map((change): PlanDraftUpdate => {
          const content = change.content;
          const entries = content
            ? new Map(
                [...files]
                  .filter(([path]) => path.startsWith(content))
                  .map(([path, entry]) => [path.slice(content.length), entry]),
              )
            : undefined;
          return {
            identity: parsePlanReference(change.reference),
            ...(change.expected ? { expected: change.expected } : {}),
            ...(entries ? { entries } : {}),
          };
        });
      const current = new Map(readPlans(root).map((view) => [view.reference, view])),
        applied = changes.every((change) => {
          const view = current.get(change.identity.reference);
          if (!change.entries) return !view;
          return (
            view?.entries.size === change.entries.size &&
            [...change.entries].every(
              ([path, entry]) =>
                view.entries.get(path)?.oid === entry.oid && view.entries.get(path)?.mode === entry.mode,
            )
          );
        });
      if (!applied) {
        const commands = preparePlanDraftUpdates(root, changes, stored.ref, operations);
        transaction(root, commands);
      }
      options.onApplied?.();
      const checkouts = planningCheckouts(root);
      updatePlanQueueReferences(root, new Map([[before.reference, after.reference]]), checkouts);
      const moves = reviewMoves(before, after, readPlan(root, after).entries.keys());
      for (const checkout of checkouts) new DocumentReviewStore(checkout).rekeyAll(moves);
      removePlanOperation(root, stored);
      return after.reference;
    },
    "plan-operation",
  );
}
