import { runRefTransaction } from "../../git/ref-transaction.js";
import { planningPaths } from "./plan-model.js";
import { string } from "../../runtime/values.mjs";
import { InvalidInput } from "../../runtime/input-errors.js";
import { gitBytes, updatedReviewTree, type GitEntry } from "../../git/git-snapshot.js";
export const oid = (value: unknown): string => {
  const result = string(value, "Missing planning revision");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(result)) throw new InvalidInput("Invalid planning revision");
  return result;
};
export function treeFromEntries(root: string, entries: ReadonlyMap<string, GitEntry>): string {
  return updatedReviewTree(
    root,
    "",
    [...entries].map(([path, entry]) => ({ path, entry })),
  );
}
export function transaction(root: string, commands: string[]): void {
  runRefTransaction(root, commands, true);
}

export function planningRefs(root: string, names: readonly string[]): ReadonlyMap<string, string> {
  const refs = new Map<string, string>();
  const rows = gitBytes(root, ["for-each-ref", "--format=%(refname) %(objectname)", ...names]).toString();
  for (const row of rows.trimEnd().split("\n")) {
    if (!row) continue;
    const [ref, oid] = row.split(" ");
    if (!ref || !oid) throw new InvalidInput("Invalid planning ref inventory");
    refs.set(ref, oid);
  }
  return refs;
}

export interface PlanningInventory {
  branch: string | undefined;
  refs: ReadonlyMap<string, string>;
}
export function capturePlanningRefs(root: string, branch?: string): PlanningInventory {
  const refs = planningRefs(root, [
    ...(branch ? ["refs/heads/" + branch] : []),
    planningPaths.operations,
    planningPaths.drafts,
    planningPaths.bases,
    planningPaths.removals,
    planningPaths.groups,
  ]);
  return { branch, refs };
}
