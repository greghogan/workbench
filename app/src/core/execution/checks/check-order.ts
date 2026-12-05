import { resolve, dirname } from "node:path";
import { readConfig } from "../../projects/project-configuration.js";
import { type CheckOrderDefinition } from "../../projects/project-model.js";
import { InvalidInput } from "../../runtime/input-errors.js";
import { relativePath } from "../../runtime/paths.js";

export interface OrderedCheckSession {
  directory: string;
  environment: string;
  checks: readonly { role: string }[];
}

export interface CheckDependency {
  session: number;
  phase: "setup" | "complete";
}

function checkFollowers(dependencies: readonly CheckDependency[][]) {
  const followers = dependencies.map((): CheckDependency[] => []);
  for (const [index, row] of dependencies.entries())
    for (const { session, phase } of row) followers[session]?.push({ session: index, phase });
  return followers;
}

/** Ordering constrains selected work; it never selects additional roots. */
export function checkGroupDependencies(
  root: string,
  sessions: readonly OrderedCheckSession[],
  ordering: readonly CheckOrderDefinition[],
  automatic: boolean,
) {
  const rules = new Map<string, Map<string, CheckOrderDefinition["phase"]>>();
  for (const rule of ordering) {
    const directory = resolve(root, rule.root);
    const predecessors = rules.get(directory) ?? new Map<string, CheckOrderDefinition["phase"]>();
    predecessors.set(resolve(root, rule.after), rule.phase);
    rules.set(directory, predecessors);
  }
  // Look up only parent directories, explicit predecessors and earlier
  // invocations of the same root. Preserve the configured order for ties.
  const byDirectory = new Map<string, number[]>();
  for (const [index, { directory }] of sessions.entries()) {
    const group = byDirectory.get(directory) ?? [];
    group.push(index);
    byDirectory.set(directory, group);
  }
  const previous = new Map<string, number>();
  const dependencies = sessions.map((session, index) => {
    const configured = rules.get(session.directory);
    const parents = new Set(configured?.keys());
    let current = session.directory;
    while (dirname(current) !== current) {
      current = dirname(current);
      parents.add(current);
    }
    const row: CheckDependency[] = [];
    // Completion is transitive. Earlier invocations are already covered by
    // the immediately preceding invocation, even across environments.
    const last = previous.get(session.directory);
    if (last !== undefined) row.push({ session: last, phase: "complete" });
    previous.set(session.directory, index);
    for (const parent of parents) {
      const setup = automatic && configured?.get(parent) === "setup";
      for (const other of byDirectory.get(parent) ?? []) {
        const candidate = sessions[other];
        const early =
          setup &&
          candidate?.environment === session.environment &&
          candidate.checks.some((check) => check.role === "setup");
        row.push({ session: other, phase: early ? "setup" : "complete" });
      }
    }
    return row.sort((a, b) => a.session - b.session);
  });
  return checkGraph(dependencies);
}

export type CheckGraph = ReturnType<typeof checkGraph>;

export function checkGraph(dependencies: CheckDependency[][]) {
  const counts = dependencies.map((row) => row.length);
  const ready = counts.flatMap((count, index) => (count ? [] : [index]));
  const next = checkFollowers(dependencies);
  for (const index of ready) {
    for (const { session } of next[index] ?? []) {
      const count = (counts[session] ?? 0) - 1;
      counts[session] = count;
      if (!count) ready.push(session);
    }
  }
  if (ready.length !== dependencies.length) throw new InvalidInput("check_order: ordering contains a cycle");
  return { dependencies, followers: next, order: ready };
}

/** Validate the complete configured graph even when a caller selects only one root. */
export function readCheckOrder(root: string, checks: readonly { directory: string }[]): CheckOrderDefinition[] {
  const ordering = readConfig(root).check_order ?? [];
  const directories = new Set(checks.map((check) => check.directory));
  const pairs = new Set<string>();
  for (const rule of ordering) {
    for (const key of ["root", "after"] as const) {
      if (typeof rule[key] !== "string") throw new InvalidInput(`check_order: ${key} is required`);
      relativePath(rule[key], `check_order.${key}`, true);
      if (!directories.has(resolve(root, rule[key])))
        throw new InvalidInput(`check_order: unknown check root '${rule[key]}'`);
    }
    if (!Object.hasOwn(rule, "phase")) throw new InvalidInput("check_order: phase is required");
    if (rule.root === rule.after) throw new InvalidInput(`check_order: '${rule.root}' cannot follow itself`);
    const pair = JSON.stringify([rule.root, rule.after]);
    if (pairs.has(pair))
      throw new InvalidInput(`check_order: duplicate ordering for '${rule.root}' after '${rule.after}'`);
    pairs.add(pair);
  }
  checkGroupDependencies(
    root,
    [...directories].map((directory) => ({ directory, environment: "", checks: [] })),
    ordering,
    false,
  );
  return ordering;
}
