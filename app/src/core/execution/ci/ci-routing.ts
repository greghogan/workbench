import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { userDirectory } from "../../storage/storage.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { record, string, strings } from "../../runtime/values.mjs";
import type { CITarget } from "./ci-targets.js";
import { ciImageBuilder } from "./ci-job-plan.js";
import type { ImageBuilder } from "./ci-hosting.js";

export const hostOS = () =>
  process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
export const hostPlatform = () => hostOS() + "-" + process.arch;
export const targetPlatform = (t: Pick<CITarget, "os" | "architecture">) => t.os + "-" + t.architecture;
const platformPattern = /^(linux|macos|windows)-(x64|arm64)$/;
export type WorkerOperation = "checks" | "prepare" | "prune";
export type Retention = "both" | "coordinator" | "worker" | "shared";
export interface Worker {
  alias: string;
  platform: string;
  actions: WorkerOperation[];
  retention: Retention;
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
  retention: Retention;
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
    if (action === "checks" || action === "prepare" || action === "prune") return action;
    throw new Error("Unknown worker operation " + action);
  });
}
export function workerSettings() {
  const file = join(userDirectory("config"), "workers.json");
  if (!existsSync(file)) return {};
  if (!lstatSync(file).isFile()) throw new Error("Expected a regular file: " + file);
  const raw: unknown = JSON.parse(readBoundedFile(file, 1024 * 1024, "worker settings").toString());
  return fields(raw, ["hosts", "routes", "checkouts", "serve", "sharedCache"], file);
}
export function workerAccess(root: string) {
  const config = fields(
    workerSettings().serve,
    ["project", "operations", "sharedSource", "sharedCache"],
    "worker access",
  );
  if (realpathSync(directory(config.project)) !== realpathSync(root))
    throw new Error("Worker is not authorized for this project");
  return {
    actions: permit(config.operations),
    sharedSource: config.sharedSource === undefined ? undefined : directory(config.sharedSource),
    sharedCache: config.sharedCache === undefined ? undefined : directory(config.sharedCache),
  };
}
// Only the personal file can grant authority. In particular, a cloned project's
// local.toml, Git remotes and CI destinations cannot become SSH commands.
export function readRouting(root: string, settings = workerSettings()): Routing {
  const hosts = new Map<string, Worker>();
  const routes = new Map<string, Route>();
  const checkout = realpathSync(root);
  for (const [alias, value] of Object.entries(record(settings.hosts ?? {}, "Expected worker aliases"))) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(alias) || ["local", "emulate", "off"].includes(alias))
      throw new Error("Invalid SSH alias: " + alias);
    const data = fields(
      value,
      ["platform", "operations", "projects", "retention", "sharedSource", "sharedCache"],
      alias,
    );
    const platform = string(data.platform, "Missing worker platform");
    const retention = data.retention ?? "both";
    if (!platformPattern.test(platform)) throw new Error("Invalid worker platform: " + platform);
    if (retention !== "both" && retention !== "worker" && retention !== "coordinator" && retention !== "shared")
      throw new Error("Unknown retention policy for " + alias);
    const actions = permit(data.operations);
    if (actions.includes("prepare") && !platform.startsWith("linux-"))
      throw new Error("Image preparation requires a Linux worker");
    if ((retention === "shared") !== (data.sharedCache !== undefined))
      throw new Error("Shared retention requires a shared cache mapping");
    if (!strings(data.projects, "Expected allowed checkout paths").map(directory).includes(checkout)) continue;
    hosts.set(alias, {
      alias,
      platform,
      actions,
      retention,
      ...(data.sharedSource !== undefined ? { sharedSource: directory(data.sharedSource) } : {}),
      ...(data.sharedCache !== undefined ? { sharedCache: directory(data.sharedCache) } : {}),
    });
  }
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
            if (table === settings.routes) continue;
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
  const retention = config.hosts.get(prepare)?.retention ?? worker?.retention ?? "coordinator";
  return {
    platform,
    host: hostName,
    mode,
    prepare,
    retention,
    source: worker ? (worker.sharedSource ? "shared" : "ssh") : "checkout",
    ...(profile ? { profile } : {}),
  };
}
