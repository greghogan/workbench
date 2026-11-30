import { spawnSync } from "node:child_process";
import { reviewAuthorityPath } from "../review/review-authority.js";
import { gitOperationMarkers, gitReferenceInputs } from "../git/refs.js";
export { inputStamp } from "../runtime/file-identity.js";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { reviewGit } from "../review/review-service.js";
import { required } from "../runtime/invariants.js";
import { StateConflict } from "../runtime/input-errors.js";
import { setTimeout as delay } from "node:timers/promises";
import { existsSync } from "node:fs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { gitNullConfiguration } from "../runtime/windows-host.js";

export class WorkspaceInputChanged extends StateConflict {}

/** Retry only a read invalidated by concurrent changes, with a fresh acquisition each time. */
export async function retryWorkspaceInputs<T>(acquire: () => T | Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await acquire();
    } catch (error) {
      if (!(error instanceof WorkspaceInputChanged) || attempt === 3) throw error;
      await delay(attempt * 25);
    }
  }
}

/** Observe Git's actual configuration origins, including worktree and conditional includes, without retaining values. */
export function observeGitInputs(
  root: string,
  observe: (path: string) => void,
  observeOperation?: (path: string) => void,
): { branch: string | undefined; indexPath: string; receiptPath: string } {
  let headPath = "",
    indexPath = "",
    receiptPath = "";
  const names = [
    "HEAD",
    "shallow",
    "index",
    "config",
    "config.worktree",
    "info/exclude",
    "info/attributes",
    "workbench/review.json",
    ...gitOperationMarkers,
  ];
  const paths = reviewGit(root, ["rev-parse", ...names.flatMap((name) => ["--git-path", name])])
    .trimEnd()
    .split("\n");
  for (const [index, name] of names.entries()) {
    const path = resolve(
      root,
      paths.length === names.length
        ? required(paths[index], "Missing Git input path")
        : reviewGit(root, ["rev-parse", "--git-path", name]).trim(),
    );
    observe(path);
    if (name === "HEAD") headPath = path;
    if (name === "index") indexPath = path;
    if (name === "workbench/review.json") receiptPath = path;
    if (gitOperationMarkers.includes(name)) observeOperation?.(path);
  }
  for (const path of [
    process.env.GIT_CONFIG_SYSTEM ?? "/etc/gitconfig",
    process.env.GIT_CONFIG_GLOBAL ?? join(homedir(), ".gitconfig"),
    join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "git/config"),
  ])
    // Git can use the null device to suppress configuration. Its metadata does not describe any input.
    if (path !== gitNullConfiguration) observe(path);
  const values = reviewGit(root, ["config", "--show-origin", "--name-only", "--null", "--list"]).split("\0");
  for (let index = 0; index + 1 < values.length; index += 2) {
    const origin = values[index];
    if (origin?.startsWith("file:")) observe(resolve(root, origin.slice(5)));
  }
  // Missing included files and default global rule files also invalidate a capture when created.
  const includes = spawnSync(
    "git",
    ["-C", root, "config", "--path", "--show-origin", "--null", "--get-regexp", "^include.*\\.path$"],
    { encoding: "utf8" },
  );
  if (includes.error || (includes.status !== 0 && includes.status !== 1))
    throw new Error("cannot inspect Git configuration inputs");
  const entries = includes.stdout.split("\0");
  for (let index = 0; index + 1 < entries.length; index += 2) {
    const origin = entries[index],
      value = entries[index + 1]?.split("\n").slice(1).join("\n");
    if (origin?.startsWith("file:") && value)
      observe(
        value.startsWith("~/")
          ? join(homedir(), value.slice(2))
          : isAbsolute(value)
            ? value
            : resolve(dirname(resolve(root, origin.slice(5))), value),
      );
  }
  const excludes = spawnSync("git", ["-C", root, "config", "--path", "--get", "core.excludesFile"], {
    encoding: "utf8",
  });
  if (excludes.error || (excludes.status !== 0 && excludes.status !== 1))
    throw new Error("cannot inspect Git ignore inputs");
  observe(
    excludes.status === 0
      ? resolve(root, excludes.stdout.trim())
      : join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "git/ignore"),
  );
  observe(reviewAuthorityPath(root));
  let branch =
    headPath && existsSync(headPath)
      ? /^ref: (refs\/[^\r\n]+)\r?\n?$/.exec(readBoundedFile(headPath, 8192, "review HEAD").toString())?.[1]
      : undefined;
  // Reftable publishes the real HEAD in its tables; the on-disk HEAD is a placeholder.
  if (branch === "refs/heads/.invalid") {
    for (const path of gitReferenceInputs(root, [])) observe(path);
    const head = spawnSync("git", ["-C", root, "symbolic-ref", "--quiet", "HEAD"], { encoding: "utf8" });
    if (head.error || (head.status !== 0 && head.status !== 1)) throw new Error("cannot inspect Git HEAD");
    branch = head.status === 0 ? head.stdout.trim() : undefined;
    return { branch, indexPath, receiptPath };
  }
  for (const path of gitReferenceInputs(root, branch ? [branch] : [])) observe(path);
  return { branch: branch?.startsWith("refs/heads/") ? branch : undefined, indexPath, receiptPath };
}
