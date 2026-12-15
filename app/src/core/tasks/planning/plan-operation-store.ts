import { planningRefs } from "./plan-git.js";
import {
  decodeTransferData,
  decodeRenameData,
  decodeDeleteData,
  type TransferData,
  type RenameData,
  type DeleteData,
} from "./plan-operation-data.js";
import { gitRevision } from "../../git/refs.js";
import { readCheckoutId } from "../../projects/checkout-identity.js";
import { decodeCheckoutOwner, ownedByCheckout, type CheckoutOwner } from "../../projects/checkout-owner.js";
import {
  gitBytes,
  readGitObjects,
  readGitPaths,
  readGitTree,
  updatedReviewTree,
  writeReviewBlobs,
  type GitEntry,
} from "../../git/git-snapshot.js";
import { InvalidInput, StateConflict } from "../../runtime/input-errors.js";
import { record, string } from "../../runtime/values.mjs";
import { parsePlanReference, planningPaths, safePlanFile } from "./plan-model.js";

interface OperationBase extends CheckoutOwner {
  version: 1;
  id: string;
  completed: boolean;
}
export type PlanOperation = OperationBase &
  (
    | { kind: "transfer"; payload: TransferData }
    | { kind: "rename"; payload: RenameData }
    | { kind: "delete"; payload: DeleteData }
  );
export interface StoredPlanOperation {
  ref: string;
  tree: string;
  operation: PlanOperation;
}
const metadataPath = "operation.json",
  limit = 4 * 1024 * 1024;
function decode(value: unknown, ref: string): PlanOperation {
  const input = record(value, "Invalid planning operation"),
    id = string(input.id, "Missing planning operation ID");
  if (
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
    ref !== planningPaths.operations + id ||
    input.version !== 1 ||
    !["transfer", "rename", "delete"].includes(String(input.kind)) ||
    typeof input.completed !== "boolean" ||
    Object.keys(input).some(
      (key) => !["version", "id", "kind", "checkout", "checkoutId", "completed", "payload"].includes(key),
    )
  )
    throw new InvalidInput("Invalid planning operation identity or version");
  return {
    version: 1,
    id,
    ...decodeCheckoutOwner(input),
    completed: input.completed,
    ...(input.kind === "transfer"
      ? { kind: "transfer" as const, payload: decodeTransferData(input.payload) }
      : input.kind === "rename"
        ? { kind: "rename" as const, payload: decodeRenameData(input.payload) }
        : { kind: "delete" as const, payload: decodeDeleteData(input.payload) }),
  };
}
export function readPlanOperations(
  root: string,
  inventory = planningRefs(root, [planningPaths.operations]),
): StoredPlanOperation[] {
  const rows = [...inventory].filter(([ref]) => ref.startsWith(planningPaths.operations));
  if (rows.length > 1000)
    throw new InvalidInput("Too many unfinished planning operations; finish existing transfers before starting more");
  const refs = rows.map(([ref, tree]) => {
    const entry = readGitPaths(root, tree, [metadataPath]).get(metadataPath);
    if (entry?.mode !== "100644") throw new InvalidInput("Planning recovery metadata is missing");
    return { ref, tree, entry };
  });
  const objects = readGitObjects(
    root,
    refs.map(({ entry }) => entry.oid),
    limit,
    { retainedBytes: 16 * 1024 * 1024 },
  );
  return refs.map(({ ref, tree, entry }) => {
    const contents = objects.get(entry.oid);
    if (!contents) throw new InvalidInput("Planning operation metadata is unavailable");
    return { ref, tree, operation: decode(JSON.parse(contents.toString()) as unknown, ref) };
  });
}
/** One ref activates the complete immutable recovery payload and its supporting Git trees. */
export function preparePlanOperation(
  root: string,
  operation: PlanOperation,
  attachments: ReadonlyMap<string, GitEntry>,
  expected?: string,
): StoredPlanOperation {
  const ref = planningPaths.operations + operation.id,
    checked = decode(operation, ref),
    contents = JSON.stringify(checked) + "\n";
  if (Buffer.byteLength(contents) > limit)
    throw new InvalidInput("Planning operation exceeds the recovery metadata limit");
  if (attachments.has(metadataPath)) throw new InvalidInput("Planning payload cannot replace its operation metadata");
  const body = writeReviewBlobs(root, [Buffer.from(contents)])[0];
  if (!body) throw new InvalidInput("Cannot retain planning recovery metadata");
  const tree = updatedReviewTree(
    root,
    expected ?? "",
    [...attachments]
      .map(([path, entry]) => ({ path, entry }))
      .concat([{ path: metadataPath, entry: { mode: "100644", oid: body } }]),
  );
  return { ref, tree, operation: checked };
}

export function writePlanOperation(
  root: string,
  operation: PlanOperation,
  attachments: ReadonlyMap<string, GitEntry> = new Map(),
  expected?: string,
): StoredPlanOperation {
  const prepared = preparePlanOperation(root, operation, attachments, expected);
  const { ref, tree } = prepared;
  try {
    gitBytes(root, ["update-ref", "--create-reflog", ref, tree, expected ?? "0".repeat(tree.length)]);
  } catch (cause) {
    if (gitRevision(root, ref) !== expected)
      throw new StateConflict("The planning operation changed before activation; inspect its current status", {
        cause,
      });
    throw cause;
  }
  return prepared;
}
export function removePlanOperation(root: string, stored: StoredPlanOperation): void {
  if (stored.ref !== planningPaths.operations + stored.operation.id)
    throw new StateConflict("Planning recovery ownership differs");
  gitBytes(root, ["update-ref", "-d", stored.ref, stored.tree]);
}
export interface PlanClaim {
  destination?: string;
  operation: StoredPlanOperation;
  reference: string;
  task: string;
  selected: boolean;
}
export function planClaims(
  root: string,
  operations: readonly StoredPlanOperation[] = readPlanOperations(root),
): PlanClaim[] {
  const claims: PlanClaim[] = [],
    names = new Set<string>();
  for (const stored of operations) {
    if (stored.operation.kind !== "transfer") continue;
    for (const plan of stored.operation.payload.plans) {
      const reference = plan.reference,
        task = plan.task;
      parsePlanReference(reference);
      if (!/^[a-z][a-z0-9_-]*:TSK-[0-9A-Z]+$/.test(task) || names.has(reference))
        throw new InvalidInput("Invalid or repeated implementation claim");
      names.add(reference);
      claims.push({
        operation: stored,
        reference,
        task,
        destination: plan.path,
        selected: task === stored.operation.payload.selectedTask,
      });
    }
  }
  return claims;
}
export function planClaim(
  root: string,
  reference: string,
  operations?: readonly StoredPlanOperation[],
): PlanClaim | undefined {
  parsePlanReference(reference);
  return planClaims(root, operations).find((claim) => claim.reference === reference);
}

/** Retain the original transfer while releasing only the deleted plan's claim. */
export function discardPlanClaim(root: string, claim: PlanClaim, recovery: string): string[] {
  const { operation, ref, tree } = claim.operation;
  if (operation.kind !== "transfer" || !operation.completed) throw new StateConflict("Finish the interrupted transfer");
  const { payload } = operation;
  const plans = payload.plans.filter((plan) => plan.reference !== claim.reference);
  const archive = `create ${recovery}-transfer ${tree}`;
  if (!plans.length) return [archive, `delete ${ref} ${tree}`];

  const files = payload.files.filter((file) =>
    plans.some((plan) => file.path === plan.path || file.path.startsWith(plan.path.slice(0, -3) + "/")),
  );
  const prepared = preparePlanOperation(root, { ...operation, payload: { ...payload, plans, files } }, new Map(), tree);
  return [archive, `update ${ref} ${prepared.tree} ${tree}`];
}

/** Preserve the intended Git mode before an unstaged handoff can be represented in an index. */
export function transferredFileModes(root: string): Map<string, string> {
  const modes = new Map<string, string>();
  const checkoutId = readCheckoutId(root);
  for (const stored of readPlanOperations(root)) {
    if (stored.operation.kind !== "transfer" || !ownedByCheckout(stored.operation, checkoutId)) continue;
    const captured = readGitTree(root, stored.tree);
    for (const file of stored.operation.payload.files) {
      const path = file.path,
        entry = captured.get("files/" + path);
      if (
        !safePlanFile(path) ||
        entry?.mode !== file.mode ||
        entry.oid !== file.oid ||
        !["100644", "100755"].includes(entry.mode) ||
        modes.has(path)
      )
        throw new StateConflict("Conflicting or invalid transferred file modes");
      modes.set(path, entry.mode);
    }
  }
  return modes;
}
