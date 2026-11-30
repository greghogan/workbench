import { checkoutStateId } from "../core/projects/project-registry.js";
import { readExperimentProtocol, isExperimentProtocolReference } from "../core/experiments/experiment-plans.js";
import { InvalidInput, MissingResource } from "../core/runtime/input-errors.js";
import { readProjects, projectIn } from "../core/projects/project-configuration.js";
import { ProjectHierarchy } from "../core/projects/project-hierarchy.js";
import type { DocumentReviewStore } from "../core/review/document-reviews.js";
import { readWorkGraph } from "../core/tasks/planning/work-plans.js";
import { readTaskQueue, TaskReadiness } from "../core/tasks/task-queue.js";
import { TaskLifecycle } from "../core/tasks/task-workflow.js";
import { reviewWorkflow, workflowScope, type CommentSelection } from "../core/review/review-workflow.js";

export function openCommentIds(root: string, store: DocumentReviewStore, selection: CommentSelection = {}): string[] {
  const { checkout, project, collection, workflow } = selection;
  if (checkout !== undefined && checkout !== checkoutStateId(root, false))
    throw new InvalidInput(
      `These reviews belong to a different checkout. Workbench is running in ${JSON.stringify(root)}. Tell the reviewer about the mismatch and stop.`,
    );
  const projects = project ? readProjects(root) : [];
  const includes = workflowScope(
    new ProjectHierarchy(projects),
    project ? { project: projectIn(projects, project).id } : collection ? { collection } : {},
  );
  let readiness: TaskReadiness | undefined;
  const backlog = (id: string) => {
    if (isExperimentProtocolReference(id)) {
      try {
        return !readExperimentProtocol(root, id).ready;
      } catch (error) {
        // A submitted review stays readable after the protocol is numbered or discarded.
        if (error instanceof MissingResource) return false;
        throw error;
      }
    }
    readiness ??= new TaskReadiness(readWorkGraph(root), readTaskQueue(root));
    const task = readiness.graph.byReference.get(id);
    return task && readiness.state(task).lifecycle === TaskLifecycle.Planned;
  };
  return store
    .openSummaries()
    .reviews.filter(
      ({ scope, collection, reference }) =>
        includes(scope, collection) && (workflow === undefined || reviewWorkflow(reference, backlog) === workflow),
    )
    .map(({ id }) => id);
}
