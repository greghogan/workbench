// Generated from ci-execution.mts; edit the TypeScript source.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import { operationPhases } from "./ci-operations.mjs";
import { ciCoverageEnvironment } from "./ci-reports.mjs";
import { CILifecycle, executeCI } from "./ci-lifecycle.mjs";
import {
  createRunReport,
  measureCIPhase,
  runReportedTargetAsync,
  writeRunReport
} from "./ci-results.mjs";
async function executeCITargets(options) {
  const run = createRunReport(
    options.targets.map((target) => target.id),
    options.reports
  );
  const lifecycle = options.lifecycle ?? new CILifecycle();
  const timings = [];
  run.timings = timings;
  const save = () => {
    writeRunReport(options.resultFile, run);
  };
  try {
    mkdirSync(options.reports, { recursive: true });
    save();
    for (const target of options.targets) {
      await lifecycle.checkpoint();
      await runReportedTargetAsync(run, target.id, join(options.workspace, target.path, "coverage"), async (report) => {
        const selected = options.nativeCheck && target.checks.find(({ name }) => name === options.nativeCheck);
        if (options.nativeCheck && !selected) throw new Error("Named check is absent from the CI target");
        const env = {
          ...options.env ?? process.env,
          ...targetEnvironment(target),
          ...ciCoverageEnvironment(join(options.workspace, target.path), report),
          RUNNER_TEMP: report,
          WORKBENCH_CI_NAMED_CHECK: selected ? selected.name : void 0,
          ...selected ? {
            ...target.os === "linux" && selected.ciNetwork ? { WORKBENCH_CI_CHECK_NETWORK: selected.ciNetwork } : {}
          } : {}
        };
        const configured = options.operation === void 0 ? targetPhases(target) : operationPhases(target, options.operation);
        const phases = options.setupOnly ? configured.filter((phase) => phase === "native-install") : configured;
        if (!phases.length) throw new Error("Target has no phases in this operation");
        const execute = async (phase) => {
          await lifecycle.checkpoint();
          await measureCIPhase(
            timings,
            phase,
            () => executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase], {
              cwd: options.workspace,
              env
            })
          );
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWV4ZWN1dGlvbi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZGlyU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHRhcmdldEVudmlyb25tZW50LCB0YXJnZXRQaGFzZXMgfSBmcm9tIFwiLi9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uLCBvcGVyYXRpb25QaGFzZXMgfSBmcm9tIFwiLi9jaS1vcGVyYXRpb25zLm1qc1wiO1xuaW1wb3J0IHsgY2lDb3ZlcmFnZUVudmlyb25tZW50IH0gZnJvbSBcIi4vY2ktcmVwb3J0cy5tanNcIjtcbmltcG9ydCB7IENJTGlmZWN5Y2xlLCBleGVjdXRlQ0kgfSBmcm9tIFwiLi9jaS1saWZlY3ljbGUubWpzXCI7XG5pbXBvcnQge1xuICBjcmVhdGVSdW5SZXBvcnQsXG4gIG1lYXN1cmVDSVBoYXNlLFxuICBydW5SZXBvcnRlZFRhcmdldEFzeW5jLFxuICB3cml0ZVJ1blJlcG9ydCxcbiAgdHlwZSBDSVBoYXNlVGltaW5nLFxufSBmcm9tIFwiLi9jaS1yZXN1bHRzLm1qc1wiO1xuXG5leHBvcnQgaW50ZXJmYWNlIENJRXhlY3V0aW9uIHtcbiAgdGFyZ2V0czogQ0lUYXJnZXRbXTtcbiAgd29ya3NwYWNlOiBzdHJpbmc7XG4gIGRpc3RyaWJ1dGlvbjogc3RyaW5nO1xuICByZXBvcnRzOiBzdHJpbmc7XG4gIHJlc3VsdEZpbGU6IHN0cmluZztcbiAgb3BlcmF0aW9uPzogQ0lPcGVyYXRpb247XG4gIG5hdGl2ZUNoZWNrPzogc3RyaW5nO1xuICBzZXR1cE9ubHk/OiBib29sZWFuO1xuICBlbnY/OiBOb2RlSlMuUHJvY2Vzc0VudjtcbiAgbGlmZWN5Y2xlPzogQ0lMaWZlY3ljbGU7XG4gIGluc3RhbGxQcmVyZXF1aXNpdGVzPzogYm9vbGVhbiB8IFwidmVyaWZpZWRcIjtcbn1cbi8qKiBIb3N0LCBndWVzdCwgYW5kIGxvY2FsIG1hbmFnZWQgam9icyBvd24gZXhhY3RseSB0aGUgc2FtZSBwaGFzZSwgZmFpbHVyZSBhbmQgcmVwb3J0IGxpZmVjeWNsZS4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBleGVjdXRlQ0lUYXJnZXRzKG9wdGlvbnM6IENJRXhlY3V0aW9uKSB7XG4gIGNvbnN0IHJ1biA9IGNyZWF0ZVJ1blJlcG9ydChcbiAgICBvcHRpb25zLnRhcmdldHMubWFwKCh0YXJnZXQpID0+IHRhcmdldC5pZCksXG4gICAgb3B0aW9ucy5yZXBvcnRzLFxuICApO1xuICBjb25zdCBsaWZlY3ljbGUgPSBvcHRpb25zLmxpZmVjeWNsZSA/PyBuZXcgQ0lMaWZlY3ljbGUoKTtcbiAgY29uc3QgdGltaW5nczogQ0lQaGFzZVRpbWluZ1tdID0gW107XG4gIHJ1bi50aW1pbmdzID0gdGltaW5ncztcbiAgY29uc3Qgc2F2ZSA9ICgpID0+IHtcbiAgICB3cml0ZVJ1blJlcG9ydChvcHRpb25zLnJlc3VsdEZpbGUsIHJ1bik7XG4gIH07XG4gIHRyeSB7XG4gICAgbWtkaXJTeW5jKG9wdGlvbnMucmVwb3J0cywgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgc2F2ZSgpO1xuICAgIGZvciAoY29uc3QgdGFyZ2V0IG9mIG9wdGlvbnMudGFyZ2V0cykge1xuICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgIGF3YWl0IHJ1blJlcG9ydGVkVGFyZ2V0QXN5bmMocnVuLCB0YXJnZXQuaWQsIGpvaW4ob3B0aW9ucy53b3Jrc3BhY2UsIHRhcmdldC5wYXRoLCBcImNvdmVyYWdlXCIpLCBhc3luYyAocmVwb3J0KSA9PiB7XG4gICAgICAgIGNvbnN0IHNlbGVjdGVkID0gb3B0aW9ucy5uYXRpdmVDaGVjayAmJiB0YXJnZXQuY2hlY2tzLmZpbmQoKHsgbmFtZSB9KSA9PiBuYW1lID09PSBvcHRpb25zLm5hdGl2ZUNoZWNrKTtcbiAgICAgICAgaWYgKG9wdGlvbnMubmF0aXZlQ2hlY2sgJiYgIXNlbGVjdGVkKSB0aHJvdyBuZXcgRXJyb3IoXCJOYW1lZCBjaGVjayBpcyBhYnNlbnQgZnJvbSB0aGUgQ0kgdGFyZ2V0XCIpO1xuICAgICAgICBjb25zdCBlbnYgPSB7XG4gICAgICAgICAgLi4uKG9wdGlvbnMuZW52ID8/IHByb2Nlc3MuZW52KSxcbiAgICAgICAgICAuLi50YXJnZXRFbnZpcm9ubWVudCh0YXJnZXQpLFxuICAgICAgICAgIC4uLmNpQ292ZXJhZ2VFbnZpcm9ubWVudChqb2luKG9wdGlvbnMud29ya3NwYWNlLCB0YXJnZXQucGF0aCksIHJlcG9ydCksXG4gICAgICAgICAgUlVOTkVSX1RFTVA6IHJlcG9ydCxcbiAgICAgICAgICBXT1JLQkVOQ0hfQ0lfTkFNRURfQ0hFQ0s6IHNlbGVjdGVkID8gc2VsZWN0ZWQubmFtZSA6IHVuZGVmaW5lZCxcbiAgICAgICAgICAuLi4oc2VsZWN0ZWRcbiAgICAgICAgICAgID8ge1xuICAgICAgICAgICAgICAgIC4uLih0YXJnZXQub3MgPT09IFwibGludXhcIiAmJiBzZWxlY3RlZC5jaU5ldHdvcmtcbiAgICAgICAgICAgICAgICAgID8geyBXT1JLQkVOQ0hfQ0lfQ0hFQ0tfTkVUV09SSzogc2VsZWN0ZWQuY2lOZXR3b3JrIH1cbiAgICAgICAgICAgICAgICAgIDoge30pLFxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgfTtcbiAgICAgICAgY29uc3QgY29uZmlndXJlZCA9XG4gICAgICAgICAgb3B0aW9ucy5vcGVyYXRpb24gPT09IHVuZGVmaW5lZCA/IHRhcmdldFBoYXNlcyh0YXJnZXQpIDogb3BlcmF0aW9uUGhhc2VzKHRhcmdldCwgb3B0aW9ucy5vcGVyYXRpb24pO1xuICAgICAgICBjb25zdCBwaGFzZXMgPSBvcHRpb25zLnNldHVwT25seSA/IGNvbmZpZ3VyZWQuZmlsdGVyKChwaGFzZSkgPT4gcGhhc2UgPT09IFwibmF0aXZlLWluc3RhbGxcIikgOiBjb25maWd1cmVkO1xuICAgICAgICBpZiAoIXBoYXNlcy5sZW5ndGgpIHRocm93IG5ldyBFcnJvcihcIlRhcmdldCBoYXMgbm8gcGhhc2VzIGluIHRoaXMgb3BlcmF0aW9uXCIpO1xuICAgICAgICBjb25zdCBleGVjdXRlID0gYXN5bmMgKHBoYXNlOiBzdHJpbmcpID0+IHtcbiAgICAgICAgICBhd2FpdCBsaWZlY3ljbGUuY2hlY2twb2ludCgpO1xuICAgICAgICAgIGF3YWl0IG1lYXN1cmVDSVBoYXNlKHRpbWluZ3MsIHBoYXNlLCAoKSA9PlxuICAgICAgICAgICAgZXhlY3V0ZUNJKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKG9wdGlvbnMuZGlzdHJpYnV0aW9uLCBcInNjcmlwdHMvY2ktcnVuLm1qc1wiKSwgcGhhc2VdLCB7XG4gICAgICAgICAgICAgIGN3ZDogb3B0aW9ucy53b3Jrc3BhY2UsXG4gICAgICAgICAgICAgIGVudixcbiAgICAgICAgICAgIH0pLFxuICAgICAgICAgICk7XG4gICAgICAgIH07XG4gICAgICAgIC8vIE9wZXJhdGlvbiB3b3Jrc3BhY2VzIHNoYXJlIHZlcmlmaWVkIGNhY2hlcywgbm90IGNvbXBsZXRlIGluc3RhbGxhdGlvbnMgb3IgcHJvamVjdCBzZXR1cC5cbiAgICAgICAgaWYgKG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXBoYXNlcy5pbmNsdWRlcyhcIm5hdGl2ZS1pbnN0YWxsXCIpKVxuICAgICAgICAgIGF3YWl0IGV4ZWN1dGUob3B0aW9ucy5pbnN0YWxsUHJlcmVxdWlzaXRlcyA9PT0gXCJ2ZXJpZmllZFwiID8gXCJuYXRpdmUtdmVyaWZ5XCIgOiBcIm5hdGl2ZS1pbnN0YWxsXCIpO1xuICAgICAgICBmb3IgKGNvbnN0IHBoYXNlIG9mIHBoYXNlcylcbiAgICAgICAgICBhd2FpdCBleGVjdXRlKFxuICAgICAgICAgICAgcGhhc2UgPT09IFwibmF0aXZlLWluc3RhbGxcIiAmJiBvcHRpb25zLmluc3RhbGxQcmVyZXF1aXNpdGVzID09PSBcInZlcmlmaWVkXCIgPyBcIm5hdGl2ZS12ZXJpZnlcIiA6IHBoYXNlLFxuICAgICAgICAgICk7XG4gICAgICB9KTtcbiAgICAgIHNhdmUoKTtcbiAgICB9XG4gICAgcmV0dXJuIHJ1bjtcbiAgfSBmaW5hbGx5IHtcbiAgICBpZiAoIW9wdGlvbnMubGlmZWN5Y2xlKSBsaWZlY3ljbGUuY2xvc2UoKTtcbiAgfVxufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxZQUFZO0FBQ3JCLFNBQVMsaUJBQWlCO0FBRTFCLFNBQVMsbUJBQW1CLG9CQUFvQjtBQUNoRCxTQUFzQix1QkFBdUI7QUFDN0MsU0FBUyw2QkFBNkI7QUFDdEMsU0FBUyxhQUFhLGlCQUFpQjtBQUN2QztBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUVLO0FBZ0JQLGVBQXNCLGlCQUFpQixTQUFzQjtBQUMzRCxRQUFNLE1BQU07QUFBQSxJQUNWLFFBQVEsUUFBUSxJQUFJLENBQUMsV0FBVyxPQUFPLEVBQUU7QUFBQSxJQUN6QyxRQUFRO0FBQUEsRUFDVjtBQUNBLFFBQU0sWUFBWSxRQUFRLGFBQWEsSUFBSSxZQUFZO0FBQ3ZELFFBQU0sVUFBMkIsQ0FBQztBQUNsQyxNQUFJLFVBQVU7QUFDZCxRQUFNLE9BQU8sTUFBTTtBQUNqQixtQkFBZSxRQUFRLFlBQVksR0FBRztBQUFBLEVBQ3hDO0FBQ0EsTUFBSTtBQUNGLGNBQVUsUUFBUSxTQUFTLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDOUMsU0FBSztBQUNMLGVBQVcsVUFBVSxRQUFRLFNBQVM7QUFDcEMsWUFBTSxVQUFVLFdBQVc7QUFDM0IsWUFBTSx1QkFBdUIsS0FBSyxPQUFPLElBQUksS0FBSyxRQUFRLFdBQVcsT0FBTyxNQUFNLFVBQVUsR0FBRyxPQUFPLFdBQVc7QUFDL0csY0FBTSxXQUFXLFFBQVEsZUFBZSxPQUFPLE9BQU8sS0FBSyxDQUFDLEVBQUUsS0FBSyxNQUFNLFNBQVMsUUFBUSxXQUFXO0FBQ3JHLFlBQUksUUFBUSxlQUFlLENBQUMsU0FBVSxPQUFNLElBQUksTUFBTSwwQ0FBMEM7QUFDaEcsY0FBTSxNQUFNO0FBQUEsVUFDVixHQUFJLFFBQVEsT0FBTyxRQUFRO0FBQUEsVUFDM0IsR0FBRyxrQkFBa0IsTUFBTTtBQUFBLFVBQzNCLEdBQUcsc0JBQXNCLEtBQUssUUFBUSxXQUFXLE9BQU8sSUFBSSxHQUFHLE1BQU07QUFBQSxVQUNyRSxhQUFhO0FBQUEsVUFDYiwwQkFBMEIsV0FBVyxTQUFTLE9BQU87QUFBQSxVQUNyRCxHQUFJLFdBQ0E7QUFBQSxZQUNFLEdBQUksT0FBTyxPQUFPLFdBQVcsU0FBUyxZQUNsQyxFQUFFLDRCQUE0QixTQUFTLFVBQVUsSUFDakQsQ0FBQztBQUFBLFVBQ1AsSUFDQSxDQUFDO0FBQUEsUUFDUDtBQUNBLGNBQU0sYUFDSixRQUFRLGNBQWMsU0FBWSxhQUFhLE1BQU0sSUFBSSxnQkFBZ0IsUUFBUSxRQUFRLFNBQVM7QUFDcEcsY0FBTSxTQUFTLFFBQVEsWUFBWSxXQUFXLE9BQU8sQ0FBQyxVQUFVLFVBQVUsZ0JBQWdCLElBQUk7QUFDOUYsWUFBSSxDQUFDLE9BQU8sT0FBUSxPQUFNLElBQUksTUFBTSx3Q0FBd0M7QUFDNUUsY0FBTSxVQUFVLE9BQU8sVUFBa0I7QUFDdkMsZ0JBQU0sVUFBVSxXQUFXO0FBQzNCLGdCQUFNO0FBQUEsWUFBZTtBQUFBLFlBQVM7QUFBQSxZQUFPLE1BQ25DLFVBQVUsUUFBUSxVQUFVLENBQUMsS0FBSyxRQUFRLGNBQWMsb0JBQW9CLEdBQUcsS0FBSyxHQUFHO0FBQUEsY0FDckYsS0FBSyxRQUFRO0FBQUEsY0FDYjtBQUFBLFlBQ0YsQ0FBQztBQUFBLFVBQ0g7QUFBQSxRQUNGO0FBRUEsWUFBSSxRQUFRLHdCQUF3QixPQUFPLFNBQVMsWUFBWSxDQUFDLE9BQU8sU0FBUyxnQkFBZ0I7QUFDL0YsZ0JBQU0sUUFBUSxRQUFRLHlCQUF5QixhQUFhLGtCQUFrQixnQkFBZ0I7QUFDaEcsbUJBQVcsU0FBUztBQUNsQixnQkFBTTtBQUFBLFlBQ0osVUFBVSxvQkFBb0IsUUFBUSx5QkFBeUIsYUFBYSxrQkFBa0I7QUFBQSxVQUNoRztBQUFBLE1BQ0osQ0FBQztBQUNELFdBQUs7QUFBQSxJQUNQO0FBQ0EsV0FBTztBQUFBLEVBQ1QsVUFBRTtBQUNBLFFBQUksQ0FBQyxRQUFRLFVBQVcsV0FBVSxNQUFNO0FBQUEsRUFDMUM7QUFDRjsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NpL3N1cHBvcnQvY2ktZXhlY3V0aW9uLm1qcyJ9
