import { required } from "../../runtime/invariants.js";
import type { TargetResult } from "./support/ci-results.mjs";
import { preparedTargetInputs, ciOperationJobs, ciTargets, type CITarget } from "./ci-targets.js";
import { readConfig } from "../../projects/project-configuration.js";
import { ciJobTargets, assertOperationCoverage, CIOperation, type CIJob } from "./support/ci-operations.mjs";
import { ciPlatform, type ImageBuilder } from "./ci-hosting.js";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";

export interface CIJobGroup {
  id: string;
  os: string;
  architecture: string;
  environment: string;
  profile?: string;
  targets: CITarget[];
  jobs: CIJob[];
}
export const ciImageBuilder = (environment: string) => (environment === "nix-docker" ? "nix" : environment);

export function operationImageProfile(operation: CIOperation, profile: string | undefined): string | undefined {
  return operation === CIOperation.Integration ? undefined : profile;
}
/** Both hosts serialize this graph; each configured phase has exactly one operation owner. */
export function ciJobGroups(root: string, targets?: CITarget[]): CIJobGroup[] {
  return withConfigurationSnapshot(() => {
    const selected = targets ?? ciTargets(root),
      config = readConfig(root);
    const groups = new Map<string, CIJobGroup>();
    for (const target of selected) {
      ciPlatform(target.os, target.architecture);
      const id = `${target.os}-${target.architecture}-${target.environment}`;
      let group = groups.get(id);
      if (!group) {
        const builder = ciImageBuilder(target.environment);
        const profile = target.os === "linux" ? config.ci?.images?.[builder as ImageBuilder] : undefined;
        if (["nix", "guix"].includes(builder) && !profile)
          throw new Error(`${builder} CI requires ci.images configuration`);
        group = {
          id,
          os: target.os,
          architecture: target.architecture,
          environment: target.environment,
          ...(profile ? { profile } : {}),
          targets: [],
          jobs: [],
        };
        groups.set(id, group);
      }
      group.targets.push(target);
    }
    for (const group of groups.values()) group.jobs = ciOperationJobs(root, group.targets);
    assertOperationCoverage(
      selected,
      [...groups.values()].flatMap((group) => group.jobs),
    );
    return [...groups.values()];
  });
}

/** Project the same target ownership for source capture and job execution.
 * Only package verification needs a candidate outside these planned units. */
export function rehearsalUnits(jobs: readonly CIJob[], profiles: Partial<Record<ImageBuilder, string>>) {
  return jobs.flatMap((job) =>
    ciJobTargets(job).map(({ target, consumer }) => {
      const builder = ciImageBuilder(target.environment);
      const profile = operationImageProfile(job.operation, profiles[builder as ImageBuilder]);
      const inputKey = JSON.stringify([profile, preparedTargetInputs(target)]);

      const needsCandidate = consumer !== undefined || (target.path === "." && job.operation !== CIOperation.Checks);
      const needsBase = !profile && target.kind !== "environment" && job.operation !== CIOperation.Integration;
      return {
        target,
        consumer,
        needsCandidate,
        needsBase,
        operation: job.operation,
        id: `${target.id}/${job.artifact}`,
        profile,
        inputKey,
      };
    }),
  );
}

/** Expand jobs exactly once, before workers race for resources or produce partial outcomes. */
export function planRehearsal(
  jobs: readonly CIJob[],
  profiles: Partial<Record<ImageBuilder, string>>,
  reports: readonly TargetResult[],
) {
  const units = rehearsalUnits(jobs, profiles);
  const targets = new Map(
    reports.map((target, index) => [target.id, { index, report: target.report, operations: [] as string[] }]),
  );
  const inputConsumers = new Map<string, number>();
  for (const { target, inputKey, profile, id } of units) {
    required(targets.get(target.id), "CI operation target").operations.push(id);
    if (profile) inputConsumers.set(inputKey, (inputConsumers.get(inputKey) ?? 0) + 1);
  }
  const needsBase = units.some((unit) => unit.needsBase);
  const needsCandidate = units.some((unit) => unit.needsCandidate);
  return { units, targets, inputConsumers, needsBase, needsCandidate };
}
