/** After tooling:build, run node scripts/maintenance/audit-history.mjs [evidence.json].
 * Optional evidence rows are {commit,tree,scope,result}. Scope is the exact
 * command or check set run. Reuse is limited to the very same Git tree.
 * No gate, receipt, index or ref is written by this inventory.
 */
import { taskDeliveryShape } from "../../app/src/core/tasks/task-plan.ts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { checkSerializedTaskHistory } from "../../app/src/core/git/serialized-tasks.ts";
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
const proof = readEvidence(process.argv[2]);
const evidence = new Map<string, typeof proof>();
for (const item of proof) {
  const list = evidence.get(item.tree) ?? [];
  if (list.some((entry) => entry.commit === item.commit && entry.scope === item.scope && entry.result !== item.result))
    throw new Error("Conflicting check evidence for " + item.commit);
  list.push(item);
  evidence.set(item.tree, list);
}
const report: string[] = [];
const root = git("rev-parse", "--show-toplevel");
const rows = git("log", "--topo-order", "--format=%H %T %P", "HEAD")
  .split("\n")
  .map((line) => {
    const [commit, contents, ...parents] = line.split(" ");
    if (!commit || !contents) throw new Error("Missing audit commit");
    return { commit, contents, parents };
  });
const trees = new Map(rows.map((row) => [row.commit, row.contents]));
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

const deliveries = new Map<string, { commit: string; plan: string; checked: string; status: string }[]>();
checkSerializedTaskHistory(history, "", at, ({ commit, contents }, prior, current) => {
  for (const id of prior.keys()) if (!current.has(id)) throw new Error(commit + ": removed task " + id);
  const changes = [...current].filter(([id, item]) => prior.get(id)?.digest !== item.digest);
  if ((deliveries.size || changes.length) && changes.length !== 1)
    throw new Error(`${commit}: expected exactly one task record`);
  for (const [id, item] of changes) {
    const shape = taskDeliveryShape(item.contents);
    const checked = shape.checked;
    const plan = JSON.stringify([
      shape.text,
      [...item.attachments].sort(([a], [b]) => a.localeCompare(b)).map(([path, file]) => [path, file.mode, file.oid]),
    ]);
    const entries = deliveries.get(id) ?? [];
    entries.push({ commit, plan, checked, status: item.status });
    deliveries.set(id, entries);
  }
  const checks = (evidence.get(contents) ?? []).map((row) => ({
    ...row,
    basis: row.commit === commit ? "exact commit" : "same tree",
  }));
  report.push(
    JSON.stringify({
      commit,
      tree: contents,
      task: changes[0]?.[0] ?? null,
      checks: checks.length ? checks : "missing",
    }),
  );
});
for (const [id, entries] of deliveries) {
  for (const [index, item] of entries.entries()) {
    const final = index === entries.length - 1;
    const expected = "x".repeat(index + 1) + " ".repeat(entries.length - index - 1);
    if (
      item.plan !== entries[0]?.plan ||
      item.status !== (final ? "Accepted" : "Approved") ||
      (item.checked !== expected && (entries.length !== 1 || item.checked !== ""))
    )
      throw new Error(`${id} at ${item.commit}: check stable plan text, delivery order and final acceptance`);
  }
}

for (const line of report) console.log(line);
