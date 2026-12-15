import { appendFileSync, createReadStream, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createOwnedScratch } from "../core/runtime/owned-scratch.mjs";
import { readProjects, selectProject } from "../core/projects/project-configuration.js";
import { ProjectHierarchy } from "../core/projects/project-hierarchy.js";
import type { DocumentReviewStore } from "../core/review/document-reviews.js";
import { readTaskGraph } from "../core/tasks/task-model.js";
import { readTaskQueue, TaskReadiness } from "../core/tasks/task-queue.js";
import { taskLifecycle, TaskLifecycle } from "../core/tasks/task-workflow.js";
import { selectReviewComments, type ReviewWorkflow } from "../core/review/review-workflow.js";

export function openCommentIds(
  root: string,
  store: DocumentReviewStore,
  selection: { project?: string; collection?: string; workflow?: ReviewWorkflow } = {},
): string[] {
  const { project, collection, workflow } = selection;
  const selected = project ? selectProject(root, project) : undefined;
  const hierarchy = selected && selected.path !== "." ? new ProjectHierarchy(readProjects(root)) : undefined;
  const scopes = hierarchy?.projects.filter((entry) => hierarchy.lineage(entry).some(({ id }) => id === selected?.id));
  const scopeIds = scopes && new Set(scopes.map(({ id }) => id));
  let readiness: TaskReadiness | undefined;
  return selectReviewComments(
    store.openSummaries(true).reviews,
    (scope, owner) => (collection ? owner === collection : !scopeIds || (!owner && scopeIds.has(scope))),
    workflow,
    (id) => {
      if (!/:TSK-[0-9A-Z]+$/.test(id)) return false;
      readiness ??= new TaskReadiness(readTaskGraph(root), readTaskQueue(root));
      const task = readiness.graph.byReference.get(id);
      return task !== undefined && taskLifecycle(task, readiness.entries.get(id)) === TaskLifecycle.Planned;
    },
  ).map(({ id }) => id);
}

export async function writeReviews(
  store: DocumentReviewStore,
  ids: readonly string[],
  openOnly: boolean,
  output: NodeJS.WritableStream = process.stdout,
) {
  if (!ids.length) {
    await pipeline(Readable.from(["[]\n"]), output, { end: false });
    return;
  }
  const scratch = createOwnedScratch(tmpdir(), "workbench-review-output");
  try {
    const path = join(scratch.directory, "reviews.json");
    writeFileSync(path, "[", { flag: "wx", mode: 0o600 });
    let count = 0;
    store.visit(ids, openOnly, (review) => {
      appendFileSync(path, (count === 0 ? "\n" : ",\n") + JSON.stringify(review, null, 2).replace(/^/gm, "  "));
      count++;
    });
    appendFileSync(path, count === 0 ? "]\n" : "\n]\n");
    await pipeline(createReadStream(path), output, { end: false });
  } finally {
    scratch.release();
  }
}
