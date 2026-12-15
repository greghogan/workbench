import { taskStateInputs } from "../../core/tasks/task-project-state.js";
import { treeTasks, observeTaskVerifications } from "../../core/tasks/task-snapshot.js";
import { readTaskQueue, taskQueuePath } from "../../core/tasks/task-queue.js";
import { readTaskDecisionHistory, taskDecisionPath } from "../../core/tasks/task-decisions.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import {
  taskDigest,
  resolveTaskDocument,
  taskDocument,
  TaskGraph,
  type TaskRecord,
} from "../../core/tasks/task-model.js";
import { attachTaskDecisions, latestTaskReviews, taskPlanFiles } from "../../core/tasks/task-approvals.js";
import { attachTaskImplementations, taskImplementationPath } from "../../core/tasks/task-implementations.js";

export interface TaskInput {
  reference: string;
  path: string;
  archived?: boolean;
  archiveOid?: string | undefined;
  read: () => string;
}

interface Delivery {
  committed: boolean;
  accepted?: { digest: string; outcome?: string };
}

/** Remember only identities and digests for the observed history. Keeping the
 * Git records themselves would retain their contents and supporting files. */
export function retainedDeliveries(
  root: string,
  head: string,
  tasks: readonly TaskRecord[],
  finalized?: (path: string) => boolean,
) {
  const retained = treeTasks(root, head, tasks.length === 1 ? tasks[0]?.reference : undefined);
  const deliveries = new Map<string, Delivery>();
  for (const task of tasks) {
    const record = retained.get(task.reference);
    const delivery: Delivery = {
      committed: record?.status === "Approved" || record?.status === "Accepted",
    };
    if (record?.status === "Accepted" && finalized?.(record.path)) {
      delivery.accepted = { digest: record.digest };
      if (!task.archived && task.digest === record.digest) {
        try {
          delivery.accepted.outcome = record.outcome();
        } catch {
          // Missing evidence leaves this task unconfirmed. Other deliveries are independent.
        }
      }
    }
    deliveries.set(task.reference, delivery);
  }
  return deliveries;
}

/** A restored or edited task may need an outcome we did not have to read last time. */
export function coversTasks(deliveries: ReadonlyMap<string, Delivery>, tasks: readonly TaskRecord[]) {
  return tasks.every((task) => {
    const delivery = deliveries.get(task.reference);
    if (!delivery) return false;
    if (task.archived || delivery.accepted?.digest !== task.digest) return true;
    return delivery.accepted.outcome !== undefined;
  });
}

/** The committed delivery survives a return to planning. Finalization also
 * requires the current document and supporting files to match that delivery. */
export function applyRetainedDeliveries(tasks: readonly TaskRecord[], deliveries: ReadonlyMap<string, Delivery>) {
  for (const task of tasks) {
    const delivery = deliveries.get(task.reference);
    if (!delivery?.committed) continue;
    task.previouslyApproved = true;
    task.committedDelivery = true;
    if (
      task.metadata.status === "Accepted" &&
      delivery.accepted?.digest === task.digest &&
      (task.archived || (delivery.accepted.outcome !== undefined && delivery.accepted.outcome === task.reviewDigest))
    )
      task.finalized = true;
  }
}

const taskMetadata = new WeightedCache<ReturnType<typeof taskDocument>>(8 * 1024 ** 2);

/** Summaries and open workspaces use the same task errors, approval versions, and implementation evidence. */
export function taskRecordState(
  root: string,
  inputs: readonly TaskInput[],
  observe: (path: string) => void,
  readFiles = taskPlanFiles,
) {
  const records: TaskRecord[] = [],
    errors = new Map<string, string>();
  let problem = "";
  for (const input of inputs) {
    try {
      const contents = input.archiveOid ? undefined : input.read();
      const key = JSON.stringify([
        input.path,
        input.reference,
        input.archiveOid ? "archive" : "working",
        input.archiveOid ?? taskDigest(contents ?? ""),
      ]);
      let document = taskMetadata.get(key);
      if (!document) {
        document = taskDocument(input.reference, input.path, contents ?? input.read());
        taskMetadata.set(key, document, retainedBytes(document, 8 * 1024 ** 2) + key.length * 2);
      }
      const task = resolveTaskDocument(root, document, contents ?? "");
      if (input.archived || input.archiveOid) task.archived = true;
      records.push(task);
    } catch (error) {
      errors.set(input.reference, error instanceof Error ? error.message : String(error));
    }
  }
  let reviews: ReturnType<typeof latestTaskReviews> | undefined;
  try {
    const history = readTaskDecisionHistory(root);
    reviews = latestTaskReviews(root, history);
    attachTaskDecisions(
      root,
      records,
      history.filter((decision) => !decision.comparisonOnly),
      readFiles,
    );
    new TaskGraph(records).validate();
    attachTaskImplementations(root, records);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  const queue = readTaskQueue(root);
  if (!problem) observeTaskVerifications(root, records, queue.entries, observe);
  return { records, errors, problem, reviews, queue };
}

export function observeTaskState(root: string, observe: (path: string) => void) {
  const queue = taskQueuePath(root);
  const decisions = taskDecisionPath(root);
  for (const path of [...taskStateInputs(root), queue, decisions, taskImplementationPath(root)])
    if (path) observe(path);
  return { queue, decisions };
}
