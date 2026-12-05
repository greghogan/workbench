// Generated from ci-execution.mts; edit the TypeScript source.
import { join } from "node:path";
import { mkdirSync } from "node:fs";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import {
  operationPhases,
  consumerCommand,
  ciJobTargets,
  consumerOperation,
  consumerScript
} from "./ci-operations.mjs";
import { ciEvidenceEnvironment } from "./ci-reports.mjs";
import { CILifecycle, executeCI } from "./ci-lifecycle.mjs";
import {
  createRunReport,
  measureCIPhase,
  reportConsumerPhase,
  collectConsumerEvidence,
  requireConsumerEvidence,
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
    const selection = options.consumer?.selection;
    if (selection && !options.consumer?.candidate.trim()) throw new Error("Consumer execution requires a candidate");
    if (selection && options.operation !== void 0 && options.operation !== consumerOperation(selection))
      throw new Error("Invalid operation for consumer journey");
    const work = ciJobTargets({ targets: options.targets, ...selection ? { consumer: selection } : {} });
    for (const { target, consumer: assignment } of work) {
      await lifecycle.checkpoint();
      await runReportedTargetAsync(run, target.id, join(options.workspace, target.path, "coverage"), async (report) => {
        const selected = options.nativeCheck && target.checks.find(({ name }) => name === options.nativeCheck);
        if (options.nativeCheck && !selected) throw new Error("Named check is absent from the CI target");
        const env = {
          ...options.env ?? process.env,
          ...targetEnvironment(target),
          ...ciEvidenceEnvironment(join(options.workspace, target.path), report),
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
          const consumer = phase === "integration" && assignment?.kind === "shared" ? options.consumer : void 0;
          const args = consumer ? consumerCommand(consumer.selection, consumer.candidate, join(report, "consumer-integration")) : [];
          const invoke = () => executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase, ...args], {
            cwd: options.workspace,
            env
          });
          if (consumer)
            await reportConsumerPhase(run, "consumer check", async () => {
              await invoke();
              collectConsumerEvidence(run, join(report, "consumer-integration"), consumer.selection);
            });
          else await measureCIPhase(timings, phase, invoke);
        };
        if (options.installPrerequisites && target.kind === "native" && !phases.includes("native-install"))
          await execute(
            assignment?.kind === "shared" ? "consumer-runtime" : options.installPrerequisites === "verified" ? "native-verify" : "native-install"
          );
        for (const phase of phases)
          await execute(
            phase === "native-install" && options.installPrerequisites === "verified" ? "native-verify" : phase
          );
      });
      save();
    }
    if (options.consumer?.selection.kind === "language") {
      const { selection: selection2, candidate } = options.consumer;
      try {
        await lifecycle.checkpoint();
        await reportConsumerPhase(run, "consumer check", async () => {
          await executeCI(
            process.execPath,
            consumerScript(options.distribution, selection2, candidate, join(options.reports, "consumer")),
            { cwd: options.workspace, ...options.env ? { env: options.env } : {} }
          );
          collectConsumerEvidence(run, join(options.reports, "consumer"), selection2);
        });
      } catch (error) {
        await lifecycle.checkpoint();
        run.errors.push({ phase: "consumer check", message: errorMessage(error) });
      }
      save();
    }
    if (!options.setupOnly) requireConsumerEvidence(run, selection);
    save();
    return run;
  } finally {
    if (!options.lifecycle) lifecycle.close();
  }
}
export {
  executeCITargets
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLWV4ZWN1dGlvbi5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZGlyU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHRhcmdldEVudmlyb25tZW50LCB0YXJnZXRQaGFzZXMgfSBmcm9tIFwiLi9jaS1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7XG4gIENJT3BlcmF0aW9uLFxuICBvcGVyYXRpb25QaGFzZXMsXG4gIGNvbnN1bWVyQ29tbWFuZCxcbiAgY2lKb2JUYXJnZXRzLFxuICBjb25zdW1lck9wZXJhdGlvbixcbiAgY29uc3VtZXJTY3JpcHQsXG4gIHR5cGUgQ29uc3VtZXJTZWxlY3Rpb24sXG59IGZyb20gXCIuL2NpLW9wZXJhdGlvbnMubWpzXCI7XG5pbXBvcnQgeyBjaUV2aWRlbmNlRW52aXJvbm1lbnQgfSBmcm9tIFwiLi9jaS1yZXBvcnRzLm1qc1wiO1xuaW1wb3J0IHsgQ0lMaWZlY3ljbGUsIGV4ZWN1dGVDSSB9IGZyb20gXCIuL2NpLWxpZmVjeWNsZS5tanNcIjtcbmltcG9ydCB7XG4gIGNyZWF0ZVJ1blJlcG9ydCxcbiAgbWVhc3VyZUNJUGhhc2UsXG4gIHJlcG9ydENvbnN1bWVyUGhhc2UsXG4gIGNvbGxlY3RDb25zdW1lckV2aWRlbmNlLFxuICByZXF1aXJlQ29uc3VtZXJFdmlkZW5jZSxcbiAgZXJyb3JNZXNzYWdlLFxuICBydW5SZXBvcnRlZFRhcmdldEFzeW5jLFxuICB3cml0ZVJ1blJlcG9ydCxcbiAgdHlwZSBDSVBoYXNlVGltaW5nLFxufSBmcm9tIFwiLi9jaS1yZXN1bHRzLm1qc1wiO1xuXG5leHBvcnQgaW50ZXJmYWNlIENJRXhlY3V0aW9uIHtcbiAgdGFyZ2V0czogQ0lUYXJnZXRbXTtcbiAgd29ya3NwYWNlOiBzdHJpbmc7XG4gIGRpc3RyaWJ1dGlvbjogc3RyaW5nO1xuICByZXBvcnRzOiBzdHJpbmc7XG4gIHJlc3VsdEZpbGU6IHN0cmluZztcbiAgb3BlcmF0aW9uPzogQ0lPcGVyYXRpb247XG4gIG5hdGl2ZUNoZWNrPzogc3RyaW5nO1xuICBzZXR1cE9ubHk/OiBib29sZWFuO1xuICBlbnY/OiBOb2RlSlMuUHJvY2Vzc0VudjtcbiAgbGlmZWN5Y2xlPzogQ0lMaWZlY3ljbGU7XG4gIGluc3RhbGxQcmVyZXF1aXNpdGVzPzogYm9vbGVhbiB8IFwidmVyaWZpZWRcIjtcbiAgY29uc3VtZXI/OiB7IHNlbGVjdGlvbjogQ29uc3VtZXJTZWxlY3Rpb247IGNhbmRpZGF0ZTogc3RyaW5nIH07XG59XG4vKiogSG9zdCwgZ3Vlc3QsIGFuZCBsb2NhbCBtYW5hZ2VkIGpvYnMgb3duIGV4YWN0bHkgdGhlIHNhbWUgcGhhc2UsIGZhaWx1cmUgYW5kIHJlcG9ydCBsaWZlY3ljbGUuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gZXhlY3V0ZUNJVGFyZ2V0cyhvcHRpb25zOiBDSUV4ZWN1dGlvbikge1xuICBjb25zdCBydW4gPSBjcmVhdGVSdW5SZXBvcnQoXG4gICAgb3B0aW9ucy50YXJnZXRzLm1hcCgodGFyZ2V0KSA9PiB0YXJnZXQuaWQpLFxuICAgIG9wdGlvbnMucmVwb3J0cyxcbiAgKTtcbiAgY29uc3QgbGlmZWN5Y2xlID0gb3B0aW9ucy5saWZlY3ljbGUgPz8gbmV3IENJTGlmZWN5Y2xlKCk7XG4gIGNvbnN0IHRpbWluZ3M6IENJUGhhc2VUaW1pbmdbXSA9IFtdO1xuICBydW4udGltaW5ncyA9IHRpbWluZ3M7XG4gIGNvbnN0IHNhdmUgPSAoKSA9PiB7XG4gICAgd3JpdGVSdW5SZXBvcnQob3B0aW9ucy5yZXN1bHRGaWxlLCBydW4pO1xuICB9O1xuICB0cnkge1xuICAgIG1rZGlyU3luYyhvcHRpb25zLnJlcG9ydHMsIHsgcmVjdXJzaXZlOiB0cnVlIH0pO1xuICAgIHNhdmUoKTtcbiAgICBjb25zdCBzZWxlY3Rpb24gPSBvcHRpb25zLmNvbnN1bWVyPy5zZWxlY3Rpb247XG4gICAgaWYgKHNlbGVjdGlvbiAmJiAhb3B0aW9ucy5jb25zdW1lcj8uY2FuZGlkYXRlLnRyaW0oKSkgdGhyb3cgbmV3IEVycm9yKFwiQ29uc3VtZXIgZXhlY3V0aW9uIHJlcXVpcmVzIGEgY2FuZGlkYXRlXCIpO1xuICAgIGlmIChzZWxlY3Rpb24gJiYgb3B0aW9ucy5vcGVyYXRpb24gIT09IHVuZGVmaW5lZCAmJiBvcHRpb25zLm9wZXJhdGlvbiAhPT0gY29uc3VtZXJPcGVyYXRpb24oc2VsZWN0aW9uKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgb3BlcmF0aW9uIGZvciBjb25zdW1lciBqb3VybmV5XCIpO1xuICAgIGNvbnN0IHdvcmsgPSBjaUpvYlRhcmdldHMoeyB0YXJnZXRzOiBvcHRpb25zLnRhcmdldHMsIC4uLihzZWxlY3Rpb24gPyB7IGNvbnN1bWVyOiBzZWxlY3Rpb24gfSA6IHt9KSB9KTtcbiAgICBmb3IgKGNvbnN0IHsgdGFyZ2V0LCBjb25zdW1lcjogYXNzaWdubWVudCB9IG9mIHdvcmspIHtcbiAgICAgIGF3YWl0IGxpZmVjeWNsZS5jaGVja3BvaW50KCk7XG4gICAgICBhd2FpdCBydW5SZXBvcnRlZFRhcmdldEFzeW5jKHJ1biwgdGFyZ2V0LmlkLCBqb2luKG9wdGlvbnMud29ya3NwYWNlLCB0YXJnZXQucGF0aCwgXCJjb3ZlcmFnZVwiKSwgYXN5bmMgKHJlcG9ydCkgPT4ge1xuICAgICAgICBjb25zdCBzZWxlY3RlZCA9IG9wdGlvbnMubmF0aXZlQ2hlY2sgJiYgdGFyZ2V0LmNoZWNrcy5maW5kKCh7IG5hbWUgfSkgPT4gbmFtZSA9PT0gb3B0aW9ucy5uYXRpdmVDaGVjayk7XG4gICAgICAgIGlmIChvcHRpb25zLm5hdGl2ZUNoZWNrICYmICFzZWxlY3RlZCkgdGhyb3cgbmV3IEVycm9yKFwiTmFtZWQgY2hlY2sgaXMgYWJzZW50IGZyb20gdGhlIENJIHRhcmdldFwiKTtcbiAgICAgICAgY29uc3QgZW52ID0ge1xuICAgICAgICAgIC4uLihvcHRpb25zLmVudiA/PyBwcm9jZXNzLmVudiksXG4gICAgICAgICAgLi4udGFyZ2V0RW52aXJvbm1lbnQodGFyZ2V0KSxcbiAgICAgICAgICAuLi5jaUV2aWRlbmNlRW52aXJvbm1lbnQoam9pbihvcHRpb25zLndvcmtzcGFjZSwgdGFyZ2V0LnBhdGgpLCByZXBvcnQpLFxuICAgICAgICAgIFJVTk5FUl9URU1QOiByZXBvcnQsXG4gICAgICAgICAgV09SS0JFTkNIX0NJX05BTUVEX0NIRUNLOiBzZWxlY3RlZCA/IHNlbGVjdGVkLm5hbWUgOiB1bmRlZmluZWQsXG4gICAgICAgICAgLi4uKHNlbGVjdGVkXG4gICAgICAgICAgICA/IHtcbiAgICAgICAgICAgICAgICAuLi4odGFyZ2V0Lm9zID09PSBcImxpbnV4XCIgJiYgc2VsZWN0ZWQuY2lOZXR3b3JrXG4gICAgICAgICAgICAgICAgICA/IHsgV09SS0JFTkNIX0NJX0NIRUNLX05FVFdPUks6IHNlbGVjdGVkLmNpTmV0d29yayB9XG4gICAgICAgICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgOiB7fSksXG4gICAgICAgIH07XG4gICAgICAgIGNvbnN0IGNvbmZpZ3VyZWQgPVxuICAgICAgICAgIG9wdGlvbnMub3BlcmF0aW9uID09PSB1bmRlZmluZWQgPyB0YXJnZXRQaGFzZXModGFyZ2V0KSA6IG9wZXJhdGlvblBoYXNlcyh0YXJnZXQsIG9wdGlvbnMub3BlcmF0aW9uKTtcbiAgICAgICAgY29uc3QgcGhhc2VzID0gb3B0aW9ucy5zZXR1cE9ubHkgPyBjb25maWd1cmVkLmZpbHRlcigocGhhc2UpID0+IHBoYXNlID09PSBcIm5hdGl2ZS1pbnN0YWxsXCIpIDogY29uZmlndXJlZDtcbiAgICAgICAgaWYgKCFwaGFzZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJUYXJnZXQgaGFzIG5vIHBoYXNlcyBpbiB0aGlzIG9wZXJhdGlvblwiKTtcbiAgICAgICAgY29uc3QgZXhlY3V0ZSA9IGFzeW5jIChwaGFzZTogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgICAgICBjb25zdCBjb25zdW1lciA9IHBoYXNlID09PSBcImludGVncmF0aW9uXCIgJiYgYXNzaWdubWVudD8ua2luZCA9PT0gXCJzaGFyZWRcIiA/IG9wdGlvbnMuY29uc3VtZXIgOiB1bmRlZmluZWQ7XG4gICAgICAgICAgY29uc3QgYXJncyA9IGNvbnN1bWVyXG4gICAgICAgICAgICA/IGNvbnN1bWVyQ29tbWFuZChjb25zdW1lci5zZWxlY3Rpb24sIGNvbnN1bWVyLmNhbmRpZGF0ZSwgam9pbihyZXBvcnQsIFwiY29uc3VtZXItaW50ZWdyYXRpb25cIikpXG4gICAgICAgICAgICA6IFtdO1xuICAgICAgICAgIGNvbnN0IGludm9rZSA9ICgpID0+XG4gICAgICAgICAgICBleGVjdXRlQ0kocHJvY2Vzcy5leGVjUGF0aCwgW2pvaW4ob3B0aW9ucy5kaXN0cmlidXRpb24sIFwic2NyaXB0cy9jaS1ydW4ubWpzXCIpLCBwaGFzZSwgLi4uYXJnc10sIHtcbiAgICAgICAgICAgICAgY3dkOiBvcHRpb25zLndvcmtzcGFjZSxcbiAgICAgICAgICAgICAgZW52LFxuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgaWYgKGNvbnN1bWVyKVxuICAgICAgICAgICAgYXdhaXQgcmVwb3J0Q29uc3VtZXJQaGFzZShydW4sIFwiY29uc3VtZXIgY2hlY2tcIiwgYXN5bmMgKCkgPT4ge1xuICAgICAgICAgICAgICBhd2FpdCBpbnZva2UoKTtcbiAgICAgICAgICAgICAgY29sbGVjdENvbnN1bWVyRXZpZGVuY2UocnVuLCBqb2luKHJlcG9ydCwgXCJjb25zdW1lci1pbnRlZ3JhdGlvblwiKSwgY29uc3VtZXIuc2VsZWN0aW9uKTtcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIGVsc2UgYXdhaXQgbWVhc3VyZUNJUGhhc2UodGltaW5ncywgcGhhc2UsIGludm9rZSk7XG4gICAgICAgIH07XG4gICAgICAgIC8vIE9wZXJhdGlvbiB3b3Jrc3BhY2VzIHNoYXJlIHZlcmlmaWVkIGNhY2hlcywgbm90IGNvbXBsZXRlIGluc3RhbGxhdGlvbnMgb3IgcHJvamVjdCBzZXR1cC5cbiAgICAgICAgaWYgKG9wdGlvbnMuaW5zdGFsbFByZXJlcXVpc2l0ZXMgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXBoYXNlcy5pbmNsdWRlcyhcIm5hdGl2ZS1pbnN0YWxsXCIpKVxuICAgICAgICAgIGF3YWl0IGV4ZWN1dGUoXG4gICAgICAgICAgICBhc3NpZ25tZW50Py5raW5kID09PSBcInNoYXJlZFwiXG4gICAgICAgICAgICAgID8gXCJjb25zdW1lci1ydW50aW1lXCJcbiAgICAgICAgICAgICAgOiBvcHRpb25zLmluc3RhbGxQcmVyZXF1aXNpdGVzID09PSBcInZlcmlmaWVkXCJcbiAgICAgICAgICAgICAgICA/IFwibmF0aXZlLXZlcmlmeVwiXG4gICAgICAgICAgICAgICAgOiBcIm5hdGl2ZS1pbnN0YWxsXCIsXG4gICAgICAgICAgKTtcbiAgICAgICAgZm9yIChjb25zdCBwaGFzZSBvZiBwaGFzZXMpXG4gICAgICAgICAgYXdhaXQgZXhlY3V0ZShcbiAgICAgICAgICAgIHBoYXNlID09PSBcIm5hdGl2ZS1pbnN0YWxsXCIgJiYgb3B0aW9ucy5pbnN0YWxsUHJlcmVxdWlzaXRlcyA9PT0gXCJ2ZXJpZmllZFwiID8gXCJuYXRpdmUtdmVyaWZ5XCIgOiBwaGFzZSxcbiAgICAgICAgICApO1xuICAgICAgfSk7XG4gICAgICBzYXZlKCk7XG4gICAgfVxuICAgIGlmIChvcHRpb25zLmNvbnN1bWVyPy5zZWxlY3Rpb24ua2luZCA9PT0gXCJsYW5ndWFnZVwiKSB7XG4gICAgICBjb25zdCB7IHNlbGVjdGlvbiwgY2FuZGlkYXRlIH0gPSBvcHRpb25zLmNvbnN1bWVyO1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgICAgYXdhaXQgcmVwb3J0Q29uc3VtZXJQaGFzZShydW4sIFwiY29uc3VtZXIgY2hlY2tcIiwgYXN5bmMgKCkgPT4ge1xuICAgICAgICAgIGF3YWl0IGV4ZWN1dGVDSShcbiAgICAgICAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICAgICAgICBjb25zdW1lclNjcmlwdChvcHRpb25zLmRpc3RyaWJ1dGlvbiwgc2VsZWN0aW9uLCBjYW5kaWRhdGUsIGpvaW4ob3B0aW9ucy5yZXBvcnRzLCBcImNvbnN1bWVyXCIpKSxcbiAgICAgICAgICAgIHsgY3dkOiBvcHRpb25zLndvcmtzcGFjZSwgLi4uKG9wdGlvbnMuZW52ID8geyBlbnY6IG9wdGlvbnMuZW52IH0gOiB7fSkgfSxcbiAgICAgICAgICApO1xuICAgICAgICAgIGNvbGxlY3RDb25zdW1lckV2aWRlbmNlKHJ1biwgam9pbihvcHRpb25zLnJlcG9ydHMsIFwiY29uc3VtZXJcIiksIHNlbGVjdGlvbik7XG4gICAgICAgIH0pO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgYXdhaXQgbGlmZWN5Y2xlLmNoZWNrcG9pbnQoKTtcbiAgICAgICAgcnVuLmVycm9ycy5wdXNoKHsgcGhhc2U6IFwiY29uc3VtZXIgY2hlY2tcIiwgbWVzc2FnZTogZXJyb3JNZXNzYWdlKGVycm9yKSB9KTtcbiAgICAgIH1cbiAgICAgIHNhdmUoKTtcbiAgICB9XG4gICAgaWYgKCFvcHRpb25zLnNldHVwT25seSkgcmVxdWlyZUNvbnN1bWVyRXZpZGVuY2UocnVuLCBzZWxlY3Rpb24pO1xuICAgIHNhdmUoKTtcbiAgICByZXR1cm4gcnVuO1xuICB9IGZpbmFsbHkge1xuICAgIGlmICghb3B0aW9ucy5saWZlY3ljbGUpIGxpZmVjeWNsZS5jbG9zZSgpO1xuICB9XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFlBQVk7QUFDckIsU0FBUyxpQkFBaUI7QUFFMUIsU0FBUyxtQkFBbUIsb0JBQW9CO0FBQ2hEO0FBQUEsRUFFRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFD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QUk7QUFDRixrQkFBTSxvQkFBb0IsS0FBSyxrQkFBa0IsWUFBWTtBQUMzRCxvQkFBTSxPQUFPO0FBQ2Isc0NBQXdCLEtBQUssS0FBSyxRQUFRLHNCQUFzQixHQUFHLFNBQVMsU0FBUztBQUFBLFlBQ3ZGLENBQUM7QUFBQSxjQUNFLE9BQU0sZUFBZSxTQUFTLE9BQU8sTUFBTTtBQUFBLFFBQ2xEO0FBRUEsWUFBSSxRQUFRLHdCQUF3QixPQUFPLFNBQVMsWUFBWSxDQUFDLE9BQU8sU0FBUyxnQkFBZ0I7QUFDL0YsZ0JBQU07QUFBQSxZQUNKLFlBQVksU0FBUyxXQUNqQixxQkFDQSxRQUFRLHlCQUF5QixhQUMvQixrQkFDQTtBQUFBLFVBQ1I7QUFDRixtQkFBVyxTQUFTO0FBQ2xCLGdCQUFNO0FBQUEsWUFDSixVQUFVLG9CQUFvQixRQUFRLHlCQUF5QixhQUFhLGtCQUFrQjtBQUFBLFVBQ2hHO0FBQUEsTUFDSixDQUFDO0FBQ0QsV0FBSztBQUFBLElBQ1A7QUFDQSxRQUFJLFFBQVEsVUFBVSxVQUFVLFNBQVMsWUFBWTtBQUNuRCxZQUFNLEVBQUUsV0FBQUEsWUFBVyxVQUFVLElBQUksUUFBUTtBQUN6QyxVQUFJO0FBQ0YsY0FBTSxVQUFVLFdBQVc7QUFDM0IsY0FBTSxvQkFBb0IsS0FBSyxrQkFBa0IsWUFBWTtBQUMzRCxnQkFBTTtBQUFBLFlBQ0osUUFBUTtBQUFBLFlBQ1IsZUFBZSxRQUFRLGNBQWNBLFlBQVcsV0FBVyxLQUFLLFFBQVEsU0FBUyxVQUFVLENBQUM7QUFBQSxZQUM1RixFQUFFLEtBQUssUUFBUSxXQUFXLEdBQUksUUFBUSxNQUFNLEVBQUUsS0FBSyxRQUFRLElBQUksSUFBSSxDQUFDLEVBQUc7QUFBQSxVQUN6RTtBQUNBLGtDQUF3QixLQUFLLEtBQUssUUFBUSxTQUFTLFVBQVUsR0FBR0EsVUFBUztBQUFBLFFBQzNFLENBQUM7QUFBQSxNQUNILFNBQVMsT0FBTztBQUNkLGNBQU0sVUFBVSxXQUFXO0FBQzNCLFlBQUksT0FBTyxLQUFLLEVBQUUsT0FBTyxrQkFBa0IsU0FBUyxhQUFhLEtBQUssRUFBRSxDQUFDO0FBQUEsTUFDM0U7QUFDQSxXQUFLO0FBQUEsSUFDUDtBQUNBLFFBQUksQ0FBQyxRQUFRLFVBQVcseUJBQXdCLEtBQUssU0FBUztBQUM5RCxTQUFLO0FBQ0wsV0FBTztBQUFBLEVBQ1QsVUFBRTtBQUNBLFFBQUksQ0FBQyxRQUFRLFVBQVcsV0FBVSxNQUFNO0FBQUEsRUFDMUM7QUFDRjsiLCJuYW1lcyI6WyJzZWxlY3Rpb24iXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1leGVjdXRpb24ubWpzIn0=
