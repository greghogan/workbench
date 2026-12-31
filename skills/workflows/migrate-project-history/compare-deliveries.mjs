// Read-only: never check out a commit or invoke code from the history inspected.
import { execFileSync } from "node:child_process";

const [original, replacement] = process.argv.slice(2);
if (!original || !replacement || process.argv.length !== 4) throw new Error("Supply the original and proposed tips");
function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  });
}
const resolve = (ref) => git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
function series(tip) {
  return git("log", "--reverse", "--topo-order", "--format=%H%x00%P%x00%T%x00%G?%x00%s", tip)
    .trimEnd()
    .split("\n")
    .map((line) => {
      const [id, parents, tree, signature, subject] = line.split("\0");
      return { id, parents: parents.split(" ").filter(Boolean), tree, signature, subject };
    });
}
function files(before, after) {
  return git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", before, after, "--")
    .split("\0")
    .filter(Boolean);
}
function ownership(commits) {
  const boundaries = [];
  for (const commit of commits) {
    const changed = commit.parents.length
      ? files(commit.parents[0], commit.id)
      : git("ls-tree", "-r", "--name-only", "-z", commit.id).split("\0").filter(Boolean);
    const records = changed.filter((p) => /(?:^|\/)tasks\/TSK-[A-Z0-9]+\.md$/.test(p));
    boundaries.push({ ...commit, records, changed });
  }
  return { boundaries };
}
const base = resolve(original),
  tip = resolve(replacement);
const prior = ownership(series(base)),
  next = ownership(series(tip));
const comparable =
  prior.boundaries.length === next.boundaries.length &&
  next.boundaries.every((row, i) => row.subject === prior.boundaries[i].subject);
const differences = [];
const generated = [];
const owners = new Map(),
  previousOwner = new Map();
if (comparable) {
  for (const [index, row] of next.boundaries.entries()) {
    const old = prior.boundaries[index];
    const affected = old.tree === row.tree ? [] : files(old.tree, row.tree);
    if (affected.length) differences.push({ old: old.id, candidate: row.id, records: row.records, affected });
    for (const path of row.changed) {
      const task = row.records.join(",");
      const earlier = previousOwner.get(path);
      if (earlier && task && earlier !== task)
        owners.set(path, [...new Set([...(owners.get(path) ?? []), earlier, task])]);
      previousOwner.set(path, task);
    }
    if (affected.length && row.changed.some((p) => /\.(?:mts|cts?|tsx?|css|mjs|cjs|lock|yaml)$/.test(p)))
      generated.push(row.id);
  }
}
const unverified = next.boundaries.filter((c) => c.signature !== "G").map((c) => c.id);
console.log(
  JSON.stringify(
    {
      base,
      tip,
      originalCount: prior.boundaries.length,
      candidateCount: next.boundaries.length,
      comparable,
      signatureChecksRequired: unverified,
      finalDelta: files(base, tip),
      sameTree: prior.boundaries.at(-1).tree === next.boundaries.at(-1).tree,
      boundaries: next.boundaries.map(({ changed, ...row }) => row),
      differences,
      crossedTasks: [...owners],
      generatorCandidates: generated,
    },
    null,
    2,
  ),
);
