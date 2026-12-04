import { projectPaths } from "../projects/project-paths.js";
import { existsSync, readFileSync, realpathSync } from "node:fs";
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

export function readToolPin(root: string): ToolPin | undefined {
  const path = join(root, projectPaths.config);
  if (!existsSync(path)) return undefined;
  const pin = declaredToolPin(root);
  if (pin) return pin;
  // Workbench develops and verifies the executable from the checkout itself.
  if (selfHostedCheckSource(root)) return undefined;
  throw new Error(
    `${path}: consuming projects require [tool] with repository and revision. Set them to the Workbench repository and full Git commit. For Workbench development, use ./bin/workbench from the trusted source root.`,
  );
}

export function declaredToolPin(root: string): ToolPin | undefined {
  const path = join(root, projectPaths.config);
  if (!existsSync(path)) return undefined;
  const pin: unknown = parse(readFileSync(path, "utf8")).tool;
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
