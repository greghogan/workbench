import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runBrowserIntegration } from "../app/test/integration/browser/runner.mts";
import { runBrowserFixtureService } from "../app/test/integration/browser/fixture-service.mts";
import { isMainScript } from "./script-entry.mjs";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
} from "../app/src/core/diagnostics/diagnostics.mjs";
if (isMainScript(import.meta.url)) {
  const distribution = resolve(import.meta.dirname, "..");
  const service = process.argv[2] === "--fixture-service";
  const command = service
    ? runBrowserFixtureService(distribution, process.argv[3] === "--demo")
    : runBrowserIntegration(distribution, fileURLToPath(import.meta.url));
  await command.catch((error: unknown) => {
    diagnostic(
      LogLevel.Error,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Failed,
      { command: "browser-integration" },
      error,
    );
    process.exitCode = 1;
  });
}
