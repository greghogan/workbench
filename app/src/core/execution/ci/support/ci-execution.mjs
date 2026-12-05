// Generated from ci-execution.mts; edit the TypeScript source.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import { operationPhases, consumerCommand } from "./ci-operations.mjs";
import { ciCoverageEnvironment } from "./ci-reports.mjs";
import { CILifecycle, executeCI } from "./ci-lifecycle.mjs";
import {
  createRunReport,
  measureCIPhase,
  reportConsumerPhase,
  errorMessage,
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
          const consumer = phase === "integration" && target.path === "." ? options.consumer : void 0;
          const args = consumer ? consumerCommand(consumer.selection, consumer.candidate, join(report, "consumer-integration")) : [];
          await measureCIPhase(
            timings,
            phase,
            () => executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase, ...args], {
              cwd: options.workspace,
              env
            })
          );
        };
        if (options.installPrerequisites && target.kind === "native" && !phases.includes("native-install"))
          await execute(
            target.path === "." && options.consumer?.selection.kind === "shared" ? "consumer-runtime" : options.installPrerequisites === "verified" ? "native-verify" : "native-install"
          );
        for (const phase of phases)
          await execute(
            phase === "native-install" && options.installPrerequisites === "verified" ? "native-verify" : phase
          );
      });
      save();
    }
    if (options.consumer?.selection.kind === "language") {
      const { selection, candidate } = options.consumer;
      try {
        await lifecycle.checkpoint();
        await reportConsumerPhase(
          run,
          "consumer check",
          () => executeCI(
            process.execPath,
            [
              join(options.distribution, "scripts/check-consumers.mts"),
              ...consumerCommand(selection, candidate, join(options.reports, "consumer"))
            ],
            { cwd: options.workspace, ...options.env ? { env: options.env } : {} }
          )
        );
      } catch (error) {
        await lifecycle.checkpoint();
        run.errors.push({ phase: "consumer check", message: errorMessage(error) });
      }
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWV4ZWN1dGlvbi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZGlyU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHRhcmdldEVudmlyb25tZW50LCB0YXJnZXRQaGFzZXMgfSBmcm9tIFwiLi9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IENJT3BlcmF0aW9uLCBvcGVyYXRpb25QaGFzZXMsIGNvbnN1bWVyQ29tbWFuZCwgdHlwZSBDb25zdW1lclNlbGVjdGlvbiB9IGZyb20gXCIuL2NpLW9wZXJhdGlvbnMubWpzXCI7XG5pbXBvcnQgeyBjaUNvdmVyYWdlRW52aXJvbm1lbnQgfSBmcm9tIFwiLi9jaS1yZXBvcnRzLm1qc1wiO1xuaW1wb3J0IHsgQ0lMaWZlY3ljbGUsIGV4ZWN1dGVDSSB9IGZyb20gXCIuL2NpLWxpZmVjeWNsZS5tanNcIjtcbmltcG9ydCB7XG4gIGNyZWF0ZVJ1blJlcG9ydCxcbiAgbWVhc3VyZUNJUGhhc2UsXG4gIHJlcG9ydENvbnN1bWVyUGhhc2UsXG4gIGVycm9yTWVzc2FnZSxcbiAgcnVuUmVwb3J0ZWRUYXJnZXRBc3luYyxcbiAgd3JpdGVSdW5SZXBvcnQsXG4gIHR5cGUgQ0lQaGFzZVRpbWluZyxcbn0gZnJvbSBcIi4vY2ktcmVzdWx0cy5tanNcIjtcblxuZXhwb3J0IGludGVyZmFjZSBDSUV4ZWN1dGlvbiB7XG4gIHRhcmdldHM6IENJVGFyZ2V0W107XG4gIHdvcmtzcGFjZTogc3RyaW5nO1xuICBkaXN0cmlidXRpb246IHN0cmluZztcbiAgcmVwb3J0czogc3RyaW5nO1xuICByZXN1bHRGaWxlOiBzdHJpbmc7XG4gIG9wZXJhdGlvbj86IENJT3BlcmF0aW9uO1xuICBuYXRpdmVDaGVjaz86IHN0cmluZztcbiAgc2V0dXBPbmx5PzogYm9vbGVhbjtcbiAgZW52PzogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIGxpZmVjeWNsZT86IENJTGlmZWN5Y2xlO1xuICBpbnN0YWxsUHJlcmVxdWlzaXRlcz86IGJvb2xlYW4gfCBcInZlcmlmaWVkXCI7XG4gIGNvbnN1bWVyPzogeyBzZWxlY3Rpb246IENvbnN1bWVyU2VsZWN0aW9uOyBjYW5kaWRhdGU6IHN0cmluZyB9O1xufVxuLyoqIEhvc3QsIGd1ZXN0LCBhbmQgbG9jYWwgbWFuYWdlZCBqb2JzIG93biBleGFjdGx5IHRoZSBzYW1lIHBoYXNlLCBmYWlsdXJlIGFuZCByZXBvcnQgbGlmZWN5Y2xlLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGV4ZWN1dGVDSVRhcmdldHMob3B0aW9uczogQ0lFeGVjdXRpb24pIHtcbiAgY29uc3QgcnVuID0gY3JlYXRlUnVuUmVwb3J0KFxuICAgIG9wdGlvbnMudGFyZ2V0cy5tYXAoKHRhcmdldCkgPT4gdGFyZ2V0LmlkKSxcbiAgICBvcHRpb25zLnJlcG9ydHMsXG4gICk7XG4gIGNvbnN0IGxpZmVjeWNsZSA9IG9wdGlvbnMubGlmZWN5Y2xlID8/IG5ldyBDSUxpZmVjeWNsZSgpO1xuICBjb25zdCB0aW1pbmdzOiBDSVBoYXNlVGltaW5nW10gPSBbXTtcbiAgcnVuLnRpbWluZ3MgPSB0aW1pbmdzO1xuICBjb25zdCBzYXZlID0gKCkgPT4ge1xuICAgIHdyaXRlUnVuUmVwb3J0KG9wdGlvbnMucmVzdWx0RmlsZSwgcnVuKTtcbiAgfTtcbiAgdHJ5IHtcbiAgICBta2RpclN5bmMob3B0aW9ucy5yZXBvcnRzLCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgICBzYXZlKCk7XG4gICAgZm9yIChjb25zdCB0YXJnZXQgb2Ygb3B0aW9ucy50YXJnZXRzKSB7XG4gICAgICBhd2FpdCBsaWZlY3ljbGUuY2hlY2twb2ludCgpO1xuICAgICAgYXdhaXQgcnVuUmVwb3J0ZWRUYXJnZXRBc3luYyhydW4sIHRhcmdldC5pZCwgam9pbihvcHRpb25zLndvcmtzcGFjZSwgdGFyZ2V0LnBhdGgsIFwiY292ZXJhZ2VcIiksIGFzeW5jIChyZXBvcnQpID0+IHtcbiAgICAgICAgY29uc3Qgc2VsZWN0ZWQgPSBvcHRpb25zLm5hdGl2ZUNoZWNrICYmIHRhcmdldC5jaGVja3MuZmluZCgoeyBuYW1lIH0pID0+IG5hbWUgPT09IG9wdGlvbnMubmF0aXZlQ2hlY2spO1xuICAgICAgICBpZiAob3B0aW9ucy5uYXRpdmVDaGVjayAmJiAhc2VsZWN0ZWQpIHRocm93IG5ldyBFcnJvcihcIk5hbWVkIGNoZWNrIGlzIGFic2VudCBmcm9tIHRoZSBDSSB0YXJnZXRcIik7XG4gICAgICAgIGNvbnN0IGVudiA9IHtcbiAgICAgICAgICAuLi4ob3B0aW9ucy5lbnYgPz8gcHJvY2Vzcy5lbnYpLFxuICAgICAgICAgIC4uLnRhcmdldEVudmlyb25tZW50KHRhcmdldCksXG4gICAgICAgICAgLi4uY2lDb3ZlcmFnZUVudmlyb25tZW50KGpvaW4ob3B0aW9ucy53b3Jrc3BhY2UsIHRhcmdldC5wYXRoKSwgcmVwb3J0KSxcbiAgICAgICAgICBSVU5ORVJfVEVNUDogcmVwb3J0LFxuICAgICAgICAgIFdPUktCRU5DSF9DSV9OQU1FRF9DSEVDSzogc2VsZWN0ZWQgPyBzZWxlY3RlZC5uYW1lIDogdW5kZWZpbmVkLFxuICAgICAgICAgIC4uLihzZWxlY3RlZFxuICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgLi4uKHRhcmdldC5vcyA9PT0gXCJsaW51eFwiICYmIHNlbGVjdGVkLmNpTmV0d29ya1xuICAgICAgICAgICAgICAgICAgPyB7IFdPUktCRU5DSF9DSV9DSEVDS19ORVRXT1JLOiBzZWxlY3RlZC5jaU5ldHdvcmsgfVxuICAgICAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIDoge30pLFxuICAgICAgICB9O1xuICAgICAgICBjb25zdCBjb25maWd1cmVkID1cbiAgICAgICAgICBvcHRpb25zLm9wZXJhdGlvbiA9PT0gdW5kZWZpbmVkID8gdGFyZ2V0UGhhc2VzKHRhcmdldCkgOiBvcGVyYXRpb25QaGFzZXModGFyZ2V0LCBvcHRpb25zLm9wZXJhdGlvbik7XG4gICAgICAgIGNvbnN0IHBoYXNlcyA9IG9wdGlvbnMuc2V0dXBPbmx5ID8gY29uZmlndXJlZC5maWx0ZXIoKHBoYXNlKSA9PiBwaGFzZSA9PT0gXCJuYXRpdmUtaW5zdGFsbFwiKSA6IGNvbmZpZ3VyZWQ7XG4gICAgICAgIGlmICghcGhhc2VzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiVGFyZ2V0IGhhcyBubyBwaGFzZXMgaW4gdGhpcyBvcGVyYXRpb25cIik7XG4gICAgICAgIGNvbnN0IGV4ZWN1dGUgPSBhc3luYyAocGhhc2U6IHN0cmluZykgPT4ge1xuICAgICAgICAgIGF3YWl0IGxpZmVjeWNsZS5jaGVja3BvaW50KCk7XG4gICAgICAgICAgY29uc3QgY29uc3VtZXIgPSBwaGFzZSA9PT0gXCJpbnRlZ3JhdGlvblwiICYmIHRhcmdldC5wYXRoID09PSBcIi5cIiA/IG9wdGlvbnMuY29uc3VtZXIgOiB1bmRlZmluZWQ7XG4gICAgICAgICAgY29uc3QgYXJncyA9IGNvbnN1bWVyXG4gICAgICAgICAgICA/IGNvbnN1bWVyQ29tbWFuZChjb25zdW1lci5zZWxlY3Rpb24sIGNvbnN1bWVyLmNhbmRpZGF0ZSwgam9pbihyZXBvcnQsIFwiY29uc3VtZXItaW50ZWdyYXRpb25cIikpXG4gICAgICAgICAgICA6IFtdO1xuICAgICAgICAgIGF3YWl0IG1lYXN1cmVDSVBoYXNlKHRpbWluZ3MsIHBoYXNlLCAoKSA9PlxuICAgICAgICAgICAgZXhlY3V0ZUNJKHByb2Nlc3MuZXhlY1BhdGgsIFtqb2luKG9wdGlvbnMuZGlzdHJpYnV0aW9uLCBcInNjcmlwdHMvY2ktcnVuLm1qc1wiKSwgcGhhc2UsIC4uLmFyZ3NdLCB7XG4gICAgICAgICAgICAgIGN3ZDogb3B0aW9ucy53b3Jrc3BhY2UsXG4gICAgICAgICAgICAgIGVudixcbiAgICAgICAgICAgIH0pLFxuICAgICAgICAgICk7XG4gICAgICAgIH07XG4gICAgICAgIC8vIE9wZXJhdGlvbiB3b3Jrc3BhY2VzIHNoYXJlIHZlcmlmaWVkIGNhY2hlcywgbm90IGNvbXBsZXRlIGluc3RhbGxhdGlvbnMgb3IgcHJvamVjdCBzZXR1cC5cbiAgICAgICAgaWYgKG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXBoYXNlcy5pbmNsdWRlcyhcIm5hdGl2ZS1pbnN0YWxsXCIpKVxuICAgICAgICAgIGF3YWl0IGV4ZWN1dGUoXG4gICAgICAgICAgICB0YXJnZXQucGF0aCA9PT0gXCIuXCIgJiYgb3B0aW9ucy5jb25zdW1lcj8uc2VsZWN0aW9uLmtpbmQgPT09IFwic2hhcmVkXCJcbiAgICAgICAgICAgICAgPyBcImNvbnN1bWVyLXJ1bnRpbWVcIlxuICAgICAgICAgICAgICA6IG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgPT09IFwidmVyaWZpZWRcIlxuICAgICAgICAgICAgICAgID8gXCJuYXRpdmUtdmVyaWZ5XCJcbiAgICAgICAgICAgICAgICA6IFwibmF0aXZlLWluc3RhbGxcIixcbiAgICAgICAgICApO1xuICAgICAgICBmb3IgKGNvbnN0IHBoYXNlIG9mIHBoYXNlcylcbiAgICAgICAgICBhd2FpdCBleGVjdXRlKFxuICAgICAgICAgICAgcGhhc2UgPT09IFwibmF0aXZlLWluc3RhbGxcIiAmJiBvcHRpb25zLmluc3RhbGxQcmVyZXF1aXNpdGVzID09PSBcInZlcmlmaWVkXCIgPyBcIm5hdGl2ZS12ZXJpZnlcIiA6IHBoYXNlLFxuICAgICAgICAgICk7XG4gICAgICB9KTtcbiAgICAgIHNhdmUoKTtcbiAgICB9XG4gICAgaWYgKG9wdGlvbnMuY29uc3VtZXI/LnNlbGVjdGlvbi5raW5kID09PSBcImxhbmd1YWdlXCIpIHtcbiAgICAgIGNvbnN0IHsgc2VsZWN0aW9uLCBjYW5kaWRhdGUgfSA9IG9wdGlvbnMuY29uc3VtZXI7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBsaWZlY3ljbGUuY2hlY2twb2ludCgpO1xuICAgICAgICBhd2FpdCByZXBvcnRDb25zdW1lclBoYXNlKHJ1biwgXCJjb25zdW1lciBjaGVja1wiLCAoKSA9PlxuICAgICAgICAgIGV4ZWN1dGVDSShcbiAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICBbXG4gICAgICAgICAgICAgIGpvaW4ob3B0aW9ucy5kaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaGVjay1jb25zdW1lcnMubXRzXCIpLFxuICAgICAgICAgICAgICAuLi5jb25zdW1lckNvbW1hbmQoc2VsZWN0aW9uLCBjYW5kaWRhdGUsIGpvaW4ob3B0aW9ucy5yZXBvcnRzLCBcImNvbnN1bWVyXCIpKSxcbiAgICAgICAgICAgIF0sXG4gICAgICAgICAgICB7IGN3ZDogb3B0aW9ucy53b3Jrc3BhY2UsIC4uLihvcHRpb25zLmVudiA/IHsgZW52OiBvcHRpb25zLmVudiB9IDoge30pIH0sXG4gICAgICAgICAgKSxcbiAgICAgICAgKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGF3YWl0IGxpZmVjeWNsZS5jaGVja3BvaW50KCk7XG4gICAgICAgIHJ1bi5lcnJvcnMucHVzaCh7IHBoYXNlOiBcImNvbnN1bWVyIGNoZWNrXCIsIG1lc3NhZ2U6IGVycm9yTWVzc2FnZShlcnJvcikgfSk7XG4gICAgICB9XG4gICAgICBzYXZlKCk7XG4gICAgfVxuICAgIHJldHVybiBydW47XG4gIH0gZmluYWxseSB7XG4gICAgaWYgKCFvcHRpb25zLmxpZmVjeWNsZSkgbGlmZWN5Y2xlLmNsb3NlKCk7XG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsWUFBWTtBQUNyQixTQUFTLGlCQUFpQjtBQUUxQixTQUFTLG1CQUFtQixvQkFBb0I7QUFDaEQsU0FBc0IsaUJBQWlCLHVCQUErQztBQUN0RixTQUFTLDZCQUE2QjtBQUN0QyxTQUFTLGFBQWEsaUJBQWlCO0FBQ3ZDO0FBQUEsRUFDRTtBQUFBLEVBQ0E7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QUksUUFBUTtBQUN6QyxVQUFJO0FBQ0YsY0FBTSxVQUFVLFdBQVc7QUFDM0IsY0FBTTtBQUFBLFVBQW9CO0FBQUEsVUFBSztBQUFBLFVBQWtCLE1BQy9DO0FBQUEsWUFDRSxRQUFRO0FBQUEsWUFDUjtBQUFBLGNBQ0UsS0FBSyxRQUFRLGNBQWMsNkJBQTZCO0FBQUEsY0FDeEQsR0FBRyxnQkFBZ0IsV0FBVyxXQUFXLEtBQUssUUFBUSxTQUFTLFVBQVUsQ0FBQztBQUFBLFlBQzVFO0FBQUEsWUFDQSxFQUFFLEtBQUssUUFBUSxXQUFXLEdBQUksUUFBUSxNQUFNLEVBQUUsS0FBSyxRQUFRLElBQUksSUFBSSxDQUFDLEVBQUc7QUFBQSxVQUN6RTtBQUFBLFFBQ0Y7QUFBQSxNQUNGLFNBQVMsT0FBTztBQUNkLGNBQU0sVUFBVSxXQUFXO0FBQzNCLFlBQUksT0FBTyxLQUFLLEVBQUUsT0FBTyxrQkFBa0IsU0FBUyxhQUFhLEtBQUssRUFBRSxDQUFDO0FBQUEsTUFDM0U7QUFDQSxXQUFLO0FBQUEsSUFDUDtBQUNBLFdBQU87QUFBQSxFQUNULFVBQUU7QUFDQSxRQUFJLENBQUMsUUFBUSxVQUFXLFdBQVUsTUFBTTtBQUFBLEVBQzFDO0FBQ0Y7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9jaS9zdXBwb3J0L2NpLWV4ZWN1dGlvbi5tanMifQ==
