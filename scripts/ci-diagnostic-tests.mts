import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { captureOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { isMainScript } from "./script-entry.mts";
import { required } from "../app/src/core/runtime/values.mjs";

const groups = {
  "check-scheduling": {
    files: ["app/test/core/execution/checks/check_scheduling.test.mts"],
  },
  "windows-process-ownership": {
    target: "windows-x64",
    files: ["app/test/integration/tooling/windows_process.test.mts"],
  },
  "rust-release": {
    files: ["app/test/core/toolchains/rust_release.test.mts"],
  },
} satisfies Record<string, { target?: string; files: string[] }>;

export function diagnosticFiles(group: string, target: string): readonly string[] {
  if (!Object.hasOwn(groups, group)) throw new Error(`Unknown diagnostic test group: ${group}`);
  const selection: { target?: string; files: string[] } = groups[group as keyof typeof groups];
  if (selection.target && selection.target !== target) throw new Error(`${group} requires ${selection.target}`);
  return selection.files;
}

async function run(group: string, target: string, expectedNode: string, reports: string) {
  const os = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  if (`${os}-${process.arch}` !== target || process.versions.node !== expectedNode)
    throw new Error(
      `Expected ${target} with Node ${expectedNode}, got ${os}-${process.arch} with ${process.versions.node}`,
    );
  const files = diagnosticFiles(group, target);
  mkdirSync(reports, { recursive: true });
  const report = join(reports, "tests.json");
  const cancellation = processCancellation();
  const started = performance.now();
  try {
    const result = await captureOwnedChild(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--configLoader", "native", "--outputFile", report, ...files],
      { cwd: process.cwd(), env: process.env, signal: cancellation.signal },
      64 * 1024,
    );
    writeFileSync(join(reports, "test-stdout.log"), result.stdout);
    writeFileSync(join(reports, "test-stderr.log"), result.stderr);
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    const failure = processFailure("Focused Vitest run", result);
    if (failure) throw failure;
    const { numPassedTests } = JSON.parse(readFileSync(report, "utf8")) as { numPassedTests?: number };
    if (!numPassedTests) throw new Error("Focused Vitest run executed zero tests");
  } finally {
    cancellation.close();
    writeFileSync(
      join(reports, "test-time.json"),
      JSON.stringify({ milliseconds: performance.now() - started }) + "\n",
    );
  }
}

if (isMainScript(import.meta.url)) {
  try {
    await run(
      required(process.argv[2], "Missing diagnostic group"),
      required(process.argv[3], "Missing diagnostic target"),
      required(process.argv[4], "Missing Node pin"),
      required(process.argv[5], "Missing diagnostic report directory"),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Focused tests failed");
    process.exitCode = 1;
  }
}
