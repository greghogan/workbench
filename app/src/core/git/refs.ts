import { spawnSync } from "node:child_process";
import { InvalidInput } from "../runtime/input-errors.js";
import { dirname, join, resolve } from "node:path";
import { gitBytes } from "./git-snapshot.js";
import { observeLayout, peelCommit } from "./repository-reads.js";

// The durable markers whose removal can release deferred operations.
export const gitOperationMarkers = [
  "rebase-merge",
  "rebase-apply",
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "sequencer",
  "index.lock",
];

export function validateBranch(root: string, branch: string): void {
  const result = spawnSync("git", ["-C", root, "check-ref-format", "refs/heads/" + branch], { encoding: "utf8" });
  if (result.error || result.status !== 0 || branch === "HEAD")
    throw new InvalidInput(`Invalid branch name: ${branch}`);
}

/** Inspect local objects without starting a partial-clone network acquisition. */
export function gitRevision(root: string, expression: string): string | undefined {
  if (!expression || /[\0\r\n]/.test(expression) || expression.startsWith("-"))
    throw new InvalidInput("Invalid Git revision request");
  return peelCommit(root, expression, () => {
    const result = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", expression], {
      encoding: "utf8",
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
    });
    if (result.error || (result.status !== 0 && result.status !== 1))
      throw new Error(`Cannot inspect Git revision ${expression}`, {
        cause: result.error ?? new Error(result.stderr.trim()),
      });
    return result.status === 0 ? result.stdout.trim() : undefined;
  });
}

export function gitAncestor(root: string, ancestor: string, descendant: string): boolean {
  const result = spawnSync("git", ["-C", root, "merge-base", "--is-ancestor", ancestor, descendant], {
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  });
  if (result.error || (result.status !== 0 && result.status !== 1))
    throw new Error("Cannot inspect Git ancestry", { cause: result.error ?? new Error(result.stderr.trim()) });
  return result.status === 0;
}

function readRefFormat(root: string, format: string, env: NodeJS.ProcessEnv): "files" | "reftable" {
  if (format === "files" || format === "reftable") return format;
  if (format === "--show-ref-format") {
    // Older Git echoes unrecognized rev-parse options. An absent extension selects files.
    const configured = spawnSync("git", ["-C", root, "config", "--local", "--get", "extensions.refStorage"], {
      encoding: "utf8",
      env,
    });
    if (configured.error || (configured.status !== 0 && configured.status !== 1))
      throw new Error("Cannot inspect Git reference storage", { cause: configured.error ?? configured.stderr });
    if (configured.status === 1) return "files";
    const backend = configured.stdout.trim().toLowerCase();
    if (backend === "files" || backend === "reftable") return backend;
  }
  throw new Error(
    "Git did not report a supported reference storage format. Install a Git version with --show-ref-format.",
  );
}

/** Git resolves worktree-local metadata and the shared ref store together.
 * Keep repository selection in the cache key; hooks may override it. */
export function repositoryLayout(root: string, env = process.env, optional = false) {
  return observeLayout(root, env, () => inspectLayout(root, env, optional));
}

/** Batch the first workspace observation with ref discovery. On a warm read
 * the layout is already known, but metadata paths must still be resolved. */
export function gitInputPaths(root: string, names: readonly string[]) {
  const paths: string[] = [];
  observeLayout(root, process.env, () => inspectLayout(root, process.env, false, { names, paths }));
  return paths;
}

function inspectLayout(
  root: string,
  env: NodeJS.ProcessEnv,
  optional: boolean,
  inputs?: { names: readonly string[]; paths: string[] },
) {
  const read = (options: string[]) => {
    const result = spawnSync("git", ["-C", root, "rev-parse", "--path-format=absolute", ...options], {
      encoding: "utf8",
      env: { ...env, GIT_OPTIONAL_LOCKS: "0" },
    });
    if (result.error && (!optional || !("code" in result.error) || result.error.code !== "ENOENT")) throw result.error;
    if (result.status !== 0) {
      if (optional) return "";
      throw new Error("Cannot inspect Git repository layout: " + result.stderr.trim());
    }
    return result.stdout.replace(/\r?\n$/, "");
  };
  const output = read([
    "--show-ref-format",
    "--git-common-dir",
    "--git-dir",
    ...(inputs?.names.flatMap((name) => ["--git-path", name]) ?? []),
  ]);
  if (!output) return undefined;
  const parts = output.split(/\r?\n/);
  const backend = readRefFormat(root, parts[0] ?? "", env);
  // Git does not escape embedded newlines in directory names.
  const complete = parts.length === 3 + (inputs?.names.length ?? 0);
  if (complete && inputs) inputs.paths.push(...parts.slice(3));
  const common = complete ? parts[1] : read(["--git-common-dir"]);
  const checkout = complete ? parts[2] : read(["--git-dir"]);
  if (!common || !checkout) throw new Error("Incomplete Git repository layout");
  return { backend, common: resolve(root, common), checkout: resolve(root, checkout) };
}
export function gitLayout(root: string) {
  const layout = repositoryLayout(root);
  if (!layout) throw new Error("Cannot inspect Git repository layout");
  return layout;
}
export function gitRefFormat(root: string): "files" | "reftable" {
  return gitLayout(root).backend;
}

/** Watch the published ref inputs for the active backend, including the linked checkout's own stack. */
export function gitReferenceInputs(
  root: string,
  prefixes: readonly string[],
  observedRefs?: Iterable<string>,
): string[] {
  if (
    prefixes.some(
      (ref) =>
        !ref.startsWith("refs/") ||
        /[\\:\0\r\n]/.test(ref) ||
        ref.split("/").some((part) => part === ".." || part === "."),
    )
  )
    throw new InvalidInput("Invalid observed Git reference");
  const { backend, common, checkout } = gitLayout(root);
  if (backend === "reftable")
    return [...new Set([common, checkout])].map((path) => join(path, "reftable", "tables.list"));
  const directories = prefixes.filter((ref) => ref.endsWith("/"));
  const refs =
      observedRefs ??
      (directories.length
        ? gitBytes(root, ["for-each-ref", "--format=%(refname)", ...directories])
            .toString()
            .trim()
            .split("\n")
            .filter(Boolean)
        : []),
    paths = new Set([join(common, "packed-refs")]);
  for (const ref of [...prefixes, ...refs]) {
    if (!ref.startsWith("refs/") || ref.split("/").some((part) => part === ".."))
      throw new InvalidInput("Invalid observed Git reference");
    for (let path = join(common, ref); path !== common; path = dirname(path)) paths.add(path);
  }
  return [...paths];
}
