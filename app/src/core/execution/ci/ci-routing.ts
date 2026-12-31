import { realpathSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { personalSettings } from "../../configuration/user-config.js";
import { record, string, strings } from "../../runtime/values.mjs";
import type { CITarget } from "./ci-targets.js";
import { ciImageBuilder } from "./ci-job-plan.js";
import type { ImageBuilder } from "./ci-hosting.js";

export const hostOS = () =>
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
export const hostPlatform = () => hostOS() + "-" + process.arch;
export const targetPlatform = (t: Pick<CITarget, "os" | "architecture">) => t.os + "-" + t.architecture;
const platformPattern = /^(linux|macos|windows)-(x64|arm64)$/;
export type WorkerOperation = "checks" | "prepare" | "inspect" | "prune" | "publish" | "export";

export interface Worker {
  alias: string;
  platform: string;
  actions: WorkerOperation[];
  projects?: string[];
  registries: string[];
  sharedSource?: string;
  sharedCache?: string;
}
interface Route {
  checks?: string;
  prepare?: string;
  routine: boolean;
}
export interface Routing {
  hosts: Map<string, Worker>;
  routes: Map<string, Route>;
}
export type ExecutionMode = "native" | "emulated";
export interface CheckRoute {
  platform: string;
  host: string;
  mode: ExecutionMode;
  profile?: string;
  prepare: string;
  transfer?: string;
  source: "checkout" | "shared" | "ssh";
}
export function fields(value: unknown, allowed: string[], location: string) {
  const data = record(value, "Invalid " + location);
  for (const key of Object.keys(data))
    if (!allowed.includes(key)) throw new Error(location + ": unknown setting " + key);
  return data;
}
function directory(value: unknown) {
  if (typeof value !== "string" || !isAbsolute(value)) throw new Error("Worker paths must be absolute");
  return resolve(value);
}
function permit(value: unknown): WorkerOperation[] {
  return strings(value, "Expected permitted worker operations").map((action) => {
    if (
      action === "checks" ||
      action === "prepare" ||
      action === "prune" ||
      action === "inspect" ||
      action === "publish" ||
      action === "export"
    )
      return action;
    throw new Error("Unknown worker operation " + action);
  });
}
export function workerSettings() {
  return fields(personalSettings().workers ?? {}, ["hosts", "routes", "checkouts", "serve"], "workers");
}
function restrictions(config: Record<string, unknown>) {
  const projects =
    config.projects === undefined
      ? undefined
      : strings(config.projects, "Expected allowed checkout paths").map(directory);
  const registries = strings(config.registries ?? [], "Expected allowed registry repositories");
  return { ...(projects ? { projects } : {}), registries };
}
export function workerAccess(root: string) {
  const config = fields(
    workerSettings().serve,
    ["projects", "operations", "shared_source", "shared_cache", "registries"],
    "worker access",
  );
  const access = restrictions(config);
  if (access.projects && !access.projects.includes(realpathSync(root)))
    throw new Error("Worker is not authorized for this project");
  return {
    ...access,
    actions: permit(config.operations),
    sharedSource: config.shared_source === undefined ? undefined : directory(config.shared_source),
    sharedCache: config.shared_cache === undefined ? undefined : directory(config.shared_cache),
  };
}
// Only the personal file can grant authority. In particular, a cloned project's
// local.toml, Git remotes and CI destinations cannot become SSH commands.
export function readRouting(root: string, settings = workerSettings(), all = false): Routing {
  const restricted = new Set<string>();
  const hosts = new Map<string, Worker>();
  const routes = new Map<string, Route>();
  const checkout = realpathSync(root);
  for (const [alias, value] of Object.entries(record(settings.hosts ?? {}, "Expected worker aliases"))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(alias) || ["local", "emulate", "off"].includes(alias))
      throw new Error("Invalid SSH alias: " + alias);
    const data = fields(
      value,
      ["platform", "operations", "projects", "registries", "shared_source", "shared_cache"],
      alias,
    );
    const platform = string(data.platform, "Missing worker platform");
    if (!platformPattern.test(platform)) throw new Error("Invalid worker platform: " + platform);
    const actions = permit(data.operations);
    if (actions.some((a) => a === "prepare" || a === "publish" || a === "export") && !platform.startsWith("linux-"))
      throw new Error("Image preparation requires a Linux worker");
    const access = restrictions(data);
    if (!all && access.projects && !access.projects.includes(checkout)) {
      restricted.add(alias);
      continue;
    }
    hosts.set(alias, {
      alias,
      platform,
      actions,
      ...access,
      ...(data.shared_source !== undefined ? { sharedSource: directory(data.shared_source) } : {}),
      ...(data.shared_cache !== undefined ? { sharedCache: directory(data.shared_cache) } : {}),
    });
  }
  if (all) return { hosts, routes };
  const overrides = record(settings.checkouts ?? {}, "Expected checkout routing");
  for (const table of [settings.routes, overrides[checkout]]) {
    for (const [platform, value] of Object.entries(record(table ?? {}, "Expected platform routes"))) {
      if (!platformPattern.test(platform)) throw new Error("Invalid routing platform: " + platform);
      const data = fields(value, ["checks", "prepare", "routine"], platform);
      const previous = routes.get(platform);
      const routine = data.routine ?? previous?.routine ?? true;
      if (typeof routine !== "boolean") throw new Error("routine must be a boolean");
      const route: Route = { ...previous, routine };
      for (const operation of ["checks", "prepare"] as const) {
        const choice = data[operation];
        if (choice === undefined) continue;
        const name = string(choice, "Expected host alias or execution mode");
        if (name !== "local" && name !== "off" && name !== "emulate") {
          const host = hosts.get(name);
          if (!host) {
            if (table === settings.routes && restricted.has(name)) {
              route[operation] = "off";
              continue;
            }
            throw new Error("Unauthorized worker: " + name);
          }
          if (host.platform !== platform || !host.actions.includes(operation))
            throw new Error(name + " is not authorized for " + operation + " on " + platform);
        }
        if (name === "emulate" && !platform.startsWith("linux-"))
          throw new Error("Only Linux containers can use emulation");
        route[operation] = name;
      }
      if (route.prepare && !route.checks && hosts.get(route.prepare)?.actions.includes("checks"))
        route.checks = route.prepare;
      if (route.checks && !route.prepare && hosts.get(route.checks)?.actions.includes("prepare"))
        route.prepare = route.checks;
      if (route.prepare || route.checks) routes.set(platform, route);
    }
  }
  return { hosts, routes };
}

export function resolveCheckRoute(
  target: CITarget,
  config: Routing,
  profiles: Partial<Record<ImageBuilder, string>>,
  explicit: boolean,
  host = hostPlatform(),
): CheckRoute | string {
  const platform = targetPlatform(target);
  const policy = config.routes.get(platform);
  if (!explicit && policy?.routine === false) return "on demand only";
  const hostName = policy?.checks ?? (platform === host ? "local" : "off");
  if (hostName === "off") return "requires its native hosted platform; no emulation or worker selected";
  if (hostName === "local" && platform !== host) return "requires native " + platform;
  const worker = config.hosts.get(hostName);
  const mode = hostName === "emulate" ? "emulated" : "native";
  const builder = ciImageBuilder(target.environment);
  const profile =
    target.os === "linux" && target.kind !== "compatibility" ? profiles[builder as ImageBuilder] : undefined;
  if (mode === "emulated") {
    if (!host.startsWith("linux-") || target.os !== "linux" || platform === host)
      return "emulation requires a different Linux architecture on a Linux host";
    if (!profile || target.environment === "devcontainer") return "emulation requires a prepared Linux check image";
  }
  if (target.kind === "environment" && ["nix", "nix-docker", "guix"].includes(target.environment) && !profile)
    return "managed checks require a prepared image";
  const prepare = policy?.prepare ?? (worker?.actions.includes("prepare") ? hostName : "local");
  const transfer =
    prepare === "off"
      ? "reuse only"
      : prepare === hostName || (!worker && !config.hosts.has(prepare))
        ? "execution host"
        : worker?.sharedCache && worker.sharedCache === config.hosts.get(prepare)?.sharedCache
          ? "shared cache"
          : "missing blocks over SSH";
  return {
    platform,
    host: hostName,
    mode,
    prepare,
    ...(profile ? { transfer } : {}),
    source: worker ? (worker.sharedSource ? "shared" : "ssh") : "checkout",
    ...(profile ? { profile } : {}),
  };
}
