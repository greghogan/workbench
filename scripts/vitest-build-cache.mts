import { buildPaths, prepareBuild, waitForBuildUse } from "../app/src/core/artifacts/builds.ts";
import { writeDiagnosticText } from "../app/src/core/diagnostics/diagnostics.mjs";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
export { checkTestTimings, copyCheckTestTimings } from "../app/src/core/execution/checks/check-test-timings.ts";

export async function prepareVitestCache(root: string): Promise<string> {
  const paths = buildPaths(root, root, "native");
  const cancellation = processCancellation();
  const owner = await waitForBuildUse(paths, {
    signal: cancellation.signal,
    notice: (lock) => {
      writeDiagnosticText(`Waiting for build or cleanup: ${lock}`);
    },
  }).finally(cancellation.close);
  try {
    prepareBuild(paths);
  } catch (error) {
    owner.release();
    throw error;
  }
  process.once("exit", () => {
    owner.release();
  });
  return paths.directory;
}
