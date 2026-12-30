import { ciTargets, type CITarget, ciOperationJobs } from "./ci-targets.js";
import { readConfig } from "../../projects/project-configuration.js";
import { targetPhases } from "./support/ci-contract.mjs";
import {
  readRouting,
  resolveCheckRoute,
  hostPlatform,
  targetPlatform,
  type CheckRoute,
  type Routing,
} from "./ci-routing.js";
import type { LocalCIOptions } from "./local-ci.js";
import { CIOperation } from "./support/ci-operations.mjs";

export interface RoutedCheck {
  target: CITarget;
  route: CheckRoute;
}
// Both ends derive the identical check-only recipe from their own target catalog.
// Changing release eligibility also changes the phases validated inside the image.
export function checksOnly(target: CITarget): CITarget {
  const selection = target.kind === "native" ? { ...target, release: false as const } : target;
  return {
    ...selection,
    phases: targetPhases(selection),
    checks: selection.checks.filter((c) => !["release", "release-verify"].includes(c.role)),
  };
}
export function workerPlan(root: string, options: LocalCIOptions, policy: Routing, host = hostPlatform()) {
  const configured = ciTargets(root, true);
  const profiles = readConfig(root).ci?.images ?? {};
  if (options.path !== undefined && !configured.some((t) => t.path === options.path))
    throw new Error("--path must select a configured CI root");
  if (options.target?.some((id) => !configured.some((t) => t.id === id)))
    throw new Error("--target must name a configured CI target; inspect workbench ci --plan");
  const selected: RoutedCheck[] = [];
  const excluded: { id: string; reason: string }[] = [];
  for (const target of configured) {
    if (
      (options.path !== undefined && target.path !== options.path) ||
      (options.target && !options.target.includes(target.id))
    )
      continue;
    const route = resolveCheckRoute(target, policy, profiles, options.target !== undefined, host);
    if (typeof route === "string") {
      if (options.target) throw new Error(target.id + ": " + route);
      excluded.push({ id: target.id, reason: route });
      continue;
    }
    selected.push({ target: checksOnly(target), route });
  }
  if (!selected.length)
    throw new Error("No eligible CI targets: " + [...new Set(excluded.map((t) => t.reason))].join(", "));
  const operations = ciOperationJobs(
    root,
    selected.map(({ target }) => target),
  ).filter((job) => job.operation === CIOperation.Checks);
  return { coordinator: host, selected, excluded, operations };
}
export function routedPlan(root: string, options: LocalCIOptions, host = hostPlatform()) {
  const routing = readRouting(root);
  if (!routing.routes.size && host === "linux-x64") {
    // Preserve the existing full gate (including release packages) on the
    // unconfigured host. Extra worker-only roots must enter the routed planner.
    if (!options.target) return;
    const local = new Set(
      ciTargets(root)
        .filter((t) => targetPlatform(t) === host)
        .map((t) => t.id),
    );
    if (options.target.every((id) => local.has(id))) return;
  }
  const plan = workerPlan(root, options, routing, host);
  return { plan, routing };
}
export function describeRoutes(p: ReturnType<typeof workerPlan>, json: boolean) {
  if (json) {
    console.log(JSON.stringify(p, null, 2));
    return;
  }
  console.log("Local CI checks from " + p.coordinator);
  for (const { target, route } of p.selected) {
    console.log(
      target.id +
        "  " +
        route.host +
        " (" +
        route.mode +
        ", " +
        route.platform +
        ")  source=" +
        route.source +
        (route.profile ? "  image=" + route.profile + " prepare=" + route.prepare + " retain=" + route.retention : ""),
    );
  }
  for (const { id, reason } of p.excluded) console.log(id + "  excluded: " + reason);
}
