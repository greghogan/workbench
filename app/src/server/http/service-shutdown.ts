import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";

const slowShutdownPhaseMs = 5_000;

/** Report the current phase so a slow drain can be diagnosed without interrupting it. */
export async function shutdownPhase(
  component: string,
  close: () => void | Promise<void>,
  report = true,
): Promise<void> {
  const started = performance.now();
  if (report)
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.WebService,
      DiagnosticOutcome.Stopping,
      { component },
      undefined,
      "Draining service component",
    );
  const slow = setTimeout(() => {
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.WebService,
      DiagnosticOutcome.Waiting,
      { component, elapsedMs: Math.round(performance.now() - started) },
      undefined,
      "Still waiting for shutdown phase",
    );
  }, slowShutdownPhaseMs).unref();
  try {
    await close();
    if (report)
      diagnostic(
        LogLevel.Info,
        DiagnosticOperation.WebService,
        DiagnosticOutcome.Stopped,
        { component, elapsedMs: Math.round(performance.now() - started) },
        undefined,
        "Service component stopped",
      );
  } finally {
    clearTimeout(slow);
  }
}
