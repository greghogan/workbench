import { languageLabels } from "../../../configuration/language-labels.mjs";
import { record, string, strings } from "../../../runtime/values.mjs";
import type { CITarget } from "../ci-targets.js";
import { readCITargets, type CIPhase } from "./ci-contract.mjs";
import { createHash } from "node:crypto";

export enum CIOperation {
  Checks = "checks",
  Integration = "integration",
  Release = "release",
}

export function readCIOperation(value: unknown): CIOperation {
  for (const operation of Object.values(CIOperation)) if (operation === value) return operation;
  throw new Error("Unknown CI operation");
}

export interface CIJob {
  id: string;
  artifact: string;
  label: string;
  operation: CIOperation;
  targets: CITarget[];
  language?: string;
  consumer?: ConsumerSelection;
}

/** The planner and the dispatched runner read the same operation contract. */
export function readPlannedJob(job: Record<string, unknown>) {
  const operation = readCIOperation(job.operation);
  const targets = readCITargets(job.targets);
  const consumer = job.consumer === undefined ? undefined : readConsumerSelection(job.consumer);
  if (
    consumer &&
    (consumer.kind === "language"
      ? operation !== CIOperation.Checks || consumer.language !== job.language
      : operation !== CIOperation.Integration)
  )
    throw new Error("Consumer work does not belong to the planned operation");
  if (!targets.length || targets.some((target) => !operationPhases(target, operation).length))
    throw new Error("Planned job has no applicable phase for one or more targets");
  return {
    artifact: string(job.artifact, "Missing planned job ID"),
    label: string(job.label, "Missing planned job label"),
    operation,
    targets,
    ...(job.language === undefined ? {} : { language: string(job.language, "Invalid planned language") }),
    ...(consumer ? { consumer } : {}),
  };
}

interface OperationGroup {
  operation: CIOperation;
  targets: CITarget[];
  developmentGroup?: string;
  language?: string;
}

/** Schedule complete configured profiles and operations without creating project scopes. */
export function operationPhases(target: CITarget, operation: CIOperation): CIPhase[] {
  return target.phases.filter((phase) =>
    operation === CIOperation.Checks
      ? phase !== "integration" && phase !== "release"
      : operation === CIOperation.Integration
        ? phase === "integration"
        : phase === "release",
  );
}

export function nativeCIJobs(
  targets: CITarget[],
  os: string,
  architecture: string,
  languages?: ReadonlyMap<string, string>,
): CIJob[] {
  const selected = targets.filter(
    (target) => target.os === os && target.architecture === architecture && target.kind !== "environment",
  );
  if (!selected.length || new Set(selected.map((target) => target.id)).size !== selected.length)
    throw new Error("Native CI requires a nonempty catalog of unique targets");
  return configuredCIJobs(selected, true, languages);
}

export function configuredCIJobs(
  selected: CITarget[],
  splitDevelopmentChecks = false,
  languages?: ReadonlyMap<string, string>,
): CIJob[] {
  if (!selected.length || new Set(selected.map((target) => target.id)).size !== selected.length)
    throw new Error("CI operations require unique configured targets");
  const groups = new Map<string, OperationGroup>();
  for (const target of selected) {
    for (const operation of Object.values(CIOperation)) {
      if (!operationPhases(target, operation).length) continue;
      const development =
        splitDevelopmentChecks && operation === CIOperation.Checks && target.kind === "native" && !target.toolchain;
      const language = development && target.path !== "." ? languages?.get(target.path) : undefined;
      const developmentGroup = development
        ? target.path === "."
          ? "application"
          : (language ?? "examples")
        : undefined;
      const selection =
        operation !== CIOperation.Checks
          ? operation
          : target.kind === "environment"
            ? JSON.stringify([operation, target.environment])
            : target.kind === "native"
              ? JSON.stringify([operation, target.toolchain ?? null, ...(developmentGroup ? [developmentGroup] : [])])
              : JSON.stringify([operation, target.runtime, target.version, target.roles]);
      const group = groups.get(selection) ?? {
        operation,
        targets: [],
        ...(developmentGroup ? { developmentGroup } : {}),
        ...(language ? { language } : {}),
      };
      group.targets.push(target);
      groups.set(selection, group);
    }
  }
  return [...groups].map(([id, { operation, targets, developmentGroup, language }]) => ({
    id,
    label:
      operation === CIOperation.Integration
        ? "Consumer integration"
        : operation === CIOperation.Release
          ? "Release verification"
          : targets[0]?.kind === "compatibility"
            ? `Checks / ${targets[0].runtime} ${targets[0].version}`
            : `Checks / ${language ? (languageLabels[language] ?? language) : (developmentGroup ?? (targets[0]?.kind === "native" ? (targets[0].toolchain ?? "development pins") : "configured profile"))}`,
    artifact: `${operation}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`,
    operation,
    targets,
    ...(language ? { language } : {}),
  }));
}

/** A language journey runs once even when several roots share a job.
 * Select by stable target ID before admission; execution order must not transfer ownership. */
export function ciJobTargets(job: CIJob) {
  const owner = job.consumer?.kind === "language" ? job.targets.map((target) => target.id).sort()[0] : undefined;
  return job.targets.map((target) => ({
    target,
    consumer: owner === undefined || owner === target.id ? job.consumer : undefined,
  }));
}

export function ciJobCacheSelection({ targets }: Pick<CIJob, "targets">) {
  const first = targets[0];
  return {
    paths: [...new Set(targets.map(({ path }) => path))],
    selections: targets.map((target) =>
      target.kind === "native" && target.toolchain
        ? { path: target.path, toolchain: target.toolchain }
        : { path: target.path },
    ),
    ...(first?.kind === "compatibility" ? { runtime: first.runtime, version: first.version } : {}),
  };
}

/** Every configured phase has exactly one owner; missing and duplicate work both fail. */
export function assertOperationCoverage(targets: CITarget[], jobs: Pick<CIJob, "targets" | "operation">[]): void {
  const expected = targets.flatMap((target) => target.phases.map((phase) => JSON.stringify([target.id, phase])));
  const actual = jobs.flatMap((job) =>
    job.targets.flatMap((target) =>
      operationPhases(target, job.operation).map((phase) => JSON.stringify([target.id, phase])),
    ),
  );
  const phases = new Set(expected);
  if (
    phases.size !== expected.length ||
    actual.length !== expected.length ||
    new Set(actual).size !== actual.length ||
    actual.some((unit) => !phases.has(unit))
  )
    throw new Error("CI operations do not cover every configured target phase exactly once");
}

export type ConsumerSelection = { kind: "language"; language: string } | { kind: "shared"; remaining: string[] };

export function readConsumerSelection(value: unknown): ConsumerSelection {
  const selection = record(value, "Invalid consumer selection");
  if (selection.kind === "language")
    return { kind: selection.kind, language: string(selection.language, "Missing consumer language") };
  if (selection.kind === "shared")
    return { kind: selection.kind, remaining: strings(selection.remaining, "Missing standalone consumer languages") };
  throw new Error("Unknown consumer selection");
}

export const mixedConsumerLanguages = [
  ["typescript", "go"],
  ["javascript", "typescript"],
  ["c", "cpp"],
] as const;

export function plannedCIJobs(
  targets: CITarget[],
  languages: ReadonlyMap<string, string>,
  starters: readonly string[],
): CIJob[] {
  const jobs = configuredCIJobs(targets, true, languages);
  assertOperationCoverage(targets, jobs);
  const labels = new Set<string>();
  for (const job of jobs) {
    if (jobs.some((other) => other !== job && other.label === job.label)) labels.add(job.label);
  }
  for (const job of jobs) if (labels.has(job.label)) job.label += " / " + job.artifact;
  const consumers = planConsumerCoverage(jobs, starters);
  return jobs.map((job) => {
    const consumer = consumers.get(job.artifact);
    return consumer ? { ...job, consumer } : job;
  });
}

/** Transfer the standalone journeys covered by language jobs, keeping all others in the integration job. */
export function planConsumerCoverage(
  jobs: readonly CIJob[],
  languages: readonly string[],
): Map<string, ConsumerSelection> {
  const shared = jobs.find(
    ({ operation, targets }) => operation === CIOperation.Integration && targets.some(({ path }) => path === "."),
  );
  const selected = new Map<string, ConsumerSelection>();
  if (!languages.length) return selected;
  const remaining = new Set(languages);
  for (const job of jobs) {
    if (!job.language || !languages.includes(job.language)) continue;
    if (!remaining.delete(job.language)) throw new Error(`Duplicate consumer coverage for ${job.language}`);
    selected.set(job.artifact, { kind: "language", language: job.language });
  }
  if (shared) selected.set(shared.artifact, { kind: "shared", remaining: [...remaining] });
  return selected;
}

export function consumerCommand(selection: ConsumerSelection, artifacts: string, output: string): string[] {
  return [
    "--scenario-set",
    selection.kind,
    "--artifacts",
    artifacts,
    "--output",
    output,
    ...(selection.kind === "language"
      ? ["--profiles-only", "--language", selection.language]
      : selection.remaining.flatMap((language) => ["--standalone-language", language])),
  ];
}
