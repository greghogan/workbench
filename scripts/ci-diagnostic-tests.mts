import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { runDiagnosticTests } from "./ci-diagnostic-command.mts";
import { diagnosticFiles } from "./ci-diagnostic-groups.mts";
import { isMainScript } from "./script-entry.mts";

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
    await runDiagnosticTests(
      process.execPath,
      ["node_modules/vitest/vitest.mjs", "run", "--configLoader", "native", "--outputFile", report, ...files],
      reports,
      cancellation.signal,
    );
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
