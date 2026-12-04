import { join } from "node:path";
import { readGitObjects } from "../git/git-snapshot.js";
import { recordDocument } from "../records/record-document.js";
import { canonicalRecordKind } from "../records/record-identity.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { entries, git } from "./update-git.js";

/** A corrected working copy can still hide an incompatible staged or outgoing task. */
export function checkUpdateRecords(root: string): void {
  const issues: string[] = [];
  const inspect = (label: string, contents: Buffer) => {
    try {
      recordDocument("TSK", contents.toString(), label);
    } catch (cause) {
      if (!(cause instanceof Error)) throw cause;
      issues.push(cause.message);
    }
  };
  const task = (path: string) => {
    const offset = path.lastIndexOf("workbench/tasks/");
    return (
      offset >= 0 &&
      (offset === 0 || path[offset - 1] === "/") &&
      canonicalRecordKind(path.slice(offset + "workbench/".length)) === "TSK"
    );
  };
  const pending = new Map<string, string>();
  for (const entry of entries(root)) if (task(entry.path)) pending.set(entry.revision, "index:" + entry.path);
  const glob = ":(glob)**/workbench/tasks/TSK-*.md";
  for (const path of git(root, ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", glob]).split(
    "\0",
  )) {
    if (!task(path)) continue;
    try {
      inspect("working copy:" + path, readBoundedFile(join(root, path), 2 * 1024 * 1024, "task"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  // Raw Git output pairs each changed blob with its path, even for filenames containing whitespace.
  const history = git(root, [
    "log",
    "--format=%H",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "--diff-filter=AM",
    "-z",
    "HEAD",
    "--not",
    "--remotes",
    "--",
    glob,
  ]).split("\0");
  let revision = "";
  for (let i = 0; i < history.length; i++) {
    const value = history[i]?.trimStart() ?? "";
    if (!value.startsWith(":")) {
      if (value) revision = value;
      continue;
    }
    const path = history[++i] ?? "";
    const blob = value.split(" ")[3];
    if (blob && task(path) && !pending.has(blob)) pending.set(blob, revision + ":" + path);
  }
  for (const [id, bytes] of readGitObjects(root, [...pending.keys()])) {
    if (!bytes) throw new Error("Unavailable task snapshot " + (pending.get(id) ?? id));
    inspect(pending.get(id) ?? id, bytes);
  }
  if (issues.length)
    throw new Error(
      "Resolve incompatible task metadata before updating Workbench. No records were modified.\n" + issues.join("\n"),
    );
}
