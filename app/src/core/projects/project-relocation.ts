import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitRevision } from "../git/refs.js";
import { hashFile } from "../runtime/file-reads.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { queueDigest, readTaskQueue } from "../tasks/task-queue.js";
import { readProjects } from "./project-configuration.js";
import { projectName } from "./project-hierarchy.js";
import { projectPaths } from "./project-paths.js";
import { readCheckoutId } from "./checkout-identity.js";
import {
  canonicalProject,
  projectRegistrySnapshot,
  Registration,
  relocateProject,
  withProjectRegistryWrite,
} from "./project-registry.js";
import { refreshProjectRequirements } from "./project-requirements.js";

export function inspectProjectRelocation(selector: string, directory: string, renaming = false) {
  const registry = projectRegistrySnapshot();
  const destination = canonicalProject(directory);
  const exact = registry.byId.get(selector) ?? registry.atPath(selector);
  const matches = exact
    ? exact.state === Registration.Registered
      ? [exact]
      : []
    : registry.projects.filter((entry) => entry.name === selector);
  if (matches.length > 1)
    throw new InvalidInput(
      `Several checkouts are registered as ${JSON.stringify(selector)}. Select a previous path or registration ID:\n` +
        matches.map(({ path, id }) => `  ${JSON.stringify(path)} (${id})`).join("\n"),
    );
  const [registered] = matches;
  if (!registered) throw new InvalidInput(`No registered checkout matches ${JSON.stringify(selector)}`);
  if (registry.atPath(destination)) throw new StateConflict("The destination already has its own registration");
  if (existsSync(registered.path))
    throw new InvalidInput("Move the checkout first; its previous directory must be absent");
  const marker = readCheckoutId(destination);
  if (!marker)
    throw new InvalidInput(
      "The destination has no checkout registration marker. Register the checkout at its previous path before moving it.",
    );
  if (marker !== registered.id) throw new StateConflict("The destination belongs to a different checkout registration");
  const oldScope = registered.scope;
  if (!oldScope)
    throw new InvalidInput(
      "The previous registration has no scope. Register the checkout at its previous path before moving it.",
    );
  const [scope] = readProjects(destination);
  if (!scope) throw new InvalidInput("The destination has no root project declaration");
  if (!renaming && scope.id !== oldScope)
    throw new StateConflict("The scope ID changed; reconcile it with workbench project rename");
  const preview = {
    registration: registered.id,
    previous: registered.path,
    destination,
    name: projectName(scope),
    oldScope,
    newScope: scope.id,
  };
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        preview,
        registered,
        gitRevision(destination, "HEAD"),
        hashFile(join(destination, projectPaths.projects)),
        queueDigest(readTaskQueue(registered.path)),
      ]),
    )
    .digest("hex");
  return { ...preview, digest };
}

export async function relocateConsumingProject(
  selector: string,
  root: string,
  expected: string,
  signal?: AbortSignal,
  renaming = false,
): Promise<void> {
  await withProjectRegistryWrite(() => {
    const plan = inspectProjectRelocation(selector, root, renaming);
    if (plan.digest !== expected) throw new StateConflict("The relocation preview is stale; inspect it again");
    relocateProject(plan.previous, plan.destination, plan.name);
    refreshProjectRequirements(plan.destination);
  }, signal);
}
