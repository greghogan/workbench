import { CheckMessage } from "./check-protocol.js";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";
import { diagnosticError } from "../../diagnostics/diagnostics.mjs";
import { CheckCancellation } from "./check-cancellation.js";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { validateCheckControl } from "./check-control.js";
import { checkEnvironment } from "../environments/environments.js";
import { type CheckSelection } from "./check-plan.js";
import { runConfiguredChecks } from "./check-execution.js";

/** Internal worker entry point: a single ordered root/environment session owns its shell and cleanup. */
export async function runCheckSession(
  root: string,
  options: CheckSelection,
  directory: string,
  environment: string,
  control: string,
  retainedDirectory?: string,
): Promise<void> {
  validateCheckControl(control);
  const cancellation = new CheckCancellation();
  try {
    const isolationGroups = await cancellation.waitForStart(options.isolationDigest);
    await withConfigurationSnapshot(() =>
      runConfiguredChecks(
        root,
        { ...options, isolationGroups },
        realpathSync(resolve(root, directory)),
        checkEnvironment(environment, "worker environment"),
        cancellation,
        control,
        retainedDirectory,
      ),
    );
    cancellation.checkpoint();
  } catch (error) {
    if (process.send && process.connected)
      await new Promise<void>((resolve) => {
        process.send?.({ type: CheckMessage.Failure, error: diagnosticError(error) }, () => {
          resolve();
        });
      });
    throw error;
  } finally {
    cancellation.close();
  }
}
