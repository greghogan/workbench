import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
if (!process.argv[3]) throw new Error("Supply the pinned Workbench directory through the configured command");
const distribution = resolve(process.argv[3]);
const { runCheckEntry } = (await import(
  pathToFileURL(resolve(distribution, "app/src/core/diagnostics/check-entry.mjs")).href
)) as typeof import("../../../../app/src/core/diagnostics/check-entry.mjs");
const { runNativeChecks } = (await import(
  pathToFileURL(join(distribution, "scripts/native-c-checks.mjs")).href
)) as typeof import("../../../../scripts/native-c-checks.mjs");
const role = process.argv[2] ?? "";
await runCheckEntry("cpp " + role, () =>
  runNativeChecks("cpp", distribution, role === "acquire" ? "acquire-manifest" : role),
);
