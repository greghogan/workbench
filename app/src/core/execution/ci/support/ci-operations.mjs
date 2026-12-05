// Generated from ci-operations.mts; edit the TypeScript source.
import { languageLabels } from "../../../configuration/language-labels.mjs";
import { record, string, strings } from "../../../runtime/values.mjs";
import { readCITargets } from "./ci-contract.mjs";
import { createHash } from "node:crypto";
var CIOperation = /* @__PURE__ */ ((CIOperation2) => {
  CIOperation2["Checks"] = "checks";
  CIOperation2["Integration"] = "integration";
  CIOperation2["Release"] = "release";
  return CIOperation2;
})(CIOperation || {});
function readCIOperation(value) {
  for (const operation of Object.values(CIOperation)) if (operation === value) return operation;
  throw new Error("Unknown CI operation");
}
function readPlannedJob(job) {
  const operation = readCIOperation(job.operation);
  const targets = readCITargets(job.targets);
  const consumer = job.consumer === void 0 ? void 0 : readConsumerSelection(job.consumer);
  if (consumer && (consumerOperation(consumer) !== operation || (consumer.kind === "language" ? consumer.language !== job.language || targets.some((target) => !eligibleConsumerTarget(consumer, target)) : !targets.some((target) => eligibleConsumerTarget(consumer, target)))))
    throw new Error("Consumer work does not belong to the planned operation");
  if (!targets.length || targets.some((target) => !operationPhases(target, operation).length))
    throw new Error("Planned job has no applicable phase for one or more targets");
  return {
    id: string(job.id, "Missing planned job identity"),
    artifact: string(job.artifact, "Missing planned job ID"),
    label: string(job.label, "Missing planned job label"),
    operation,
    targets,
    ...job.language === void 0 ? {} : { language: string(job.language, "Invalid planned language") },
    ...consumer ? { consumer } : {}
  };
}
function operationPhases(target, operation) {
  return target.phases.filter(
    (phase) => operation === "checks" /* Checks */ ? phase !== "integration" && phase !== "release" : operation === "integration" /* Integration */ ? phase === "integration" : phase === "release"
  );
}
function nativeCIJobs(targets, os, architecture, languages) {
  const selected = targets.filter(
    (target) => target.os === os && target.architecture === architecture && target.kind !== "environment"
  );
  if (!selected.length || new Set(selected.map((target) => target.id)).size !== selected.length)
    throw new Error("Native CI requires a nonempty catalog of unique targets");
  return configuredCIJobs(selected, true, languages);
}
function configuredCIJobs(selected, splitDevelopmentChecks = false, languages) {
  if (!selected.length || new Set(selected.map((target) => target.id)).size !== selected.length)
    throw new Error("CI operations require unique configured targets");
  const groups = /* @__PURE__ */ new Map();
  for (const target of selected) {
    for (const operation of Object.values(CIOperation)) {
      if (!operationPhases(target, operation).length) continue;
      const development = splitDevelopmentChecks && operation === "checks" /* Checks */ && target.kind === "native" && !target.toolchain;
      const language = development && target.path !== "." ? languages?.get(target.path) : void 0;
      const developmentGroup = development ? target.path === "." ? "application" : language ?? "examples" : void 0;
      const selection = operation !== "checks" /* Checks */ ? operation : target.kind === "environment" ? JSON.stringify([operation, target.environment]) : target.kind === "native" ? JSON.stringify([operation, target.toolchain ?? null, ...developmentGroup ? [developmentGroup] : []]) : JSON.stringify([operation, target.runtime, target.version, target.roles]);
      const group = groups.get(selection) ?? {
        operation,
        targets: [],
        ...developmentGroup ? { developmentGroup } : {},
        ...language ? { language } : {}
      };
      group.targets.push(target);
      groups.set(selection, group);
    }
  }
  return [...groups].map(([id, { operation, targets, developmentGroup, language }]) => ({
    id,
    label: operation === "integration" /* Integration */ ? "Consumer integration" : operation === "release" /* Release */ ? "Release verification" : targets[0]?.kind === "compatibility" ? `Checks / ${targets[0].runtime} ${targets[0].version}` : `Checks / ${language ? languageLabels[language] ?? language : developmentGroup ?? (targets[0]?.kind === "native" ? targets[0].toolchain ?? "development pins" : "configured profile")}`,
    artifact: `${operation}-${createHash("sha256").update(id).digest("hex").slice(0, 16)}`,
    operation,
    targets,
    ...language ? { language } : {}
  }));
}
function ciJobTargets(job) {
  const selection = job.consumer;
  const eligible = selection ? job.targets.filter((target) => eligibleConsumerTarget(selection, target)) : job.targets;
  const owner = selection ? eligible.map((target) => target.id).sort()[0] : void 0;
  if (selection && owner === void 0) throw new Error("Consumer job has no eligible target");
  return job.targets.map((target) => ({ target, consumer: target.id === owner ? selection : void 0 }));
}
function ciJobCacheSelection({ targets }) {
  const first = targets[0];
  return {
    paths: [...new Set(targets.map(({ path }) => path))],
    selections: targets.map(
      (target) => target.kind === "native" && target.toolchain ? { path: target.path, toolchain: target.toolchain } : { path: target.path }
    ),
    ...first?.kind === "compatibility" ? { runtime: first.runtime, version: first.version } : {}
  };
}
function assertOperationCoverage(targets, jobs) {
  const expected = targets.flatMap((target) => target.phases.map((phase) => JSON.stringify([target.id, phase])));
  const actual = jobs.flatMap(
    (job) => job.targets.flatMap(
      (target) => operationPhases(target, job.operation).map((phase) => JSON.stringify([target.id, phase]))
    )
  );
  const phases = new Set(expected);
  if (phases.size !== expected.length || actual.length !== expected.length || new Set(actual).size !== actual.length || actual.some((unit) => !phases.has(unit)))
    throw new Error("CI operations do not cover every configured target phase exactly once");
}
function readConsumerSelection(value) {
  const selection = record(value, "Invalid consumer selection");
  const language = (entry) => {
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
const mixedConsumerLanguages = [
  ["typescript", "go"],
  ["javascript", "typescript"],
  ["c", "cpp"]
];
function focusCIJobs(jobs, selected) {
  const available = new Map(selected.map((target) => [target.id, target]));
  return jobs.flatMap((job) => {
    const members = ciJobTargets(job).flatMap(({ target, consumer: consumer2 }) => {
      const current = available.get(target.id);
      if (!current || !operationPhases(current, job.operation).length) return [];
      return [{ target: current, consumer: consumer2 }];
    });
    if (!members.length) return [];
    const { consumer: original, ...rest } = job;
    const consumer = original && members.find((entry) => entry.consumer)?.consumer;
    return [{ ...rest, targets: members.map((entry) => entry.target), ...consumer ? { consumer } : {} }];
  });
}
function plannedCIJobs(targets, languages, starters) {
  const jobs = configuredCIJobs(targets, true, languages);
  assertOperationCoverage(targets, jobs);
  const counts = /* @__PURE__ */ new Map();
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
function assertConsumerPlan(jobs, starters) {
  const expected = planConsumerCoverage(jobs, starters);
  const artifacts = /* @__PURE__ */ new Set();
  for (const job of jobs) {
    if (artifacts.has(job.artifact)) throw new Error("Duplicate planned artifact " + job.artifact);
    artifacts.add(job.artifact);
    const assignment = expected.get(job.artifact);
    if (assignment?.kind !== job.consumer?.kind || assignment?.kind === "language" && (job.consumer?.kind !== "language" || assignment.language !== job.consumer.language) || assignment?.kind === "shared" && (job.consumer?.kind !== "shared" || assignment.remaining.join(",") !== job.consumer.remaining.join(",")))
      throw new Error("Wrong consumer coverage for " + job.artifact);
  }
}
function readCIPlan(plan) {
  const targets = readCITargets(plan.targets);
  if (!Array.isArray(plan.jobs)) throw new Error("Invalid planned CI jobs");
  const jobs = plan.jobs.map((job) => readPlannedJob(record(job, "Invalid planned CI job")));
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
function planConsumerCoverage(jobs, languages) {
  const selected = /* @__PURE__ */ new Map();
  if (!languages.length) return selected;
  const remaining = new Set(languages);
  if (remaining.size !== languages.length) throw new Error("Duplicate starter language in the CI registry");
  let shared;
  for (const job of jobs) {
    if (job.operation === "integration" /* Integration */ && job.targets.some((target) => target.path === ".")) {
      if (shared) throw new Error("Duplicate shared consumer coverage");
      shared = job;
    }
    if (!job.language || !languages.includes(job.language)) continue;
    if (job.operation !== "checks" /* Checks */) throw new Error("Consumer language must belong to a check job");
    if (!remaining.delete(job.language)) throw new Error(`Duplicate consumer coverage for ${job.language}`);
    selected.set(job.artifact, { kind: "language", language: job.language });
  }
  if (shared) selected.set(shared.artifact, { kind: "shared", remaining: [...remaining] });
  else if (remaining.size) throw new Error("Missing consumer coverage for " + [...remaining].join(", "));
  return selected;
}
function eligibleConsumerTarget(selection, target) {
  return target.kind === "native" && (selection.kind === "shared" ? target.path === "." && target.integration : target.path !== "." && !target.toolchain);
}
function consumerOperation(selection) {
  return selection.kind === "language" ? "checks" /* Checks */ : "integration" /* Integration */;
}
function languageConsumer(selection) {
  return selection?.kind === "language" ? selection.language : void 0;
}
function languageConsumerArgs(selection) {
  const language = languageConsumer(selection);
  return language ? ["--consumer-language", language] : [];
}
function consumerJourneys(selection, phase) {
  const languages = selection.kind === "language" ? [selection.language] : selection.remaining;
  const names = languages.flatMap((language) => [
    language + "-new-project",
    language + "-adoption",
    ...language === "kotlin" ? ["kotlin-gradle-starter"] : [],
    ...language === "java" && phase !== "check" ? ["java-runtime-distribution"] : []
  ]);
  if (selection.kind === "shared")
    names.push(...mixedConsumerLanguages.map((pair) => "mixed-" + pair.join("-")), "concurrent-gates-and-cancellation");
  return names;
}
function consumerScript(distribution, selection, candidate, output, fixture) {
  if (fixture && selection.kind !== "language") throw new Error("Only language journeys can split fixture phases");
  return [
    distribution + "/scripts/check-consumers.mts",
    ...consumerCommand(selection, candidate, output),
    ...fixture ? ["--fixture-directory", fixture.directory, "--fixture-phase", fixture.phase] : []
  ];
}
function consumerCommand(selection, artifacts, output) {
  if (!artifacts.trim()) throw new Error("Missing consumer package candidate");
  return [
    "--scenario-set",
    selection.kind,
    "--artifacts",
    artifacts,
    "--output",
    output,
    ...selection.kind === "language" ? ["--profiles-only", "--language", selection.language] : selection.remaining.flatMap((language) => ["--standalone-language", language])
  ];
}
export {
  CIOperation,
  assertConsumerPlan,
  assertOperationCoverage,
  ciJobCacheSelection,
  ciJobTargets,
  configuredCIJobs,
  consumerCommand,
  consumerJourneys,
  consumerOperation,
  consumerScript,
  eligibleConsumerTarget,
  focusCIJobs,
  languageConsumer,
  languageConsumerArgs,
  mixedConsumerLanguages,
  nativeCIJobs,
  operationPhases,
  planConsumerCoverage,
  plannedCIJobs,
  readCIOperation,
  readCIPlan,
  readConsumerSelection,
  readPlannedJob
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImNpLW9wZXJhdGlvbnMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGxhbmd1YWdlTGFiZWxzIH0gZnJvbSBcIi4uLy4uLy4uL2NvbmZpZ3VyYXRpb24vbGFuZ3VhZ2UtbGFiZWxzLm1qc1wiO1xuaW1wb3J0IHsgcmVjb3JkLCBzdHJpbmcsIHN0cmluZ3MgfSBmcm9tIFwiLi4vLi4vLi4vcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgdHlwZSB7IENJVGFyZ2V0IH0gZnJvbSBcIi4uL2NpLXRhcmdldHMuanNcIjtcbmltcG9ydCB7IHJlYWRDSVRhcmdldHMsIHR5cGUgQ0lQaGFzZSB9IGZyb20gXCIuL2NpLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuXG5leHBvcnQgZW51bSBDSU9wZXJhdGlvbiB7XG4gIENoZWNrcyA9IFwiY2hlY2tzXCIsXG4gIEludGVncmF0aW9uID0gXCJpbnRlZ3JhdGlvblwiLFxuICBSZWxlYXNlID0gXCJyZWxlYXNlXCIsXG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ0lPcGVyYXRpb24odmFsdWU6IHVua25vd24pOiBDSU9wZXJhdGlvbiB7XG4gIGZvciAoY29uc3Qgb3BlcmF0aW9uIG9mIE9iamVjdC52YWx1ZXMoQ0lPcGVyYXRpb24pKSBpZiAob3BlcmF0aW9uID09PSB2YWx1ZSkgcmV0dXJuIG9wZXJhdGlvbjtcbiAgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBDSSBvcGVyYXRpb25cIik7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ0lKb2Ige1xuICBpZDogc3RyaW5nO1xuICBhcnRpZmFjdDogc3RyaW5nO1xuICBsYWJlbDogc3RyaW5nO1xuICBvcGVyYXRpb246IENJT3BlcmF0aW9uO1xuICB0YXJnZXRzOiBDSVRhcmdldFtdO1xuICBsYW5ndWFnZT86IHN0cmluZztcbiAgY29uc3VtZXI/OiBDb25zdW1lclNlbGVjdGlvbjtcbn1cblxuLyoqIFRoZSBwbGFubmVyIGFuZCB0aGUgZGlzcGF0Y2hlZCBydW5uZXIgcmVhZCB0aGUgc2FtZSBvcGVyYXRpb24gY29udHJhY3QuICovXG5leHBvcnQgZnVuY3Rpb24gcmVhZFBsYW5uZWRKb2Ioam9iOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IENJSm9iIHtcbiAgY29uc3Qgb3BlcmF0aW9uID0gcmVhZENJT3BlcmF0aW9uKGpvYi5vcGVyYXRpb24pO1xuICBjb25zdCB0YXJnZXRzID0gcmVhZENJVGFyZ2V0cyhqb2IudGFyZ2V0cyk7XG4gIGNvbnN0IGNvbnN1bWVyID0gam9iLmNvbnN1bWVyID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiByZWFkQ29uc3VtZXJTZWxlY3Rpb24oam9iLmNvbnN1bWVyKTtcbiAgaWYgKFxuICAgIGNvbnN1bWVyICYmXG4gICAgKGNvbnN1bWVyT3BlcmF0aW9uKGNvbnN1bWVyKSAhPT0gb3BlcmF0aW9uIHx8XG4gICAgICAoY29uc3VtZXIua2luZCA9PT0gXCJsYW5ndWFnZVwiXG4gICAgICAgID8gY29uc3VtZXIubGFuZ3VhZ2UgIT09IGpvYi5sYW5ndWFnZSB8fCB0YXJnZXRzLnNvbWUoKHRhcmdldCkgPT4gIWVsaWdpYmxlQ29uc3VtZXJUYXJnZXQoY29uc3VtZXIsIHRhcmdldCkpXG4gICAgICAgIDogIXRhcmdldHMuc29tZSgodGFyZ2V0KSA9PiBlbGlnaWJsZUNvbnN1bWVyVGFyZ2V0KGNvbnN1bWVyLCB0YXJnZXQpKSkpXG4gIClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDb25zdW1lciB3b3JrIGRvZXMgbm90IGJlbG9uZyB0byB0aGUgcGxhbm5lZCBvcGVyYXRpb25cIik7XG4gIGlmICghdGFyZ2V0cy5sZW5ndGggfHwgdGFyZ2V0cy5zb21lKCh0YXJnZXQpID0+ICFvcGVyYXRpb25QaGFzZXModGFyZ2V0LCBvcGVyYXRpb24pLmxlbmd0aCkpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiUGxhbm5lZCBqb2IgaGFzIG5vIGFwcGxpY2FibGUgcGhhc2UgZm9yIG9uZSBvciBtb3JlIHRhcmdldHNcIik7XG4gIHJldHVybiB7XG4gICAgaWQ6IHN0cmluZyhqb2IuaWQsIFwiTWlzc2luZyBwbGFubmVkIGpvYiBpZGVudGl0eVwiKSxcbiAgICBhcnRpZmFjdDogc3RyaW5nKGpvYi5hcnRpZmFjdCwgXCJNaXNzaW5nIHBsYW5uZWQgam9iIElEXCIpLFxuICAgIGxhYmVsOiBzdHJpbmcoam9iLmxhYmVsLCBcIk1pc3NpbmcgcGxhbm5lZCBqb2IgbGFiZWxcIiksXG4gICAgb3BlcmF0aW9uLFxuICAgIHRhcmdldHMsXG4gICAgLi4uKGpvYi5sYW5ndWFnZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IGxhbmd1YWdlOiBzdHJpbmcoam9iLmxhbmd1YWdlLCBcIkludmFsaWQgcGxhbm5lZCBsYW5ndWFnZVwiKSB9KSxcbiAgICAuLi4oY29uc3VtZXIgPyB7IGNvbnN1bWVyIH0gOiB7fSksXG4gIH07XG59XG5cbmludGVyZmFjZSBPcGVyYXRpb25Hcm91cCB7XG4gIG9wZXJhdGlvbjogQ0lPcGVyYXRpb247XG4gIHRhcmdldHM6IENJVGFyZ2V0W107XG4gIGRldmVsb3BtZW50R3JvdXA/OiBzdHJpbmc7XG4gIGxhbmd1YWdlPzogc3RyaW5nO1xufVxuXG4vKiogU2NoZWR1bGUgY29tcGxldGUgY29uZmlndXJlZCBwcm9maWxlcyBhbmQgb3BlcmF0aW9ucyB3aXRob3V0IGNyZWF0aW5nIHByb2plY3Qgc2NvcGVzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG9wZXJhdGlvblBoYXNlcyh0YXJnZXQ6IENJVGFyZ2V0LCBvcGVyYXRpb246IENJT3BlcmF0aW9uKTogQ0lQaGFzZVtdIHtcbiAgcmV0dXJuIHRhcmdldC5waGFzZXMuZmlsdGVyKChwaGFzZSkgPT5cbiAgICBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkNoZWNrc1xuICAgICAgPyBwaGFzZSAhPT0gXCJpbnRlZ3JhdGlvblwiICYmIHBoYXNlICE9PSBcInJlbGVhc2VcIlxuICAgICAgOiBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkludGVncmF0aW9uXG4gICAgICAgID8gcGhhc2UgPT09IFwiaW50ZWdyYXRpb25cIlxuICAgICAgICA6IHBoYXNlID09PSBcInJlbGVhc2VcIixcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG5hdGl2ZUNJSm9icyhcbiAgdGFyZ2V0czogQ0lUYXJnZXRbXSxcbiAgb3M6IHN0cmluZyxcbiAgYXJjaGl0ZWN0dXJlOiBzdHJpbmcsXG4gIGxhbmd1YWdlcz86IFJlYWRvbmx5TWFwPHN0cmluZywgc3RyaW5nPixcbik6IENJSm9iW10ge1xuICBjb25zdCBzZWxlY3RlZCA9IHRhcmdldHMuZmlsdGVyKFxuICAgICh0YXJnZXQpID0+IHRhcmdldC5vcyA9PT0gb3MgJiYgdGFyZ2V0LmFyY2hpdGVjdHVyZSA9PT0gYXJjaGl0ZWN0dXJlICYmIHRhcmdldC5raW5kICE9PSBcImVudmlyb25tZW50XCIsXG4gICk7XG4gIGlmICghc2VsZWN0ZWQubGVuZ3RoIHx8IG5ldyBTZXQoc2VsZWN0ZWQubWFwKCh0YXJnZXQpID0+IHRhcmdldC5pZCkpLnNpemUgIT09IHNlbGVjdGVkLmxlbmd0aClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJOYXRpdmUgQ0kgcmVxdWlyZXMgYSBub25lbXB0eSBjYXRhbG9nIG9mIHVuaXF1ZSB0YXJnZXRzXCIpO1xuICByZXR1cm4gY29uZmlndXJlZENJSm9icyhzZWxlY3RlZCwgdHJ1ZSwgbGFuZ3VhZ2VzKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbmZpZ3VyZWRDSUpvYnMoXG4gIHNlbGVjdGVkOiBDSVRhcmdldFtdLFxuICBzcGxpdERldmVsb3BtZW50Q2hlY2tzID0gZmFsc2UsXG4gIGxhbmd1YWdlcz86IFJlYWRvbmx5TWFwPHN0cmluZywgc3RyaW5nPixcbik6IENJSm9iW10ge1xuICBpZiAoIXNlbGVjdGVkLmxlbmd0aCB8fCBuZXcgU2V0KHNlbGVjdGVkLm1hcCgodGFyZ2V0KSA9PiB0YXJnZXQuaWQpKS5zaXplICE9PSBzZWxlY3RlZC5sZW5ndGgpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ0kgb3BlcmF0aW9ucyByZXF1aXJlIHVuaXF1ZSBjb25maWd1cmVkIHRhcmdldHNcIik7XG4gIGNvbnN0IGdyb3VwcyA9IG5ldyBNYXA8c3RyaW5nLCBPcGVyYXRpb25Hcm91cD4oKTtcbiAgZm9yIChjb25zdCB0YXJnZXQgb2Ygc2VsZWN0ZWQpIHtcbiAgICBmb3IgKGNvbnN0IG9wZXJhdGlvbiBvZiBPYmplY3QudmFsdWVzKENJT3BlcmF0aW9uKSkge1xuICAgICAgaWYgKCFvcGVyYXRpb25QaGFzZXModGFyZ2V0LCBvcGVyYXRpb24pLmxlbmd0aCkgY29udGludWU7XG4gICAgICBjb25zdCBkZXZlbG9wbWVudCA9XG4gICAgICAgIHNwbGl0RGV2ZWxvcG1lbnRDaGVja3MgJiYgb3BlcmF0aW9uID09PSBDSU9wZXJhdGlvbi5DaGVja3MgJiYgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiYgIXRhcmdldC50b29sY2hhaW47XG4gICAgICBjb25zdCBsYW5ndWFnZSA9IGRldmVsb3BtZW50ICYmIHRhcmdldC5wYXRoICE9PSBcIi5cIiA/IGxhbmd1YWdlcz8uZ2V0KHRhcmdldC5wYXRoKSA6IHVuZGVmaW5lZDtcbiAgICAgIGNvbnN0IGRldmVsb3BtZW50R3JvdXAgPSBkZXZlbG9wbWVudFxuICAgICAgICA/IHRhcmdldC5wYXRoID09PSBcIi5cIlxuICAgICAgICAgID8gXCJhcHBsaWNhdGlvblwiXG4gICAgICAgICAgOiAobGFuZ3VhZ2UgPz8gXCJleGFtcGxlc1wiKVxuICAgICAgICA6IHVuZGVmaW5lZDtcbiAgICAgIGNvbnN0IHNlbGVjdGlvbiA9XG4gICAgICAgIG9wZXJhdGlvbiAhPT0gQ0lPcGVyYXRpb24uQ2hlY2tzXG4gICAgICAgICAgPyBvcGVyYXRpb25cbiAgICAgICAgICA6IHRhcmdldC5raW5kID09PSBcImVudmlyb25tZW50XCJcbiAgICAgICAgICAgID8gSlNPTi5zdHJpbmdpZnkoW29wZXJhdGlvbiwgdGFyZ2V0LmVudmlyb25tZW50XSlcbiAgICAgICAgICAgIDogdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCJcbiAgICAgICAgICAgICAgPyBKU09OLnN0cmluZ2lmeShbb3BlcmF0aW9uLCB0YXJnZXQudG9vbGNoYWluID8/IG51bGwsIC4uLihkZXZlbG9wbWVudEdyb3VwID8gW2RldmVsb3BtZW50R3JvdXBdIDogW10pXSlcbiAgICAgICAgICAgICAgOiBKU09OLnN0cmluZ2lmeShbb3BlcmF0aW9uLCB0YXJnZXQucnVudGltZSwgdGFyZ2V0LnZlcnNpb24sIHRhcmdldC5yb2xlc10pO1xuICAgICAgY29uc3QgZ3JvdXAgPSBncm91cHMuZ2V0KHNlbGVjdGlvbikgPz8ge1xuICAgICAgICBvcGVyYXRpb24sXG4gICAgICAgIHRhcmdldHM6IFtdLFxuICAgICAgICAuLi4oZGV2ZWxvcG1lbnRHcm91cCA/IHsgZGV2ZWxvcG1lbnRHcm91cCB9IDoge30pLFxuICAgICAgICAuLi4obGFuZ3VhZ2UgPyB7IGxhbmd1YWdlIH0gOiB7fSksXG4gICAgICB9O1xuICAgICAgZ3JvdXAudGFyZ2V0cy5wdXNoKHRhcmdldCk7XG4gICAgICBncm91cHMuc2V0KHNlbGVjdGlvbiwgZ3JvdXApO1xuICAgIH1cbiAgfVxuICByZXR1cm4gWy4uLmdyb3Vwc10ubWFwKChbaWQsIHsgb3BlcmF0aW9uLCB0YXJnZXRzLCBkZXZlbG9wbWVudEdyb3VwLCBsYW5ndWFnZSB9XSkgPT4gKHtcbiAgICBpZCxcbiAgICBsYWJlbDpcbiAgICAgIG9wZXJhdGlvbiA9PT0gQ0lPcGVyYXRpb24uSW50ZWdyYXRpb25cbiAgICAgICAgPyBcIkNvbnN1bWVyIGludGVncmF0aW9uXCJcbiAgICAgICAgOiBvcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLlJlbGVhc2VcbiAgICAgICAgICA/IFwiUmVsZWFzZSB2ZXJpZmljYXRpb25cIlxuICAgICAgICAgIDogdGFyZ2V0c1swXT8ua2luZCA9PT0gXCJjb21wYXRpYmlsaXR5XCJcbiAgICAgICAgICAgID8gYENoZWNrcyAvICR7dGFyZ2V0c1swXS5ydW50aW1lfSAke3RhcmdldHNbMF0udmVyc2lvbn1gXG4gICAgICAgICAgICA6IGBDaGVja3MgLyAke2xhbmd1YWdlID8gKGxhbmd1YWdlTGFiZWxzW2xhbmd1YWdlXSA/PyBsYW5ndWFnZSkgOiAoZGV2ZWxvcG1lbnRHcm91cCA/PyAodGFyZ2V0c1swXT8ua2luZCA9PT0gXCJuYXRpdmVcIiA/ICh0YXJnZXRzWzBdLnRvb2xjaGFpbiA/PyBcImRldmVsb3BtZW50IHBpbnNcIikgOiBcImNvbmZpZ3VyZWQgcHJvZmlsZVwiKSl9YCxcbiAgICBhcnRpZmFjdDogYCR7b3BlcmF0aW9ufS0ke2NyZWF0ZUhhc2goXCJzaGEyNTZcIikudXBkYXRlKGlkKS5kaWdlc3QoXCJoZXhcIikuc2xpY2UoMCwgMTYpfWAsXG4gICAgb3BlcmF0aW9uLFxuICAgIHRhcmdldHMsXG4gICAgLi4uKGxhbmd1YWdlID8geyBsYW5ndWFnZSB9IDoge30pLFxuICB9KSk7XG59XG5cbi8qKiBBIGxhbmd1YWdlIGpvdXJuZXkgcnVucyBvbmNlIGV2ZW4gd2hlbiBzZXZlcmFsIHJvb3RzIHNoYXJlIGEgam9iLlxuICogU2VsZWN0IGJ5IHN0YWJsZSB0YXJnZXQgSUQgYmVmb3JlIGFkbWlzc2lvbjsgZXhlY3V0aW9uIG9yZGVyIG11c3Qgbm90IHRyYW5zZmVyIG93bmVyc2hpcC4gKi9cbmV4cG9ydCBmdW5jdGlvbiBjaUpvYlRhcmdldHMoam9iOiBQaWNrPENJSm9iLCBcImNvbnN1bWVyXCIgfCBcInRhcmdldHNcIj4pIHtcbiAgY29uc3Qgc2VsZWN0aW9uID0gam9iLmNvbnN1bWVyO1xuICBjb25zdCBlbGlnaWJsZSA9IHNlbGVjdGlvbiA/IGpvYi50YXJnZXRzLmZpbHRlcigodGFyZ2V0KSA9PiBlbGlnaWJsZUNvbnN1bWVyVGFyZ2V0KHNlbGVjdGlvbiwgdGFyZ2V0KSkgOiBqb2IudGFyZ2V0cztcbiAgY29uc3Qgb3duZXIgPSBzZWxlY3Rpb24gPyBlbGlnaWJsZS5tYXAoKHRhcmdldCkgPT4gdGFyZ2V0LmlkKS5zb3J0KClbMF0gOiB1bmRlZmluZWQ7XG4gIGlmIChzZWxlY3Rpb24gJiYgb3duZXIgPT09IHVuZGVmaW5lZCkgdGhyb3cgbmV3IEVycm9yKFwiQ29uc3VtZXIgam9iIGhhcyBubyBlbGlnaWJsZSB0YXJnZXRcIik7XG4gIHJldHVybiBqb2IudGFyZ2V0cy5tYXAoKHRhcmdldCkgPT4gKHsgdGFyZ2V0LCBjb25zdW1lcjogdGFyZ2V0LmlkID09PSBvd25lciA/IHNlbGVjdGlvbiA6IHVuZGVmaW5lZCB9KSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjaUpvYkNhY2hlU2VsZWN0aW9uKHsgdGFyZ2V0cyB9OiBQaWNrPENJSm9iLCBcInRhcmdldHNcIj4pIHtcbiAgY29uc3QgZmlyc3QgPSB0YXJnZXRzWzBdO1xuICByZXR1cm4ge1xuICAgIHBhdGhzOiBbLi4ubmV3IFNldCh0YXJnZXRzLm1hcCgoeyBwYXRoIH0pID0+IHBhdGgpKV0sXG4gICAgc2VsZWN0aW9uczogdGFyZ2V0cy5tYXAoKHRhcmdldCkgPT5cbiAgICAgIHRhcmdldC5raW5kID09PSBcIm5hdGl2ZVwiICYmIHRhcmdldC50b29sY2hhaW5cbiAgICAgICAgPyB7IHBhdGg6IHRhcmdldC5wYXRoLCB0b29sY2hhaW46IHRhcmdldC50b29sY2hhaW4gfVxuICAgICAgICA6IHsgcGF0aDogdGFyZ2V0LnBhdGggfSxcbiAgICApLFxuICAgIC4uLihmaXJzdD8ua2luZCA9PT0gXCJjb21wYXRpYmlsaXR5XCIgPyB7IHJ1bnRpbWU6IGZpcnN0LnJ1bnRpbWUsIHZlcnNpb246IGZpcnN0LnZlcnNpb24gfSA6IHt9KSxcbiAgfTtcbn1cblxuLyoqIEV2ZXJ5IGNvbmZpZ3VyZWQgcGhhc2UgaGFzIGV4YWN0bHkgb25lIG93bmVyOyBtaXNzaW5nIGFuZCBkdXBsaWNhdGUgd29yayBib3RoIGZhaWwuICovXG5leHBvcnQgZnVuY3Rpb24gYXNzZXJ0T3BlcmF0aW9uQ292ZXJhZ2UodGFyZ2V0czogQ0lUYXJnZXRbXSwgam9iczogUGljazxDSUpvYiwgXCJ0YXJnZXRzXCIgfCBcIm9wZXJhdGlvblwiPltdKTogdm9pZCB7XG4gIGNvbnN0IGV4cGVjdGVkID0gdGFyZ2V0cy5mbGF0TWFwKCh0YXJnZXQpID0+IHRhcmdldC5waGFzZXMubWFwKChwaGFzZSkgPT4gSlNPTi5zdHJpbmdpZnkoW3RhcmdldC5pZCwgcGhhc2VdKSkpO1xuICBjb25zdCBhY3R1YWwgPSBqb2JzLmZsYXRNYXAoKGpvYikgPT5cbiAgICBqb2IudGFyZ2V0cy5mbGF0TWFwKCh0YXJnZXQpID0+XG4gICAgICBvcGVyYXRpb25QaGFzZXModGFyZ2V0LCBqb2Iub3BlcmF0aW9uKS5tYXAoKHBoYXNlKSA9PiBKU09OLnN0cmluZ2lmeShbdGFyZ2V0LmlkLCBwaGFzZV0pKSxcbiAgICApLFxuICApO1xuICBjb25zdCBwaGFzZXMgPSBuZXcgU2V0KGV4cGVjdGVkKTtcbiAgaWYgKFxuICAgIHBoYXNlcy5zaXplICE9PSBleHBlY3RlZC5sZW5ndGggfHxcbiAgICBhY3R1YWwubGVuZ3RoICE9PSBleHBlY3RlZC5sZW5ndGggfHxcbiAgICBuZXcgU2V0KGFjdHVhbCkuc2l6ZSAhPT0gYWN0dWFsLmxlbmd0aCB8fFxuICAgIGFjdHVhbC5zb21lKCh1bml0KSA9PiAhcGhhc2VzLmhhcyh1bml0KSlcbiAgKVxuICAgIHRocm93IG5ldyBFcnJvcihcIkNJIG9wZXJhdGlvbnMgZG8gbm90IGNvdmVyIGV2ZXJ5IGNvbmZpZ3VyZWQgdGFyZ2V0IHBoYXNlIGV4YWN0bHkgb25jZVwiKTtcbn1cblxuZXhwb3J0IHR5cGUgQ29uc3VtZXJTZWxlY3Rpb24gPSB7IGtpbmQ6IFwibGFuZ3VhZ2VcIjsgbGFuZ3VhZ2U6IHN0cmluZyB9IHwgeyBraW5kOiBcInNoYXJlZFwiOyByZW1haW5pbmc6IHN0cmluZ1tdIH07XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkQ29uc3VtZXJTZWxlY3Rpb24odmFsdWU6IHVua25vd24pOiBDb25zdW1lclNlbGVjdGlvbiB7XG4gIGNvbnN0IHNlbGVjdGlvbiA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIGNvbnN1bWVyIHNlbGVjdGlvblwiKTtcbiAgY29uc3QgbGFuZ3VhZ2UgPSAoZW50cnk6IHVua25vd24pID0+IHtcbiAgICBjb25zdCBpZCA9IHN0cmluZyhlbnRyeSwgXCJNaXNzaW5nIGNvbnN1bWVyIGxhbmd1YWdlXCIpO1xuICAgIGlmICghL15bYS16XVthLXowLTktXSokLy50ZXN0KGlkKSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBjb25zdW1lciBsYW5ndWFnZSBpZGVudGlmaWVyXCIpO1xuICAgIHJldHVybiBpZDtcbiAgfTtcbiAgaWYgKHNlbGVjdGlvbi5raW5kID09PSBcImxhbmd1YWdlXCIgJiYgT2JqZWN0LmtleXMoc2VsZWN0aW9uKS5sZW5ndGggPT09IDIpXG4gICAgcmV0dXJuIHsga2luZDogc2VsZWN0aW9uLmtpbmQsIGxhbmd1YWdlOiBsYW5ndWFnZShzZWxlY3Rpb24ubGFuZ3VhZ2UpIH07XG4gIGlmIChzZWxlY3Rpb24ua2luZCA9PT0gXCJzaGFyZWRcIiAmJiBPYmplY3Qua2V5cyhzZWxlY3Rpb24pLmxlbmd0aCA9PT0gMikge1xuICAgIGNvbnN0IHJlbWFpbmluZyA9IHN0cmluZ3Moc2VsZWN0aW9uLnJlbWFpbmluZywgXCJNaXNzaW5nIHN0YW5kYWxvbmUgY29uc3VtZXIgbGFuZ3VhZ2VzXCIpLm1hcChsYW5ndWFnZSk7XG4gICAgaWYgKHJlbWFpbmluZy5sZW5ndGggIT09IG5ldyBTZXQocmVtYWluaW5nKS5zaXplKSB0aHJvdyBuZXcgRXJyb3IoXCJEdXBsaWNhdGUgc3RhbmRhbG9uZSBjb25zdW1lciBsYW5ndWFnZVwiKTtcbiAgICByZXR1cm4geyBraW5kOiBzZWxlY3Rpb24ua2luZCwgcmVtYWluaW5nIH07XG4gIH1cbiAgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBjb25zdW1lciBzZWxlY3Rpb25cIik7XG59XG5cbmV4cG9ydCBjb25zdCBtaXhlZENvbnN1bWVyTGFuZ3VhZ2VzID0gW1xuICBbXCJ0eXBlc2NyaXB0XCIsIFwiZ29cIl0sXG4gIFtcImphdmFzY3JpcHRcIiwgXCJ0eXBlc2NyaXB0XCJdLFxuICBbXCJjXCIsIFwiY3BwXCJdLFxuXSBhcyBjb25zdDtcblxuLyoqIEZvY3VzIG5hcnJvd3MgYW4gZXhpc3RpbmcgcGxhdGZvcm0gYWxsb2NhdGlvbi4gTmV2ZXIgbGV0IGEgbWlzc2luZ1xuICogbGFuZ3VhZ2Ugam9iIHNpbGVudGx5IG1vdmUgaXRzIGludGVncmF0aW9uIHdvcmsgdG8gYSBkaWZmZXJlbnQgam9iLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGZvY3VzQ0lKb2JzKGpvYnM6IHJlYWRvbmx5IENJSm9iW10sIHNlbGVjdGVkOiByZWFkb25seSBDSVRhcmdldFtdKTogQ0lKb2JbXSB7XG4gIGNvbnN0IGF2YWlsYWJsZSA9IG5ldyBNYXAoc2VsZWN0ZWQubWFwKCh0YXJnZXQpID0+IFt0YXJnZXQuaWQsIHRhcmdldF0pKTtcbiAgcmV0dXJuIGpvYnMuZmxhdE1hcCgoam9iKSA9PiB7XG4gICAgY29uc3QgbWVtYmVycyA9IGNpSm9iVGFyZ2V0cyhqb2IpLmZsYXRNYXAoKHsgdGFyZ2V0LCBjb25zdW1lciB9KSA9PiB7XG4gICAgICBjb25zdCBjdXJyZW50ID0gYXZhaWxhYmxlLmdldCh0YXJnZXQuaWQpO1xuICAgICAgaWYgKCFjdXJyZW50IHx8ICFvcGVyYXRpb25QaGFzZXMoY3VycmVudCwgam9iLm9wZXJhdGlvbikubGVuZ3RoKSByZXR1cm4gW107XG4gICAgICByZXR1cm4gW3sgdGFyZ2V0OiBjdXJyZW50LCBjb25zdW1lciB9XTtcbiAgICB9KTtcbiAgICBpZiAoIW1lbWJlcnMubGVuZ3RoKSByZXR1cm4gW107XG4gICAgY29uc3QgeyBjb25zdW1lcjogb3JpZ2luYWwsIC4uLnJlc3QgfSA9IGpvYjtcbiAgICBjb25zdCBjb25zdW1lciA9IG9yaWdpbmFsICYmIG1lbWJlcnMuZmluZCgoZW50cnkpID0+IGVudHJ5LmNvbnN1bWVyKT8uY29uc3VtZXI7XG4gICAgcmV0dXJuIFt7IC4uLnJlc3QsIHRhcmdldHM6IG1lbWJlcnMubWFwKChlbnRyeSkgPT4gZW50cnkudGFyZ2V0KSwgLi4uKGNvbnN1bWVyID8geyBjb25zdW1lciB9IDoge30pIH1dO1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHBsYW5uZWRDSUpvYnMoXG4gIHRhcmdldHM6IENJVGFyZ2V0W10sXG4gIGxhbmd1YWdlczogUmVhZG9ubHlNYXA8c3RyaW5nLCBzdHJpbmc+LFxuICBzdGFydGVyczogcmVhZG9ubHkgc3RyaW5nW10sXG4pOiBDSUpvYltdIHtcbiAgY29uc3Qgam9icyA9IGNvbmZpZ3VyZWRDSUpvYnModGFyZ2V0cywgdHJ1ZSwgbGFuZ3VhZ2VzKTtcbiAgYXNzZXJ0T3BlcmF0aW9uQ292ZXJhZ2UodGFyZ2V0cywgam9icyk7XG4gIGNvbnN0IGNvdW50cyA9IG5ldyBNYXA8c3RyaW5nLCBudW1iZXI+KCk7XG4gIGZvciAoY29uc3QgeyBsYWJlbCB9IG9mIGpvYnMpIGNvdW50cy5zZXQobGFiZWwsIChjb3VudHMuZ2V0KGxhYmVsKSA/PyAwKSArIDEpO1xuICBmb3IgKGNvbnN0IGpvYiBvZiBqb2JzKSBpZiAoY291bnRzLmdldChqb2IubGFiZWwpICE9PSAxKSBqb2IubGFiZWwgKz0gXCIgLyBcIiArIGpvYi5hcnRpZmFjdDtcbiAgY29uc3QgY29uc3VtZXJzID0gcGxhbkNvbnN1bWVyQ292ZXJhZ2Uoam9icywgc3RhcnRlcnMpO1xuICBjb25zdCBwbGFubmVkID0gam9icy5tYXAoKGpvYikgPT4ge1xuICAgIGNvbnN0IGNvbnN1bWVyID0gY29uc3VtZXJzLmdldChqb2IuYXJ0aWZhY3QpO1xuICAgIHJldHVybiBjb25zdW1lciA/IHsgLi4uam9iLCBjb25zdW1lciB9IDogam9iO1xuICB9KTtcbiAgYXNzZXJ0Q29uc3VtZXJQbGFuKHBsYW5uZWQsIHN0YXJ0ZXJzKTtcbiAgcmV0dXJuIHBsYW5uZWQ7XG59XG5cbi8vIENoZWNrIHRoZSBmdWxsIGRpc3BhdGNoIGJlZm9yZSBmb2N1c2luZy4gRWFjaCBsYW5ndWFnZSBvd25zIGl0cyBqb3VybmV5cyBvbmNlO1xuLy8gc2hhcmVkIHNjZW5hcmlvcyBhcmUgbWFuZGF0b3J5IHdoZW5ldmVyIHRoZSBwbGF0Zm9ybSBpbmNsdWRlcyBpbnRlZ3JhdGlvbi5cbmV4cG9ydCBmdW5jdGlvbiBhc3NlcnRDb25zdW1lclBsYW4oam9iczogcmVhZG9ubHkgQ0lKb2JbXSwgc3RhcnRlcnM6IHJlYWRvbmx5IHN0cmluZ1tdKSB7XG4gIGNvbnN0IGV4cGVjdGVkID0gcGxhbkNvbnN1bWVyQ292ZXJhZ2Uoam9icywgc3RhcnRlcnMpO1xuICBjb25zdCBhcnRpZmFjdHMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBqb2Igb2Ygam9icykge1xuICAgIGlmIChhcnRpZmFjdHMuaGFzKGpvYi5hcnRpZmFjdCkpIHRocm93IG5ldyBFcnJvcihcIkR1cGxpY2F0ZSBwbGFubmVkIGFydGlmYWN0IFwiICsgam9iLmFydGlmYWN0KTtcbiAgICBhcnRpZmFjdHMuYWRkKGpvYi5hcnRpZmFjdCk7XG4gICAgY29uc3QgYXNzaWdubWVudCA9IGV4cGVjdGVkLmdldChqb2IuYXJ0aWZhY3QpO1xuICAgIGlmIChcbiAgICAgIGFzc2lnbm1lbnQ/LmtpbmQgIT09IGpvYi5jb25zdW1lcj8ua2luZCB8fFxuICAgICAgKGFzc2lnbm1lbnQ/LmtpbmQgPT09IFwibGFuZ3VhZ2VcIiAmJlxuICAgICAgICAoam9iLmNvbnN1bWVyPy5raW5kICE9PSBcImxhbmd1YWdlXCIgfHwgYXNzaWdubWVudC5sYW5ndWFnZSAhPT0gam9iLmNvbnN1bWVyLmxhbmd1YWdlKSkgfHxcbiAgICAgIChhc3NpZ25tZW50Py5raW5kID09PSBcInNoYXJlZFwiICYmXG4gICAgICAgIChqb2IuY29uc3VtZXI/LmtpbmQgIT09IFwic2hhcmVkXCIgfHwgYXNzaWdubWVudC5yZW1haW5pbmcuam9pbihcIixcIikgIT09IGpvYi5jb25zdW1lci5yZW1haW5pbmcuam9pbihcIixcIikpKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIldyb25nIGNvbnN1bWVyIGNvdmVyYWdlIGZvciBcIiArIGpvYi5hcnRpZmFjdCk7XG4gIH1cbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJlYWRDSVBsYW4ocGxhbjogUmVjb3JkPHN0cmluZywgdW5rbm93bj4pIHtcbiAgY29uc3QgdGFyZ2V0cyA9IHJlYWRDSVRhcmdldHMocGxhbi50YXJnZXRzKTtcbiAgaWYgKCFBcnJheS5pc0FycmF5KHBsYW4uam9icykpIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgcGxhbm5lZCBDSSBqb2JzXCIpO1xuICBjb25zdCBqb2JzID0gcGxhbi5qb2JzLm1hcCgoam9iOiB1bmtub3duKSA9PiByZWFkUGxhbm5lZEpvYihyZWNvcmQoam9iLCBcIkludmFsaWQgcGxhbm5lZCBDSSBqb2JcIikpKTtcbiAgY29uc3QgcmVnaXN0cnkgPSBuZXcgTWFwKHRhcmdldHMubWFwKCh0YXJnZXQpID0+IFt0YXJnZXQuaWQsIHRhcmdldF0pKTtcbiAgZm9yIChjb25zdCBqb2Igb2Ygam9icykge1xuICAgIGZvciAoY29uc3QgdGFyZ2V0IG9mIGpvYi50YXJnZXRzKSB7XG4gICAgICBpZiAoSlNPTi5zdHJpbmdpZnkodGFyZ2V0KSAhPT0gSlNPTi5zdHJpbmdpZnkocmVnaXN0cnkuZ2V0KHRhcmdldC5pZCkpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJEaXNwYXRjaGVkIENJIHRhcmdldCBkaWZmZXJzIGZyb20gdGhlIGNhdGFsb2c6IFwiICsgdGFyZ2V0LmlkKTtcbiAgICB9XG4gIH1cbiAgYXNzZXJ0T3BlcmF0aW9uQ292ZXJhZ2UodGFyZ2V0cywgam9icyk7XG4gIGNvbnN0IHN0YXJ0ZXJzID0gc3RyaW5ncyhwbGFuLnN0YXJ0ZXJzLCBcIk1pc3NpbmcgQ0kgc3RhcnRlciByZWdpc3RyeVwiKTtcbiAgYXNzZXJ0Q29uc3VtZXJQbGFuKGpvYnMsIHN0YXJ0ZXJzKTtcbiAgcmV0dXJuIHsgdGFyZ2V0cywgam9icywgc3RhcnRlcnMgfTtcbn1cblxuLyoqIFRyYW5zZmVyIHRoZSBzdGFuZGFsb25lIGpvdXJuZXlzIGNvdmVyZWQgYnkgbGFuZ3VhZ2Ugam9icywga2VlcGluZyBhbGwgb3RoZXJzIGluIHRoZSBpbnRlZ3JhdGlvbiBqb2IuICovXG5leHBvcnQgZnVuY3Rpb24gcGxhbkNvbnN1bWVyQ292ZXJhZ2UoXG4gIGpvYnM6IHJlYWRvbmx5IENJSm9iW10sXG4gIGxhbmd1YWdlczogcmVhZG9ubHkgc3RyaW5nW10sXG4pOiBNYXA8c3RyaW5nLCBDb25zdW1lclNlbGVjdGlvbj4ge1xuICBjb25zdCBzZWxlY3RlZCA9IG5ldyBNYXA8c3RyaW5nLCBDb25zdW1lclNlbGVjdGlvbj4oKTtcbiAgaWYgKCFsYW5ndWFnZXMubGVuZ3RoKSByZXR1cm4gc2VsZWN0ZWQ7XG4gIGNvbnN0IHJlbWFpbmluZyA9IG5ldyBTZXQobGFuZ3VhZ2VzKTtcbiAgaWYgKHJlbWFpbmluZy5zaXplICE9PSBsYW5ndWFnZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJEdXBsaWNhdGUgc3RhcnRlciBsYW5ndWFnZSBpbiB0aGUgQ0kgcmVnaXN0cnlcIik7XG4gIGxldCBzaGFyZWQ6IENJSm9iIHwgdW5kZWZpbmVkO1xuICBmb3IgKGNvbnN0IGpvYiBvZiBqb2JzKSB7XG4gICAgaWYgKGpvYi5vcGVyYXRpb24gPT09IENJT3BlcmF0aW9uLkludGVncmF0aW9uICYmIGpvYi50YXJnZXRzLnNvbWUoKHRhcmdldCkgPT4gdGFyZ2V0LnBhdGggPT09IFwiLlwiKSkge1xuICAgICAgaWYgKHNoYXJlZCkgdGhyb3cgbmV3IEVycm9yKFwiRHVwbGljYXRlIHNoYXJlZCBjb25zdW1lciBjb3ZlcmFnZVwiKTtcbiAgICAgIHNoYXJlZCA9IGpvYjtcbiAgICB9XG4gICAgaWYgKCFqb2IubGFuZ3VhZ2UgfHwgIWxhbmd1YWdlcy5pbmNsdWRlcyhqb2IubGFuZ3VhZ2UpKSBjb250aW51ZTtcbiAgICBpZiAoam9iLm9wZXJhdGlvbiAhPT0gQ0lPcGVyYXRpb24uQ2hlY2tzKSB0aHJvdyBuZXcgRXJyb3IoXCJDb25zdW1lciBsYW5ndWFnZSBtdXN0IGJlbG9uZyB0byBhIGNoZWNrIGpvYlwiKTtcbiAgICBpZiAoIXJlbWFpbmluZy5kZWxldGUoam9iLmxhbmd1YWdlKSkgdGhyb3cgbmV3IEVycm9yKGBEdXBsaWNhdGUgY29uc3VtZXIgY292ZXJhZ2UgZm9yICR7am9iLmxhbmd1YWdlfWApO1xuICAgIHNlbGVjdGVkLnNldChqb2IuYXJ0aWZhY3QsIHsga2luZDogXCJsYW5ndWFnZVwiLCBsYW5ndWFnZTogam9iLmxhbmd1YWdlIH0pO1xuICB9XG4gIGlmIChzaGFyZWQpIHNlbGVjdGVkLnNldChzaGFyZWQuYXJ0aWZhY3QsIHsga2luZDogXCJzaGFyZWRcIiwgcmVtYWluaW5nOiBbLi4ucmVtYWluaW5nXSB9KTtcbiAgZWxzZSBpZiAocmVtYWluaW5nLnNpemUpIHRocm93IG5ldyBFcnJvcihcIk1pc3NpbmcgY29uc3VtZXIgY292ZXJhZ2UgZm9yIFwiICsgWy4uLnJlbWFpbmluZ10uam9pbihcIiwgXCIpKTtcbiAgcmV0dXJuIHNlbGVjdGVkO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZWxpZ2libGVDb25zdW1lclRhcmdldChzZWxlY3Rpb246IENvbnN1bWVyU2VsZWN0aW9uLCB0YXJnZXQ6IENJVGFyZ2V0KSB7XG4gIHJldHVybiAoXG4gICAgdGFyZ2V0LmtpbmQgPT09IFwibmF0aXZlXCIgJiZcbiAgICAoc2VsZWN0aW9uLmtpbmQgPT09IFwic2hhcmVkXCIgPyB0YXJnZXQucGF0aCA9PT0gXCIuXCIgJiYgdGFyZ2V0LmludGVncmF0aW9uIDogdGFyZ2V0LnBhdGggIT09IFwiLlwiICYmICF0YXJnZXQudG9vbGNoYWluKVxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29uc3VtZXJPcGVyYXRpb24oc2VsZWN0aW9uOiBDb25zdW1lclNlbGVjdGlvbikge1xuICByZXR1cm4gc2VsZWN0aW9uLmtpbmQgPT09IFwibGFuZ3VhZ2VcIiA/IENJT3BlcmF0aW9uLkNoZWNrcyA6IENJT3BlcmF0aW9uLkludGVncmF0aW9uO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbGFuZ3VhZ2VDb25zdW1lcihzZWxlY3Rpb246IENvbnN1bWVyU2VsZWN0aW9uIHwgdW5kZWZpbmVkKSB7XG4gIHJldHVybiBzZWxlY3Rpb24/LmtpbmQgPT09IFwibGFuZ3VhZ2VcIiA/IHNlbGVjdGlvbi5sYW5ndWFnZSA6IHVuZGVmaW5lZDtcbn1cbmV4cG9ydCBmdW5jdGlvbiBsYW5ndWFnZUNvbnN1bWVyQXJncyhzZWxlY3Rpb246IENvbnN1bWVyU2VsZWN0aW9uIHwgdW5kZWZpbmVkKSB7XG4gIGNvbnN0IGxhbmd1YWdlID0gbGFuZ3VhZ2VDb25zdW1lcihzZWxlY3Rpb24pO1xuICByZXR1cm4gbGFuZ3VhZ2UgPyBbXCItLWNvbnN1bWVyLWxhbmd1YWdlXCIsIGxhbmd1YWdlXSA6IFtdO1xufVxuXG4vKiogU3RhYmxlIGNhc2UgbmFtZXMgYXJlIHRoZSBjb250cmFjdCBiZXR3ZWVuIHBsYW5uaW5nLCBleGVjdXRpb24gYW5kIHF1YWxpZmljYXRpb24uICovXG5leHBvcnQgZnVuY3Rpb24gY29uc3VtZXJKb3VybmV5cyhzZWxlY3Rpb246IENvbnN1bWVyU2VsZWN0aW9uLCBwaGFzZT86IFwicHJlcGFyZVwiIHwgXCJjaGVja1wiKSB7XG4gIGNvbnN0IGxhbmd1YWdlcyA9IHNlbGVjdGlvbi5raW5kID09PSBcImxhbmd1YWdlXCIgPyBbc2VsZWN0aW9uLmxhbmd1YWdlXSA6IHNlbGVjdGlvbi5yZW1haW5pbmc7XG4gIGNvbnN0IG5hbWVzID0gbGFuZ3VhZ2VzLmZsYXRNYXAoKGxhbmd1YWdlKSA9PiBbXG4gICAgbGFuZ3VhZ2UgKyBcIi1uZXctcHJvamVjdFwiLFxuICAgIGxhbmd1YWdlICsgXCItYWRvcHRpb25cIixcbiAgICAuLi4obGFuZ3VhZ2UgPT09IFwia290bGluXCIgPyBbXCJrb3RsaW4tZ3JhZGxlLXN0YXJ0ZXJcIl0gOiBbXSksXG4gICAgLi4uKGxhbmd1YWdlID09PSBcImphdmFcIiAmJiBwaGFzZSAhPT0gXCJjaGVja1wiID8gW1wiamF2YS1ydW50aW1lLWRpc3RyaWJ1dGlvblwiXSA6IFtdKSxcbiAgXSk7XG4gIGlmIChzZWxlY3Rpb24ua2luZCA9PT0gXCJzaGFyZWRcIilcbiAgICBuYW1lcy5wdXNoKC4uLm1peGVkQ29uc3VtZXJMYW5ndWFnZXMubWFwKChwYWlyKSA9PiBcIm1peGVkLVwiICsgcGFpci5qb2luKFwiLVwiKSksIFwiY29uY3VycmVudC1nYXRlcy1hbmQtY2FuY2VsbGF0aW9uXCIpO1xuICByZXR1cm4gbmFtZXM7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb25zdW1lclNjcmlwdChcbiAgZGlzdHJpYnV0aW9uOiBzdHJpbmcsXG4gIHNlbGVjdGlvbjogQ29uc3VtZXJTZWxlY3Rpb24sXG4gIGNhbmRpZGF0ZTogc3RyaW5nLFxuICBvdXRwdXQ6IHN0cmluZyxcbiAgZml4dHVyZT86IHsgZGlyZWN0b3J5OiBzdHJpbmc7IHBoYXNlOiBcInByZXBhcmVcIiB8IFwiY2hlY2tcIiB9LFxuKSB7XG4gIGlmIChmaXh0dXJlICYmIHNlbGVjdGlvbi5raW5kICE9PSBcImxhbmd1YWdlXCIpIHRocm93IG5ldyBFcnJvcihcIk9ubHkgbGFuZ3VhZ2Ugam91cm5leXMgY2FuIHNwbGl0IGZpeHR1cmUgcGhhc2VzXCIpO1xuICByZXR1cm4gW1xuICAgIGRpc3RyaWJ1dGlvbiArIFwiL3NjcmlwdHMvY2hlY2stY29uc3VtZXJzLm10c1wiLFxuICAgIC4uLmNvbnN1bWVyQ29tbWFuZChzZWxlY3Rpb24sIGNhbmRpZGF0ZSwgb3V0cHV0KSxcbiAgICAuLi4oZml4dHVyZSA/IFtcIi0tZml4dHVyZS1kaXJlY3RvcnlcIiwgZml4dHVyZS5kaXJlY3RvcnksIFwiLS1maXh0dXJlLXBoYXNlXCIsIGZpeHR1cmUucGhhc2VdIDogW10pLFxuICBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29uc3VtZXJDb21tYW5kKHNlbGVjdGlvbjogQ29uc3VtZXJTZWxlY3Rpb24sIGFydGlmYWN0czogc3RyaW5nLCBvdXRwdXQ6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgaWYgKCFhcnRpZmFjdHMudHJpbSgpKSB0aHJvdyBuZXcgRXJyb3IoXCJNaXNzaW5nIGNvbnN1bWVyIHBhY2thZ2UgY2FuZGlkYXRlXCIpO1xuICByZXR1cm4gW1xuICAgIFwiLS1zY2VuYXJpby1zZXRcIixcbiAgICBzZWxlY3Rpb24ua2luZCxcbiAgICBcIi0tYXJ0aWZhY3RzXCIsXG4gICAgYXJ0aWZhY3RzLFxuICAgIFwiLS1vdXRwdXRcIixcbiAgICBvdXRwdXQsXG4gICAgLi4uKHNlbGVjdGlvbi5raW5kID09PSBcImxhbmd1YWdlXCJcbiAgICAgID8gW1wiLS1wcm9maWxlcy1vbmx5XCIsIFwiLS1sYW5ndWFnZVwiLCBzZWxlY3Rpb24ubGFuZ3VhZ2VdXG4gICAgICA6IHNlbGVjdGlvbi5yZW1haW5pbmcuZmxhdE1hcCgobGFuZ3VhZ2UpID0+IFtcIi0tc3RhbmRhbG9uZS1sYW5ndWFnZVwiLCBsYW5ndWFnZV0pKSxcbiAgXTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsc0JBQXNCO0FBQy9CLFNBQVMsUUFBUSxRQUFRLGVBQWU7QUFFeEMsU0FBUyxxQkFBbUM7QUFDNUMsU0FBUyxrQkFBa0I7QUFFcEIsSUFBSyxjQUFMLGtCQUFLQSxpQkFBTDtBQUNMLEVBQUFBLGFBQUEsWUFBUztBQUNULEVBQUFBLGFBQUEsaUJBQWM7QUFDZCxFQUFBQSxhQUFBLGFBQVU7QUFIQSxTQUFBQTtBQUFBLEdBQUE7QUFNTCxTQUFTLGdCQUFnQixPQUE2QjtBQUMzRCxhQUFXLGFBQWEsT0FBTyxPQUFPLFdBQVcsRUFBRyxLQUFJLGNBQWMsTUFBTyxRQUFPO0FBQ3BGLFFBQU0sSUFBSSxNQUFNLHNCQUFzQjtBQUN4QztBQWFPLFNBQVMsZUFBZSxLQUFxQztBQUNsRSxRQUFNLFlBQVksZ0JBQWdCLElBQUksU0FBUztBQUMvQyxRQUFNLFVBQVUsY0FBYyxJQUFJLE9BQU87QUFDekMsUUFBTSxXQUFXLElBQUksYUFBYSxTQUFZLFNBQVksc0JBQXNCLElBQUksUUFBUTtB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QUEsSUFDZixHQUFHLGdCQUFnQixXQUFXLFdBQVcsTUFBTTtBQUFBLElBQy9DLEdBQUksVUFBVSxDQUFDLHVCQUF1QixRQUFRLFdBQVcsbUJBQW1CLFFBQVEsS0FBSyxJQUFJLENBQUM7QUFBQSxFQUNoRztBQUNGO0FBRU8sU0FBUyxnQkFBZ0IsV0FBOEIsV0FBbUIsUUFBMEI7QUFDekcsTUFBSSxDQUFDLFVBQVUsS0FBSyxFQUFHLE9BQU0sSUFBSSxNQUFNLG9DQUFvQztBQUMzRSxTQUFPO0FBQUEsSUFDTDtBQUFBLElBQ0EsVUFBVTtBQUFBLElBQ1Y7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBLEdBQUksVUFBVSxTQUFTLGFBQ25CLENBQUMsbUJBQW1CLGNBQWMsVUFBVSxRQUFRLElBQ3BELFVBQVUsVUFBVSxRQUFRLENBQUMsYUFBYSxDQUFDLHlCQUF5QixRQUFRLENBQUM7QUFBQSxFQUNuRjtBQUNGOyIsIm5hbWVzIjpbIkNJT3BlcmF0aW9uIiwiY29uc3VtZXIiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vY2kvc3VwcG9ydC9jaS1vcGVyYXRpb25zLm1qcyJ9
