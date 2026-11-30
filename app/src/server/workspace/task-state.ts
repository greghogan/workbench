import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import { readProjects } from "../../core/projects/project-configuration.js";
import { parseTask, TaskGraph, type TaskRecord } from "../../core/tasks/task-model.js";
import { attachTaskDecisions } from "../../core/tasks/task-approvals.js";
import { attachTaskImplementations } from "../../core/tasks/task-implementations.js";
import { treeTasks } from "../../core/tasks/task-snapshot.js";

export interface TaskInput {
  reference: string;
  path: string;
  archived?: boolean;
  archiveOid?: string | undefined;
  read: () => string;
}

/** A numbered task retains its delivery history when the working record returns to planning. */
export function resolveRetainedTaskState(root: string, head: string, tasks: readonly TaskRecord[]) {
  const retained = treeTasks(root, head, tasks.length === 1 ? tasks[0]?.reference : undefined);
  for (const task of tasks) {
    const record = retained.get(task.reference);
    if (record?.status === "Approved" || record?.status === "Accepted") {
      task.previouslyApproved = true;
      task.committedDelivery = true;
    }
  }
  return retained;
}

const archivedTaskMetadata = new WeightedCache<TaskRecord>(8 * 1024 ** 2);

/** Summaries and open workspaces use the same task errors, approval versions, and implementation evidence. */
export function taskRecordState(root: string, inputs: readonly TaskInput[]) {
  const records: TaskRecord[] = [],
    errors = new Map<string, string>();
  let problem = "";
  const scopes = inputs.some(({ archiveOid }) => archiveOid)
    ? readProjects(root).map(({ id, path }) => [id, path])
    : [];
  for (const input of inputs) {
    try {
      const key = input.archiveOid
        ? JSON.stringify([input.path, input.reference, scopes, input.archiveOid])
        : undefined;
      let task = key ? archivedTaskMetadata.get(key) : undefined;
      if (!task) {
        task = parseTask(root, input.reference, input.path, input.read());
        if (key) {
          task = { ...task, contents: "", archived: true };
          archivedTaskMetadata.set(key, task, retainedBytes(task, 8 * 1024 ** 2) + key.length * 2);
        }
      }
      records.push({ ...task, ...(input.archived ? { archived: true } : {}) });
    } catch (error) {
      errors.set(input.reference, error instanceof Error ? error.message : String(error));
    }
  }
  try {
    attachTaskDecisions(root, records);
    new TaskGraph(records).validate();
    attachTaskImplementations(root, records);
  } catch (error) {
    problem = error instanceof Error ? error.message : String(error);
  }
  return { records, errors, problem };
}
