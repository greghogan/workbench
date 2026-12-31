import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdirSync, existsSync, writeFileSync, createReadStream, createWriteStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { gitBytes, headAt, readGitTree } from "../../git/git-snapshot.js";
import { gitEnvironment } from "../../distribution/update-git.js";
import { captureCIWorkingTree } from "./ci-workspace.js";
import { executeCI } from "./support/ci-lifecycle.mjs";
import { ownedPath } from "../../runtime/paths.js";
import { record, string, records } from "../../runtime/values.mjs";

export interface SnapshotTree {
  path: string;
  tree: string;
  base: string;
}
export interface WorkerSnapshot {
  trees: SnapshotTree[];
  identity: string;
}
export const snapshotDigest = (trees: SnapshotTree[]) =>
  createHash("sha256").update(JSON.stringify(trees)).digest("hex");
export function parseSnapshot(value: unknown): WorkerSnapshot {
  const raw = record(value, "Expected worker snapshot");
  const trees = records(raw.trees, "Missing snapshot trees").map((item) => {
    const path = string(item.path, "Missing tree path");
    const tree = string(item.tree, "Missing tree ID");
    const base = string(item.base, "Missing snapshot base");
    if (
      !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tree) ||
      (base && (!/^[a-f0-9]+$/.test(base) || base.length !== tree.length))
    )
      throw new Error("Invalid snapshot object ID");
    if (
      path !== "." &&
      path
        .split("/")
        .some((p) => !p || p === "." || p === ".." || /^(?:\.git|git~1)[. ]*$/i.test(p) || /[\\:\p{Cc}]/u.test(p))
    )
      throw new Error("Unsafe snapshot submodule");
    return { path, tree, base };
  });
  if (
    trees[0]?.path !== "." ||
    new Set(trees.map((t) => t.path)).size !== trees.length ||
    snapshotDigest(trees) !== raw.identity
  )
    throw new Error("Snapshot identity mismatch");
  return { trees, identity: raw.identity };
}
export async function workerSnapshot(root: string): Promise<WorkerSnapshot> {
  const trees: SnapshotTree[] = [];
  async function capture(repo: string, path: string) {
    const base = headAt(repo);
    const tree = await captureCIWorkingTree(repo);
    if (headAt(repo) !== base) throw new Error("Checkout changed during worker snapshot");
    trees.push({ path, tree, base });
    for (const [entry, item] of readGitTree(repo, tree)) {
      if (item.mode === "160000" && existsSync(join(repo, entry, ".git")))
        await capture(ownedPath(repo, entry), path === "." ? entry : path + "/" + entry);
    }
  }
  await capture(root, ".");
  return parseSnapshot({ trees, identity: snapshotDigest(trees) });
}

// Pack tree objects only. Sending a clone would expose unrelated history, remote URLs
// and private refs. Keep the base commit and its source for diff-based checks.
async function pack(root: string, args: string[], file: string, input?: string) {
  const child = spawn("git", args, { cwd: root, env: gitEnvironment(), stdio: ["pipe", "pipe", "inherit"] });
  const done = new Promise<void>((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code) => {
      if (code === 0) ok();
      else fail(new Error("Git snapshot transfer failed: " + String(code)));
    });
  });
  child.stdin.on("error", () => child.kill());
  child.stdin.end(input);
  try {
    await Promise.all([done, pipeline(child.stdout, createWriteStream(file, { flags: "wx", mode: 0o600 }))]);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}
export async function packSnapshot(root: string, entry: SnapshotTree, directory: string) {
  const from = entry.path === "." ? root : ownedPath(root, entry.path);
  const baseTree = entry.base
    ? gitBytes(from, ["rev-parse", entry.base + "^{tree}"])
        .toString()
        .trim()
    : undefined;
  const packFile = join(directory, "source.pack");
  await pack(
    from,
    ["pack-objects", "--stdout", "--revs", "--threads=1", "--no-reuse-delta"],
    packFile,
    entry.tree + "\n" + (baseTree && baseTree !== entry.tree ? baseTree + "\n" : ""),
  );
  if (entry.base)
    writeFileSync(join(directory, "head"), gitBytes(from, ["cat-file", "commit", entry.base]), { flag: "wx" });
}
export async function restoreSnapshot(root: string, entry: SnapshotTree, directory: string) {
  const repo = entry.path === "." ? root : ownedPath(root, entry.path);
  if (entry.path !== ".") {
    let top = root,
      child = entry.path;
    const components = entry.path.split("/");
    for (let i = 1; i < components.length; i++) {
      const prefix = components.slice(0, i).join("/");
      const candidate = ownedPath(root, prefix);
      if (existsSync(join(candidate, ".git"))) {
        top = candidate;
        child = components.slice(i).join("/");
      }
    }
    const parent = await executeCI("git", ["ls-files", "--stage", "--", child], {
      capture: true,
      cwd: top,
      env: gitEnvironment(),
    });
    if (!parent.startsWith("160000 ")) throw new Error("Unexpected nested checkout " + entry.path);
  }
  mkdirSync(repo, { recursive: true });
  const env = gitEnvironment();
  const git = (...args: string[]) => executeCI("git", args, { capture: true, cwd: repo, env });
  await git("init", "-q", "--object-format=" + (entry.tree.length === 64 ? "sha256" : "sha1"));
  const child = spawn("git", ["unpack-objects", "--strict", "-q"], {
    cwd: repo,
    env,
    stdio: ["pipe", "ignore", "inherit"],
  });
  const done = new Promise<void>((ok, fail) => {
    child.once("error", fail);
    child.once("close", (code) => {
      if (code === 0) ok();
      else fail(new Error("Invalid snapshot pack"));
    });
  });
  await Promise.all([done, pipeline(createReadStream(join(directory, "source.pack")), child.stdin)]);
  if (entry.base) {
    const oid = (await git("hash-object", "-w", "-t", "commit", join(directory, "head"))).trim();
    if (oid !== entry.base) throw new Error("Snapshot HEAD mismatch");
    await git("cat-file", "-e", oid + "^{tree}");
    writeFileSync(join(repo, ".git", "shallow"), oid + "\n");
    await git("update-ref", "HEAD", oid);
  }
  await git("read-tree", entry.tree);
  if ((await git("write-tree")).trim() !== entry.tree) throw new Error("Worker snapshot tree mismatch");
  await git("-c", "core.symlinks=true", "-c", "core.autocrlf=false", "checkout-index", "--all");
}
