import type { TaskDecision } from "./task-decisions.js";
import { withRepositoryReads } from "../git/repository-reads.js";
import { observeRecord } from "../records/record-observation.js";
import { attachTaskDecisions } from "./task-approvals.js";
import { attachTaskImplementations } from "./task-implementations.js";
import { readTaskStructure, type TaskGraph } from "./task-structure.js";
export * from "./task-structure.js";

export function readTaskGraph(root: string, decisions?: TaskDecision[]): TaskGraph {
  if (decisions) return inspectTaskGraph(root, decisions);
  return observeRecord(
    "task-graph:" + root,
    () => inspectTaskGraph(root),
    ({ tasks }) => tasks.reduce((size, task) => size + 1024 + task.contents.length * 2, 0),
  );
}

function inspectTaskGraph(root: string, decisions?: TaskDecision[]): TaskGraph {
  return withRepositoryReads(() => {
    const graph = readTaskStructure(root);
    attachTaskDecisions(root, graph.tasks, decisions);
    attachTaskImplementations(root, graph.tasks);
    return graph;
  });
}
