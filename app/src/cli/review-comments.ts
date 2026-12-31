import { closeSync, createReadStream, openSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createOwnedScratch } from "../core/runtime/owned-scratch.mjs";
import { checkoutStateId } from "../core/projects/project-registry.js";
import { readExperimentProtocol, isExperimentProtocolReference } from "../core/experiments/experiment-plans.js";
import { InvalidInput, MissingResource } from "../core/runtime/input-errors.js";
import { readProjects, projectIn } from "../core/projects/project-configuration.js";
import { ProjectHierarchy } from "../core/projects/project-hierarchy.js";
import type {
  DocumentReviewStore,
  OpenDocumentReview,
  SubmittedDocumentReview,
} from "../core/review/document-reviews.js";
import { readWorkGraph } from "../core/tasks/planning/work-plans.js";
import { readTaskQueue, TaskReadiness } from "../core/tasks/task-queue.js";
import { TaskLifecycle } from "../core/tasks/task-workflow.js";
import { reviewWorkflow, workflowScope, type CommentSelection } from "../core/review/review-workflow.js";

export type ReviewSelection = { ids: readonly string[] } | { all: CommentSelection };
export function visitComments(
  root: string,
  store: DocumentReviewStore,
  selected: ReviewSelection,
  read: (review: SubmittedDocumentReview) => void,
) {
  if ("ids" in selected) {
    store.visit(selected.ids, false, (review) => {
      if (review.supersededBy)
        throw new InvalidInput(
          "Review " + review.id + " was revised. Read workbench review comments " + review.supersededBy,
        );
      read(review);
    });
    return;
  }
  const selection = selected.all;
  const { checkout, project, collection, workflow } = selection;
  if (checkout !== undefined && checkout !== checkoutStateId(root))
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
  // Select using the index, then check the live destination under the store lock before handing off a body.
  const matches = ({ scope, collection, reference }: OpenDocumentReview) =>
    includes(scope, collection) && (workflow === undefined || reviewWorkflow(reference, backlog) === workflow);
  const ids = store
    .openSummaries()
    .reviews.filter(matches)
    .map(({ id }) => id);
  store.visit(ids, true, (review, summary) => {
    if (matches(summary)) read(review);
  });
}

export async function writeReviews(
  store: DocumentReviewStore,
  selection: ReviewSelection,
  output: NodeJS.WritableStream = process.stdout,
) {
  const scratch = createOwnedScratch(tmpdir(), "workbench-review-output");
  try {
    const path = join(scratch.directory, "reviews.json");
    // Finish and validate the entire selection before emitting any output.
    const fd = openSync(path, "wx", 0o600);
    try {
      writeFileSync(fd, "[");
      let count = 0;
      visitComments(store.root, store, selection, (review) => {
        writeFileSync(fd, (count === 0 ? "\n" : ",\n") + JSON.stringify(review, null, 2).replace(/^/gm, "  "));
        count++;
      });
      writeFileSync(fd, count === 0 ? "]\n" : "\n]\n");
    } finally {
      closeSync(fd);
    }
    await pipeline(createReadStream(path), output, { end: false });
  } finally {
    scratch.release();
  }
}
