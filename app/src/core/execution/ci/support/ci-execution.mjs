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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWV4ZWN1dGlvbi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZGlyU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHRhcmdldEVudmlyb25tZW50LCB0YXJnZXRQaGFzZXMgfSBmcm9tIFwiLi9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uLCBvcGVyYXRpb25QaGFzZXMgfSBmcm9tIFwiLi9jaS1vcGVyYXRpb25zLm1qc1wiO1xuaW1wb3J0IHsgY2lDb3ZlcmFnZUVudmlyb25tZW50IH0gZnJvbSBcIi4vY2ktcmVwb3J0cy5tanNcIjtcbmltcG9ydCB7IENJTGlmZWN5Y2xlLCBleGVjdXRlQ0kgfSBmcm9tIFwiLi9jaS1saWZlY3ljbGUubWpzXCI7XG5pbXBvcnQgeyBjcmVhdGVSdW5SZXBvcnQsIHJ1blJlcG9ydGVkVGFyZ2V0QXN5bmMsIHdyaXRlUnVuUmVwb3J0IH0gZnJvbSBcIi4vY2ktcmVzdWx0cy5tanNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBDSUV4ZWN1dGlvbiB7XG4gIHRhcmdldHM6IENJVGFyZ2V0W107XG4gIHdvcmtzcGFjZTogc3RyaW5nO1xuICBkaXN0cmlidXRpb246IHN0cmluZztcbiAgcmVwb3J0czogc3RyaW5nO1xuICByZXN1bHRGaWxlOiBzdHJpbmc7XG4gIG9wZXJhdGlvbj86IENJT3BlcmF0aW9uO1xuICBuYXRpdmVDaGVjaz86IHN0cmluZztcbiAgc2V0dXBPbmx5PzogYm9vbGVhbjtcbiAgZW52PzogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIGxpZmVjeWNsZT86IENJTGlmZWN5Y2xlO1xuICBpbnN0YWxsUHJlcmVxdWlzaXRlcz86IGJvb2xlYW4gfCBcInZlcmlmaWVkXCI7XG59XG4vKiogSG9zdCwgZ3Vlc3QsIGFuZCBsb2NhbCBtYW5hZ2VkIGpvYnMgb3duIGV4YWN0bHkgdGhlIHNhbWUgcGhhc2UsIGZhaWx1cmUgYW5kIHJlcG9ydCBsaWZlY3ljbGUuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZXhlY3V0ZUNJVGFyZ2V0cyhvcHRpb25zOiBDSUV4ZWN1dGlvbikge1xuICBjb25zdCBydW4gPSBjcmVhdGVSdW5SZXBvcnQoXG4gICAgb3B0aW9ucy50YXJnZXRzLm1hcCgodGFyZ2V0KSA9PiB0YXJnZXQuaWQpLFxuICAgIG9wdGlvbnMucmVwb3J0cyxcbiAgKTtcbiAgY29uc3QgbGlmZWN5Y2xlID0gb3B0aW9ucy5saWZlY3ljbGUgPz8gbmV3IENJTGlmZWN5Y2xlKCk7XG4gIGNvbnN0IHNhdmUgPSAoKSA9PiB7XG4gICAgd3JpdGVSdW5SZXBvcnQob3B0aW9ucy5yZXN1bHRGaWxlLCBydW4pO1xuICB9O1xuICB0cnkge1xuICAgIG1rZGlyU3luYyhvcHRpb25zLnJlcG9ydHMsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgIHNhdmUoKTtcbiAgICBmb3IgKGNvbnN0IHRhcmdldCBvZiBvcHRpb25zLnRhcmdldHMpIHtcbiAgICAgIGF3YWl0IGxpZmVjeWNsZS5jaGVja3BvaW50KCk7XG4gICAgICBhd2FpdCBydW5SZXBvcnRlZFRhcmdldEFzeW5jKHJ1biwgdGFyZ2V0LmlkLCBqb2luKG9wdGlvbnMud29ya3NwYWNlLCB0YXJnZXQucGF0aCwgXCJjb3ZlcmFnZVwiKSwgYXN5bmMgKHJlcG9ydCkgPT4ge1xuICAgICAgICBjb25zdCBzZWxlY3RlZCA9IG9wdGlvbnMubmF0aXZlQ2hlY2sgJiYgdGFyZ2V0LmNoZWNrcy5maW5kKCh7IG5hbWUgfSkgPT4gbmFtZSA9PT0gb3B0aW9ucy5uYXRpdmVDaGVjayk7XG4gICAgICAgIGlmIChvcHRpb25zLm5hdGl2ZUNoZWNrICYmICFzZWxlY3RlZCkgdGhyb3cgbmV3IEVycm9yKFwiTmFtZWQgY2hlY2sgaXMgYWJzZW50IGZyb20gdGhlIENJIHRhcmdldFwiKTtcbiAgICAgICAgY29uc3QgZW52ID0ge1xuICAgICAgICAgIC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudiksXG4gICAgICAgICAgLi4udGFyZ2V0RW52aXJvbm1lbnQodGFyZ2V0KSxcbiAgICAgICAgICAuLi5jaUNvdmVyYWdlRW52aXJvbm1lbnQoam9pbihvcHRpb25zLndvcmtzcGFjZSwgdGFyZ2V0LnBhdGgpLCByZXBvcnQpLFxuICAgICAgICAgIFJVTk5FUl9URU1QOiByZXBvcnQsXG4gICAgICAgICAgV09SS0JFTkNIX0NJX05BTUVEX0NIRUNLOiBzZWxlY3RlZCA/IHNlbGVjdGVkLm5hbWUgOiB1bmRlZmluZWQsXG4gICAgICAgICAgLi4uKHNlbGVjdGVkXG4gICAgICAgICAgICA/IHtcbiAgICAgICAgICAgICAgICAuLi4odGFyZ2V0Lm9zID09PSBcImxpbnV4XCIgJiYgc2VsZWN0ZWQuY2lOZXR3b3JrXG4gICAgICAgICAgICAgICAgICA/IHsgV09SS0JFTkNIX0NJX0NIRUNLX05FVFdPUks6IHNlbGVjdGVkLmNpTmV0d29yayB9XG4gICAgICAgICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgOiB7fSksXG4gICAgICAgIH07XG4gICAgICAgIGNvbnN0IGNvbmZpZ3VyZWQgPVxuICAgICAgICAgIG9wdGlvbnMub3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB0YXJnZXRQaGFzZXModGFyZ2V0KSA6IG9wZXJhdGlvblBoYXNlcyh0YXJnZXQsIG9wdGlvbnMub3BlcmF0aW9uKTtcbiAgICAgICAgY29uc3QgcGhhc2VzID0gb3B0aW9ucy5zZXR1cE9ubHkgPyBjb25maWd1cmVkLmZpbHRlcigocGhhc2UpID0+IHBoYXNlID09PSBcIm5hdGl2ZS1pbnN0YWxsXCIpIDogY29uZmlndXJlZDtcbiAgICAgICAgaWYgKCFwaGFzZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJUYXJnZXQgaGFzIG5vIHBoYXNlcyBpbiB0aGlzIG9wZXJhdGlvblwiKTtcbiAgICAgICAgY29uc3QgZXhlY3V0ZSA9IGFzeW5jIChwaGFzZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgICAgICBhd2FpdCBleGVjdXRlQ0kocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4ob3B0aW9ucy5kaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaS1ydW4ubWpzXCIpLCBwaGFzZV0sIHtcbiAgICAgICAgICAgIGN3ZDogb3B0aW9ucy53b3Jrc3BhY2UsXG4gICAgICAgICAgICBlbnYsXG4gICAgICAgICAgfSk7XG4gICAgICAgIH07XG4gICAgICAgIC8vIE9wZXJhdGlvbiB3b3Jrc3BhY2VzIHNoYXJlIHZlcmlmaWVkIGNhY2hlcywgbm90IGNvbXBsZXRlIGluc3RhbGxhdGlvbnMgb3IgcHJvamVjdCBzZXR1cC5cbiAgICAgICAgaWYgKG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXBoYXNlcy5pbmNsdWRlcyhcIm5hdGl2ZS1pbnN0YWxsXCIpKVxuICAgICAgICAgIGF3YWl0IGV4ZWN1dGUob3B0aW9ucy5pbnN0YWxsUHJlcmVxdWlzaXRlcyA9PT0gXCJ2ZXJpZmllZFwiID8gXCJuYXRpdmUtdmVyaWZ5XCIgOiBcIm5hdGl2ZS1pbnN0YWxsXCIpO1xuICAgICAgICBmb3IgKGNvbnN0IHBoYXNlIG9mIHBoYXNlcylcbiAgICAgICAgICBhd2FpdCBleGVjdXRlKFxuICAgICAgICAgICAgcGhhc2UgPT09IFwibmF0aXZlLWluc3RhbGxcIiAmJiBvcHRpb25zLmluc3RhbGxQcmVyZXF1aXNpdGVzID09PSBcInZlcmlmaWVkXCIgPyBcIm5hdGl2ZS12ZXJpZnlcIiA6IHBoYXNlLFxuICAgICAgICAgICk7XG4gICAgICB9KTtcbiAgICAgIHNhdmUoKTtcbiAgICB9XG4gICAgcmV0dXJuIHJ1bjtcbiAgfSBmaW5hbGx5IHtcbiAgICBpZiAoIW9wdGlvbnMubGlmZWN5Y2xlKSBsaWZlY3ljbGUuY2xvc2UoKTtcbiAgfVxufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxZQUFZO0FBQ3JCLFNBQVMsaUJBQWlCO0FBRTFCLFNBQVMsbUJBQW1CLG9CQUFvQjtBQUNoRCxTQUFzQix1QkFBdUI7QUFDN0MsU0FBUyw2QkFBNkI7QUFDdEMsU0FBUyxhQUFhLGlCQUFpQjtBQUN2QyxTQUFTLGlCQUFpQix3QkFBd0Isc0JBQXNCO0FBZ0J4RSxlQUFzQixpQkFBaUIsU0FBc0I7QUFDM0QsUUFBTSxNQUFNO0FBQUEsSUFDVixRQUFRLFFBQVEsSUFBSSxDQUFDLFdBQVcsT0FBTyxFQUFFO0FBQUEsSUFDekMsUUFBUTtBQUFBLEVBQ1Y7QUFDQSxRQUFNLFlBQVksUUFBUSxhQUFhLElBQUksWUFBWTtBQUN2RCxRQUFNLE9BQU8sTUFBTTtBQUNqQixtQkFBZSxRQUFRLFlBQVksR0FBRztBQUFBLEVBQ3hDO0FBQ0EsTUFBSTtBQUNGLGNBQVUsUUFBUSxTQUFTLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDOUMsU0FBSztBQUNMLGVBQVcsVUFBVSxRQUFRLFNBQVM7QUFDcEMsWUFBTSxVQUFVLFdBQVc7QUFDM0IsWUFBTSx1QkFBdUIsS0FBSyxPQUFPLElBQUksS0FBSyxRQUFRLFdBQVcsT0FBTyxNQUFNLFVBQVUsR0FBRyxPQUFPLFdBQVc7QUFDL0csY0FBTSxXQUFXLFFBQVEsZUFBZSxPQUFPLE9BQU8sS0FBSyxDQUFDLEVBQUUsS0FBSyxNQUFNLFNBQVMsUUFBUSxXQUFXO0FBQ3JHLFlBQUksUUFBUSxlQUFlLENBQUMsU0FBVSxPQUFNLElBQUksTUFBTSwwQ0FBMEM7QUFDaEcsY0FBTSxNQUFNO0FBQUEsVUFDVixHQUFJLFFBQVEsT0FBTyxRQUFRO0FBQUEsVUFDM0IsR0FBRyxrQkFBa0IsTUFBTTtBQUFBLFVBQzNCLEdBQUcsc0JBQXNCLEtBQUssUUFBUSxXQUFXLE9BQU8sSUFBSSxHQUFHLE1BQU07QUFBQSxVQUNyRSxhQUFhO0FBQUEsVUFDYiwwQkFBMEIsV0FBVyxTQUFTLE9BQU87QUFBQSxVQUNyRCxHQUFJLFdBQ0E7QUFBQSxZQUNFLEdBQUksT0FBTyxPQUFPLFdBQVcsU0FBUyxZQUNsQyxFQUFFLDRCQUE0QixTQUFTLFVBQVUsSUFDakQsQ0FBQztBQUFBLFVBQ1AsSUFDQSxDQUFDO0FBQUEsUUFDUDtBQUNBLGNBQU0sYUFDSixRQUFRLGNBQWMsU0FBWSxhQUFhLE1BQU0sSUFBSSxnQkFBZ0IsUUFBUSxRQUFRLFNBQVM7QUFDcEcsY0FBTSxTQUFTLFFBQVEsWUFBWSxXQUFXLE9BQU8sQ0FBQyxVQUFVLFVBQVUsZ0JBQWdCLElBQUk7QUFDOUYsWUFBSSxDQUFDLE9BQU8sT0FBUSxPQUFNLElBQUksTUFBTSx3Q0FBd0M7QUFDNUUsY0FBTSxVQUFVLE9BQU8sVUFBa0I7QUFDdkMsZ0JBQU0sVUFBVSxXQUFXO0FBQzNCLGdCQUFNLFVBQVUsUUFBUSxVQUFVLENBQUMsS0FBSyxRQUFRLGNBQWMsb0JBQW9CLEdBQUcsS0FBSyxHQUFHO0FBQUEsWUFDM0YsS0FBSyxRQUFRO0FBQUEsWUFDYjtBQUFBLFVBQ0YsQ0FBQztBQUFBLFFBQ0g7QUFFQSxZQUFJLFFBQVEsd0JBQXdCLE9BQU8sU0FBUyxZQUFZLENBQUMsT0FBTyxTQUFTLGdCQUFnQjtBQUMvRixnQkFBTSxRQUFRLFFBQVEseUJBQXlCLGFBQWEsa0JBQWtCLGdCQUFnQjtBQUNoRyxtQkFBVyxTQUFTO0FBQ2xCLGdCQUFNO0FBQUEsWUFDSixVQUFVLG9CQUFvQixRQUFRLHlCQUF5QixhQUFhLGtCQUFrQjtBQUFBLFVBQ2hHO0FBQUEsTUFDSixDQUFDO0FBQ0QsV0FBSztBQUFBLElBQ1A7QUFDQSxXQUFPO0FBQUEsRUFDVCxVQUFFO0FBQ0EsUUFBSSxDQUFDLFFBQVEsVUFBVyxXQUFVLE1BQU07QUFBQSxFQUMxQztBQUNGOyIsIm5hbWVzIjpbXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1leGVjdXRpb24ubWpzIn0=
