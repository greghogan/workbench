import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { CITarget } from "../ci-targets.js";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import {
  CIOperation,
  operationPhases,
  consumerCommand,
  ciJobTargets,
  consumerOperation,
  consumerScript,
  type ConsumerSelection,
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
  writeRunReport,
  type CIPhaseTiming,
} from "./ci-results.mjs";

export interface CIExecution {
  targets: CITarget[];
  workspace: string;
  distribution: string;
  reports: string;
  resultFile: string;
  operation?: CIOperation;
  nativeCheck?: string;
  setupOnly?: boolean;
  env?: NodeJS.ProcessEnv;
  lifecycle?: CILifecycle;
  installPrerequisites?: boolean | "verified";
  consumer?: { selection: ConsumerSelection; candidate: string };
}
/** Host, guest, and local managed jobs own exactly the same phase, failure and report lifecycle. */
export async function executeCITargets(options: CIExecution) {
  const run = createRunReport(
    options.targets.map((target) => target.id),
    options.reports,
  );
  const lifecycle = options.lifecycle ?? new CILifecycle();
  const timings: CIPhaseTiming[] = [];
  run.timings = timings;
  const save = () => {
    writeRunReport(options.resultFile, run);
  };
  try {
    mkdirSync(options.reports, { recursive: true });
    save();
    const selection = options.consumer?.selection;
    if (selection && !options.consumer?.candidate.trim()) throw new Error("Consumer execution requires a candidate");
    if (selection && options.operation !== undefined && options.operation !== consumerOperation(selection))
      throw new Error("Invalid operation for consumer journey");
    const work = ciJobTargets({ targets: options.targets, ...(selection ? { consumer: selection } : {}) });
    for (const { target, consumer: assignment } of work) {
      await lifecycle.checkpoint();
      await runReportedTargetAsync(run, target.id, join(options.workspace, target.path, "coverage"), async (report) => {
        const selected = options.nativeCheck && target.checks.find(({ name }) => name === options.nativeCheck);
        if (options.nativeCheck && !selected) throw new Error("Named check is absent from the CI target");
        const env = {
          ...(options.env ?? process.env),
          ...targetEnvironment(target),
          ...ciEvidenceEnvironment(join(options.workspace, target.path), report),
          RUNNER_TEMP: report,
          WORKBENCH_CI_NAMED_CHECK: selected ? selected.name : undefined,
          ...(selected
            ? {
                ...(target.os === "linux" && selected.ciNetwork
                  ? { WORKBENCH_CI_CHECK_NETWORK: selected.ciNetwork }
                  : {}),
              }
            : {}),
        };
        const configured =
          options.operation === undefined ? targetPhases(target) : operationPhases(target, options.operation);
        const phases = options.setupOnly ? configured.filter((phase) => phase === "native-install") : configured;
        if (!phases.length) throw new Error("Target has no phases in this operation");
        const execute = async (phase: string) => {
          await lifecycle.checkpoint();
          const consumer = phase === "integration" && assignment?.kind === "shared" ? options.consumer : undefined;
          const args = consumer
            ? consumerCommand(consumer.selection, consumer.candidate, join(report, "consumer-integration"))
            : [];
          const invoke = () =>
            executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase, ...args], {
              cwd: options.workspace,
              env,
            });
          if (consumer)
            await reportConsumerPhase(run, "consumer check", async () => {
              await invoke();
              collectConsumerEvidence(run, join(report, "consumer-integration"), consumer.selection);
            });
          else await measureCIPhase(timings, phase, invoke);
        };
        // Operation workspaces share verified caches, not complete installations or project setup.
        if (options.installPrerequisites && target.kind === "native" && !phases.includes("native-install"))
          await execute(
            assignment?.kind === "shared"
              ? "consumer-runtime"
              : options.installPrerequisites === "verified"
                ? "native-verify"
                : "native-install",
          );
        for (const phase of phases)
          await execute(
            phase === "native-install" && options.installPrerequisites === "verified" ? "native-verify" : phase,
          );
      });
      save();
    }
    if (options.consumer?.selection.kind === "language") {
      const { selection, candidate } = options.consumer;
      try {
        await lifecycle.checkpoint();
        await reportConsumerPhase(run, "consumer check", async () => {
          await executeCI(
            process.execPath,
            consumerScript(options.distribution, selection, candidate, join(options.reports, "consumer")),
            { cwd: options.workspace, ...(options.env ? { env: options.env } : {}) },
          );
          collectConsumerEvidence(run, join(options.reports, "consumer"), selection);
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
