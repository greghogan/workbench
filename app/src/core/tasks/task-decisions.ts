import {
  decodeTaskDecisionChange,
  decodeState,
  decisionIdentity,
  type TaskDecision,
  type TaskDecisionState,
  type TaskDecisionChange,
} from "./task-decision-state.js";
export { decodeTaskDecisionChange, type TaskDecision, type TaskDecisionChange } from "./task-decision-state.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { record, records } from "../runtime/values.mjs";
import { BoundedState } from "../storage/bounded-state.js";
import { taskProjectStateFile, taskRepositoryDirectory } from "./task-project-state.js";
import { ensureRepositoryStateId, repositoryStateId } from "../git/local-identity.js";
import { checkoutStateId, ensureCheckoutStateId } from "../projects/project-registry.js";

const decisionPaths = new AsyncLocalStorage<Map<string, string>>();
export function taskDecisionPath(root: string): string | undefined {
  const pinned = decisionPaths.getStore()?.get(resolve(root));
  if (pinned) return pinned;
  const repository = taskRepositoryDirectory(root);
  const id = repository ? repositoryStateId(repository) : checkoutStateId(root);
  return id ? taskProjectStateFile(id, "task-decisions") : undefined;
}

export function ensureTaskDecisionPath(root: string): string {
  const pinned = decisionPaths.getStore()?.get(resolve(root));
  if (pinned) return pinned;
  const repository = taskRepositoryDirectory(root);
  const id = repository ? ensureRepositoryStateId(repository) : ensureCheckoutStateId(root);
  return taskProjectStateFile(id, "task-decisions");
}

/** Freeze project identity during a mutation so locking and publication address the same store. */
export function withTaskDecisionPath<T>(root: string, path: string, action: () => T): T {
  return decisionPaths.run(new Map([...(decisionPaths.getStore() ?? []), [resolve(root), path]]), action);
}

function store(path: string) {
  return new BoundedState<{ version: 1; tasks: TaskDecisionState[] }>(
    () => path,
    4 * 1024 * 1024,
    (input) => {
      const data = record(input, "Invalid task decision store"),
        tasks = records(data.tasks, "Invalid decided tasks").map(decodeState);
      if (
        data.version !== 1 ||
        Object.keys(data).some((key) => !["version", "tasks"].includes(key)) ||
        tasks.length > 20000 ||
        tasks.reduce((count, task) => count + task.decisions.length, 0) > 20000 ||
        new Set(tasks.map((task) => task.reference)).size !== tasks.length
      )
        throw new InvalidInput("Invalid task decision store fields, version, or size");
      return { version: 1, tasks };
    },
    () => ({ version: 1, tasks: [] }),
  );
}

export function readTaskDecisionStates(root: string): readonly TaskDecisionState[] {
  const path = taskDecisionPath(root);
  return path ? store(path).read().tasks : [];
}
export function readTaskDecisions(root: string, states = readTaskDecisionStates(root)): TaskDecision[] {
  return states.flatMap((task) => task.decisions).filter((decision) => !decision.comparisonOnly);
}

export function readTaskDecisionHistory(root: string): TaskDecision[] {
  return readTaskDecisionStates(root).flatMap((task) => task.decisions);
}

/** Keep branch-local decisions and recognize a previously copied decision as proof of shared history. */
export function renamedTaskDecisions(
  root: string,
  mapping: ReadonlyMap<string, string>,
  sameRetainedTask: (before: string, after: string) => boolean,
  publish = false,
) {
  const path = taskDecisionPath(root);
  if (!path) return [];
  const target = store(path);
  const state = target.read();
  const existing = new Map(state.tasks.map((item) => [item.reference, item]));
  const changes: { before: TaskDecisionState | undefined; after: TaskDecisionState }[] = [];
  for (const item of state.tasks) {
    const reference = mapping.get(item.reference);
    if (!reference || !item.decisions.length) continue;
    const decisions = item.decisions.map(({ recordedReference, ...decision }) => {
      const origin = recordedReference ?? decision.reference;
      return { ...decision, reference, ...(origin === reference ? {} : { recordedReference: origin }) };
    });
    const prior = existing.get(reference);
    const merged = new Map(prior?.decisions.map((decision) => [decisionIdentity(decision), decision]));
    const proof = (decision: TaskDecision) => ({ ...decision, comparisonOnly: undefined });
    if (
      prior &&
      !decisions.some((decision) => {
        const previous = merged.get(decisionIdentity(decision));
        return previous && isDeepStrictEqual(proof(previous), proof(decision));
      }) &&
      !sameRetainedTask(item.reference, reference)
    )
      throw new StateConflict(`${reference}: different human decisions already exist for the new scope`);
    for (const decision of decisions) {
      const key = decisionIdentity(decision);
      const previous = merged.get(key);
      if (previous && !isDeepStrictEqual(proof(previous), proof(decision)))
        throw new StateConflict(`${reference}: conflicting decisions exist for the same reviewed version`);
      merged.set(
        key,
        previous?.comparisonOnly || decision.comparisonOnly ? { ...decision, comparisonOnly: true } : decision,
      );
    }
    const next = [...merged.values()];
    if (prior && isDeepStrictEqual(prior.decisions, next)) continue;
    const revision = prior ? Math.max(prior.revision, item.revision) + 1 : item.revision;
    const after = decodeState({ reference, revision, decisions: next });
    changes.push({ before: prior, after });
    existing.set(reference, after);
  }
  if (publish && changes.length) target.write({ ...state, tasks: [...existing.values()] });
  return changes;
}

/** A revision remains even after revocation, so recovery cannot restore a superseded approval. */
export function prepareTaskDecisionChange(
  root: string,
  reference: string,
  update: (decisions: TaskDecision[]) => TaskDecision[],
  states = readTaskDecisionStates(root),
): TaskDecisionChange {
  const current = states.find((task) => task.reference === reference);
  const before = current?.decisions ?? [];
  const selected = new Map<string, TaskDecision>();
  for (const decision of update(structuredClone(before))) {
    const identity = decisionIdentity(decision);
    selected.delete(identity);
    selected.set(identity, decision);
  }
  const after = [...selected.values()];
  return decodeTaskDecisionChange({ reference, revision: current?.revision ?? 0, before, after });
}

function applied(current: TaskDecisionState | undefined, change: TaskDecisionChange): boolean {
  return (
    current?.revision === change.revision + 1 && JSON.stringify(current.decisions) === JSON.stringify(change.after)
  );
}
export function decisionChangeApplied(root: string, change: TaskDecisionChange): boolean {
  return applied(
    readTaskDecisionStates(root).find((task) => task.reference === change.reference),
    change,
  );
}

/** The task lock protects publication; recovery merges only the affected task's decision revision. */
export function applyTaskDecisionChange(root: string, change: TaskDecisionChange): void {
  const target = store(ensureTaskDecisionPath(root)),
    data = target.read(),
    current = data.tasks.find((task) => task.reference === change.reference);
  if (applied(current, change)) return;
  if (
    (current?.revision ?? 0) !== change.revision ||
    JSON.stringify(current?.decisions ?? []) !== JSON.stringify(change.before)
  )
    throw new StateConflict(
      `${change.reference}: human decisions changed during recovery; preserve the newer decisions`,
    );
  const after = { reference: change.reference, revision: change.revision + 1, decisions: change.after };
  data.tasks = [...data.tasks.filter((task) => task.reference !== change.reference), after];
  target.write(data);
}
