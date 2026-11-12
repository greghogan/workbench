// Consumer workflows use the distribution's output, cancellation and diagnostic conventions.
export { withEngineeringRun } from "../app/src/core/artifacts/engineering-run.mjs";
export { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
export { emitCheckDetail } from "../app/src/core/execution/checks/check-detail-data.mjs";
