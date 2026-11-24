import { describeError } from "./diagnostic-errors.mjs";
import { writeDiagnosticText } from "./diagnostics.mjs";

/** Keep failures at the command boundary so bundled source lines never replace the cause. */
export async function runCheckEntry(operation: string, run: () => void | Promise<void>): Promise<void> {
  try {
    await run();
  } catch (error) {
    writeDiagnosticText(operation + " failed: " + describeError(error));
    process.exitCode = 1;
  }
}
