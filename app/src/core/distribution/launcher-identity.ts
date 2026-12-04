import { projectPaths } from "../projects/project-paths.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parse } from "smol-toml";
import { sameToolPin, specificationPin, toolPin, type ToolPin } from "../toolchains/tool-pin.js";
import { readDistributionSource } from "./distribution-identity.js";

export const workbenchLauncherPath = "bin/workbench.mjs";

export function selfHostedCheckout(root: string, distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT): boolean {
  return (
    !!distribution &&
    existsSync(join(distribution, workbenchLauncherPath)) &&
    realpathSync(distribution) === realpathSync(root)
  );
}

export function selfHostedCheckSource(root: string, distribution?: string): boolean {
  return (
    selfHostedCheckout(root, distribution) ||
    (process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" && process.env.WORKBENCH_SELF_HOSTED_SOURCE === root)
  );
}

/** Only the distribution that is actually running may direct a user to a checkout launcher. */
export function workbenchCommand(root: string): string {
  return selfHostedCheckSource(root) ? "./bin/workbench" : "workbench";
}

export function toolProjectRoot(): string | undefined {
  if (process.env.WORKBENCH_PROJECT_ROOT) return resolve(process.env.WORKBENCH_PROJECT_ROOT);
  let directory = process.cwd();
  for (;;) {
    if (existsSync(join(directory, projectPaths.config))) return directory;
    if (existsSync(join(directory, ".git"))) return undefined;
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

/** Resolve the executable and document pins from one configuration version. */
export function launcherConfiguration(root: string) {
  const path = join(root, projectPaths.config);
  try {
    const source = readFileSync(path, "utf8");
    const document = parse(source);
    return { path, source, pin: parsedPin(document.tool), document };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}
export function readToolPin(root: string, configuration = launcherConfiguration(root)): ToolPin | undefined {
  if (!configuration || configuration.pin) return configuration?.pin;
  if (selfHostedCheckSource(root)) return undefined;
  throw new Error(
    configuration.path +
      ": consuming projects require [tool] with repository and revision. Set them to the Workbench repository and full Git commit. For Workbench development, use ./bin/workbench from the trusted source root.",
  );
}
export function declaredToolPin(root: string) {
  return launcherConfiguration(root)?.pin;
}

const pendingPins = new Map<string, Promise<ToolPin | undefined>>();

/** Concurrent navigations may share a read. Mutations must check the pin again. */
export function projectRequestPin(root: string, method: string | undefined) {
  if (method !== "GET" && method !== "HEAD") return readProjectPin(root);
  const current = pendingPins.get(root);
  if (current) return current;
  const request = readProjectPin(root).finally(() => pendingPins.delete(root));
  pendingPins.set(root, request);
  return request;
}

function readProjectPin(root: string) {
  return readFile(join(root, projectPaths.config), "utf8").then(
    (contents) => parsedPin(parse(contents).tool),
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    },
  );
}

export function executionSelection(pin: ToolPin | undefined, running: ToolPin | undefined) {
  if (!pin) return "unconfigured";
  return running && sameToolPin(pin, running) ? "current" : "pinned";
}

/** Keep repository identity in the comparison. Two mirrors can publish the same revision. */
export function executionDetails(pin: ToolPin | undefined, running: ToolPin | undefined) {
  const selection = executionSelection(pin, running);
  return {
    selection,
    runningRevision: running?.revision ?? null,
    projectRevision: pin?.revision ?? null,
    selectedRevision: (pin ?? running)?.revision ?? null,
  };
}

/** Launcher inspection must not require the project application or a working collection import. */
export function policyRevisions(configuration: ReturnType<typeof launcherConfiguration>) {
  const sources = (configuration?.document as { collections?: { sources?: unknown } } | undefined)?.collections
    ?.sources;
  if (!Array.isArray(sources)) return [];
  return (sources as unknown[]).flatMap((source) => {
    if (
      !source ||
      typeof source !== "object" ||
      !("id" in source) ||
      typeof source.id !== "string" ||
      !("revision" in source) ||
      typeof source.revision !== "string"
    )
      return [];
    return [{ id: source.id, revision: source.revision }];
  });
}

function parsedPin(pin: unknown) {
  if (pin === undefined) return;
  toolPin(pin);
  return pin as ToolPin;
}

/** Package identity and npm installation metadata take precedence over inherited dispatch context. */
export function executingToolPin(distribution: string): ToolPin | undefined {
  const source = readDistributionSource(distribution);
  const packaged = source ? toolPin(source) : undefined;
  for (let parent = distribution; ; parent = resolve(parent, "..")) {
    const lock = join(parent, "package-lock.json");
    if (relative(parent, distribution).split(sep).join("/").startsWith("node_modules/") && existsSync(lock)) {
      const document = JSON.parse(readFileSync(lock, "utf8")) as { packages?: Record<string, { resolved?: string }> };
      const entry = document.packages?.[relative(parent, distribution).split(sep).join("/")];
      const pin = specificationPin(entry?.resolved);
      if (pin) {
        if (packaged && !sameToolPin(packaged, pin))
          throw new Error("Workbench package source identity conflicts with npm installation metadata");
        return packaged ?? pin;
      }
    }
    if (resolve(parent, "..") === parent) break;
  }
  return packaged ?? specificationPin(process.env.WORKBENCH_EXECUTING_SPEC);
}
