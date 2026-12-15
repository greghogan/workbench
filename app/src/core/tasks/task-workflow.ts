import { hasCurrentAcceptance } from "./task-decision-state.js";
import type { TaskRecord } from "./task-model.js";
import { TaskExecution, type TaskQueueEntry } from "./task-queue-state.js";

export function taskStarted(entry?: TaskQueueEntry): boolean {
  return !!entry && (entry.started === true || entry.state === TaskExecution.Active || !!entry.planDigest);
}
export function taskNeedsPlanApproval(task: TaskRecord): boolean {
  return (
    task.metadata.status === "Planned" ||
    task.approval?.current === false ||
    !!(task.planning && (!task.planning.approved || !!task.planning.problem || !!task.planning.implementation))
  );
}
export const staleVerificationReasons = {
  source: "The delivered source changed",
  history: "The verified delivery is no longer in the current history",
  record: "The task record or its supporting files changed",
  unavailable: "The verified snapshot could not be read",
} as const;

export function verificationGuidance(reference: string, reason: string) {
  return reason + "; reverify the task and run workbench queue implemented " + reference + " --evidence <result>";
}

export function taskDelivery(task: TaskRecord, entry?: TaskQueueEntry) {
  const stale = task.verificationStale;
  const reason = stale
    ? staleVerificationReasons[stale]
    : entry?.state === TaskExecution.Implemented && entry.planDigest !== task.planDigest
      ? "The plan changed after verification"
      : undefined;
  const verified = !reason && (entry ? entry.state === TaskExecution.Implemented : !!task.implementation);
  return {
    reason,
    verified,
    awaitingAcceptance: verified || (!entry && !reason && task.acceptanceNeedsReview === true),
  };
}

export const TaskPhase = { Plans: "plans", Work: "work", Reviews: "reviews" } as const;
export type TaskPhase = (typeof TaskPhase)[keyof typeof TaskPhase];

export const TaskLifecycle = {
  Planned: "Planned",
  AwaitingApproval: "Awaiting approval",
  AwaitingImplementation: "Awaiting implementation",
  Implementing: "Implementing",
  AwaitingAcceptance: "Awaiting acceptance",
  Accepted: "Accepted",
  Finalized: "Finalized",
  Canceled: "Canceled",
} as const;
export type TaskLifecycle = (typeof TaskLifecycle)[keyof typeof TaskLifecycle];
export const taskLifecycles = Object.values(TaskLifecycle);

export function taskHadApproval(task: TaskRecord, entry?: TaskQueueEntry): boolean {
  return (
    !!(task.previouslyApproved ?? task.approval ?? task.implementation) ||
    taskStarted(entry) ||
    task.metadata.status === "Approved" ||
    task.metadata.status === "Accepted"
  );
}

export function taskLifecycle(
  task: TaskRecord,
  entry?: TaskQueueEntry,
  delivery = taskDelivery(task, entry),
): TaskLifecycle {
  if (task.metadata.status === "Canceled") return TaskLifecycle.Canceled;
  if (hasCurrentAcceptance(task)) return task.finalized ? TaskLifecycle.Finalized : TaskLifecycle.Accepted;
  if (taskNeedsPlanApproval(task))
    return taskHadApproval(task, entry) ? TaskLifecycle.AwaitingApproval : TaskLifecycle.Planned;
  if (entry?.state === TaskExecution.Active) return TaskLifecycle.Implementing;
  if (delivery.awaitingAcceptance) return TaskLifecycle.AwaitingAcceptance;
  return TaskLifecycle.AwaitingImplementation;
}

export function taskPhase(task: TaskRecord, entry?: TaskQueueEntry): TaskPhase | undefined {
  return task.archived ? undefined : phaseForLifecycle(taskLifecycle(task, entry));
}

export function phaseForLifecycle(state: TaskLifecycle | undefined): TaskPhase | undefined {
  if (state === TaskLifecycle.Planned) return TaskPhase.Plans;
  if (state === TaskLifecycle.AwaitingApproval || state === TaskLifecycle.AwaitingAcceptance) return TaskPhase.Reviews;
  if (state === TaskLifecycle.AwaitingImplementation || state === TaskLifecycle.Implementing) return TaskPhase.Work;
  return undefined;
}
