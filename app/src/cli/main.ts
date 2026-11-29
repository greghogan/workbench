import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../core/diagnostics/diagnostics.mjs";
import { ChecksCancelled } from "../core/execution/checks/check-cancellation.js";

void import("./program.js")
  .then(({ runCLI }) => {
    runCLI();
  })
  .catch((error: unknown) => {
    diagnostic(LogLevel.Error, DiagnosticOperation.Command, DiagnosticOutcome.Failed, { command: "workbench" }, error);
    process.exitCode = error instanceof ChecksCancelled ? 130 : 1;
  });
