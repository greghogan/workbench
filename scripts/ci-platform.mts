import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CILifecycle, executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { readCITargets } from "../app/src/core/execution/ci/support/ci-contract.mjs";
import {
  assertOperationCoverage,
  ciJobCacheSelection,
  CIOperation,
  nativeCIJobs,
  operationPhases,
} from "../app/src/core/execution/ci/support/ci-operations.mjs";
import { readCandidate } from "./ci-candidate.mts";
import { runSucceeded, type CIPhaseTiming } from "../app/src/core/execution/ci/support/ci-results.mjs";
import { executeCITargets } from "../app/src/core/execution/ci/support/ci-execution.mjs";
import { record, required, records, string, stringRecord } from "../app/src/core/runtime/values.mjs";
import { readPublishedCIImage } from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { runCIEntry } from "./ci-errors.mts";
import { parseToml } from "../app/src/core/configuration/runtime-parsers.mjs";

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

function summarizeTimings(title: string, timings: readonly CIPhaseTiming[]): void {
  const totals = new Map<string, number>();
  for (const { phase, milliseconds } of timings) totals.set(phase, (totals.get(phase) ?? 0) + milliseconds);
  const summary = [...totals].map(([phase, milliseconds]) => `- ${phase} ${(milliseconds / 1000).toFixed(1)} s`);
  console.log([title, ...summary].join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n### ${title}\n\n${summary.join("\n")}\n`);
}

await runCIEntry("Native platform operation", async () => {
  try {
    await run([cli, "project", "add", "."]);
    const raw = record(JSON.parse(required(process.env.CI_MATRIX, "CI_MATRIX is required")), "Invalid platform matrix");
    const os = string(raw.os, "Missing OS"),
      architecture = string(raw.architecture, "Missing architecture");
    const expectedOS =
      process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
    if (os !== expectedOS || architecture !== process.arch) throw new Error("CI requires native platform execution");
    const targets = readCITargets(JSON.parse(inspect("check", "matrix", "--targets"))).filter(
      (target) => target.os === os && target.architecture === architecture && target.kind !== "environment",
    );
    const registry = "workbench/projects.toml";
    const languages = existsSync(registry)
      ? new Map(
          records(parseToml(readFileSync(registry, "utf8")).language_root, "Invalid language roots").map((entry) => [
            string(entry.path, "Invalid language root path"),
            string(entry.language, "Invalid language"),
          ]),
        )
      : undefined;
    const jobs = nativeCIJobs(targets, os, architecture, languages);
    const sharedConsumers =
      jobs.some(({ language }) => language) &&
      jobs.some(
        ({ operation, targets }) => operation === CIOperation.Integration && targets.some(({ path }) => path === "."),
      );
    assertOperationCoverage(targets, jobs);
    const encoded = inspect("config", "get", "ci.images", "--scope", "project");
    const profile =
      process.platform === "linux" && encoded !== "<unset>"
        ? stringRecord(JSON.parse(encoded), "Invalid CI images").native
        : undefined;
    const operation = process.argv[2];
    if (operation === "plan") {
      output("container", Boolean(profile).toString());
      output("matrix", {
        include: jobs.map((job) => ({
          id: job.artifact,
          operation: job.operation,
          label: job.label,
          cache: ciJobCacheSelection(
            job.operation === CIOperation.Integration && sharedConsumers
              ? { targets: targets.filter(({ kind }) => kind === "native") }
              : job,
          ),
        })),
      });
    } else if (operation === "prepare") {
      const started = performance.now();
      const directory = join(temporary, "platform-inputs");
      mkdirSync(directory, { recursive: true });
      if (profile) {
        const metadata = join(directory, "image.json");
        if (raw.images === undefined)
          await run([cli, "ci-image-acquire", profile, "--manifest-only", "--output", metadata]);
        else {
          const image = records(raw.images, "Invalid CI image handoff")
            .map(readPublishedCIImage)
            .find((image) => image.profile === profile && image.platform === `linux-${architecture}`);
          if (!image) throw new Error(`CI pipeline did not resolve the image for '${profile}'`);
          writeFileSync(metadata, JSON.stringify(image) + "\n");
        }
      } else {
        // Prepare reusable installations first; operation jobs reacquire tools omitted by cache retention.
        const installations = new Map<string, { path: string; toolchain?: string }>();
        for (const job of jobs) {
          for (const target of job.targets) {
            if (!operationPhases(target, job.operation).includes("native-install")) continue;
            const toolchain = target.kind === "native" ? target.toolchain : undefined;
            installations.set(JSON.stringify([target.path, toolchain]), {
              path: target.path,
              ...(toolchain ? { toolchain } : {}),
            });
          }
        }
        for (const { path, toolchain } of installations.values()) {
          const selection = toolchain ? ["--toolchain", toolchain] : [];
          await run([cli, "tools", "install", "--path", path, "--exclude-tool", "miri", ...selection]);
        }
        writeFileSync(join(directory, "host.json"), JSON.stringify({ version: 1, os, architecture }));
      }
      summarizeTimings("Acquire verified inputs", [
        { phase: "Preparation", milliseconds: performance.now() - started },
      ]);
    } else if (operation === "run") {
      const candidate = required(process.env.WORKBENCH_CI_CANDIDATE, "Missing candidate directory");
      readCandidate(
        candidate,
        required(process.env.GITHUB_REPOSITORY, "Missing repository"),
        required(process.env.GITHUB_SHA, "Missing revision"),
        os + "-" + architecture,
      );
      const job = required(
        jobs.find((item) => item.artifact === process.env.CI_OPERATION),
        "Operation is not configured for this platform",
      );
      const reports = join(temporary, "workbench-reports");
      mkdirSync(reports, { recursive: true });
      const consumerLanguage = sharedConsumers ? job.language : undefined;
      if (profile && job.operation !== CIOperation.Integration) {
        const started = performance.now();
        const selection = join(reports, "targets.json");
        writeFileSync(selection, JSON.stringify(job.targets));
        await run([
          cli,
          "ci-image-job",
          profile,
          "--prepared",
          join(temporary, "platform-inputs", "image.json"),
          "--targets",
          selection,
          "--operation",
          job.operation,
          "--reports",
          reports,
          "--candidate",
          candidate,
          ...(consumerLanguage ? ["--consumer-language", consumerLanguage] : []),
        ]);
        summarizeTimings(job.label, [{ phase: "Prepared image operation", milliseconds: performance.now() - started }]);
      } else {
        const result = await executeCITargets({
          targets: job.targets,
          workspace: process.cwd(),
          distribution: process.cwd(),
          reports,
          resultFile: join(reports, "results.json"),
          operation: job.operation,
          lifecycle,
          installPrerequisites: true,
          ...(job.operation === CIOperation.Integration && sharedConsumers
            ? { env: { ...process.env, WORKBENCH_CI_CONSUMER_SCOPE: "shared" } }
            : {}),
        });
        summarizeTimings(job.label, result.timings ?? []);
        if (consumerLanguage)
          await run([
            "scripts/check-consumers.mts",
            "--profiles-only",
            "--scenario-set",
            "language",
            "--language",
            consumerLanguage,
            "--artifacts",
            candidate,
            "--output",
            join(reports, "consumer"),
          ]);
        if (!runSucceeded(result))
          throw new Error(
            result.targets
              .filter((target) => !target.success)
              .map((target) => `${target.id}: ${target.error ?? "operation failed"}; reports: ${target.report}`)
              .join("\n"),
          );
      }
    } else throw new Error("Select platform plan, prepare, or run");
  } finally {
    lifecycle.close();
  }
});
