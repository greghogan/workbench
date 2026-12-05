import { join } from "node:path";
import { mkdirSync } from "node:fs";
import type { CITarget } from "../ci-targets.js";
import { targetEnvironment, targetPhases } from "./ci-contract.mjs";
import { CIOperation, operationPhases, consumerCommand, type ConsumerSelection } from "./ci-operations.mjs";
import { ciCoverageEnvironment } from "./ci-reports.mjs";
import { CILifecycle, executeCI } from "./ci-lifecycle.mjs";
import {
  createRunReport,
  measureCIPhase,
  reportConsumerPhase,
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
    for (const target of options.targets) {
      await lifecycle.checkpoint();
      await runReportedTargetAsync(run, target.id, join(options.workspace, target.path, "coverage"), async (report) => {
        const selected = options.nativeCheck && target.checks.find(({ name }) => name === options.nativeCheck);
        if (options.nativeCheck && !selected) throw new Error("Named check is absent from the CI target");
        const env = {
          ...(options.env ?? process.env),
          ...targetEnvironment(target),
          ...ciCoverageEnvironment(join(options.workspace, target.path), report),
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
          const consumer = phase === "integration" && target.path === "." ? options.consumer : undefined;
          const args = consumer
            ? consumerCommand(consumer.selection, consumer.candidate, join(report, "consumer-integration"))
            : [];
          await measureCIPhase(timings, phase, () =>
            executeCI(process.execPath, [join(options.distribution, "scripts/ci-run.mjs"), phase, ...args], {
              cwd: options.workspace,
              env,
            }),
          );
        };
        // Operation workspaces share verified caches, not complete installations or project setup.
        if (options.installPrerequisites && target.kind === "native" && !phases.includes("native-install"))
          await execute(
            target.path === "." && options.consumer?.selection.kind === "shared"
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
        await reportConsumerPhase(run, "consumer check", () =>
          executeCI(
            process.execPath,
            [
              join(options.distribution, "scripts/check-consumers.mts"),
              ...consumerCommand(selection, candidate, join(options.reports, "consumer")),
            ],
            { cwd: options.workspace, ...(options.env ? { env: options.env } : {}) },
          ),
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
