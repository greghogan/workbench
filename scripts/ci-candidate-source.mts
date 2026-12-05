import { execFileSync } from "node:child_process";

export function hostTarget() {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  return os + "-" + process.arch;
}

export function candidateRevision(root = process.cwd()): string {
  const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const dirty = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: root });
  if (dirty.length) throw new Error("Candidate must be built from a clean selected revision");
  return revision;
}
