import { join, relative } from "node:path";
import { supportingFiles } from "../../core/records/record-service.js";
import { taskPlanFiles } from "../../core/tasks/task-approvals.js";
import { recordInventory, readInventoryRecords } from "../../core/records/archive-store.js";
import { readProjects } from "../../core/projects/project-configuration.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { taskLifecycle } from "../../core/tasks/task-workflow.js";
import { gitRevision } from "../../core/git/refs.js";
import { capturePlanning, readPlans } from "../../core/tasks/planning/planning-store.js";
import { readPlanOperations } from "../../core/tasks/planning/plan-operation-store.js";
import { planningInputs } from "../../core/tasks/planning/planning-inputs.js";
import { readPlanningRecords } from "../../core/tasks/planning/planning-read-model.js";
import { workGraph } from "../../core/tasks/planning/work-plans.js";
import { readBoundedFile } from "../../core/runtime/file-reads.js";
import {
  applyRetainedDeliveries,
  observeTaskState,
  retainedDeliveries,
  taskRecordState,
} from "../workspace/task-state.js";
import { taskReviewDecision, reviewTasksByPath, workingReviewTaskOwners } from "../review/task-review-groups.js";

/** Observe mutable task inputs, including empty supporting directories; archived inputs remain pinned by project state. */
export function taskReviewInventory(root: string, observe: (path: string) => void) {
  // The record scanner observes hierarchy directories. Capture supporting paths when reading
  // the corresponding record so approval binding and invalidation share the same inventory.
  const attachments = new Map<string, ReturnType<typeof supportingFiles>>();
  const projects = readProjects(root),
    files = projects.flatMap((project) => {
      observe(join(root, project.path, "workbench/tasks"));
      observe(join(root, project.path, projectPaths.state));
      return recordInventory(root, project.path, "TSK", undefined, observe).map((file) => {
        if (!file.archive) {
          observe(file.path);
          const path = relative(root, file.path).replaceAll("\\", "/");
          attachments.set(file.path, supportingFiles({ type: "TSK", directory: root, path }, observe));
        }
        return { ...file, reference: `${project.id}:TSK-${file.number}` };
      });
    });
  observeTaskState(root, observe);
  // Use one ref inventory for invalidation, transfer claims and draft contents.
  const planning = capturePlanning(root);
  for (const path of planningInputs(root, planning.refs.keys())) observe(path);
  let archived: Map<string, Buffer> | undefined;
  const prepared = taskRecordState(
      root,
      files.map((file) => ({
        reference: file.reference,
        path: file.path,
        archived: !!file.archive,
        archiveOid: file.archive?.entry.oid,
        read: () => {
          if (file.archive)
            archived ??= readInventoryRecords(
              root,
              files.filter((entry) => entry.archive),
            );
          return (archived?.get(file.path) ?? readBoundedFile(file.path, 2 * 1024 * 1024, "task record")).toString();
        },
      })),
      observe,
      (repository, task) => taskPlanFiles(repository, task, attachments.get(task.path)),
    ),
    entries = new Map(prepared.queue.entries.map((entry) => [entry.reference, entry]));
  // An incomplete graph cannot establish an empty queue. The hub retains the last
  // confirmed count while individual record errors remain local to their records.
  if (prepared.problem) throw new Error(prepared.problem);
  const records = workGraph(
    prepared.records,
    readPlanningRecords(root, readPlanOperations(root, planning.refs), readPlans(root, undefined, planning)),
  ).tasks;
  const awaiting = records.filter((task) => !task.archived);
  const pendingApprovals = awaiting.filter((task) => task.metadata.status === "Planned" && !task.previouslyApproved);
  if (pendingApprovals.length) {
    const head = gitRevision(root, "HEAD");
    if (head) applyRetainedDeliveries(pendingApprovals, retainedDeliveries(root, head, pendingApprovals));
  }
  const decisions = awaiting.map(
    (task) => [task.reference, taskReviewDecision(taskLifecycle(task, entries.get(task.reference)))] as const,
  );
  const outcomes = new Set(decisions.filter(([, state]) => state === "outcome").map(([id]) => id));
  return {
    byPath: reviewTasksByPath(root, records),
    approvals: decisions.filter(([, state]) => state === "reapproval").length,
    outcomes,
    workingOwners: workingReviewTaskOwners(awaiting.filter((task) => outcomes.has(task.reference))),
  };
}
