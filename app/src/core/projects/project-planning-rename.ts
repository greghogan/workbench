import { refEditCommands } from "../git/ref-transaction.js";
import { planReviewTargets } from "../tasks/planning/plan-reviews.js";
import { gitBytes, readGitObjects, readGitTree, writeReviewBlobs, type GitEntry } from "../git/git-snapshot.js";
import { gitRevision } from "../git/refs.js";
import { gitWorktrees, type GitWorktree } from "../git/worktrees.js";
import { StateConflict } from "../runtime/input-errors.js";
import { required } from "../runtime/invariants.js";
import { renameScopeReferences } from "../records/scope-references.js";
import { readDraftGroups } from "../tasks/planning/planning-draft-groups.js";
import { decodePlanScopes } from "../tasks/planning/planning-index.js";
import { capturePlanningRefs, planningRefs, treeFromEntries } from "../tasks/planning/plan-git.js";
import { parsePlanReference, planRemovalRef, planningPaths } from "../tasks/planning/plan-model.js";
import { applyPlanEntryEdits, planEntryEdits } from "../tasks/planning/plan-updates.js";
import { capturePlanning, planRefIdentities, planningWork, readPlans } from "../tasks/planning/planning-store.js";
import { planningSettings } from "../tasks/planning/planning-settings.js";
import { checkoutOwnerLocation } from "./checkout-owner.js";

export interface PlanningRefChange {
  ref: string;
  before?: string;
  after?: string;
}

export function observePlanningRename(
  root: string,
  before: string,
  after: string,
  worktrees: readonly GitWorktree[] = gitWorktrees(root),
) {
  const inventory = capturePlanningRefs(root, planningSettings(root).branch);
  const planningRef = inventory.branch && "refs/heads/" + inventory.branch;
  if (planningRef && worktrees.some(({ branch }) => branch === planningRef))
    throw new StateConflict("Finish the checked-out planning branch before renaming a project scope");
  const captured = capturePlanning(root, inventory);
  const plans = readPlans(root, undefined, captured);
  const removals = planRefIdentities(inventory.refs.keys(), planningPaths.removals);
  if (plans.some((plan) => plan.scope === after) || removals.some(({ scope }) => scope === after))
    throw new StateConflict("The new project ID already owns a saved plan");
  const { operations, claims } = planningWork(root, captured);
  const mapping = new Map([[before, after]]);
  const edits = new Map<string, ReturnType<typeof planEntryEdits>>();
  const changesFor = (tree: string, entries?: ReadonlyMap<string, GitEntry>) => {
    const existing = edits.get(tree);
    if (existing) return existing;
    const changes = planEntryEdits(root, entries ?? readGitTree(root, tree), new Map(), (path, contents) =>
      path.startsWith(planningPaths.approved) ? contents : renameScopeReferences(contents, mapping),
    );
    edits.set(tree, changes);
    return changes;
  };
  const affected = new Set(
    plans
      .filter(
        (plan) =>
          plan.scope === before ||
          changesFor(plan.tree, plan.entries).length > 0 ||
          (plan.branchTree !== undefined && changesFor(plan.branchTree).length > 0) ||
          (plan.baseTree !== undefined && changesFor(plan.baseTree).length > 0),
      )
      .map(({ reference }) => reference),
  );
  for (const plan of plans) {
    if (affected.has(plan.reference) && plan.conflict)
      throw new StateConflict(`${plan.reference}: resolve concurrent planning edits before renaming the project`);
  }
  for (const claim of claims.values()) {
    if (parsePlanReference(claim.reference).scope !== before && !affected.has(claim.reference)) continue;
    throw new StateConflict(
      `${claim.reference} is linked to ${claim.task} in ${checkoutOwnerLocation(claim.operation.operation)}. Finish the transfer or delete the redundant draft before renaming its scope.`,
    );
  }
  for (const operation of operations) {
    if (!operation.operation.completed && operation.operation.kind === "delete")
      throw new StateConflict(
        `Finish deleting ${operation.operation.payload.reference} before renaming a project scope`,
      );
  }
  for (const removal of removals) {
    const expected = inventory.refs.get(planRemovalRef(removal));
    if (!expected) continue;
    const saved = captured.saved.get(removal.reference);
    if (
      removal.scope !== before &&
      !changesFor(expected).length &&
      (!saved || !changesFor(saved.tree, saved.entries).length)
    )
      continue;
    if (saved?.tree !== expected)
      throw new StateConflict(`${removal.reference}: reconcile the pending deletion before renaming the scope`);
  }
  const scopeEntry = captured.tip && readGitTree(root, captured.tip).get(planningPaths.scopes);
  const scopeContents = scopeEntry && readGitObjects(root, [scopeEntry.oid]).get(scopeEntry.oid);
  if (captured.tip && !scopeContents) throw new StateConflict("Planning scope metadata is unavailable");
  const scopeDocument =
    scopeContents && (JSON.parse(scopeContents.toString()) as { schema_version: number; scopes: unknown });
  const scopes = scopeDocument ? decodePlanScopes(scopeDocument) : [];
  if (scopes.some(({ id }) => id === after))
    throw new StateConflict("The new scope ID already exists in the planning branch");
  const reviews = plans
    .filter((plan) => plan.scope === before)
    .flatMap((plan) => planReviewTargets(plan.reference, plan.entries));
  const targets = reviews.map(({ target }) => target);
  return { inventory, captured, targets, reviews, changesFor, scopes, scopeDocument };
}

export function preparePlanningRename(
  root: string,
  from: string,
  to: string,
  observed: ReturnType<typeof observePlanningRename>,
): PlanningRefChange[] {
  const mapping = new Map([[from, to]]);
  const { inventory, captured, changesFor, scopeDocument, scopes } = observed;
  const changes: PlanningRefChange[] = [];
  const rewritten = new Map<string, ReadonlyMap<string, GitEntry>>();
  const rewrite = (tree: string, input?: ReadonlyMap<string, GitEntry>) => {
    const cached = rewritten.get(tree);
    if (cached) return cached;
    const entries = input ?? readGitTree(root, tree);
    const next = applyPlanEntryEdits(root, entries, changesFor(tree, entries)) ?? entries;
    rewritten.set(tree, next);
    return next;
  };
  const rewrittenTrees = new Map<string, string>();
  const rewriteTree = (tree: string) => {
    const cached = rewrittenTrees.get(tree);
    if (cached) return cached;
    const entries = readGitTree(root, tree);
    const next = rewrite(tree, entries);
    const result = changesFor(tree, entries).length ? treeFromEntries(root, next) : tree;
    rewrittenTrees.set(tree, result);
    return result;
  };
  if (captured.tip && inventory.branch && scopeDocument) {
    const branches = new Map<string, GitEntry>();
    for (const saved of captured.saved.values()) {
      const { scope, name } = saved.identity;
      const prefix = `${planningPaths.records}${scope === from ? to : scope}/${name}/`;
      const entries = rewrite(saved.tree, saved.entries);
      for (const [file, entry] of entries) branches.set(prefix + file, entry);
    }
    const metadata =
      JSON.stringify(
        {
          schema_version: scopeDocument.schema_version,
          scopes: scopes.map((scope) => (scope.id === from ? { ...scope, id: to } : scope)),
        },
        null,
        2,
      ) + "\n";
    branches.set(planningPaths.scopes, {
      mode: "100644",
      oid: required(writeReviewBlobs(root, [Buffer.from(metadata)])[0], "Missing planning scope metadata"),
    });
    const tree = treeFromEntries(root, branches);
    if (tree !== gitRevision(root, captured.tip + "^{tree}")) {
      const after = gitBytes(root, [
        "-c",
        "commit.gpgSign=false",
        "commit-tree",
        tree,
        "-p",
        captured.tip,
        "-m",
        `Rename planning scope ${from} to ${to}`,
      ])
        .toString()
        .trim();
      changes.push({ ref: "refs/heads/" + inventory.branch, before: captured.tip, after });
    }
  }
  for (const [ref, before] of inventory.refs) {
    const prefix = [planningPaths.drafts, planningPaths.bases, planningPaths.removals].find((name) =>
      ref.startsWith(name),
    );
    if (!prefix) continue;
    const moving = ref.startsWith(prefix + from + "/");
    // Deletion markers name the exact saved tree, so carry them through the same transform.
    const after = rewriteTree(before);
    if (moving) {
      const target = prefix + to + ref.slice(prefix.length + from.length);
      if (inventory.refs.has(target)) throw new StateConflict(`${target}: planning reference already exists`);
      changes.push({ ref, before }, { ref: target, after });
    } else if (before !== after) changes.push({ ref, before, after });
  }
  const group = readDraftGroups(root, inventory.refs);
  if (group.before) {
    const next = group.groups.map((members) => members.map((reference) => renameScopeReferences(reference, mapping)));
    if (JSON.stringify(next) !== JSON.stringify(group.groups)) {
      const after = required(
        writeReviewBlobs(root, [Buffer.from(JSON.stringify(next) + "\n")])[0],
        "Missing plan group",
      );
      changes.push({ ref: planningPaths.groups, before: group.before, after });
    }
  }
  return changes;
}

export function preparePlanningRenameUpdates(root: string, changes: readonly PlanningRefChange[]): string[] {
  if (!changes.length) return [];
  const inventory = planningRefs(root, [
    ...new Set([
      "refs/heads/",
      planningPaths.drafts,
      planningPaths.bases,
      planningPaths.removals,
      planningPaths.groups,
    ]),
  ]);
  const commands: string[] = [];
  for (const { ref, before, after } of changes) {
    const current = inventory.get(ref);
    if (current === after) {
      commands.push(...refEditCommands({ kind: "verify", ref, ...(current ? { before: current } : {}) }));
      continue;
    }
    if (current !== before) throw new StateConflict(`${ref}: planning state changed since the rename preview`);
    if (before && after) commands.push(...refEditCommands({ kind: "update", ref, after, before }));
    else if (after) commands.push(...refEditCommands({ kind: "create", ref, after }));
    else if (before) commands.push(...refEditCommands({ kind: "delete", ref, before }));
  }
  return commands;
}
