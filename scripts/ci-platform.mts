import { writeCheckQualification } from "../app/src/core/execution/ci/support/ci-reports.mjs";
import { readWorkerReport } from "../app/src/core/execution/ci/support/ci-worker-results.mjs";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CILifecycle, executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { readCITargets } from "../app/src/core/execution/ci/support/ci-contract.mjs";
import {
  assertOperationCoverage,
  ciJobCacheSelection,
  CIOperation,
  readCIOperation,
  mixedConsumerLanguages,
  readConsumerSelection,
} from "../app/src/core/execution/ci/support/ci-operations.mjs";
import { readCandidate } from "./ci-candidate.mts";
import {
  consumerPhaseSummary,
  runSucceeded,
  type CIPhaseTiming,
  type RunReport,
} from "../app/src/core/execution/ci/support/ci-results.mjs";
import { executeCITargets } from "../app/src/core/execution/ci/support/ci-execution.mjs";
import { errorFrom, record, required, records, string, stringRecord } from "../app/src/core/runtime/values.mjs";
import { readHostedCIImage } from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { runCIEntry } from "./ci-errors.mts";

const lifecycle = new CILifecycle();
const temporary = required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required");
const cli = join(process.cwd(), "bin/workbench.mjs");
const inspect = (...args: string[]) =>
  execFileSync(process.execPath, [cli, ...args], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
const run = async (args: string[], env = process.env) => {
  await lifecycle.checkpoint();
  return executeCI(process.execPath, args, { env });
};
const output = (name: string, value: unknown) => {
  appendFileSync(
    required(process.env.GITHUB_OUTPUT, "GITHUB_OUTPUT is required"),
    `${name}=${typeof value === "string" ? value : JSON.stringify(value)}\n`,
  );
};

function summarize(title: string, outcomes: string[], timings: readonly CIPhaseTiming[]): void {
  const totals = new Map<string, number>();
  for (const { phase, milliseconds } of timings) totals.set(phase, (totals.get(phase) ?? 0) + milliseconds);
  const summary = [
    ...outcomes,
    ...[...totals].map(([phase, milliseconds]) => `- ${phase} ${(milliseconds / 1000).toFixed(1)} s`),
  ];
  console.log([title, ...summary].join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${title}\n\n${summary.join("\n")}\n`);
}

function operationSummary(title: string, result: RunReport, language?: string) {
  if (language && !result.consumer && runSucceeded(result)) throw new Error("Missing consumer result for " + language);
  const timings = result.timings ?? [];
  const outcomes = language
    ? [
        `- Example checks ${result.targets.every(({ success }) => success) ? "passed" : "failed"}`,
        ...consumerPhaseSummary(result),
      ]
    : [`- Operation ${runSucceeded(result) ? "passed" : "failed"}`];
  summarize(title, outcomes, timings);
  const failures = [
    ...result.targets
      .filter((target) => !target.success)
      .map((target) => `${target.id}: ${target.error ?? "operation failed"}; reports: ${target.report}`),
    ...result.errors.map(({ phase, message }) => `${phase}: ${message}`),
  ];
  if (!runSucceeded(result)) throw new Error(failures.join("\n") || "Operation did not produce a successful result");
}

await runCIEntry("Native platform operation", async () => {
  try {
    const raw = record(JSON.parse(required(process.env.CI_MATRIX, "CI_MATRIX is required")), "Invalid platform matrix");
    const os = string(raw.os, "Missing OS"),
      architecture = string(raw.architecture, "Missing architecture");
    const expectedOS =
      process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
    if (os !== expectedOS || architecture !== process.arch) throw new Error("CI requires native platform execution");
    const revision = required(process.env.GITHUB_SHA, "Missing revision");
    const directory = join(temporary, "platform-inputs");
    const path = join(directory, "plan.json");
    const metadata = join(directory, "image.json");
    const stage = process.argv[2];
    if (stage === "plan") {
      await run([cli, "project", "add", "."]);
      const operations = record(
        JSON.parse(inspect("check", "matrix", "--native-operations", `${os}-${architecture}`)),
        "Invalid CI operation plan",
      );
      const targets = readCITargets(operations.targets);
      const planned = records(operations.jobs, "Invalid planned CI jobs").map((job) => ({
        artifact: string(job.artifact, "Missing planned job ID"),
        label: string(job.label, "Missing planned job label"),
        operation: readCIOperation(job.operation),
        targets: readCITargets(job.targets),
        ...(job.language === undefined ? {} : { language: string(job.language, "Invalid planned language") }),
        ...(job.consumer === undefined ? {} : { consumer: readConsumerSelection(job.consumer) }),
      }));
      assertOperationCoverage(targets, planned);
      const languages = new Map(
        planned.flatMap((job) => (job.language ? job.targets.map(({ path }) => [path, job.language] as const) : [])),
      );
      const encoded = inspect("config", "get", "ci.images", "--scope", "project");
      const profile =
        os === "linux" && encoded !== "<unset>"
          ? stringRecord(JSON.parse(encoded), "Invalid CI images").native
          : undefined;
      let registryHost = "";
      mkdirSync(directory, { recursive: true });
      if (profile) {
        const selection = records(raw.images, "Invalid CI image handoff")
          .map(readHostedCIImage)
          .find((image) => image.profile === profile && image.platform === `linux-${architecture}`);
        if (!selection) throw new Error(`CI pipeline did not resolve the image for '${profile}'`);
        if ("failure" in selection) throw new Error(selection.failure);
        registryHost = selection.published.split("/")[0] ?? "";
        writeFileSync(metadata, JSON.stringify(selection) + "\n");
      }
      writeFileSync(path, JSON.stringify({ revision, os, architecture, profile, jobs: planned }) + "\n");
      output("container", Boolean(profile).toString());
      output("registry", registryHost);
      output("matrix", {
        include: planned.map((job) => {
          const journeyLanguages = new Set(
            job.consumer?.kind === "shared" ? [...job.consumer.remaining, ...mixedConsumerLanguages.flat()] : [],
          );
          const cacheTargets =
            job.consumer?.kind === "shared"
              ? targets.filter(
                  ({ kind, path }) =>
                    kind === "native" &&
                    (path === "." ||
                      languages
                        .get(path)
                        ?.split("+")
                        .some((language) => journeyLanguages.has(language))),
                )
              : job.targets;
          return {
            id: job.artifact,
            operation: job.operation,
            label: job.label,
            cache: ciJobCacheSelection({ targets: cacheTargets }),
            msvc:
              os === "windows" &&
              cacheTargets.some(
                (target) =>
                  languages
                    .get(target.path)
                    ?.split("+")
                    .some((language) => ["c", "cpp", "rust"].includes(language)) === true ||
                  (target.kind === "native" && target.toolchain === "msvc"),
              ),
          };
        }),
      });
    } else if (stage === "run") {
      const plan = record(JSON.parse(readFileSync(path, "utf8")), "Invalid native operation plan");
      if (plan.revision !== revision || plan.os !== os || plan.architecture !== architecture)
        throw new Error("Native operation plan does not match the current revision or runner");
      const candidate = required(process.env.WORKBENCH_CI_CANDIDATE, "Missing candidate directory");
      readCandidate(
        candidate,
        required(process.env.GITHUB_REPOSITORY, "Missing repository"),
        revision,
        os + "-" + architecture,
      );
      const job = required(
        records(plan.jobs, "Invalid planned jobs").find((item) => item.artifact === process.env.CI_OPERATION),
        "Operation is not configured for this platform",
      );
      const label = string(job.label, "Missing operation label");
      const operation = readCIOperation(job.operation);
      const targets = readCITargets(job.targets);
      const consumer = job.consumer === undefined ? undefined : readConsumerSelection(job.consumer);
      const profile = plan.profile === undefined ? undefined : string(plan.profile, "Invalid native profile");
      const reports = join(temporary, "workbench-reports");
      const resultFile = join(reports, "results.json");
      mkdirSync(reports, { recursive: true });
      if (profile && operation !== CIOperation.Integration) {
        const selection = join(reports, "targets.json");
        writeFileSync(selection, JSON.stringify(targets));
        let failure: Error | undefined;
        try {
          await run([
            cli,
            "ci-image-job",
            profile,
            "--prepared",
            metadata,
            "--targets",
            selection,
            "--operation",
            operation,
            "--reports",
            reports,
            "--result",
            resultFile,
            "--candidate",
            candidate,
            ...(consumer?.kind === "language" ? ["--consumer-language", consumer.language] : []),
          ]);
        } catch (error) {
          failure = errorFrom(error);
        }
        const result = readWorkerReport(
          resultFile,
          targets.map(({ id }) => id),
          reports,
          label,
          failure,
        );
        writeCheckQualification(reports, revision, operation, targets, result);
        operationSummary(label, result, consumer?.kind === "language" ? consumer.language : undefined);
        if (failure) throw failure;
      } else {
        const result = await executeCITargets({
          targets,
          workspace: process.cwd(),
          distribution: process.cwd(),
          reports,
          resultFile,
          operation,
          lifecycle,
          installPrerequisites: true,
          ...(consumer ? { consumer: { selection: consumer, candidate } } : {}),
        });
        writeCheckQualification(reports, revision, operation, targets, result);
        operationSummary(label, result, consumer?.kind === "language" ? consumer.language : undefined);
      }
    } else throw new Error("Select platform plan or run");
  } finally {
    lifecycle.close();
  }
});
