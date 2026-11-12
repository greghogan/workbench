import { execFileSync } from "node:child_process";
import { record, records, string, strings } from "../app/src/core/runtime/values.mjs";

/** Cargo rejects --doc for binary-only packages. Ask Cargo which workspace members actually enable it. */
export function rustDoctestSelection(): string[] {
  const out = execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps", "--locked"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  });
  const selection = selectDoctestPackages(JSON.parse(out));
  if (!selection.length) console.log("No workspace targets enable Rust doctests.");
  return selection;
}

export function selectDoctestPackages(input: unknown): string[] {
  const metadata = record(input, "Invalid Cargo metadata");
  const members = new Set(strings(metadata.workspace_members, "Missing Cargo workspace members"));
  const selection: string[] = [];
  for (const pkg of records(metadata.packages, "Missing Cargo packages")) {
    if (
      members.has(string(pkg.id, "Missing Cargo package identity")) &&
      records(pkg.targets, "Missing Cargo targets").some((target) => target.doctest === true)
    )
      selection.push("--package", string(pkg.name, "Missing Cargo package name"));
  }
  return selection;
}
