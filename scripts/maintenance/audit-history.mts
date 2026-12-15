/** After tooling:build, run node scripts/maintenance/audit-history.mjs [evidence.json].
 * Optional evidence rows are {commit,tree,scope,result}. Scope is the exact
 * command or check set run. Reuse is limited to the very same Git tree.
 * No gate, receipt, index or ref is written by this inventory.
 */
import { taskDeliveryVersion } from "../../app/src/core/tasks/task-plan.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { validDelivery, checkSerializedTaskHistory } from "../../app/src/core/git/serialized-tasks.ts";
import { treeTasks } from "../../app/src/core/tasks/task-snapshot.ts";
import { record, string } from "../../app/src/core/runtime/values.mjs";

function git(...args: string[]) {
  return query("", ...args);
}
function query(input: string, ...args: string[]) {
  return execFileSync("git", ["--no-optional-locks", "--no-replace-objects", ...args], {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  }).trim();
}
function readEvidence(file: string | undefined) {
  if (!file) return [];
  const rows: unknown = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(rows)) throw new Error("Expected an array of evidence");
  const entries = rows.map((value) => {
    const row = record(value, "Invalid evidence");
    const commit = string(row.commit, "Missing commit"),
      tree = string(row.tree, "Missing checked tree");
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error(`Evidence tree differs from ${commit}`);
    const result = string(row.result, "Missing result");
    if (!["passed", "failed", "cancelled"].includes(result)) throw new Error("Invalid result");
    const scope = string(row.scope, "Missing scope").trim();
    if (!scope) throw new Error("Missing scope");
    return { commit, tree, scope, result };
  });
  if (entries.length) {
    const actual = query(
      entries.map(({ commit }) => commit + "^{tree}\n").join(""),
      "cat-file",
      "--batch-check=%(objectname)",
    ).split("\n");
    for (const [index, { tree, commit }] of entries.entries())
      if (tree !== actual[index]) throw new Error("Evidence tree differs from " + commit);
  }
  return entries;
}

if (git("rev-parse", "--is-shallow-repository") === "true") throw new Error("A complete checkout is required");
const options = process.argv.slice(2);
const boundaries = options.includes("--boundaries");
const compareIndex = options.indexOf("--compare");
const compare = compareIndex === -1 ? undefined : options[compareIndex + 1];
if (compareIndex !== -1 && (!compare || compare.startsWith("-") || options.lastIndexOf("--compare") !== compareIndex))
  throw new Error("Supply one previous revision after --compare");
const arguments_ = options.filter(
  (item, index) =>
    item !== "--boundaries" && (compareIndex < 0 || (index !== compareIndex && index !== compareIndex + 1)),
);
const requireScope = arguments_[0] === "--require-passed" ? arguments_[1] : undefined;
if (arguments_[0] === "--require-passed" && !requireScope) throw new Error("Select the required check scope");
if (arguments_.length > (requireScope ? 3 : 1) || (!requireScope && arguments_[0]?.startsWith("-")))
  throw new Error("Use audit-history.mjs [--boundaries] [--compare REVISION] [--require-passed SCOPE] [evidence.json]");
const proof = readEvidence(arguments_[requireScope ? 2 : 0]);
const uncovered: string[] = [];
const evidence = new Map<string, typeof proof>();
for (const item of proof) {
  const list = evidence.get(item.tree) ?? [];
  if (list.some((entry) => entry.commit === item.commit && entry.scope === item.scope && entry.result !== item.result))
    throw new Error("Conflicting check evidence for " + item.commit);
  list.push(item);
  evidence.set(item.tree, list);
}
const report: { commit: string; tree: string; task: string | null; checks: unknown }[] = [];
const root = git("rev-parse", "--show-toplevel");
function readHistory(revision: string) {
  const rows = git("log", "--topo-order", "--format=%H %T %P", revision)
    .split("\n")
    .map((line) => {
      const [commit, contents, ...parents] = line.split(" ");
      if (!commit || !contents) throw new Error("Missing audit commit");
      return { commit, contents, parents };
    });
  const trees = new Map(rows.map((row) => [row.commit, row.contents]));
  return { rows, trees };
}
const { rows, trees } = readHistory("HEAD");
const snapshots = new Map<string, ReturnType<typeof treeTasks>>();
function at(tree: string) {
  const cached = snapshots.get(tree);
  if (cached) return cached;
  const tasks = tree ? treeTasks(root, tree) : new Map<string, never>();
  if (snapshots.size >= 3) snapshots.delete(snapshots.keys().next().value ?? "");
  snapshots.set(tree, tasks);
  return tasks;
}
const history = rows.map(({ commit, contents, parents }) => ({
  commit,
  contents,
  serialized: true,
  parentTrees: parents.map((parent) => {
    const tree = trees.get(parent);
    if (!tree) throw new Error("A complete checkout is required");
    return tree;
  }),
}));

const counts = { "exact commit": 0, "same tree": 0, missing: 0 };
const deliveries = new Map<string, { commit: string; plan: string; checked: string; status: string }[]>();
checkSerializedTaskHistory(history, "", at, ({ commit, contents }, prior, current) => {
  for (const id of prior.keys()) if (!current.has(id)) throw new Error(commit + ": removed task " + id);
  const changes = [...current].filter(([id, item]) => prior.get(id)?.digest !== item.digest);
  if ((deliveries.size || changes.length) && changes.length !== 1)
    throw new Error(`${commit}: expected exactly one task record`);
  for (const [id, item] of changes) {
    const { plan, checked } = taskDeliveryVersion(item);
    const entries = deliveries.get(id) ?? [];
    entries.push({ commit, plan, checked, status: item.status });
    deliveries.set(id, entries);
  }
  const checks = (evidence.get(contents) ?? []).map((row) => ({
    ...row,
    basis: row.commit === commit ? "exact commit" : "same tree",
  }));
  const basis = checks.some((item) => item.basis === "exact commit")
    ? "exact commit"
    : checks.length
      ? "same tree"
      : "missing";
  counts[basis]++;
  if (requireScope && !checks.some((item) => item.scope === requireScope && item.result === "passed"))
    uncovered.push(commit);
  report.push({
    commit,
    tree: contents,
    task: changes[0]?.[0] ?? null,
    checks: checks.length ? checks : "missing",
  });
});
for (const [id, entries] of deliveries) {
  for (const [index, item] of entries.entries()) {
    const final = index === entries.length - 1;
    if (item.plan !== entries[0]?.plan || !validDelivery(item, index + 1, item.status, final))
      throw new Error(`${id} at ${item.commit}: check stable plan text, delivery order and final acceptance`);
  }
}

// A delivery's identity is its task and checklist position. Subject lines can change on rewrite.
function previousDeliveries(revision: string) {
  const id = git("rev-parse", "--verify", "--end-of-options", revision + "^{commit}");
  const { rows, trees } = readHistory(id);
  const previous = new Map<string, { commit: string; contents: string; position: number }>();
  const counts = new Map<string, number>();
  for (const [position, row] of rows.reverse().entries()) {
    if (row.parents.length > 1) throw new Error("Comparison requires a linear history");
    const parent = at(trees.get(row.parents[0] ?? "") ?? "");
    let delivery = false;
    for (const [task, item] of at(row.contents)) {
      if (parent.get(task)?.digest === item.digest) continue;
      delivery = true;
      const step = (counts.get(task) ?? 0) + 1;
      counts.set(task, step);
      previous.set(task + "/" + String(step), { commit: row.commit, contents: row.contents, position });
    }
    if (!delivery)
      previous.set("foundation/" + String(position + 1), { commit: row.commit, contents: row.contents, position });
  }
  return previous;
}

const previous = compare ? previousDeliveries(compare) : undefined;
const positions = new Map(report.map((row, index) => [row.commit, index]));

// Boundary selection is for quick diagnosis. Required evidence above always covers the full range.
for (const row of report) {
  const entries = row.task ? deliveries.get(row.task) : undefined;
  const skip = boundaries && entries && row.commit !== entries[0]?.commit && row.commit !== entries.at(-1)?.commit;
  if (previous) {
    const key =
      row.task && entries
        ? row.task + "/" + String(entries.findIndex((item) => item.commit === row.commit) + 1)
        : "foundation/" + String((positions.get(row.commit) ?? 0) + 1);
    const prior = previous.get(key);
    previous.delete(key);
    if (skip) continue;
    const change = !prior
      ? "added"
      : prior.contents !== row.tree
        ? "tree"
        : prior.commit !== row.commit
          ? "identity"
          : "unchanged";
    console.log(
      JSON.stringify({
        ...row,
        delivery: key,
        change,
        previous: prior?.commit,
        moved: !!prior && prior.position !== positions.get(row.commit),
      }),
    );
  } else if (!skip) console.log(JSON.stringify(row));
}
for (const [delivery, prior] of previous ?? [])
  console.log(JSON.stringify({ delivery, previous: prior.commit, change: "removed" }));
console.error(
  "Delivery history consistent across " +
    String(report.length) +
    " commits. Check evidence by closest match (any scope or result): " +
    JSON.stringify(counts) +
    ".",
);

if (uncovered.length)
  throw new Error("Missing passed " + String(requireScope) + " evidence for " + uncovered.join(", "));
