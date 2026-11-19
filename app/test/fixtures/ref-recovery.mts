import { spawnSync } from "node:child_process";
import type { TestContext } from "vitest";
import { git } from "./adoption.mjs";

export type RefFormat = "files" | "reftable";

export function initRefFormat(root: string, format: RefFormat, { skip }: TestContext): void {
  if (format === "files") {
    git(root, "init", "-qb", "main");
    return;
  }
  const result = spawnSync("git", ["-C", root, "init", "-qb", "main", "--ref-format=reftable"], { encoding: "utf8" });
  if (/unknown option.*ref-format/.test(result.stderr)) skip("Git does not support reftable");
  if (result.error || result.status !== 0) throw result.error ?? new Error(result.stderr);
}
