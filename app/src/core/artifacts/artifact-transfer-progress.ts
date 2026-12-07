import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";

/** Long transfers can spend minutes waiting on storage without emitting a byte. */
export async function withTransferProgress<T>(
  action: string,
  bytes: number | undefined,
  transfer: (progress: (processed: number) => void) => Promise<T>,
): Promise<T> {
  const start = performance.now();
  let processed: number | undefined;
  const report = (level: LogLevel, outcome: DiagnosticOutcome) => {
    diagnostic(level, DiagnosticOperation.ArtifactConnection, outcome, {
      action,
      elapsedMs: Math.round(performance.now() - start),
      ...(bytes === undefined ? {} : { bytes }),
      ...(processed === undefined ? {} : { processed }),
    });
  };
  report(LogLevel.Debug, DiagnosticOutcome.Started);
  const timer = setInterval(() => {
    report(LogLevel.Info, DiagnosticOutcome.Waiting);
  }, 30000).unref();
  try {
    const result = await transfer((value) => {
      processed = value;
    });
    report(LogLevel.Debug, DiagnosticOutcome.Completed);
    return result;
  } catch (error) {
    report(LogLevel.Debug, DiagnosticOutcome.Failed);
    throw error;
  } finally {
    clearInterval(timer);
  }
}
