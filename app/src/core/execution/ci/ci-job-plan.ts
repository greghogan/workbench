import { ciOperationJobs, ciTargets, type CITarget } from "./ci-targets.js";
import { readConfig } from "../../projects/project-configuration.js";
import { assertOperationCoverage, CIOperation, type CIJob } from "./support/ci-operations.mjs";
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
