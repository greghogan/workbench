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
export function readPlannedJob(job: Record<string, unknown>): CIJob {
  const operation = readCIOperation(job.operation);
  const targets = readCITargets(job.targets);
  const consumer = job.consumer === undefined ? undefined : readConsumerSelection(job.consumer);
  if (
    consumer &&
    (consumerOperation(consumer) !== operation ||
      (consumer.kind === "language"
        ? consumer.language !== job.language || targets.some((target) => !eligibleConsumerTarget(consumer, target))
        : !targets.some((target) => eligibleConsumerTarget(consumer, target))))
  )
    throw new Error("Consumer work does not belong to the planned operation");
  if (!targets.length || targets.some((target) => !operationPhases(target, operation).length))
    throw new Error("Planned job has no applicable phase for one or more targets");
  return {
    id: string(job.id, "Missing planned job identity"),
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
export function ciJobTargets(job: Pick<CIJob, "consumer" | "targets">) {
  const selection = job.consumer;
  const eligible = selection ? job.targets.filter((target) => eligibleConsumerTarget(selection, target)) : job.targets;
  const owner = selection ? eligible.map((target) => target.id).sort()[0] : undefined;
  if (selection && owner === undefined) throw new Error("Consumer job has no eligible target");
  return job.targets.map((target) => ({ target, consumer: target.id === owner ? selection : undefined }));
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
  const language = (entry: unknown) => {
    const id = string(entry, "Missing consumer language");
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("Invalid consumer language identifier");
    return id;
  };
  if (selection.kind === "language" && Object.keys(selection).length === 2)
    return { kind: selection.kind, language: language(selection.language) };
  if (selection.kind === "shared" && Object.keys(selection).length === 2) {
    const remaining = strings(selection.remaining, "Missing standalone consumer languages").map(language);
    if (remaining.length !== new Set(remaining).size) throw new Error("Duplicate standalone consumer language");
    return { kind: selection.kind, remaining };
  }
  throw new Error("Unknown consumer selection");
}

export const mixedConsumerLanguages = [
  ["typescript", "go"],
  ["javascript", "typescript"],
  ["c", "cpp"],
] as const;

/** Focus narrows an existing platform allocation. Never let a missing
 * language job silently move its integration work to a different job. */
export function focusCIJobs(jobs: readonly CIJob[], selected: readonly CITarget[]): CIJob[] {
  const available = new Map(selected.map((target) => [target.id, target]));
  return jobs.flatMap((job) => {
    const members = ciJobTargets(job).flatMap(({ target, consumer }) => {
      const current = available.get(target.id);
      if (!current || !operationPhases(current, job.operation).length) return [];
      return [{ target: current, consumer }];
    });
    if (!members.length) return [];
    const { consumer: original, ...rest } = job;
    const consumer = original && members.find((entry) => entry.consumer)?.consumer;
    return [{ ...rest, targets: members.map((entry) => entry.target), ...(consumer ? { consumer } : {}) }];
  });
}

export function plannedCIJobs(
  targets: CITarget[],
  languages: ReadonlyMap<string, string>,
  starters: readonly string[],
): CIJob[] {
  const jobs = configuredCIJobs(targets, true, languages);
  assertOperationCoverage(targets, jobs);
  const counts = new Map<string, number>();
  for (const { label } of jobs) counts.set(label, (counts.get(label) ?? 0) + 1);
  for (const job of jobs) if (counts.get(job.label) !== 1) job.label += " / " + job.artifact;
  const consumers = planConsumerCoverage(jobs, starters);
  const planned = jobs.map((job) => {
    const consumer = consumers.get(job.artifact);
    return consumer ? { ...job, consumer } : job;
  });
  assertConsumerPlan(planned, starters);
  return planned;
}

// Check the full dispatch before focusing. Each language owns its journeys once;
// shared scenarios are mandatory whenever the platform includes integration.
export function assertConsumerPlan(jobs: readonly CIJob[], starters: readonly string[]) {
  const expected = planConsumerCoverage(jobs, starters);
  const artifacts = new Set<string>();
  for (const job of jobs) {
    if (artifacts.has(job.artifact)) throw new Error("Duplicate planned artifact " + job.artifact);
    artifacts.add(job.artifact);
    const assignment = expected.get(job.artifact);
    if (
      assignment?.kind !== job.consumer?.kind ||
      (assignment?.kind === "language" &&
        (job.consumer?.kind !== "language" || assignment.language !== job.consumer.language)) ||
      (assignment?.kind === "shared" &&
        (job.consumer?.kind !== "shared" || assignment.remaining.join(",") !== job.consumer.remaining.join(",")))
    )
      throw new Error("Wrong consumer coverage for " + job.artifact);
  }
}

export function readCIPlan(plan: Record<string, unknown>) {
  const targets = readCITargets(plan.targets);
  if (!Array.isArray(plan.jobs)) throw new Error("Invalid planned CI jobs");
  const jobs = plan.jobs.map((job: unknown) => readPlannedJob(record(job, "Invalid planned CI job")));
  const registry = new Map(targets.map((target) => [target.id, target]));
  for (const job of jobs) {
    for (const target of job.targets) {
      if (JSON.stringify(target) !== JSON.stringify(registry.get(target.id)))
        throw new Error("Dispatched CI target differs from the catalog: " + target.id);
    }
  }
  assertOperationCoverage(targets, jobs);
  const starters = strings(plan.starters, "Missing CI starter registry");
  assertConsumerPlan(jobs, starters);
  return { targets, jobs, starters };
}

/** Transfer the standalone journeys covered by language jobs, keeping all others in the integration job. */
export function planConsumerCoverage(
  jobs: readonly CIJob[],
  languages: readonly string[],
): Map<string, ConsumerSelection> {
  const selected = new Map<string, ConsumerSelection>();
  if (!languages.length) return selected;
  const remaining = new Set(languages);
  if (remaining.size !== languages.length) throw new Error("Duplicate starter language in the CI registry");
  let shared: CIJob | undefined;
  for (const job of jobs) {
    if (job.operation === CIOperation.Integration && job.targets.some((target) => target.path === ".")) {
      if (shared) throw new Error("Duplicate shared consumer coverage");
      shared = job;
    }
    if (!job.language || !languages.includes(job.language)) continue;
    if (job.operation !== CIOperation.Checks) throw new Error("Consumer language must belong to a check job");
    if (!remaining.delete(job.language)) throw new Error(`Duplicate consumer coverage for ${job.language}`);
    selected.set(job.artifact, { kind: "language", language: job.language });
  }
  if (shared) selected.set(shared.artifact, { kind: "shared", remaining: [...remaining] });
  else if (remaining.size) throw new Error("Missing consumer coverage for " + [...remaining].join(", "));
  return selected;
}

export function eligibleConsumerTarget(selection: ConsumerSelection, target: CITarget) {
  return (
    target.kind === "native" &&
    (selection.kind === "shared" ? target.path === "." && target.integration : target.path !== "." && !target.toolchain)
  );
}

export function consumerOperation(selection: ConsumerSelection) {
  return selection.kind === "language" ? CIOperation.Checks : CIOperation.Integration;
}

export function languageConsumer(selection: ConsumerSelection | undefined) {
  return selection?.kind === "language" ? selection.language : undefined;
}
export function languageConsumerArgs(selection: ConsumerSelection | undefined) {
  const language = languageConsumer(selection);
  return language ? ["--consumer-language", language] : [];
}

/** Stable case names are the contract between planning, execution and qualification. */
export function consumerJourneys(selection: ConsumerSelection, phase?: "prepare" | "check") {
  const languages = selection.kind === "language" ? [selection.language] : selection.remaining;
  const names = languages.flatMap((language) => [
    language + "-new-project",
    language + "-adoption",
    ...(language === "kotlin" ? ["kotlin-gradle-starter"] : []),
    ...(language === "java" && phase !== "check" ? ["java-runtime-distribution"] : []),
  ]);
  if (selection.kind === "shared")
    names.push(...mixedConsumerLanguages.map((pair) => "mixed-" + pair.join("-")), "concurrent-gates-and-cancellation");
  return names;
}

export function consumerScript(
  distribution: string,
  selection: ConsumerSelection,
  candidate: string,
  output: string,
  fixture?: { directory: string; phase: "prepare" | "check" },
) {
  if (fixture && selection.kind !== "language") throw new Error("Only language journeys can split fixture phases");
  return [
    distribution + "/scripts/check-consumers.mts",
    ...consumerCommand(selection, candidate, output),
    ...(fixture ? ["--fixture-directory", fixture.directory, "--fixture-phase", fixture.phase] : []),
  ];
}

export function consumerCommand(selection: ConsumerSelection, artifacts: string, output: string): string[] {
  if (!artifacts.trim()) throw new Error("Missing consumer package candidate");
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
