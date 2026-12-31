import {
  taskLifecycle,
  TaskLifecycle,
  taskStarted,
  taskDelivery,
  taskNeedsPlanApproval,
  verificationGuidance,
} from "./task-workflow.js";
export {
  taskStarted,
  taskDelivery,
  taskNeedsPlanApproval,
  staleVerificationReasons,
  verificationGuidance,
} from "./task-workflow.js";
import { hasCurrentAcceptance } from "./task-decision-state.js";
import { withConfigurationSnapshot } from "../configuration/configuration-snapshot.js";
import { withRepositoryReads } from "../git/repository-reads.js";
import { type ExperimentProtocolSummary, approvedWork, workForExperiment } from "../experiments/experiment-plans.js";
import { parseReference } from "../records/record-files.js";
import {
  isExperimentEntry,
  TaskExecution,
  decodeQueue,
  type TaskQueueEntry,
  type TaskQueue,
} from "./task-queue-state.js";
export { TaskExecution, decodeQueue, type TaskQueueEntry, type TaskQueue } from "./task-queue-state.js";
import { planTransferMessage, readWorkGraph, workReference } from "./planning/work-plans.js";
import { parsePlanReference, type PlanIdentity } from "./planning/plan-model.js";
import { planClaim, readPlanOperations } from "./planning/plan-operation-store.js";
import { capturePlanningRefs } from "./planning/plan-git.js";
import { planningSettings } from "./planning/planning-settings.js";
import { readPlan, currentPlanTree } from "./planning/planning-store.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { BoundedState } from "../storage/bounded-state.js";
import {
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLocksSync,
} from "../storage/cache-lock.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { syncRecordOutputs } from "../records/record-outputs.js";
import { ownedPath } from "../runtime/paths.js";
import { ProjectEdits } from "../projects/project-edits.js";
import { checkoutStateId, ensureCheckoutStateId } from "../projects/project-registry.js";
import { userDirectory } from "../storage/storage.js";
import { taskDigest, TaskGraph, type TaskRecord } from "./task-model.js";
import { gitRevision } from "../git/refs.js";
import { taskRepositoryDirectory } from "./task-project-state.js";

import { type TaskCheckEvidence, recordTaskImplementation } from "./task-implementations.js";
import { observeTaskVerifications } from "./task-snapshot.js";
import {
  applyTaskDecisionChange,
  decisionChangeApplied,
  decodeTaskDecisionChange,
  ensureTaskDecisionPath,
  withTaskDecisionPath,
  type TaskDecisionChange,
} from "./task-decisions.js";

const queuePaths = new AsyncLocalStorage<Map<string, string>>();
const queuePath = (id: string) => join(userDirectory("state"), "task-queues", id, "queue.json");
export function taskQueuePath(root: string): string | undefined {
  const pinned = queuePaths.getStore()?.get(resolve(root));
  if (pinned) return pinned;
  const id = checkoutStateId(root);
  return id ? queuePath(id) : undefined;
}
export function ensureTaskQueuePath(root: string): string {
  return queuePaths.getStore()?.get(resolve(root)) ?? queuePath(ensureCheckoutStateId(root));
}
export function withTaskLock<T>(root: string, action: () => T): T {
  return withRepositoryReads(() => {
    const path = ensureTaskQueuePath(root),
      decisions = ensureTaskDecisionPath(root),
      directories = [path, decisions].sort();
    for (const directory of directories) {
      const lock = inspectCacheMetadataLock(directory);
      if (lock.state === CacheLockState.Abandoned) recoverCacheMetadataLock(directory, { expected: lock.digest });
    }
    return withCacheLocksSync(
      directories,
      () => {
        return withTaskDecisionPath(root, decisions, () =>
          queuePaths.run(new Map([...(queuePaths.getStore() ?? []), [resolve(root), path]]), () => {
            recoverTaskTransition(root, path);
            return withConfigurationSnapshot(action, { fresh: true });
          }),
        );
      },
      { mutable: false },
    );
  });
}
const emptyQueue = (): TaskQueue => ({ version: 1, revision: 0, entries: [] });
const store = (path: string) => {
  return new BoundedState<TaskQueue>(() => path, 4 * 1024 * 1024, decodeQueue, emptyQueue);
};
export function readTaskQueue(root: string): TaskQueue {
  const path = taskQueuePath(root);
  return path ? store(path).read() : emptyQueue();
}
/** The caller holds withTaskLock across its read, validation, and publication. */
export function writeTaskQueue(root: string, queue: TaskQueue): void {
  store(ensureTaskQueuePath(root)).write(queue);
}
export function queueDigest(queue: TaskQueue): string {
  return taskDigest(JSON.stringify(queue));
}
export const TaskBlockerKind = {
  State: "state",
  Active: "active",
  Blocked: "blocked",
  Verification: "verification",
  Dependency: "dependency",
  Child: "child",
  Missing: "missing",
} as const;
export type TaskBlockerKind = (typeof TaskBlockerKind)[keyof typeof TaskBlockerKind];
export interface TaskBlocker {
  kind: TaskBlockerKind;
  message: string;
  reference?: string;
}
export interface AcceptanceBlocker extends TaskBlocker {
  action?: "Accept" | "Accept or cancel";
}
export interface TaskDecisionProblem {
  message: string;
  acceptance?: AcceptanceBlocker[];
}
function implementationApprovalIssue(task: TaskRecord, needsApproval: boolean) {
  if (needsApproval) return planTransferMessage(task) ?? "Review and approve the current plan";
  if (task.metadata.status !== "Approved" && !task.acceptanceNeedsReview)
    return "Task is " + task.metadata.status.toLowerCase();
  return undefined;
}

export class TaskReadiness {
  readonly requests: ReadonlySet<string>;
  readonly entries: Map<string, TaskQueueEntry>;
  static inspect(root: string, graph: TaskGraph, tasks: readonly TaskRecord[] = graph.tasks): TaskReadiness {
    const queue = readTaskQueue(root);
    observeTaskVerifications(root, tasks, queue.entries);
    return new TaskReadiness(graph, queue);
  }
  constructor(
    readonly graph: TaskGraph,
    readonly queue: TaskQueue,
  ) {
    this.requests = new Set(queue.approvalRequests);
    this.entries = new Map(queue.entries.map((entry) => [entry.reference, entry]));
  }
  /** One decision for a snapshot. Recreate readiness inside the queue lock before writing. */
  state(task: TaskRecord) {
    const entry = this.entries.get(task.reference);
    const delivery = taskDelivery(task, entry);
    const lifecycle = taskLifecycle(task, entry, delivery, this.requests.has(task.reference));
    const reviewing = task.metadata.status === "Approved" || task.acceptanceNeedsReview === true;
    const requiresApproval = taskNeedsPlanApproval(task);
    const approvalIssue = implementationApprovalIssue(task, requiresApproval);
    const implemented = hasCurrentAcceptance(task) || (reviewing && !requiresApproval && delivery.verified);
    return { entry, delivery, lifecycle, reviewing, approvalIssue, requiresApproval, implemented };
  }
  evaluate(task: TaskRecord) {
    const state = this.state(task);
    const { entry, delivery, lifecycle, reviewing } = state;
    const blockers = this.blockers(task, state);
    const acceptance = reviewing || delivery.awaitingAcceptance ? this.acceptanceProblem(task, delivery) : undefined;
    const nextAction = () => {
      if (lifecycle === TaskLifecycle.Accepted || lifecycle === TaskLifecycle.Finalized) return "Accepted";
      if (lifecycle === TaskLifecycle.Canceled) return "Canceled";
      if (state.requiresApproval) return planTransferMessage(task) ?? "Approve plan";
      if (delivery.reason || (task.acceptanceNeedsReview && entry?.state === TaskExecution.Queued))
        return "Reverify delivery";
      if (delivery.awaitingAcceptance) return acceptance?.message ?? "Accept outcome";
      if (entry?.state === TaskExecution.Active) return "Verify implementation";
      if (entry?.state === TaskExecution.Blocked) return "Resolve blocker";
      return taskStarted(entry) ? "Resume implementation" : "Start implementation";
    };
    return { ...state, blockers, acceptance, nextAction: nextAction() };
  }

  blockers(task: TaskRecord, { delivery, approvalIssue, entry } = this.state(task)): TaskBlocker[] {
    const reasons: TaskBlocker[] = [];
    const add = (kind: TaskBlocker["kind"], message: string, reference?: string) =>
      reasons.push({ kind, message, ...(reference ? { reference } : {}) });
    if (task.planning?.problem) add(TaskBlockerKind.State, task.planning.problem);
    if (approvalIssue) add(TaskBlockerKind.State, approvalIssue);
    if (hasCurrentAcceptance(task) || task.metadata.status === "Canceled") return reasons;
    const { reason, verified } = delivery;
    if (entry?.state === TaskExecution.Active) add(TaskBlockerKind.Active, "Already active");
    if (entry?.state === TaskExecution.Blocked) add(TaskBlockerKind.Blocked, entry.reason ?? "Blocked");
    if (reason)
      add(
        TaskBlockerKind.Verification,
        entry
          ? verificationGuidance(task.reference, reason)
          : reason + "; queue and start the task before reporting fresh evidence",
      );
    else if (verified)
      add(
        TaskBlockerKind.Verification,
        !entry && task.implementation
          ? `Implemented at ${task.implementation.baseline}; awaiting developer acceptance`
          : "Awaiting developer acceptance",
      );
    return [...reasons, ...this.implementationPrerequisites(task)];
  }

  implementationPrerequisites(task: TaskRecord): TaskBlocker[] {
    return this.prerequisites(task, (dependency) => this.state(dependency).implemented);
  }

  private prerequisites(task: TaskRecord, satisfied: (task: TaskRecord) => boolean): TaskBlocker[] {
    const reasons: TaskBlocker[] = [];
    const add = (kind: TaskBlocker["kind"], message: string, reference: string) =>
      reasons.push({ kind, message, reference });
    for (const id of task.dependencies) {
      const dependency = this.graph.byReference.get(id);
      if (!dependency) {
        add(TaskBlockerKind.Missing, `Task record is missing: ${id}`, id);
        continue;
      }
      if (!satisfied(dependency)) {
        const status = dependency.acceptanceNeedsReview ? "awaiting acceptance" : dependency.metadata.status;
        add(TaskBlockerKind.Dependency, `Waiting for ${id} (${status})`, id);
      }
    }
    for (const child of this.graph.children.get(task.reference) ?? [])
      if (child.metadata.status !== "Canceled" && !satisfied(child))
        add(TaskBlockerKind.Child, `Waiting for child ${child.reference}`, child.reference);
    return reasons;
  }

  acceptanceProblem(
    task: TaskRecord,
    delivery = taskDelivery(task, this.entries.get(task.reference)),
  ): TaskDecisionProblem | undefined {
    const blockers = this.prerequisites(task, hasCurrentAcceptance);
    const acceptance: AcceptanceBlocker[] = blockers.map((blocker) => ({
      ...blocker,
      ...(blocker.kind === TaskBlockerKind.Missing
        ? {}
        : {
            action:
              blocker.kind === TaskBlockerKind.Child &&
              this.graph.byReference.get(blocker.reference ?? "")?.metadata.status !== "Accepted"
                ? "Accept or cancel"
                : "Accept",
          }),
    }));
    const children = acceptance.filter(({ action }) => action === "Accept or cancel");
    if (!children.length) {
      if (taskNeedsPlanApproval(task))
        return { message: "Review and approve the current plan before accepting its outcome" };
      const { reason } = delivery;
      if (reason) return { message: reason + ". Verify the task again before accepting it." };
    }
    if (acceptance.length) {
      const messages = acceptance.filter(({ action }) => action !== "Accept or cancel").map(({ message }) => message);
      if (children.length)
        messages.unshift(
          `Accept or cancel child tasks first: ${children.map(({ reference }) => reference).join(", ")}`,
        );
      return { message: messages.join("; "), acceptance };
    }
    const entry = this.entries.get(task.reference);
    if (entry && (entry.state !== TaskExecution.Implemented || entry.planDigest !== task.planDigest))
      return { message: "Verify the current queued implementation before accepting it" };
    return undefined;
  }
}
function orderedEntries(queue: TaskQueue, experiments: readonly ExperimentProtocolSummary[]) {
  const allowed = new Set(experiments.filter(approvedWork).map((entry) => entry.reference));
  const entries = queue.entries.filter((entry) => !isExperimentEntry(entry.reference) || allowed.has(entry.reference));
  const known = new Set(entries.map((entry) => entry.reference));
  // Older approvals have no position. Display them at the end until the next reorder.
  for (const experiment of experiments.filter(approvedWork)) {
    const { reference } = experiment;
    if (!known.has(reference))
      entries.push({ reference, state: TaskExecution.Queued, updated: new Date(0).toISOString() });
  }
  return entries;
}

interface WorkRow extends TaskQueueEntry {
  position: number;
  title: string;
  status: string | undefined;
  nextAction: string;
  ready: boolean;
  blockers: TaskBlocker[];
  verificationProblem?: string;
  acceptanceReady?: boolean;
  acceptanceBlockers?: TaskBlocker[];
}

export function inspectQueue(readiness: TaskReadiness, experiments: readonly ExperimentProtocolSummary[] = []) {
  const queue = readiness.queue;
  const authorized = new Map(experiments.filter(approvedWork).map((item) => [item.reference, item]));
  const entries = orderedEntries(queue, experiments).map((entry, index): WorkRow => {
    const experiment = authorized.get(entry.reference);
    if (experiment) {
      const work = workForExperiment(experiment);
      return {
        ...entry,
        position: index + 1,
        title: experiment.title,
        status: work.status,
        state: work.active ? TaskExecution.Active : TaskExecution.Queued,
        ready: true,
        blockers: [],
        nextAction: work.nextAction,
      };
    }
    const task = readiness.graph.byReference.get(entry.reference);
    const evaluation = task && readiness.evaluate(task);
    const blockers = evaluation?.blockers ?? [{ kind: TaskBlockerKind.Missing, message: "Task record is missing" }];
    const reviewing = evaluation?.reviewing;
    const verificationProblem = reviewing && evaluation.delivery.reason;
    const acceptance = evaluation?.acceptance;
    return {
      ...entry,
      position: index + 1,
      ...(verificationProblem ? { verificationProblem } : {}),
      title: task?.title ?? entry.reference,
      status: task?.metadata.status,
      nextAction: evaluation?.nextAction ?? "Restore task record",
      ready: blockers.length === 0,
      blockers,
      ...(reviewing
        ? {
            acceptanceReady: acceptance === undefined,
            acceptanceBlockers:
              acceptance?.acceptance ??
              (acceptance ? [{ kind: TaskBlockerKind.State, message: acceptance.message }] : []),
          }
        : {}),
    };
  });
  const ready = entries
    .filter((entry) => entry.ready)
    .sort((left, right) => Number(taskStarted(right)) - Number(taskStarted(left)))
    .map((entry) => entry.reference);
  return { ...queue, digest: queueDigest(queue), entries, ready };
}
export function inspectTaskQueue(root: string, experiments: readonly ExperimentProtocolSummary[] = []) {
  return { ...inspectQueue(TaskReadiness.inspect(root, readWorkGraph(root)), experiments), path: taskQueuePath(root) };
}
export function clearApprovalRequest(queue: TaskQueue, reference: string) {
  if (!queue.approvalRequests?.includes(reference)) return;
  queue.approvalRequests = queue.approvalRequests.filter((item) => item !== reference);
  if (!queue.approvalRequests.length) delete queue.approvalRequests;
  queue.revision++;
}

function appendTask(queue: TaskQueue, reference: string, updated: string) {
  clearApprovalRequest(queue, reference);
  if (!queue.entries.some((entry) => entry.reference === reference))
    queue.entries.push({ reference, state: TaskExecution.Queued, updated });
}

// The approved tree contains both the plan and its approval snapshot. A new
// draft, removal, transfer or branch edit must not inherit that admission.
export function enqueueApprovedPlan(root: string, identity: PlanIdentity, approvedTree: string): void {
  withTaskLock(root, () => {
    const queue = readTaskQueue(root);
    const branch = planningSettings(root).branch,
      { refs } = capturePlanningRefs(root, branch);
    if (
      planClaim(root, identity.reference, readPlanOperations(root, refs)) ||
      currentPlanTree(root, identity, refs, branch) !== approvedTree
    )
      throw new StateConflict("Plan changed after approval; refresh before queueing it");
    appendTask(queue, identity.reference, new Date().toISOString());
    queue.revision++;
    writeTaskQueue(root, queue);
  });
}
export type QueueChange =
  | { action: "add"; references: string[] }
  | { action: "remove" | "start" | "block" | "release"; reference: string; detail?: string }
  | { action: "implemented"; reference: string; detail?: string; checks?: TaskCheckEvidence }
  | { action: "move"; reference: string; before?: string; after?: string };
function moveReference(root: string, value: string) {
  if (!isExperimentEntry(value)) return workReference(root, value);
  const parsed = parseReference(root, value);
  return parsed.project.id + ":EXP-" + parsed.number;
}
export function changeTaskQueue(
  root: string,
  change: QueueChange,
  expected?: string,
  experiments: readonly ExperimentProtocolSummary[] = [],
): TaskQueue {
  return withTaskLock(root, () => {
    const queue = readTaskQueue(root);
    if (expected !== undefined && expected !== queueDigest(queue))
      throw new StateConflict("Task queue changed; refresh and retry");
    const now = new Date().toISOString();
    if (change.action === "add") {
      let graph: TaskGraph | undefined;
      for (const value of change.references) {
        const reference = workReference(root, value);
        if (reference.includes(":plan/")) {
          const identity = parsePlanReference(reference),
            plan = readPlan(root, identity);
          if (planClaim(root, reference))
            throw new StateConflict(`${reference}: queue the implementation task after transferring the plan`);
          if (!plan.approval?.current) throw new StateConflict(`${reference}: approve the task before queueing it`);
        } else {
          const task = (graph ??= readWorkGraph(root)).require(reference);
          if (task.metadata.status !== "Approved")
            throw new StateConflict(`${reference}: approve the task before queueing it`);
        }
        appendTask(queue, reference, now);
      }
    } else {
      if (change.action === "move" && experiments.length) queue.entries = orderedEntries(queue, experiments);
      const reference =
          change.action === "move" ? moveReference(root, change.reference) : workReference(root, change.reference),
        index = queue.entries.findIndex((entry) => entry.reference === reference),
        entry = queue.entries[index];
      if (!entry) throw new InvalidInput(`${reference}: task is not in the local queue`);
      if (change.action === "move") {
        if (!!change.before === !!change.after) throw new InvalidInput("Supply exactly one of before or after");
        const target = moveReference(root, change.before ?? change.after ?? "");
        if (target === reference || !queue.entries.some((entry) => entry.reference === target))
          throw new InvalidInput("Choose a different queued task or experiment as the move target");
        queue.entries.splice(index, 1);
        const position = queue.entries.findIndex((entry) => entry.reference === target);
        queue.entries.splice(position + (change.after ? 1 : 0), 0, entry);
      } else if (change.action === "remove") {
        if (entry.state === TaskExecution.Active)
          throw new StateConflict("Release active work before removing it from the queue");
        queue.entries.splice(index, 1);
      } else {
        const graph = readWorkGraph(root),
          task = graph.require(reference);
        if (taskStarted(entry)) entry.started = true;
        if (change.action === "start" || change.action === "implemented")
          observeTaskVerifications(root, graph.tasks, queue.entries);
        if (change.action === "start") {
          if (task.planning)
            throw new StateConflict("Transfer the approved plan into an implementation task before starting it");
          if (hasCurrentAcceptance(task))
            throw new StateConflict("Reopen an accepted task and approve its plan before starting new work");
          const reasons = new TaskReadiness(graph, queue).blockers(task).map((blocker) => blocker.message);
          if (reasons.length) throw new StateConflict(`${reference}: ${reasons.join("; ")}`);
          entry.state = TaskExecution.Active;
          entry.started = true;
          const head = entry.startedFrom ?? (taskRepositoryDirectory(root) ? gitRevision(root, "HEAD") : undefined);
          if (head) entry.startedFrom = head;
          delete entry.evidence;
          delete entry.reason;
          delete entry.verification;
          entry.planDigest = task.planDigest;
        } else if (change.action === "implemented") {
          if (
            entry.state !== TaskExecution.Active &&
            entry.state !== TaskExecution.Implemented &&
            !(entry.state === TaskExecution.Queued && task.acceptanceNeedsReview)
          )
            throw new StateConflict("Start the task before reporting it implemented");
          if (!change.detail?.trim()) throw new InvalidInput("Supply verification evidence for implemented work");
          const readiness = new TaskReadiness(graph, queue);
          const approval = readiness.state(task).approvalIssue;
          if (approval) throw new StateConflict("Task approval was revoked during implementation: " + approval);
          const dependencies = readiness.implementationPrerequisites(task).map((blocker) => blocker.message);
          if (dependencies.length) throw new StateConflict(dependencies.join("; "));
          entry.state = TaskExecution.Implemented;
          entry.evidence = change.detail.trim();
          entry.planDigest = task.planDigest;
          delete entry.reason;
          decodeQueue(queue);
          const proof = recordTaskImplementation(
            root,
            task,
            entry.evidence,
            entry.startedFrom,
            entry.verification,
            change.checks,
          );
          if (proof) entry.verification = proof;
        } else if (change.action === "block") {
          if (!change.detail?.trim()) throw new InvalidInput("Supply the reason work is blocked");
          entry.state = TaskExecution.Blocked;
          entry.reason = change.detail.trim();
        } else {
          entry.state = TaskExecution.Queued;
          delete entry.reason;
          delete entry.evidence;
          delete entry.planDigest;
          delete entry.verification;
        }
        entry.updated = now;
      }
    }
    queue.revision++;
    writeTaskQueue(root, queue);
    return queue;
  });
}

interface Transition {
  files: { path: string; before: string | null; after: string; mode?: number }[];
  before: TaskQueue;
  after: TaskQueue;
  decisions?: TaskDecisionChange;
}
function journal(path: string) {
  return new BoundedState<Transition | null>(
    () => path,
    16 * 1024 * 1024,
    (input) => {
      if (input === null) return null;
      if (
        !input ||
        typeof input !== "object" ||
        !("files" in input) ||
        !Array.isArray(input.files) ||
        !("before" in input) ||
        !("after" in input)
      )
        throw new InvalidInput("Invalid task transition recovery record");
      const files = input.files.map((value: unknown) => {
        if (
          !value ||
          typeof value !== "object" ||
          !("path" in value) ||
          typeof value.path !== "string" ||
          !("before" in value) ||
          (value.before !== null && typeof value.before !== "string") ||
          !("after" in value) ||
          typeof value.after !== "string"
        )
          throw new InvalidInput("Invalid task transition file");
        const mode = "mode" in value ? value.mode : undefined;
        if (mode !== undefined && (typeof mode !== "number" || !Number.isInteger(mode) || mode < 0 || mode > 0o777))
          throw new InvalidInput("Invalid task transition mode");
        return {
          path: value.path,
          before: value.before,
          after: value.after,
          ...(typeof mode === "number" ? { mode } : {}),
        };
      });
      return {
        files,
        before: decodeQueue(input.before),
        after: decodeQueue(input.after),
        ...("decisions" in input ? { decisions: decodeTaskDecisionChange(input.decisions) } : {}),
      };
    },
    () => null,
  );
}
function current(root: string, path: string): string | null {
  const absolute = ownedPath(root, path);
  return existsSync(absolute)
    ? readBoundedFile(absolute, 16 * 1024 * 1024, "task transition file").toString("base64")
    : null;
}
/** The task lock protects recovery and publication. Unexpected user edits always win over automatic recovery. */
export function recoverTaskTransition(root: string, queuePath: string): void {
  const path = queuePath + ".transition.json",
    pending = journal(path).read();
  if (!pending) return;
  const edits = new ProjectEdits(root);
  let started = false;
  for (const file of pending.files) {
    const bytes = current(root, file.path);
    if (bytes !== file.before && bytes !== file.after)
      throw new StateConflict(
        `Task transition recovery conflicts with ${file.path}; preserve your edits and inspect ${path}`,
      );
    started ||= bytes !== file.before;
    if (bytes !== file.after) edits.write(file.path, Buffer.from(file.after, "base64"), file.mode);
  }
  const queue = readTaskQueue(root),
    digest = queueDigest(queue),
    before = queueDigest(pending.before),
    after = queueDigest(pending.after);
  if (digest !== before && digest !== after)
    throw new StateConflict(`Task queue changed during recovery; inspect ${path}`);
  started ||= pending.decisions !== undefined && decisionChangeApplied(root, pending.decisions);
  if (started) {
    edits.apply();
    syncRecordOutputs(
      root,
      pending.files.map((file) => file.path),
    );
    if (digest !== after) writeTaskQueue(root, pending.after);
    if (pending.decisions) applyTaskDecisionChange(root, pending.decisions);
  }
  rmSync(path);
}
export function publishTaskTransition(
  root: string,
  edits: ProjectEdits,
  before: TaskQueue,
  after: TaskQueue,
  decisions?: TaskDecisionChange,
): void {
  const path = ensureTaskQueuePath(root) + ".transition.json";
  journal(path).write({
    before,
    after,
    ...(decisions ? { decisions } : {}),
    files: [...edits.files.values()].map((file) => ({
      path: file.path,
      before: file.previous?.toString("base64") ?? null,
      after: file.contents.toString("base64"),
      ...(file.mode === undefined ? {} : { mode: file.mode }),
    })),
  });
  // ProjectEdits rolls back synchronous publication failures. The journal survives interruption or map failure.
  edits.apply();
  syncRecordOutputs(root, [...edits.files.keys()]);
  if (queueDigest(before) !== queueDigest(after)) writeTaskQueue(root, after);
  if (decisions) applyTaskDecisionChange(root, decisions);
  rmSync(path);
}
