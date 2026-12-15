import { projectPaths } from "./project-paths.js";
import { inputStamp } from "../runtime/file-identity.js";
import { validation, type Validation } from "../runtime/validation.js";
import { isDeepStrictEqual } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { record } from "../runtime/values.mjs";
import { BoundedState } from "../storage/bounded-state.js";
import {
  CacheLockState,
  inspectCacheMetadataLock,
  recoverCacheMetadataLock,
  withCacheLock,
  withCacheLockSync,
} from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { isToolRequirement, type ToolRequirement } from "../toolchains/tool-requirements.js";
import { checkoutRegistrationPath, ensureCheckoutIdentity, readCheckoutIdentity } from "./checkout-identity.js";
import { projectIdPattern } from "./project-identity.js";

export const Registration = { Unregistered: "unregistered", Registered: "registered", Declined: "declined" } as const;
export type Registration = (typeof Registration)[keyof typeof Registration];
export interface ProjectRequirement extends ToolRequirement {
  root: string;
  profile: string;
}
export interface RegisteredProject {
  id: string;
  path: string;
  name: string;
  scope?: string;
  state: Exclude<Registration, "unregistered">;
  git?: boolean;
  updated: string;
  requirements?: ProjectRequirement[];
  working?: ProjectRequirement[];
  requirementError?: string;
}
interface Registry {
  version: 1;
  projects: RegisteredProject[];
  kept: string[];
}
export const projectRegistryPath = () => join(userDirectory("state"), "projects.json");
const lock = () => join(userDirectory("state"), "project-registry");
export function canonicalProject(directory: string): string {
  const absolute = resolve(directory);
  return existsSync(absolute) ? realpathSync.native(absolute) : absolute;
}
/** Apply the same filesystem comparison rule to lookup, uniqueness, and storage keys. */
export function projectPathComparison(path: string): string {
  return process.platform === "win32" ? path.toLowerCase() : path;
}
export function projectPathKey(directory: string): string {
  return createHash("sha256")
    .update(projectPathComparison(canonicalProject(directory)))
    .digest("hex")
    .slice(0, 24);
}
/** Only a registration gives a project a durable identity. */
export function projectIdentity(directory: string): string {
  const project = projectRegistrySnapshot().atPath(directory);
  if (!project) throw new InvalidInput("Project has no registration; use workbench project add");
  return project.id;
}
function checkoutIdentity(directory: string, registered?: RegisteredProject, observe?: (path: string) => void) {
  observe?.(join(directory, ".git"));
  const path = checkoutRegistrationPath(directory);
  if (path) observe?.(path);
  const identity = path && readCheckoutIdentity(path);
  if (registered && identity && registered.id !== identity)
    throw new StateConflict(
      `${directory}: a different checkout is registered at this path. Inspect workbench project status.`,
    );
  if (registered && registered.git !== false && !identity && (registered.git || path) && existsSync(directory))
    throw new StateConflict(
      `${directory}: the registered checkout identity is missing. Recover its Git metadata and local Workbench state.`,
    );
  return { path, identity };
}

function checkoutState(directory: string) {
  const registered = projectRegistrySnapshot().registeredAtPath(directory);
  const { path, identity } = checkoutIdentity(directory, registered);
  return { path, identity, registered };
}
export function checkoutStateId(directory: string): string | undefined {
  const { path, identity, registered } = checkoutState(directory);
  return identity ?? registered?.id ?? (path ? undefined : projectPathKey(directory));
}
export function ensureCheckoutStateId(directory: string): string {
  const { path, identity, registered } = checkoutState(directory);
  if (identity) return identity;
  return path ? ensureCheckoutIdentity(path, registered?.id) : (registered?.id ?? projectPathKey(directory));
}
export function decodeProjectRegistry(input: unknown): Registry {
  const context = "Invalid project registry";
  const check: Validation = validation(context);
  const value = record(input, `${context}: expected an object`);
  const requirements = (entries: unknown) =>
    entries === undefined ||
    (Array.isArray(entries) &&
      entries.every(
        (entry: unknown) =>
          isToolRequirement(entry) &&
          "root" in entry &&
          typeof entry.root === "string" &&
          "profile" in entry &&
          typeof entry.profile === "string",
      ));
  check(value.version === 1, "version", "must be 1");
  check(Array.isArray(value.projects), "projects", "must be an array");
  check(Array.isArray(value.kept), "kept", "must be an array");
  for (const [index, entry] of value.kept.entries())
    check(typeof entry === "string" && isAbsolute(entry), `kept[${String(index)}]`, "must be an absolute path");
  const ids = new Map<string, number>(),
    paths = new Map<string, number>();
  for (const [index, input] of value.projects.entries()) {
    const location = `projects[${String(index)}]`;
    const project = record(input, `${context}: ${location} must be an object`);
    check(
      typeof project.id === "string" && /^[a-f0-9]{24}$/.test(project.id),
      `${location}.id`,
      "must be a 24-character hexadecimal ID",
    );
    check(typeof project.path === "string" && isAbsolute(project.path), `${location}.path`, "must be an absolute path");
    check(typeof project.name === "string", `${location}.name`, "must be a string");
    check(
      project.scope === undefined || (typeof project.scope === "string" && projectIdPattern.test(project.scope)),
      `${location}.scope`,
      "must be a project scope ID",
    );
    check(project.git === undefined || typeof project.git === "boolean", `${location}.git`, "must be Boolean");
    check(
      project.state === Registration.Registered || project.state === Registration.Declined,
      `${location}.state`,
      "must be registered or declined",
    );
    check(
      typeof project.updated === "string" && Number.isFinite(Date.parse(project.updated)),
      `${location}.updated`,
      "must be a valid timestamp",
    );
    for (const field of ["requirements", "working"])
      check(
        requirements(project[field]),
        `${location}.${field}`,
        "must contain valid tool requirements with root and profile strings",
      );
    check(
      project.requirementError === undefined || typeof project.requirementError === "string",
      `${location}.requirementError`,
      "must be a string when present",
    );
    const sameId = ids.get(project.id),
      key = projectPathComparison(project.path),
      samePath = paths.get(key);
    check(sameId === undefined, `${location}.id`, `duplicates projects[${String(sameId)}].id: ${project.id}`);
    check(samePath === undefined, `${location}.path`, `duplicates projects[${String(samePath)}].path: ${project.path}`);
    ids.set(project.id, index);
    paths.set(key, index);
  }
  return value as unknown as Registry;
}
const store = new BoundedState<Registry>(projectRegistryPath, 16 * 1024 * 1024, decodeProjectRegistry, () => ({
  version: 1,
  projects: [],
  kept: [],
}));
const transaction = new AsyncLocalStorage<Registry>();
const read = () => transaction.getStore() ?? store.read();
function edit(update: (registry: Registry) => boolean): void {
  const active = transaction.getStore();
  if (active) {
    update(active);
    return;
  }
  withCacheLockSync(lock(), () => {
    const registry = read();
    if (update(registry)) store.write(registry);
  });
}
/** A cancelled waiter writes nothing. Once admitted, one validated atomic write completes the transaction. */
export async function withProjectRegistryWrite<T>(action: () => T, signal?: AbortSignal): Promise<T> {
  return withCacheLock(
    lock(),
    () => {
      const registry = store.read();
      const result = transaction.run(registry, action);
      if (result instanceof Promise) throw new Error("Registry transactions require a synchronous mutation");
      store.write(registry);
      return Promise.resolve(result);
    },
    undefined,
    signal,
  );
}
export function recoverProjectRegistry(): void {
  recoverCacheMetadataLock(lock());
}
export function recoverAbandonedProjectRegistry(): void {
  const owner = inspectCacheMetadataLock(lock());
  if (owner.state === CacheLockState.Abandoned) recoverCacheMetadataLock(lock(), { expected: owner.digest });
}
export function registeredProjects(includeDeclined = false): RegisteredProject[] {
  return read().projects.filter((project) => includeDeclined || project.state === Registration.Registered);
}
export function inspectProjectRegistration(directory: string, observe?: (path: string) => void) {
  const root = canonicalProject(directory);
  return inspectRegisteredCheckout(root, projectRegistrySnapshot().atPath(root), observe);
}

/** A directory scan has already resolved its registrations from one registry revision. */
export function inspectRegisteredCheckout(
  root: string,
  project: RegisteredProject | undefined,
  observe?: (path: string) => void,
) {
  try {
    if (project?.state === Registration.Registered) {
      if (!existsSync(root))
        throw new StateConflict(
          `${root}: the registered checkout is unavailable. Use workbench project relocate after moving it.`,
        );
      checkoutIdentity(root, project, observe);
    }
    return { state: project?.state ?? Registration.Unregistered };
  } catch (error) {
    return { state: project?.state ?? Registration.Unregistered, error };
  }
}
export function projectRegistration(directory: string, observe?: (path: string) => void): Registration {
  const assessment = inspectProjectRegistration(directory, observe);
  if ("error" in assessment) throw assessment.error;
  return assessment.state;
}
export function savedRegistration(directory: string): Registration {
  return projectRegistrySnapshot().atPath(directory)?.state ?? Registration.Unregistered;
}
/** A maintenance operation refreshes its protection set whenever the atomic registry identity changes. */
export function cacheAssetProtections(): () => ReadonlySet<string> {
  let stamp: string | undefined,
    assets: ReadonlySet<string> = new Set();
  return () => {
    const current = inputStamp(projectRegistryPath());
    if (stamp !== current) {
      assets = new Set(read().kept);
      stamp = current;
    }
    return assets;
  };
}
/** One indexed immutable read belongs to one operation, never to the process lifetime. */
export function projectRegistrySnapshot() {
  const value = read();
  const byPath = new Map(value.projects.map((project) => [projectPathComparison(project.path), project]));
  return {
    registeredAtPath: (directory: string) => {
      const project = byPath.get(projectPathComparison(canonicalProject(directory)));
      return project?.state === Registration.Registered ? project : undefined;
    },
    projects: value.projects.filter((project) => project.state === Registration.Registered),
    byId: new Map(value.projects.map((project) => [project.id, project])),
    atPath: (directory: string) => byPath.get(projectPathComparison(canonicalProject(directory))),
    kept: new Set(value.kept),
  };
}
export function registerProject(directory: string, name: string, scope?: string): RegisteredProject {
  const root = canonicalProject(directory);
  if (!existsSync(join(root, projectPaths.projects)) || !lstatSync(root).isDirectory())
    throw new InvalidInput(`${root}: select an existing Workbench project`);
  let result: RegisteredProject | undefined;
  edit((registry) => {
    const previous = registry.projects.find(
      (project) => projectPathComparison(project.path) === projectPathComparison(root),
    );
    const { path, identity } = checkoutIdentity(root, previous);
    const id = path
      ? (identity ?? ensureCheckoutIdentity(path, previous?.id))
      : (previous?.id ?? randomBytes(12).toString("hex"));
    if (previous && previous.id !== id)
      throw new StateConflict(`${root}: a different checkout is registered at this path`);
    if (registry.projects.some((project) => project.id === id && project !== previous))
      throw new StateConflict("This checkout is registered at another path. Use workbench project relocate.");
    result = {
      ...previous,
      id,
      path: root,
      name,
      ...(scope === undefined ? {} : { scope }),
      git: path !== undefined,
      state: Registration.Registered,
      updated: new Date().toISOString(),
    };
    registry.projects = [...registry.projects.filter((project) => project.id !== id), result];
    return true;
  });
  if (!result) throw new Error("Project registration failed");
  return result;
}
export function declineProject(directory: string, name: string, expected?: string): void {
  const root = canonicalProject(directory);
  edit((registry) => {
    const previous = registry.projects.find(
      (project) => projectPathComparison(project.path) === projectPathComparison(root),
    );
    const path = previous ? undefined : checkoutRegistrationPath(root);
    const id = previous?.id ?? (path ? ensureCheckoutIdentity(path) : randomBytes(12).toString("hex"));
    if (
      expected !== undefined &&
      JSON.stringify(registry.projects.find((project) => project.id === id) ?? null) !== expected
    )
      throw new StateConflict("Project registration changed; inspect a fresh removal plan");
    registry.projects = [
      ...registry.projects.filter((project) => project.id !== id),
      {
        id,
        path: root,
        name,
        ...(previous?.scope === undefined ? {} : { scope: previous.scope }),
        state: Registration.Declined,
        git: previous?.git ?? path !== undefined,
        updated: new Date().toISOString(),
      },
    ];
    return true;
  });
}
export function updateProjectRequirements(
  directory: string,
  requirements: ProjectRequirement[],
  error = "",
  working?: ProjectRequirement[],
): void {
  const root = canonicalProject(directory);
  edit((registry) => {
    const project = registry.projects.find(
      (entry) =>
        projectPathComparison(entry.path) === projectPathComparison(root) && entry.state === Registration.Registered,
    );
    if (!project) return false;
    const key = (entry: ProjectRequirement) => JSON.stringify([entry.root, entry.profile, entry.tool]);
    const declared = new Set(requirements.map(key));
    let verified =
      !error && project.working ? project.working.filter((entry) => declared.has(key(entry))) : project.working;
    if (working) {
      const replacements = new Set(working.map(key));
      verified = [
        ...(verified ?? []).filter((entry) => declared.has(key(entry)) && !replacements.has(key(entry))),
        ...working,
      ];
    }
    if (
      (project.requirementError ?? "") === error &&
      isDeepStrictEqual(project.requirements ?? [], requirements) &&
      isDeepStrictEqual(project.working ?? [], verified ?? [])
    )
      return false;
    project.requirements = requirements;
    project.requirementError = error;
    if (verified !== undefined) project.working = verified;
    project.updated = new Date().toISOString();
    return true;
  });
}
/** Update a moved checkout's location without transferring another live checkout's identity or caches. */
export function relocateProject(previousDirectory: string, directory: string, name: string): void {
  const previous = canonicalProject(previousDirectory),
    root = canonicalProject(directory);
  if (projectPathComparison(previous) === projectPathComparison(root) || existsSync(previous))
    throw new InvalidInput("Move the checkout first; its previous directory must be absent");
  if (!existsSync(join(root, projectPaths.projects)) || !lstatSync(root).isDirectory())
    throw new InvalidInput(`${root}: select an existing Workbench project`);
  edit((registry) => {
    const project = registry.projects.find(
      (entry) =>
        projectPathComparison(entry.path) === projectPathComparison(previous) &&
        entry.state === Registration.Registered,
    );
    if (!project) throw new InvalidInput("The previous directory is not a registered project");
    if (registry.projects.some((entry) => projectPathComparison(entry.path) === projectPathComparison(root)))
      throw new StateConflict("The destination already has its own registration");
    project.path = root;
    project.name = name;
    project.updated = new Date().toISOString();
    delete project.working;
    project.requirementError = "Requirements must be refreshed after relocation";
    return true;
  });
}
export function keptCacheAssets(): Set<string> {
  return new Set(read().kept);
}
export function keepCacheAsset(identity: string, keep: boolean): void {
  edit((registry) => {
    registry.kept = [...new Set([...registry.kept.filter((entry) => entry !== identity), ...(keep ? [identity] : [])])];
    return true;
  });
}
