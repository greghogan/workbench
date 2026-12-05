import { referenceLanguages } from "./reference-languages.mts";
import { BrowserScenario } from "../app/test/integration/browser/browser-scenario.mts";
import { coverageProducers, type ReportOwner } from "./coverage-producers.mts";
import { execFileSync } from "node:child_process";
import { appendFileSync, unlinkSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import coverage from "istanbul-lib-coverage";
import { createOwnedScratch } from "../app/src/core/runtime/owned-scratch.mjs";
import { processCancellation, runOwnedChild } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { describeError, settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { collectNodeCoverageBatch, type CoverageSourceMap } from "./node-coverage-reports.mts";
import {
  CoverageAccumulator,
  CoverageSources,
  collectedScriptCoverage,
  convertCoverageScript,
} from "./coverage-processing.mts";
import { coverageScripts } from "./coverage-sources.mts";
import {
  changedLineReader,
  coverageCaseId,
  combineCoverageEvidence,
  coverageTarget,
  lineEvidence,
  publishCoverageEvidence,
  publishCoverageGap,
  readCoverageEvidence,
  summarizeLineEvidence,
} from "./coverage-evidence.mts";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { isMainScript } from "./script-entry.mjs";
import { required, record, string } from "../app/src/core/runtime/values.mjs";
import { runCIEntry } from "./ci-errors.mts";

export function workflowRevision(
  root: string,
  expected = process.env.WORKBENCH_CI_COVERAGE_REVISION ?? process.env.GITHUB_SHA,
): string {
  const actual = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  if (expected && actual !== expected) throw new Error("Workflow coverage checkout differs from the selected revision");
  return actual;
}

export async function collectWorkflowCoverage(root: string, directory: string) {
  const runtimeMap = join(root, "bundle/consumer-coverage-map.json");
  const mappings = new Map<string, { sha256: string; map: CoverageSourceMap }>();
  if (existsSync(runtimeMap)) {
    const data = JSON.parse(readBoundedFile(runtimeMap, 16 * 1024 ** 2, "Consumer source map").toString("utf8")) as {
      sha256: string;
      map: CoverageSourceMap;
    };
    mappings.set("bundle/consumer.cjs", data);
  }
  const candidates = coverageScripts(root, undefined, mappings);
  const byURL = new Map(candidates.map((candidate) => [candidate.url, candidate]));
  const collected = new CoverageAccumulator(root, candidates, new CoverageSources(candidates), true);
  const files = readdirSync(directory)
    .filter((file) => /^coverage-\d+-\d+-\d+\.json$/.test(file))
    .sort();
  if (!files.length) throw new Error("Workflow produced no Node coverage");
  collectNodeCoverageBatch(directory, { files, final: true, retire: true }, (data) => {
    collected.add(data);
  });
  const map = coverage.createCoverageMap({});
  const { bundles, helpers } = collected.result();
  for (const entry of [...bundles, ...helpers]) {
    const file = fileURLToPath(entry.url);
    let candidate = byURL.get(entry.url);
    if (!candidate) {
      const code = readFileSync(file, "utf8");
      candidate = {
        code: /\.(?:ts|mts)$/.test(file) ? stripTypeScriptTypes(code, { mode: "strip" }) : code,
        included: new Set([file]),
        url: entry.url,
        sourceType: file.endsWith(".cjs") ? "script" : "module",
      };
    }
    map.merge(await convertCoverageScript(candidate, collectedScriptCoverage(entry)));
  }
  if (!map.files().length) throw new Error("Workflow produced no coverage attributable to this checkout");
  return map;
}

function readReport(path: string) {
  return JSON.parse(readBoundedFile(path, 32 * 1024 ** 2, basename(path)).toString("utf8")) as unknown;
}

function unavailableReport(path: string) {
  const report = record(readReport(path), "Expected a collector failure report");
  return {
    workflow: string(report.workflow, "Missing workflow"),
    target: report.target === undefined ? "unknown" : string(report.target, "Missing target"),
    revision: report.revision,
    message: string(report.message, "Missing collector diagnostic"),
  };
}

// Retire only our own reports. A failed child must never leave a previous success discoverable.
function clearPreviousCoverage(output: string, workflow: string) {
  const sidecar = output + ".unavailable.json";
  for (const path of [output, sidecar]) {
    if (!existsSync(path)) continue;
    const previous = path === output ? readCoverageEvidence(readReport(path)) : unavailableReport(path);
    if (previous.workflow !== workflow) throw new Error("Coverage output belongs to a different workflow: " + path);
    unlinkSync(path);
  }
}

export async function captureWorkflowCoverage(
  root: string,
  output: string,
  workflow: string,
  [command, ...args]: string[],
) {
  if (!command) throw new Error("Expected a command after --");
  root = realpathSync.native(root);
  clearPreviousCoverage(output, workflow);
  let revision: string | undefined;
  let unavailable: unknown;
  try {
    revision = workflowRevision(root);
  } catch (error) {
    unavailable = error;
  }
  const scratch = createOwnedScratch(tmpdir(), "workbench-workflow-coverage");
  const raw = join(scratch.directory, "raw");
  mkdirSync(raw, { mode: 0o700 });
  const cancellation = processCancellation();
  let failure: unknown;
  try {
    const outcome = await runOwnedChild(command, args, {
      cwd: root,
      env: {
        ...process.env,
        WORKBENCH_WORKFLOW_COVERAGE_CHILD: "1",
        ...(revision ? { NODE_V8_COVERAGE: raw } : {}),
      },
      owner: scratch.owner,
      signal: cancellation.signal,
      inheritOutput: true,
      stopDescendantsOnExit: true,
    });
    cancellation.signal.throwIfAborted();
    const problem = processFailure(workflow, outcome);
    if (problem) throw problem;
    try {
      if (!revision) throw unavailable;
      const map = await collectWorkflowCoverage(root, raw);
      publishCoverageEvidence(
        output,
        lineEvidence(map, root, {
          revision,
          target: coverageTarget(),
          workflow,
          collector: `node-v8:${process.versions.node}`,
        }),
      );
    } catch (error) {
      const message = describeError(error);
      publishCoverageGap(output, workflow, revision, message);
      console.error("Workflow coverage unavailable: " + message);
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup(
    [
      scratch.release,
      () => {
        cancellation.close();
      },
    ],
    failure,
  );
}

export function mergeWorkflowReports(
  positionals: readonly string[],
  revision: string,
  root: string,
  owners?: ReadonlyMap<string, ReportOwner>,
) {
  const browsers = new Set<string>(Object.values(BrowserScenario));
  function verify(path: string, report: { workflow: string; target: string }) {
    if (!owners) return;
    const job = owners.get(path);
    const workflow =
      path.endsWith("client-coverage.json") || path.endsWith("client-coverage.json.unavailable.json")
        ? browsers.has(report.workflow)
          ? "browser-integration"
          : ""
        : report.workflow;
    if (report.target !== job?.target || !job.workflows.includes(workflow))
      throw new Error(
        `${job?.producer ?? path} attempt ${String(job?.attempt)}: unexpected coverage target or workflow ${report.target} / ${report.workflow}`,
      );
  }
  const passed = new Map<string, Set<string>>();
  const cases: { id: string; file: string; test: string; target: string; producer: string; prerequisite: string }[] =
    [];
  const missing: ReturnType<typeof unavailableReport>[] = [];
  const skips: { source: string; count: number }[] = [];
  // Read one report at a time. Keep line sets and compact summaries, never all raw reports.
  function* reports() {
    for (const path of [...new Set(positionals)].sort()) {
      if (path.endsWith(".unavailable.json")) {
        const item = unavailableReport(path);
        if (item.revision !== revision) throw new Error("Collector failure belongs to a different revision");
        verify(path, item);
        missing.push(item);
      } else if (basename(path) === "skipped-tests.json") {
        const {
          tests: items,
          passed: successes = [],
          workflow = "application-gate",
          revision: sourceRevision,
          target,
        } = record(readReport(path), "Invalid skipped test report");
        if (sourceRevision !== revision) throw new Error("Skipped tests belong to a different revision");
        if (!Array.isArray(items) || !Array.isArray(successes)) throw new Error("Invalid skipped test report");
        const platform = string(target, "Missing target");
        verify(path, { target: platform, workflow: string(workflow, "Missing workflow") });
        for (const item of items) {
          const row = record(item, "Invalid skipped test");
          const file = string(row.file, "Missing test file"),
            test = string(row.test, "Missing test name");
          cases.push({
            id: coverageCaseId(file, test),
            file,
            test,
            target: platform,
            prerequisite:
              row.prerequisite === undefined ? "unspecified" : string(row.prerequisite, "Invalid prerequisite"),
            producer: owners?.get(path)?.producer ?? "application-gate",
          });
        }
        for (const hash of successes) {
          const id = string(hash, "Missing test ID");
          if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid test ID");
          const targets = passed.get(id) ?? new Set<string>();
          targets.add(platform);
          passed.set(id, targets);
        }
        skips.push({
          source: string(target, "Missing target") + " " + path.split(/[\\/]/).slice(-3).join("/"),
          count: items.length,
        });
      } else {
        const evidence = readCoverageEvidence(readReport(path));
        verify(path, evidence);
        yield evidence;
      }
    }
  }

  const result = combineCoverageEvidence(reports(), revision, root);
  const skippedCases = cases.map(({ id, ...row }) => ({ ...row, observedOn: [...(passed.get(id) ?? [])].sort() }));
  return { result, missing, skips, skippedCases };
}

export async function diffCoverage(
  root: string,
  result: Pick<ReturnType<typeof combineCoverageEvidence>, "total" | "revision">,
  base: string,
  signal: AbortSignal,
) {
  const reader = changedLineReader(result.total);
  const outcome = await runOwnedChild(
    "git",
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--unified=0",
      "--end-of-options",
      base + "..." + result.revision,
      "--",
    ],
    {
      cwd: root,
      env: process.env,
      signal,
      output: (out, err) => {
        out.setEncoding("utf8").on("data", reader.write);
        err.pipe(process.stderr, { end: false });
      },
    },
  );
  signal.throwIfAborted();
  const failure = processFailure("coverage comparison", outcome);
  if (failure) throw failure;
  return reader.finish();
}

async function main() {
  const [action, ...args] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      artifacts: { type: "string" },
      output: { type: "string" },
      workflow: { type: "string" },
      base: { type: "string" },
    },
  });
  const output = resolve(required(values.output, "Expected --output"));
  const root = process.cwd();
  if (action === "run")
    await captureWorkflowCoverage(root, output, required(values.workflow, "Expected --workflow"), positionals);
  else if (action === "merge") {
    if (!values.artifacts && !positionals.length) throw new Error("Expected at least one workflow coverage report");
    const revision = workflowRevision(root);
    const run = process.env.GITHUB_RUN_ID;
    const selected = values.artifacts
      ? coverageProducers(
          resolve(values.artifacts),
          revision,
          required(run, "Missing run ID"),
          referenceLanguages(root),
        )
      : undefined;
    const { result, missing, skips, skippedCases } = mergeWorkflowReports(
      selected?.paths ?? positionals,
      revision,
      root,
      selected?.owners,
    );
    let comparison: Awaited<ReturnType<typeof diffCoverage>> | undefined;
    let comparisonError: string | undefined;
    if (values.base) {
      const cancellation = processCancellation();
      try {
        comparison = await diffCoverage(root, result, values.base, cancellation.signal);
      } catch (error) {
        cancellation.signal.throwIfAborted();
        comparisonError = describeError(error);
        console.error("Changed line comparison unavailable: " + comparisonError);
      } finally {
        cancellation.close();
      }
    }
    const summary = summarizeLineEvidence(result.total);
    const step = process.env.GITHUB_STEP_SUMMARY;
    if (step) {
      const counts = (entry: { covered: number; uncovered: number } | undefined) =>
        entry ? String(entry.covered) + "/" + String(entry.covered + entry.uncovered) : "—";
      // Keep paths and job labels literal in the Markdown summary. The JSON artifact retains every line.
      const label = (name: string) =>
        "<code>" +
        name
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll("|", "&#124;")
          .replace(/[\r\n]/g, " ") +
        "</code>";
      const rows = ["## Workflow line coverage", "", "| Area | Application gate | Combined |", "|---|---:|---:|"];
      for (const [name, data] of Object.entries({ ...summary, ...result.subsystems }))
        rows.push(
          ["", label(name), counts(result.gate[name] ?? result.gateSubsystems[name]), counts(data), ""]
            .join(" | ")
            .trim(),
        );
      if (!result.measurements.length) rows.push("", "No workflow line evidence was available.");
      if (selected) {
        rows.push(
          "",
          "### Check qualifications",
          "",
          "Evidence based on " + selected.basis + ".",
          "",
          "| Reference root | Language | Execution target | Operation | Result | Outside the language suite |",
          "|---|---|---|---|---|---|",
        );
        for (const item of selected.qualifications)
          rows.push(
            "| " +
              label(item.path) +
              " | " +
              label(item.language ?? "—") +
              " | " +
              label(item.target) +
              " | " +
              label(item.operation ?? "—") +
              " | " +
              item.status +
              " | " +
              label(item.omitted?.length ? item.omitted.join(", ") : "—") +
              " |",
          );
        rows.push("", "### Coverage by producer", "", "| Job | Attempt | Result |", "|---|---:|---|");
        for (const producer of selected.producers)
          rows.push(
            "| " +
              label(producer.name) +
              " | " +
              String(producer.attempt ?? "—") +
              " | " +
              producer.state +
              (producer.reason ? " (" + label(producer.reason) + ")" : "") +
              (producer.detail ? " " + label(producer.detail) : "") +
              " |",
          );
      }
      if (missing.length || skips.length) {
        rows.push("", "### Measurement gaps", "");
        for (const item of missing)
          rows.push("- " + label(item.target + " " + item.workflow) + " — collector unavailable");
        for (const item of skips) rows.push("- " + label(item.source) + " — " + String(item.count) + " skipped tests");
      }
      if (skippedCases.length) {
        const unobserved = new Set(
          skippedCases.filter((item) => !item.observedOn.length).map(({ file, test }) => coverageCaseId(file, test)),
        );
        rows.push(
          "",
          String(unobserved.size) +
            " distinct skipped cases have no passing observation in this run. See skippedCases for prerequisites and passing targets.",
        );
      }
      rows.push("", "### Lines covered by only one workflow across all targets", "");
      for (const report of result.workflows)
        rows.push("- " + label(report.workflow) + " — " + String(report.exclusiveLines));
      if (comparisonError) rows.push("", "Changed line comparison unavailable. See the aggregate report.");
      if (comparison) {
        const { changed, unmeasured } = comparison;
        rows.push("", "### Uncovered changed lines", "");
        for (const [name, lines] of Object.entries(changed))
          if (lines.uncovered.length) rows.push("- " + label(name) + " — " + lines.uncovered.join(", "));
        if (unmeasured.length)
          rows.push("", "Changed files outside the measurements: " + unmeasured.map(label).join(", "));
      }
      let bytes = 0;
      const visible: string[] = [];
      for (const row of rows) {
        bytes += Buffer.byteLength(row) + 1;
        if (bytes > 900 * 1024) {
          visible.push("", "Summary truncated. See the combined coverage artifact for the complete report.");
          break;
        }
        visible.push(row);
      }
      appendFileSync(step, visible.join("\n") + "\n");
    }
    mkdirSync(resolve(output, ".."), { recursive: true });
    writeAtomic(
      output,
      JSON.stringify({
        ...result,
        ...(selected
          ? { run, basis: selected.basis, producers: selected.producers, qualifications: selected.qualifications }
          : {}),
        missing,
        skips,
        skippedCases,
        summary,
        ...comparison,
        ...(comparisonError ? { comparisonError } : {}),
      }) + "\n",
      0o600,
    );
  } else throw new Error("Select workflow coverage run or merge");
}

if (isMainScript(import.meta.url)) await runCIEntry("workflow coverage", main);
