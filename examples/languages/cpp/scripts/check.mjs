// Generated from check.mts; edit the TypeScript source.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
if (!process.argv[3]) throw new Error("Supply the pinned Workbench directory through the configured command");
const distribution = resolve(process.argv[3]);
const { runCheckEntry } = await import(
  pathToFileURL(resolve(distribution, "app/src/core/diagnostics/check-entry.mjs")).href
);
const { runNativeChecks } = await import(pathToFileURL(join(distribution, "scripts/native-c-checks.mjs")).href);
const role = process.argv[2] ?? "";
await runCheckEntry("cpp " + role, () =>
  runNativeChecks("cpp", distribution, role === "acquire" ? "acquire-manifest" : role),
);
