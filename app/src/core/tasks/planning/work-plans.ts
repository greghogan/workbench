import type { TaskDecision } from "../task-decisions.js";
import { withRepositoryReads } from "../../git/repository-reads.js";
import { taskRepositoryDirectory } from "../task-project-state.js";
import { readTaskGraph, taskDigest, TaskGraph, taskReference, type TaskRecord } from "../task-model.js";
import { taskPlanDigest } from "../task-plan.js";
import { currentProject, selectProject } from "../../projects/project-configuration.js";
import { InvalidInput } from "../../runtime/input-errors.js";
import { parsePlanReference, planPrefix, planningPaths } from "./plan-model.js";
import { readPlanningRecords, type PlanningRecord } from "./planning-read-model.js";

export function workReference(root: string, value: string, project?: string): string {
  if (!value.includes(":plan/") && !value.startsWith("plan/")) return taskReference(root, value, project);
  const identity = parsePlanReference(value.includes(":") ? value : `${project ?? currentProject(root)}:${value}`);
  if (project && identity.scope !== selectProject(root, project).id)
    throw new InvalidInput("Plan conflicts with the selected project scope");
  return identity.reference;
}
/** The saved plan can outlive the handoff to a numbered task in another checkout. */
export function planTransferMessage(task: TaskRecord): string | undefined {
  const transfer = task.planning?.implementation;
  if (!transfer) return;
  if (transfer.missing)
    return `Historical transfer to ${transfer.task} in ${transfer.checkout}. The task is missing from that checkout.`;
  const action = transfer.pending ? "Resume transfer to" : "Continue implementation as";
  return `${action} ${transfer.task} in ${transfer.checkout}`;
}

/** Personal incomplete plans cannot make the project's committed record graph invalid. */
export function workGraph(tasks: TaskRecord[], plans: PlanningRecord[]): TaskGraph {
  const known = new Set(tasks.map((task) => task.reference)),
    mapping = new Map(
      plans.flatMap((plan) =>
        plan.implementation && known.has(plan.implementation.task)
          ? [[plan.reference, plan.implementation.task] as const]
          : [],
      ),
    );
  const mapped = (reference: string) => mapping.get(reference) ?? reference;
  const planned = plans
    .filter((plan) => !mapping.has(plan.reference))
    .map((plan): TaskRecord => ({
      reference: plan.reference,
      title: plan.title,
      path: planPrefix(plan) + planningPaths.document,
      contents: plan.contents,
      metadata: {
        status: plan.status === "Approved" && !plan.approval?.current ? "Planned" : plan.status,
        ...(plan.parent ? { parent: mapped(plan.parent) } : {}),
        depends_on: plan.dependencies.map(mapped),
      },
      ...(plan.parent ? { parent: mapped(plan.parent) } : {}),
      dependencies: plan.dependencies.map(mapped),
      digest: plan.digest,
      ...(plan.approval ? { previouslyApproved: true } : {}),
      planDigest: plan.problem ? taskDigest(plan.contents) : taskPlanDigest(plan.contents),
      planning: {
        name: plan.name,
        ...(plan.implementation ? { implementation: plan.implementation } : {}),
        approved: plan.approval?.current === true,
        ...(plan.problem ? { problem: plan.problem } : {}),
        ...(plan.conflict ? { problem: "Resolve concurrent planning edits before starting work" } : {}),
      },
    }));
  const graph = new TaskGraph([...tasks, ...planned]);
  for (const task of planned)
    for (const reference of [...task.dependencies, ...(task.parent ? [task.parent] : [])])
      if (!graph.byReference.has(reference) && task.planning)
        task.planning.problem = `Referenced work is unavailable: ${reference}`;
  const done = new Set<string>(),
    active: string[] = [];
  const visit = (task: TaskRecord) => {
    const cycle = active.indexOf(task.reference);
    if (cycle >= 0 || active.length > 128) {
      for (const reference of active.slice(Math.max(0, cycle))) {
        const item = graph.byReference.get(reference);
        if (item?.planning) item.planning.problem = "Plan relationships contain a cycle or exceed the supported depth";
      }
      return;
    }
    if (done.has(task.reference)) return;
    active.push(task.reference);
    for (const reference of [
      ...task.dependencies,
      ...(graph.children.get(task.reference) ?? []).map((child) => child.reference),
    ]) {
      const next = graph.byReference.get(reference);
      if (next) visit(next);
    }
    active.pop();
    done.add(task.reference);
  };
  for (const task of planned) visit(task);
  const brokenParents = planned.filter((task) => task.parent && task.planning?.problem);
  if (!brokenParents.length) return graph;
  for (const task of brokenParents) delete task.parent;
  return new TaskGraph(graph.tasks);
}
export function readWorkGraph(root: string, decisions?: TaskDecision[]): TaskGraph {
  return withRepositoryReads(() =>
    workGraph(readTaskGraph(root, decisions).tasks, taskRepositoryDirectory(root) ? readPlanningRecords(root) : []),
  );
}
