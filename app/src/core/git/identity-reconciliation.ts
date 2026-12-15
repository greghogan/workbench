import { pendingCommitReviews } from "../review/review-units.js";
import { normalizedNumber } from "../records/record-identity.js";
import { preserveTranslatedReviews } from "../review/review-service.js";
import { readGitObjects, gitBytes } from "./git-snapshot.js";
import { remapAgentTasks } from "../review/agent-review.js";
import { type SnapshotTask, treeTasks } from "../tasks/task-snapshot.js";
import { StateConflict } from "../runtime/input-errors.js";
import { taskPlanDigest } from "../tasks/task-plan.js";
import { taskDigest } from "../tasks/task-model.js";
import { readTaskDecisions, prepareTaskDecisionChange, applyTaskDecisionChange } from "../tasks/task-decisions.js";
import { readTaskPlanApproval, retainTaskPlanApproval } from "../tasks/task-approvals.js";
import { withTaskLock, readTaskQueue, writeTaskQueue, TaskExecution } from "../tasks/task-queue.js";
import { readPlans } from "../tasks/planning/planning-store.js";
import { rewrittenPlanEntries } from "../tasks/planning/plan-updates.js";
import { preparePlanDraftUpdates } from "../tasks/planning/planning-operations.js";
import { rewritePlanReferences } from "../tasks/planning/plan-references.js";

function sameSupportingFiles(previous: SnapshotTask, next: SnapshotTask) {
  if (previous.attachments.size !== next.attachments.size) return false;
  for (const [path, entry] of previous.attachments) {
    const destination = next.path.slice(0, -3) + path.slice(previous.path.length - 3);
    const file = next.attachments.get(destination);
    if (file?.oid !== entry.oid || file.mode !== entry.mode) return false;
  }
  return true;
}

/** A candidate match is only a proposal; the complete transformed document must also match exactly. */
const shape = (text: string) => text.replace(/TSK-[0-9A-Z]+/g, "TSK-@");
export function reconcileTaskIdentities(
  root: string,
  before: string,
  after: string,
  options: { allowMissing?: boolean } = {},
): void {
  const old = treeTasks(root, before),
    current = treeTasks(root, after),
    mapping = new Map<string, string>();
  // Only a displaced record needs the shape index. A normal unchanged integration never builds it.
  let byShape: Map<string, string[]> | undefined;
  for (const [reference, task] of old) {
    const contents = task.contents,
      unchanged = current.get(reference);
    if (unchanged?.contents === contents && sameSupportingFiles(task, unchanged)) continue;
    if (!byShape) {
      byShape = new Map();
      for (const [key, record] of current) {
        const signature = shape(record.contents);
        const group = byShape.get(signature) ?? [];
        group.push(key);
        byShape.set(signature, group);
      }
    }
    const matches = (byShape.get(shape(contents)) ?? []).filter((candidate) => candidate !== reference);
    const candidates = matches.filter((candidate) => {
      const next = current.get(candidate);
      return next !== undefined && sameSupportingFiles(task, next);
    });
    if (!candidates.length && matches.length && !unchanged)
      throw new StateConflict(`Supporting files changed while renumbering ${reference}`);
    if (candidates.length > 1)
      throw new StateConflict(
        `Ambiguous task identity after integration: ${reference}. Resolve the records and their references before continuing.`,
      );
    const selected = candidates[0];
    if (selected) mapping.set(reference, selected);
    else if (!unchanged && !options.allowMissing)
      throw new StateConflict(`Integration lost ${reference}; preserve or reconcile its record before continuing`);
  }
  if (!mapping.size) return;
  if (new Set(mapping.values()).size !== mapping.size)
    throw new StateConflict("Task renumbering is ambiguous; preserve both identities before continuing");
  const translations = new Map<string, Map<string, string>>();
  for (const [reference, target] of mapping) {
    const [scope = "", number = ""] = reference.split(":");
    const local = translations.get(scope) ?? new Map<string, string>();
    local.set(number, target.split(":")[1] ?? "");
    translations.set(scope, local);
  }
  const transform = (contents: string, scope: string) => {
    let result = rewritePlanReferences(contents, mapping);
    const local = translations.get(scope);
    if (!local) return result;
    result = result.replace(/(?<![\p{L}\p{N}_:-])TSK-([0-9A-Z]+)(?![\p{L}\p{N}_-])/gu, (reference, digits: string) => {
      const key = `TSK-${normalizedNumber(digits)}`,
        target = local.get(key);
      if (!target) return reference;
      return digits.startsWith("0") && digits.length > 1
        ? `TSK-${target.slice(4).padStart(digits.length, "0")}`
        : target;
    });
    return result;
  };
  for (const [reference, target] of mapping) {
    const previous = old.get(reference),
      next = current.get(target);
    if (!previous || transform(previous.contents, reference.split(":")[0] ?? "") !== next?.contents)
      throw new StateConflict(
        `Task meaning changed while renumbering ${reference}; review the resulting plan before continuing`,
      );
  }
  withTaskLock(root, () => {
    const byTask = new Map<string, ReturnType<typeof readTaskDecisions>>();
    const include = (row: ReturnType<typeof readTaskDecisions>[number]) => {
      if (row.status !== "Approved") return;
      const decisions = byTask.get(row.reference) ?? [];
      decisions.push(row);
      byTask.set(row.reference, decisions);
    };
    for (const decision of readTaskDecisions(root)) include(decision);
    for (const [reference, target] of mapping) {
      const next = current.get(target);
      if (!next) throw new StateConflict("Task identity disappeared");
      const decisions = byTask.get(reference);
      if (!decisions?.length) continue;
      const files = [...next.attachments],
        bytes = readGitObjects(
          root,
          files.map(([, entry]) => entry.oid),
          8 * 1024 * 1024,
          { retainedBytes: 16 * 1024 * 1024 },
        ),
        actual = files.map(([path, entry]) => ({
          name: path.slice(next.path.length - 2),
          contents: bytes.get(entry.oid)?.toString("base64") ?? "",
          executable: entry.mode === "100755",
        }));
      for (const decision of decisions.slice()) {
        const approved = readTaskPlanApproval(root, decision);
        if (!approved) continue;
        const contents = transform(approved.contents, reference.split(":")[0] ?? "");
        if (taskPlanDigest(contents, approved.files) !== taskPlanDigest(next.contents, actual)) continue;
        if (
          byTask.get(target)?.some((candidate) => {
            const existing = readTaskPlanApproval(root, candidate);
            return (
              !!existing &&
              taskPlanDigest(existing.contents, existing.files) === taskPlanDigest(contents, approved.files)
            );
          })
        )
          continue;
        const snapshot = retainTaskPlanApproval(root, { ...approved, reference: target, contents });
        const nextDecision = { ...decision, reference: target, digest: taskDigest(contents), snapshot };
        delete nextDecision.recordedReference;
        const change = prepareTaskDecisionChange(root, target, (decisions) => [...decisions, nextDecision]);
        applyTaskDecisionChange(root, change);
        include(nextDecision);
      }
    }
    const queue = readTaskQueue(root);
    let changed = false;
    const destinations = queue.entries.map((entry) => mapping.get(entry.reference) ?? entry.reference);
    if (new Set(destinations).size !== destinations.length)
      throw new StateConflict("Resolve duplicate queue entries before completing integration");
    if (queue.approvalRequests?.some((reference) => mapping.has(reference))) {
      const requests = queue.approvalRequests.map((reference) => mapping.get(reference) ?? reference);
      queue.approvalRequests = [...new Set(requests)];
      changed = true;
    }
    for (const entry of queue.entries) {
      const target = mapping.get(entry.reference);
      if (!target) continue;
      entry.reference = target;
      entry.updated = new Date().toISOString();
      if (entry.state === TaskExecution.Implemented) {
        entry.state = TaskExecution.Blocked;
        entry.reason = "Reverify implementation after integration";
        delete entry.evidence;
        delete entry.planDigest;
      }
      changed = true;
    }
    if (changed) {
      queue.revision++;
      writeTaskQueue(root, queue);
    }
  });
  remapAgentTasks(root, mapping, after);
  const changes = readPlans(root).flatMap((plan) => {
    const entries = rewrittenPlanEntries(root, plan.entries, mapping);
    return entries ? [{ identity: plan, expected: plan.digest, entries }] : [];
  });
  const commands = changes.length ? preparePlanDraftUpdates(root, changes) : [];
  preserveTranslatedReviews(
    root,
    pendingCommitReviews(root, before),
    pendingCommitReviews(root, after),
    (contents, path) => {
      const scope =
        [...old.keys()]
          .find((reference) => {
            const item = old.get(reference);
            return (
              item &&
              (path.startsWith((item.path.split("/workbench/")[0] ?? "") + "/workbench/") ||
                (!item.path.includes("/workbench/") && path.startsWith("workbench/")))
            );
          })
          ?.split(":")[0] ?? "";
      return transform(contents, scope);
    },
  );
  if (commands.length) gitBytes(root, ["update-ref", "--stdin"], `start\n${commands.join("\n")}\nprepare\ncommit\n`);
}
