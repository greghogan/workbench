import { retirementHint } from "./task-review-retirement.js";
import { taskHadApproval } from "./task-workflow.js";
import { taskPlanApprovalDigest } from "./task-plan.js";
import { canceledContents } from "./planning/plan-disposition.js";
import { readWorkGraph } from "./planning/work-plans.js";
import { taskVerification } from "./task-implementations.js";
import { retainTaskPlanApproval, matchingTaskApproval, taskPlanFiles, taskReviewVersion } from "./task-approvals.js";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { taskOutcomeDigest, taskVerificationProblem, treeTasks } from "./task-snapshot.js";
import { taskRepositoryDirectory } from "./task-project-state.js";
import { gitRevision } from "../git/refs.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { readConfig } from "../projects/project-configuration.js";
import { ProjectEdits } from "../projects/project-edits.js";
import { replaceRecordStatus, taskStatuses, terminalTask, type TaskStatus } from "../records/record-document.js";
import { withLiveRecordReads } from "../records/record-observation.js";
import { taskChecklistChanges } from "./task-checklists.js";
import { taskDigest, taskReference, type TaskRecord } from "./task-model.js";
import {
  clearApprovalRequest,
  writeTaskQueue,
  staleVerificationReasons,
  publishTaskTransition,
  readTaskQueue,
  TaskExecution,
  taskNeedsPlanApproval,
  TaskReadiness,
  type TaskDecisionProblem,
  withTaskLock,
} from "./task-queue.js";
import {
  readTaskDecisionStates,
  readTaskDecisions,
  prepareTaskDecisionChange,
  type TaskDecisionChange,
} from "./task-decisions.js";

function renewsAcceptedPlan(task: TaskRecord, status: TaskStatus): boolean {
  return status === "Approved" && task.metadata.status === "Accepted" && task.acceptanceNeedsReview === true;
}

/** Shared capability rules keep CLI/web controls and the mutation guard in agreement. */
export function taskTransitionProblem(
  task: TaskRecord,
  readiness: TaskReadiness,
  status: TaskStatus,
  replanActiveWork = false,
): TaskDecisionProblem | undefined {
  if (task.metadata.status === status && status !== "Accepted") return undefined;
  if (status === "Canceled" && task.metadata.status === "Accepted")
    return { message: "Accepted work cannot be canceled; reopen the task or explicitly revert its implementation" };
  if (
    (status === "Approved" &&
      !["Planned", "Approved"].includes(task.metadata.status) &&
      !(task.metadata.status === "Accepted" && taskNeedsPlanApproval(task))) ||
    (status === "Accepted" && task.metadata.status !== "Approved" && task.metadata.status !== "Accepted")
  )
    return { message: `Cannot change ${task.metadata.status} to ${status}; review the current plan before continuing` };
  // Only transitions that change the shared status can invalidate accepted relationships.
  if (renewsAcceptedPlan(task, status)) return undefined;
  const tasks = readiness.graph.tasks,
    entry = readiness.entries.get(task.reference);
  if (status !== "Accepted") {
    const accepted = tasks.filter(
      (dependent) => dependent.metadata.status === "Accepted" && dependent.dependencies.includes(task.reference),
    );
    if (accepted.length)
      return {
        message: `Reopen accepted dependent tasks first: ${accepted.map((dependent) => dependent.reference).join(", ")}`,
      };
  }
  if (entry?.state === TaskExecution.Active) {
    if (status === "Planned" && !replanActiveWork)
      return { message: "Pause active implementation in the agent session before revising the plan" };
    if (status === "Canceled") return { message: "Block or release active work before canceling the task" };
  }
  if (status === "Canceled") {
    const children = (readiness.graph.children.get(task.reference) ?? []).filter(
      (child) => !terminalTask.has(child.metadata.status),
    );
    if (children.length) {
      const references = children.map((child) => child.reference);
      return { message: `Accept or cancel child tasks first: ${references.join(", ")}` };
    }
  } else if (status !== "Accepted") {
    let parent = task.parent;
    while (parent) {
      const ancestor = readiness.graph.require(parent);
      if (terminalTask.has(ancestor.metadata.status))
        return { message: `Reopen parent ${parent} before changing this task` };
      parent = ancestor.parent;
    }
  }
  if (status === "Accepted") return readiness.acceptanceProblem(task);
  return undefined;
}

export function changeTaskStatus(
  root: string,
  value: string,
  status: TaskStatus,
  expected?: string,
  humanReviewed = false,
  cancellationReason?: string,
): void {
  transitionTask(root, value, status, { expected, humanReviewed, cancellationReason });
}

/** The agent has paused its work before returning the current plan for human review. */
export function replanTask(root: string, reference: string, expected?: string): void {
  transitionTask(root, reference, "Planned", { expected, replanActiveWork: true });
}

export function authorizeProjectReview(root: string, reference: string, expected: string): void {
  transitionTask(root, reference, "Approved", { expected, source: "developer-requested-review" });
}

function transitionTask(
  root: string,
  value: string,
  status: TaskStatus,
  options: {
    expected?: string | undefined;
    humanReviewed?: boolean;
    cancellationReason?: string | undefined;
    source?: "developer-requested-review";
    replanActiveWork?: boolean;
  },
): void {
  const { expected, humanReviewed = false, cancellationReason, source, replanActiveWork = false } = options;
  withTaskLock(root, () => {
    withLiveRecordReads(applyTransition);
  });

  function applyTransition() {
    if (!taskStatuses.includes(status)) throw new InvalidInput("Unknown shared task state");
    // One locked observation drives validation and preparation. Publication
    // independently checks the recorded revision before replacing a decision.
    const states = readTaskDecisionStates(root),
      active = readTaskDecisions(root, states);
    const graph = readWorkGraph(root, active),
      task = graph.require(taskReference(root, value));
    if (task.archived) throw new InvalidInput("Restore archived records before changing their workflow state");
    if (expected !== undefined && expected !== (task.reviewDigest ?? task.digest))
      throw new StateConflict("Task changed; refresh and review its current contents");
    const enforce = readConfig(root).review?.task_approvals === true;
    if (enforce && ["Approved", "Accepted"].includes(status) && !humanReviewed && !source)
      throw new InvalidInput(
        "Human confirmation is required for task approval or acceptance; use the interactive task command or the task page",
      );
    const reviewedApproval = matchingTaskApproval(
        root,
        active.filter((decision) => decision.reference === task.reference),
        taskPlanApprovalDigest(task.contents, taskPlanFiles(root, task)),
      ),
      priorApproval = reviewedApproval?.decision,
      priorPlan = reviewedApproval?.matches ? reviewedApproval.snapshot : undefined;
    if (
      source &&
      (task.metadata.status !== "Planned" ||
        priorApproval ||
        gitRevision(root, `HEAD:${relative(root, task.path).replaceAll("\\", "/")}`))
    )
      throw new StateConflict(
        ["Developer requests authorize only the initial scope of a project review.", retirementHint(task)]
          .filter(Boolean)
          .join(" "),
      );
    if (task.metadata.status === status && !humanReviewed) return;
    if (
      status === "Approved" &&
      task.metadata.status === status &&
      priorPlan?.contents === task.contents &&
      JSON.stringify(priorPlan.files) === JSON.stringify(taskPlanFiles(root, task))
    )
      return;
    const queue = readTaskQueue(root),
      entry = queue.entries.find((entry) => entry.reference === task.reference);
    const problem = taskTransitionProblem(task, new TaskReadiness(graph, queue), status, replanActiveWork);
    if (problem) throw new StateConflict(problem.message);
    if (status === "Canceled" && taskRepositoryDirectory(root)) {
      const head = gitRevision(root, "HEAD");
      const retained = head ? treeTasks(root, head).get(task.reference) : undefined;
      if (retained?.status === "Approved" || retained?.status === "Accepted")
        throw new StateConflict("Choose how to undo the committed delivery before canceling this task.");
    }
    if (status === "Accepted") {
      const proof = taskVerification(task, entry);
      const stale = proof && taskVerificationProblem(root, task, proof);
      if (stale)
        throw new StateConflict(staleVerificationReasons[stale] + ". Verify the task again before accepting it.");
    }
    const originalQueue = structuredClone(queue);
    if (status !== "Planned") clearApprovalRequest(queue, task.reference);
    const renewPlan = renewsAcceptedPlan(task, status);
    const contents = renewPlan
      ? task.contents
      : status === "Canceled"
        ? canceledContents(task.contents, cancellationReason ?? "")
        : replaceRecordStatus(task.contents, status);
    const changes = renewPlan ? [] : taskChecklistChanges(root, graph.tasks, { path: task.path, contents });
    const edits = new ProjectEdits(root);
    for (const change of changes) {
      const path = relative(root, change.path).replaceAll("\\", "/");
      edits.write(path, change.contents);
      if (edits.files.get(path)?.previous?.toString("utf8") !== change.original)
        throw new StateConflict("A related task changed during its state transition; refresh and retry");
    }
    if (readFileSync(task.path, "utf8") !== task.contents)
      throw new StateConflict("Task changed during its state transition");
    if (entry && status === "Planned" && task.metadata.status === "Approved") {
      if (entry.state === TaskExecution.Implemented || entry.state === TaskExecution.Active) {
        entry.started = true;
        entry.state = TaskExecution.Queued;
        entry.updated = new Date().toISOString();
        delete entry.planDigest;
        delete entry.evidence;
        delete entry.verification;
        queue.revision++;
      }
    } else if (entry && status !== "Accepted" && status !== "Approved") {
      queue.entries = queue.entries.filter((item) => item !== entry);
      queue.revision++;
    }
    if (!entry && status === "Approved") {
      queue.entries.push({ reference: task.reference, state: "Queued", updated: new Date().toISOString() });
      queue.revision++;
    }
    if (
      task.approval?.current === false &&
      status === "Approved" &&
      (entry?.state === TaskExecution.Active || entry?.state === TaskExecution.Implemented)
    ) {
      entry.started = true;
      entry.state = TaskExecution.Queued;
      entry.updated = new Date().toISOString();
      delete entry.planDigest;
      delete entry.evidence;
      delete entry.verification;
      queue.revision++;
    }
    let decisions: TaskDecisionChange | undefined;
    if (enforce || humanReviewed || priorApproval || source) {
      decisions = prepareTaskDecisionChange(
        root,
        task.reference,
        (before) => {
          const approvals = before.filter((decision) => decision.status === "Approved" && !decision.comparisonOnly);
          const revoking = status === "Planned" || status === "Canceled";
          // A scope rename can merge approvals for distinct plans in sibling worktrees.
          const changingApproval = revoking || status === "Approved";
          const superseded =
            changingApproval && reviewedApproval?.matches
              ? approvals.find(({ snapshot }) => snapshot === priorApproval?.snapshot)
              : changingApproval && approvals.length === 1
                ? approvals[0]
                : undefined;
          const after = before.filter(
            (decision) =>
              (decision.status === "Accepted" &&
                (renewPlan || decision.outcome !== undefined || decision.tree !== undefined)) ||
              (decision.status === "Approved" && decision !== superseded),
          );
          if (revoking && superseded?.snapshot) after.push({ ...superseded, comparisonOnly: true });
          if ((enforce || humanReviewed || source) && (status === "Approved" || status === "Accepted")) {
            const updated = new Date().toISOString(),
              reviewed = changes.find((change) => change.path === task.path)?.contents ?? contents,
              files = taskPlanFiles(root, task);
            if (taskOutcomeDigest(task.contents, files) !== (task.reviewDigest ?? task.digest))
              throw new StateConflict("Task supporting files changed during approval; refresh and review again");
            const snapshot = retainTaskPlanApproval(root, {
              reference: task.reference,
              at: updated,
              contents: reviewed,
              files,
            });
            after.push({
              reference: task.reference,
              status,
              digest: taskDigest(reviewed),
              updated,
              snapshot,
              ...(status === "Accepted" ? { outcome: taskOutcomeDigest(reviewed, files) } : {}),
              ...(source ? { source } : {}),
            });
          }
          return after;
        },
        states,
      );
    }
    if (taskReviewVersion(root, task) !== (task.reviewDigest ?? task.digest))
      throw new StateConflict("Task supporting files changed during approval; refresh and review again");
    publishTaskTransition(root, edits, originalQueue, queue, decisions);
  }
}

/** Request review of the plan as it evolves. Only a human decision can authorize a particular version. */
export function changeApprovalRequest(root: string, reference: string, request: boolean, expected?: string) {
  return withTaskLock(root, () => {
    const task = readWorkGraph(root).require(reference);
    const queue = readTaskQueue(root);
    const entry = queue.entries.find((item) => item.reference === reference);
    if (task.archived || task.metadata.status !== "Planned" || taskHadApproval(task, entry))
      throw new StateConflict("Only a plan awaiting its first approval can move between Plans and Reviews");
    if (expected !== undefined && expected !== (task.reviewDigest ?? task.digest))
      throw new StateConflict("Plan changed; refresh and inspect its current contents");
    if (request && task.planning?.problem) throw new StateConflict(task.planning.problem);
    if (request !== (queue.approvalRequests?.includes(reference) ?? false)) {
      if (request) {
        (queue.approvalRequests ??= []).push(reference);
        queue.revision++;
      } else clearApprovalRequest(queue, reference);
      writeTaskQueue(root, queue);
    }
    return { reference, requested: request };
  });
}
