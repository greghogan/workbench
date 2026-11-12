import { gitBytes } from "./git-snapshot.js";
import { InvalidInput } from "../runtime/input-errors.js";

export interface GitWorktree {
  directory: string;
  branch: string | undefined;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
}

/** Porcelain -z preserves paths and lock reasons containing whitespace. */
export function gitWorktrees(root: string): GitWorktree[] {
  const output = gitBytes(root, ["worktree", "list", "--porcelain", "-z"]).toString();
  return output
    .split("\0\0")
    .filter(Boolean)
    .map((entry) => {
      const fields = entry.split("\0");
      const directory = fields[0]?.startsWith("worktree ") ? fields[0].slice(9) : "";
      if (!directory) throw new InvalidInput("Git returned an invalid worktree entry");
      return {
        directory,
        branch: fields.find((field) => field.startsWith("branch "))?.slice(7),
        detached: fields.includes("detached"),
        bare: fields.includes("bare"),
        locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
      };
    });
}
