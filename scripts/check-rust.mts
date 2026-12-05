import { record } from "../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readFileSync, mkdirSync } from "node:fs";
import { rustDoctestSelection } from "./rust-doctests.mjs";

if (process.argv[2] === "--doctests") {
  const packages = rustDoctestSelection();
  if (!packages.length) process.exit(0);
  const result = spawnSync("cargo", ["test", "--doc", "--locked", ...packages], { stdio: "inherit" });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

// Managed environments provide Rust's LLVM family as separate packages.
// rustup installations use their matching llvm-tools-preview component instead.
const env = { ...process.env };
if (env.GUIX_ENVIRONMENT || env.IN_NIX_SHELL) {
  env.LLVM_COV ??= "llvm-cov";
  env.LLVM_PROFDATA ??= "llvm-profdata";
}
const coverage = record(
  record(JSON.parse(readFileSync("workbench/quality.json", "utf8")), "Invalid quality configuration").coverage,
  "Missing coverage limits",
);
const lines = coverage.lines,
  functions = coverage.functions;
if (typeof lines !== "number" || typeof functions !== "number") throw new Error("Invalid coverage limits");
const result = spawnSync(
  "cargo",
  [
    "llvm-cov",
    "nextest",
    "--workspace",
    "--all-targets",
    "--locked",
    "--no-fail-fast",
    "--fail-under-lines",
    String(lines),
    "--fail-under-functions",
    String(functions),
  ],
  { stdio: "inherit", env },
);
if (result.error) throw new Error(`Rust coverage failed: ${result.error}`);

const output = process.env.WORKBENCH_COVERAGE_DIR ?? "coverage";
mkdirSync(output, { recursive: true });
const report = spawnSync(
  "cargo",
  ["llvm-cov", "report", "--json", "--summary-only", "--output-path", join(output, "report.json")],
  { stdio: "inherit", env },
);
if (report.error || report.status !== 0)
  throw new Error(`Rust coverage report failed: ${String(report.error ?? report.status)}`);
if (result.status !== 0) throw new Error(`Rust coverage failed: ${String(result.status)}`);
