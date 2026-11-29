// Generated from ci-execution.mts; edit the TypeScript source.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import { operationPhases } from "./ci-operations.mjs";
import { ciCoverageEnvironment } from "./ci-reports.mjs";
import { CILifecycle, executeCI } from "./ci-lifecycle.mjs";
import { createRunReport, runReportedTargetAsync, writeRunReport } from "./ci-results.mjs";
async function executeCITargets(options) {
  const run = createRunReport(
    options.targets.map((target) => target.id),
    options.reports
  );
  const lifecycle = options.lifecycle ?? new CILifecycle();
  const save = () => {
    writeRunReport(options.resultFile, run);
  };
  try {
    mkdirSync(options.reports, { recursive: true });
    save();
    for (const target of options.targets) {
      await lifecycle.checkpoint();
      await runReportedTargetAsync(run, target.id, join(options.workspace, target.path, "coverage"), async (report) => {
        const env = {
          ...options.env ?? process.env,
          ...targetEnvironment(target),
          ...ciCoverageEnvironment(join(options.workspace, target.path), report),
          RUNNER_TEMP: report
        };
        const phases = options.operation === void 0 ? targetPhases(target) : operationPhases(target, options.operation);
        if (!phases.length) throw new Error("Target has no phases in this operation");
        const execute = async (phase) => {
          await lifecycle.checkpoint();
          await executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase], {
            cwd: options.workspace,
            env
          });
        };
        if (options.installPrerequisites && target.kind === "native" && !phases.includes("native-install"))
          await execute(options.installPrerequisites === "verified" ? "native-verify" : "native-install");
        for (const phase of phases)
          await execute(
            phase === "native-install" && options.installPrerequisites === "verified" ? "native-verify" : phase
          );
      });
      save();
    }
    return run;
  } finally {
    if (!options.lifecycle) lifecycle.close();
  }
}
export {
  executeCITargets
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWV4ZWN1dGlvbi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZGlyU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHRhcmdldEVudmlyb25tZW50LCB0YXJnZXRQaGFzZXMgfSBmcm9tIFwiLi9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uLCBvcGVyYXRpb25QaGFzZXMgfSBmcm9tIFwiLi9jaS1vcGVyYXRpb25zLm1qc1wiO1xuaW1wb3J0IHsgY2lDb3ZlcmFnZUVudmlyb25tZW50IH0gZnJvbSBcIi4vY2ktcmVwb3J0cy5tanNcIjtcbmltcG9ydCB7IENJTGlmZWN5Y2xlLCBleGVjdXRlQ0kgfSBmcm9tIFwiLi9jaS1saWZlY3ljbGUubWpzXCI7XG5pbXBvcnQgeyBjcmVhdGVSdW5SZXBvcnQsIHJ1blJlcG9ydGVkVGFyZ2V0QXN5bmMsIHdyaXRlUnVuUmVwb3J0IH0gZnJvbSBcIi4vY2ktcmVzdWx0cy5tanNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBDSUV4ZWN1dGlvbiB7XG4gIHRhcmdldHM6IENJVGFyZ2V0W107XG4gIHdvcmtzcGFjZTogc3RyaW5nO1xuICBkaXN0cmlidXRpb246IHN0cmluZztcbiAgcmVwb3J0czogc3RyaW5nO1xuICByZXN1bHRGaWxlOiBzdHJpbmc7XG4gIG9wZXJhdGlvbj86IENJT3BlcmF0aW9uO1xuICBlbnY/OiBOb2RlSlMuUHJvY2Vzc0VudjtcbiAgbGlmZWN5Y2xlPzogQ0lMaWZlY3ljbGU7XG4gIGluc3RhbGxQcmVyZXF1aXNpdGVzPzogYm9vbGVhbiB8IFwidmVyaWZpZWRcIjtcbn1cbi8qKiBIb3N0LCBndWVzdCwgYW5kIGxvY2FsIG1hbmFnZWQgam9icyBvd24gZXhhY3RseSB0aGUgc2FtZSBwaGFzZSwgZmFpbHVyZSBhbmQgcmVwb3J0IGxpZmVjeWNsZS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBleGVjdXRlQ0lUYXJnZXRzKG9wdGlvbnM6IENJRXhlY3V0aW9uKSB7XG4gIGNvbnN0IHJ1biA9IGNyZWF0ZVJ1blJlcG9ydChcbiAgICBvcHRpb25zLnRhcmdldHMubWFwKCh0YXJnZXQpID0+IHRhcmdldC5pZCksXG4gICAgb3B0aW9ucy5yZXBvcnRzLFxuICApO1xuICBjb25zdCBsaWZlY3ljbGUgPSBvcHRpb25zLmxpZmVjeWNsZSA/PyBuZXcgQ0lMaWZlY3ljbGUoKTtcbiAgY29uc3Qgc2F2ZSA9ICgpID0+IHtcbiAgICB3cml0ZVJ1blJlcG9ydChvcHRpb25zLnJlc3VsdEZpbGUsIHJ1bik7XG4gIH07XG4gIHRyeSB7XG4gICAgbWtkaXJTeW5jKG9wdGlvbnMucmVwb3J0cywgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgc2F2ZSgpO1xuICAgIGZvciAoY29uc3QgdGFyZ2V0IG9mIG9wdGlvbnMudGFyZ2V0cykge1xuICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgIGF3YWl0IHJ1blJlcG9ydGVkVGFyZ2V0QXN5bmMocnVuLCB0YXJnZXQuaWQsIGpvaW4ob3B0aW9ucy53b3Jrc3BhY2UsIHRhcmdldC5wYXRoLCBcImNvdmVyYWdlXCIpLCBhc3luYyAocmVwb3J0KSA9PiB7XG4gICAgICAgIGNvbnN0IGVudiA9IHtcbiAgICAgICAgICAuLi4ob3B0aW9ucy5lbnYgPz8gcHJvY2Vzcy5lbnYpLFxuICAgICAgICAgIC4uLnRhcmdldEVudmlyb25tZW50KHRhcmdldCksXG4gICAgICAgICAgLi4uY2lDb3ZlcmFnZUVudmlyb25tZW50KGpvaW4ob3B0aW9ucy53b3Jrc3BhY2UsIHRhcmdldC5wYXRoKSwgcmVwb3J0KSxcbiAgICAgICAgICBSVU5ORVJfVEVNUDogcmVwb3J0LFxuICAgICAgICB9O1xuICAgICAgICBjb25zdCBwaGFzZXMgPVxuICAgICAgICAgIG9wdGlvbnMub3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB0YXJnZXRQaGFzZXModGFyZ2V0KSA6IG9wZXJhdGlvblBoYXNlcyh0YXJnZXQsIG9wdGlvbnMub3BlcmF0aW9uKTtcbiAgICAgICAgaWYgKCFwaGFzZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJUYXJnZXQgaGFzIG5vIHBoYXNlcyBpbiB0aGlzIG9wZXJhdGlvblwiKTtcbiAgICAgICAgY29uc3QgZXhlY3V0ZSA9IGFzeW5jIChwaGFzZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgICAgICBhd2FpdCBleGVjdXRlQ0kocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4ob3B0aW9ucy5kaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaS1ydW4ubWpzXCIpLCBwaGFzZV0sIHtcbiAgICAgICAgICAgIGN3ZDogb3B0aW9ucy53b3Jrc3BhY2UsXG4gICAgICAgICAgICBlbnYsXG4gICAgICAgICAgfSk7XG4gICAgICAgIH07XG4gICAgICAgIC8vIE9wZXJhdGlvbiB3b3Jrc3BhY2VzIHNoYXJlIHZlcmlmaWVkIGNhY2hlcywgbm90IGNvbXBsZXRlIGluc3RhbGxhdGlvbnMgb3IgcHJvamVjdCBzZXR1cC5cbiAgICAgICAgaWYgKG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXBoYXNlcy5pbmNsdWRlcyhcIm5hdGl2ZS1pbnN0YWxsXCIpKVxuICAgICAgICAgIGF3YWl0IGV4ZWN1dGUob3B0aW9ucy5pbnN0YWxsUHJlcmVxdWlzaXRlcyA9PT0gXCJ2ZXJpZmllZFwiID8gXCJuYXRpdmUtdmVyaWZ5XCIgOiBcIm5hdGl2ZS1pbnN0YWxsXCIpO1xuICAgICAgICBmb3IgKGNvbnN0IHBoYXNlIG9mIHBoYXNlcylcbiAgICAgICAgICBhd2FpdCBleGVjdXRlKFxuICAgICAgICAgICAgcGhhc2UgPT09IFwibmF0aXZlLWluc3RhbGxcIiAmJiBvcHRpb25zLmluc3RhbGxQcmVyZXF1aXNpdGVzID09PSBcInZlcmlmaWVkXCIgPyBcIm5hdGl2ZS12ZXJpZnlcIiA6IHBoYXNlLFxuICAgICAgICAgICk7XG4gICAgICB9KTtcbiAgICAgIHNhdmUoKTtcbiAgICB9XG4gICAgcmV0dXJuIHJ1bjtcbiAgfSBmaW5hbGx5IHtcbiAgICBpZiAoIW9wdGlvbnMubGlmZWN5Y2xlKSBsaWZlY3ljbGUuY2xvc2UoKTtcbiAgfVxufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxZQUFZO0FBQ3JCLFNBQVMsaUJBQWlCO0FBRTFCLFNBQVMsbUJBQW1CLG9CQUFvQjtBQUNoRCxTQUFzQix1QkFBdUI7QUFDN0MsU0FBUyw2QkFBNkI7QUFDdEMsU0FBUyxhQUFhLGlCQUFpQjtBQUN2QyxTQUFTLGlCQUFpQix3QkFBd0Isc0JBQXNCO0FBY3hFLGVBQXNCLGlCQUFpQixTQUFzQjtBQUMzRCxRQUFNLE1BQU07QUFBQSxJQUNWLFFBQVEsUUFBUSxJQUFJLENBQUMsV0FBVyxPQUFPLEVBQUU7QUFBQSxJQUN6QyxRQUFRO0FBQUEsRUFDVjtBQUNBLFFBQU0sWUFBWSxRQUFRLGFBQWEsSUFBSSxZQUFZO0FBQ3ZELFFBQU0sT0FBTyxNQUFNO0FBQ2pCLG1CQUFlLFFBQVEsWUFBWSxHQUFHO0FBQUEsRUFDeEM7QUFDQSxNQUFJO0FBQ0YsY0FBVSxRQUFRLFNBQVMsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUM5QyxTQUFLO0FBQ0wsZUFBVyxVQUFVLFFBQVEsU0FBUztBQUNwQyxZQUFNLFVBQVUsV0FBVztBQUMzQixZQUFNLHVCQUF1QixLQUFLLE9BQU8sSUFBSSxLQUFLLFFBQVEsV0FBVyxPQUFPLE1BQU0sVUFBVSxHQUFHLE9BQU8sV0FBVztBQUMvRyxjQUFNLE1BQU07QUFBQSxVQUNWLEdBQUksUUFBUSxPQUFPLFFBQVE7QUFBQSxVQUMzQixHQUFHLGtCQUFrQixNQUFNO0FBQUEsVUFDM0IsR0FBRyxzQkFBc0IsS0FBSyxRQUFRLFdBQVcsT0FBTyxJQUFJLEdBQUcsTUFBTTtBQUFBLFVBQ3JFLGFBQWE7QUFBQSxRQUNmO0FBQ0EsY0FBTSxTQUNKLFFBQVEsY0FBYyxTQUFZLGFBQWEsTUFBTSxJQUFJLGdCQUFnQixRQUFRLFFBQVEsU0FBUztBQUNwRyxZQUFJLENBQUMsT0FBTyxPQUFRLE9BQU0sSUFBSSxNQUFNLHdDQUF3QztBQUM1RSxjQUFNLFVBQVUsT0FBTyxVQUFrQjtBQUN2QyxnQkFBTSxVQUFVLFdBQVc7QUFDM0IsZ0JBQU0sVUFBVSxRQUFRLFVBQVUsQ0FBQyxLQUFLLFFBQVEsY0FBYyxvQkFBb0IsR0FBRyxLQUFLLEdBQUc7QUFBQSxZQUMzRixLQUFLLFFBQVE7QUFBQSxZQUNiO0FBQUEsVUFDRixDQUFDO0FBQUEsUUFDSDtBQUVBLFlBQUksUUFBUSx3QkFBd0IsT0FBTyxTQUFTLFlBQVksQ0FBQyxPQUFPLFNBQVMsZ0JBQWdCO0FBQy9GLGdCQUFNLFFBQVEsUUFBUSx5QkFBeUIsYUFBYSxrQkFBa0IsZ0JBQWdCO0FBQ2hHLG1CQUFXLFNBQVM7QUFDbEIsZ0JBQU07QUFBQSxZQUNKLFVBQVUsb0JBQW9CLFFBQVEseUJBQXlCLGFBQWEsa0JBQWtCO0FBQUEsVUFDaEc7QUFBQSxNQUNKLENBQUM7QUFDRCxXQUFLO0FBQUEsSUFDUDtBQUNBLFdBQU87QUFBQSxFQUNULFVBQUU7QUFDQSxRQUFJLENBQUMsUUFBUSxVQUFXLFdBQVUsTUFBTTtBQUFBLEVBQzFDO0FBQ0Y7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWV4ZWN1dGlvbi5tanMifQ==
