import { setupFindings } from "../projects/setup-protocol.js";
import { decodeWorkerFailure } from "../http/error-response.js";
import { isAbsolute } from "node:path";
import { cacheOperationActions } from "../../core/storage/cache-operation-contract.js";
import type { CacheSize } from "../../core/storage/cache-size.js";
import { InvalidInput } from "../../core/runtime/input-errors.js";
import { decodeProjectRegistry } from "../../core/projects/project-registry.js";
import type { CacheInventory } from "./cache-inventory.js";
import type { CacheResults, CacheTask, CacheWorkerProgress } from "./cache-worker.js";
import type { ProjectCacheOverview } from "./project-cache-overview.js";
import { decodeProjectCacheSize } from "./inventory-protocol.js";
import { decodeCacheSize } from "./size-protocol.js";

type ObjectValue = Record<string, unknown>;
function object(value: unknown): ObjectValue {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new InvalidInput("Invalid cache worker object");
  return value as ObjectValue;
}
function check(valid: boolean): asserts valid {
  if (!valid) throw new InvalidInput("Invalid cache worker data");
}
const text = (value: unknown): value is string => typeof value === "string";
const path = (value: unknown): value is string => text(value) && isAbsolute(value);
const bytes = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const optionalBytes = (value: unknown): boolean => value === undefined || bytes(value);
const member = (value: unknown, choices: readonly string[]): boolean =>
  typeof value === "string" && choices.includes(value);
const hash = (value: unknown) => text(value) && /^[a-f0-9]{64}$/.test(value);
function list(value: unknown, decode: (entry: unknown) => unknown): void {
  check(Array.isArray(value));
  for (const entry of value) decode(entry);
}
function strings(value: unknown): void {
  list(value, (entry) => {
    check(text(entry));
  });
}
function size(value: unknown, options: { currentRead?: true } = {}): CacheSize {
  let data: CacheSize;
  try {
    data = decodeCacheSize(value, options);
  } catch (cause) {
    throw new InvalidInput("Invalid cache worker data", { cause });
  }
  check(path(data.directory));
  return data;
}
function identity(value: unknown): void {
  const data = object(value);
  check(path(data.checkout) && text(data.root) && text(data.environment) && text(data.fingerprint));
}
function operations(value: unknown): void {
  list(value, (value) => {
    const entry = object(value);
    check(
      path(entry.directory) &&
        member(entry.location, ["operation", "unowned"]) &&
        (entry.action === "unknown" || member(entry.action, cacheOperationActions)) &&
        member(entry.state, ["active", "pending", "uncertain"]) &&
        hash(entry.digest) &&
        optionalBytes(entry.bytes) &&
        (entry.problem === undefined || text(entry.problem)) &&
        (entry.target === undefined || path(entry.target)),
    );
    if (entry.measurement !== undefined) size(entry.measurement);
  });
}
function toolEntries(value: unknown, detailed = false): void {
  list(value, (value) => {
    const entry = object(value);
    check(
      text(entry.id) &&
        text(entry.tool) &&
        text(entry.version) &&
        text(entry.platform) &&
        path(entry.directory) &&
        text(entry.identity) &&
        optionalBytes(entry.bytes),
    );
    if (entry.measurement !== undefined) size(entry.measurement, { currentRead: true });
    check(member(entry.provider, ["workbench", "rustup", "uv"]));
    if (detailed) {
      strings(entry.protected);
      strings(entry.pinnedBy);
    }
    list(entry.protections, (value) => {
      const protection = object(value);
      check(
        member(protection.kind, ["result", "project", "unavailable-project", "keep", "active", "lock", "references"]) &&
          text(protection.reason),
      );
      if (detailed && protection.kind === "result") check(path(protection.directory));
      if (protection.kind === "project" || protection.kind === "unavailable-project") check(path(protection.project));
    });
  });
}

function report(value: unknown): void {
  const data = object(value);
  check(text(data.storageRoot) && (data.checkout === null || text(data.checkout)));
  if (data.operations !== undefined) operations(data.operations);
  list(data.entries, (value) => {
    const entry = object(value);
    check(
      member(entry.kind, ["builds", "dependencies", "checks", "logs"]) &&
        path(entry.directory) &&
        optionalBytes(entry.bytes),
    );
    check(entry.blockedBy === undefined || text(entry.blockedBy));
    check(entry.generation === undefined || hash(entry.generation));
    if (entry.measurement !== undefined) size(entry.measurement, { currentRead: true });
    identity(entry.identity);
  });
  if (data.tools !== undefined) {
    const tools = object(data.tools);
    strings(tools.issues);
    if (tools.operations !== undefined) operations(tools.operations);
    toolEntries(tools.entries);
  }
  for (const field of ["builders", "images"] as const)
    if (data[field] !== undefined) {
      const part = object(data[field]);
      strings(part.issues);
      if (field === "images") check(part.location === "local" || part.location === "registry");
      list(part.entries, (value) => {
        const entry = object(value);
        check(
          text(entry.key) && optionalBytes(entry.bytes) && (entry.blockedBy === undefined || text(entry.blockedBy)),
        );
        if (field === "images") {
          if (part.location === "registry") strings(entry.profiles);
          if (entry.owners !== undefined)
            list(entry.owners, (value) => {
              const owner = object(value);
              check(
                path(owner.checkout) &&
                  text(owner.profile) &&
                  (owner.retained === undefined || owner.retained === true),
              );
            });
          if (entry.otherTags !== undefined) strings(entry.otherTags);
          check(
            path(entry.checkout) &&
              text(entry.profile) &&
              text(entry.reference) &&
              text(entry.image) &&
              path(entry.lock) &&
              text(entry.identity),
          );
        } else {
          check(text(entry.builder));
          strings(entry.volumes);
          if (entry.holders !== undefined) strings(entry.holders);
          if (entry.measurement !== undefined) size(entry.measurement);
        }
      });
    }
}
function projectPlan(value: unknown): void {
  const data = object(value);
  check(
    path(data.project) && text(data.registration) && text(data.root) && hash(data.digest) && optionalBytes(data.bytes),
  );
  strings(data.blocked);
  const space = object(data.space);
  for (const key of [
    "filesystemBytes",
    "heldFilesystemBytes",
    "selectedImageFootprintBytes",
    "heldImageFootprintBytes",
    "imageReclaimableBytes",
    "reclaimableBytes",
  ])
    check(space[key] === null || bytes(space[key]));
  list(space.held, (value) => {
    const held = object(value);
    check(text(held.resource) && text(held.reason) && (held.bytes === null || bytes(held.bytes)));
    strings(held.owners);
  });
  list(data.reports, report);
}
function inventory(value: unknown): CacheInventory {
  const data = object(value);
  if (data.pendingComponents !== undefined)
    list(data.pendingComponents, (value) => {
      check(member(value, ["registry", "requirements", "references", "builds", "tools", "builders", "images", "size"]));
    });
  if (data.pendingBuildkitOwners !== undefined)
    list(data.pendingBuildkitOwners, (value) => {
      check(path(value));
    });
  report(data.inventory);
  decodeProjectRegistry({ version: 1, projects: data.projects, kept: data.kept });
  strings(data.prunable);
  strings(data.uncertainConsumers);
  for (const values of Object.values(object(data.consumers))) strings(values);
  list(data.sizes, size);
  issues(data.issues);
  return data as unknown as CacheInventory;
}
function issues(value: unknown): void {
  list(value, (value) => {
    const issue = object(value);
    check(
      member(issue.component, [
        "registry",
        "requirements",
        "references",
        "builds",
        "tools",
        "builders",
        "images",
        "size",
      ]) &&
        (issue.phase === "discovery" || issue.phase === "measurement") &&
        text(issue.message) &&
        (issue.path === undefined || text(issue.path)),
    );
  });
}
function overview(value: unknown): ProjectCacheOverview {
  const data = object(value);
  decodeProjectRegistry({ version: 1, projects: data.projects, kept: [] });
  issues(data.issues);
  for (const [id, value] of Object.entries(object(data.totals))) {
    check(/^project-[a-f0-9]{24}$/.test(id));
    const total = object(value);
    check(text(total.images));
    const quantities = object(total.quantities);
    for (const key of ["owned", "eligible", "retained", "tools", "shared"]) {
      const quantity = object(quantities[key]);
      check(
        text(quantity.text) &&
          text(quantity.title) &&
          typeof quantity.pending === "boolean" &&
          typeof quantity.uncertain === "boolean",
      );
    }
  }
  return data as unknown as ProjectCacheOverview;
}
function pinOverview(data: ObjectValue): void {
  strings(data.issues);
  const storage = (entry: ObjectValue) => bytes(entry.installedBytes) && typeof entry.sizeComplete === "boolean";
  list(data.tools, (value) => {
    const tool = object(value);
    check(text(tool.tool) && bytes(tool.projects) && bytes(tool.count) && storage(tool));
    strings(tool.languages);
    if (tool.repositories !== undefined) strings(tool.repositories);
    if (tool.versions !== undefined)
      list(tool.versions, (value) => {
        const pin = object(value);
        check(text(pin.pin) && storage(pin) && bytes(pin.installations));
        for (const field of ["repository", "packageVersion", "committedAt"])
          check(pin[field] === undefined || text(pin[field]));
        list(pin.consumers, (value) => {
          const project = object(value);
          check(path(project.path) && (project.id === undefined || text(project.id)));
          for (const field of ["project", "root", "profile", "source"]) check(text(project[field]));
        });
      });
  });
}

export function decodeCacheTask(value: unknown): CacheTask {
  const data = object(value);
  switch (data.kind) {
    case "measure":
      check(path(data.directory));
      check(data.force === undefined || typeof data.force === "boolean");
      break;
    case "inventory":
      check(data.force === undefined || typeof data.force === "boolean");
      check(data.priority === undefined || path(data.priority));
      break;
    case "setup":
      check(path(data.path) && path(data.distribution));
      break;
    case "overview":
      break;
    case "pins":
      check(path(data.distribution) && (data.expand === undefined || text(data.expand)));
      break;
    case "register":
      check(text(data.path));
      break;
    case "project":
      check(path(data.path) && (data.root === undefined || text(data.root)));
      break;
    case "apply":
      projectPlan(data.plan);
      check(typeof data.remove === "boolean");
      break;
    case "assets":
      check(data.digest === undefined || hash(data.digest));
      break;
    case "keep":
      check(path(data.identity) && typeof data.keep === "boolean");
      break;
    case "recover":
      check(path(data.directory) && (data.digest === undefined || hash(data.digest)));
      break;
    default:
      throw new InvalidInput("Unknown cache worker task");
  }
  return data as unknown as CacheTask;
}
export function decodeCacheResult<T extends keyof CacheResults>(kind: T, value: unknown): CacheResults[T] {
  const data = object(value);
  switch (kind) {
    case "measure":
      size(data.size);
      break;
    case "inventory":
      inventory(data);
      break;
    case "setup":
      check(path(data.path));
      check(setupFindings(data.findings));
      break;
    case "pins":
      pinOverview(data);
      break;
    case "overview":
      overview(data);
      break;
    case "project":
      projectPlan(data);
      break;
    case "register":
      check(data.registered === true);
      break;
    case "apply":
    case "keep":
      check(data.applied === true);
      break;
    case "recover":
      check(typeof data.applied === "boolean");
      operations([data.entry]);
      break;
    case "assets":
      check(hash(data.digest) && optionalBytes(data.bytes));
      strings(data.issues);
      toolEntries(data.entries, true);
      break;
  }
  return data as unknown as CacheResults[T];
}
export function decodeCacheProgress(value: unknown): CacheWorkerProgress {
  const data = object(value);
  if (data.kind === "metadata") return { kind: "metadata", value: inventory(data.value) };
  if (data.kind === "size") return { kind: "size", size: size(data.size) };
  if (data.kind === "overview") return { kind: "overview", value: overview(data.value) };
  if (data.kind === "project-size") {
    const { cell, text, title } = decodeProjectCacheSize({ ...object(data.size), revision: 0 });
    return { kind: "project-size", size: { cell, text, title } };
  }
  throw new InvalidInput("Unknown cache inventory progress");
}
export const decodeCacheError = decodeWorkerFailure;
