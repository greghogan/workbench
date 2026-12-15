import type { ReviewTarget } from "../review/document-reviews.js";
import { planReviewMoves } from "../tasks/planning/plan-reviews.js";
import { planningCheckouts } from "../tasks/planning/planning-retention.js";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, rmSync } from "node:fs";
import { relative } from "node:path";
import { parse } from "smol-toml";
import { gitBytes, readGitObjects, readGitPaths } from "../git/git-snapshot.js";
import { gitRevision } from "../git/refs.js";
import { gitWorktrees } from "../git/worktrees.js";
import { activeGitOperation } from "../git/finalization-refs.js";
import { repositoryStatePath, withRepositoryOperation } from "../git/repository-state.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { ownedPath, relativePath } from "../runtime/paths.js";
import { publishCheckedFiles, type CheckedFile } from "../runtime/file-publication.mjs";
import { record, records } from "../runtime/values.mjs";
import { BoundedState } from "../storage/bounded-state.js";
import { withConfigurationSnapshot } from "../configuration/configuration-snapshot.js";
import { pendingTaskAssociation, renamePendingTaskAssociations } from "../review/agent-review.js";
import { DocumentReviewStore, renamedReviewLocation } from "../review/document-reviews.js";
import { withTaskLock, queueDigest, readTaskQueue, writeTaskQueue, type TaskQueue } from "../tasks/task-queue.js";
import { renamedTaskDecisions } from "../tasks/task-decisions.js";
import { renamedTaskImplementations } from "../tasks/task-implementations.js";
import { recordInventory } from "../records/archive-store.js";
import { treeTasks } from "../tasks/task-snapshot.js";
import { transaction } from "../tasks/planning/plan-git.js";
import { recordProjectsFromData, readProjects } from "./project-configuration.js";
import { inspectProjectRelocation, relocateConsumingProject } from "./project-relocation.js";
import {
  canonicalProject,
  projectPathComparison,
  projectRegistrySnapshot,
  recoverAbandonedProjectRegistry,
  Registration,
} from "./project-registry.js";
import { registerConsumingProject } from "./project-registration.js";
import { projectIdPattern } from "./project-identity.js";
import { decodeCheckoutOwner, requireCheckoutOwner } from "./checkout-owner.js";
import { projectPaths } from "./project-paths.js";
import { inspectRenameFiles, renameFileText, type RenameFile } from "./project-rename-files.js";
import {
  observePlanningRename,
  preparePlanningRename,
  preparePlanningRenameUpdates,
  type PlanningRefChange,
} from "./project-planning-rename.js";

interface Relocation {
  selector: string;
  expected: string;
}

interface RenameOperation {
  version: 1;
  id: string;
  completed: boolean;
  checkout: string;
  head: string;
  branch: string;
  before: string;
  after: string;
  registration: string;
  relocation?: Relocation;
  files: RenameFile[];
  plans: PlanningRefChange[];
  planTargets: string[];
  planReviews?: ReviewTarget[];
  tasks: [string, string][];
  pending: string;
  queue: string;
  queueAfter: string;
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hex = (value: unknown, size: number) =>
  typeof value === "string" && value.length === size && /^[a-f0-9]+$/.test(value);
function scopeAtRevision(root: string, revision: string) {
  const entry = readGitPaths(root, revision, [projectPaths.projects]).get(projectPaths.projects);
  const contents = entry && readGitObjects(root, [entry.oid]).get(entry.oid);
  return contents ? recordProjectsFromData(parse(contents.toString()), projectPaths.projects) : [];
}

function retainedScope(root: string, oldId: string, newId: string, directory: string, pendingTip?: string): string {
  const revisions = gitBytes(root, [
    "log",
    "--first-parent",
    "--max-count=128",
    "--format=%H %P",
    "--",
    projectPaths.projects,
  ])
    .toString()
    .trim()
    .split("\n")
    .flatMap((row) => row.split(" ").slice(0, 2))
    .filter(Boolean);
  for (const revision of new Set([...(pendingTip ? [pendingTip] : []), ...revisions])) {
    if (!gitRevision(root, revision + "^{commit}")) continue;
    const configured = scopeAtRevision(root, revision);
    const old = configured.find(({ id }) => id === oldId);
    if (old?.path === directory && !configured.some(({ id }) => id === newId)) return revision;
    if (old || configured.some(({ id, path }) => id === newId && path !== directory)) break;
  }
  throw new StateConflict("Retained history cannot tie the old and new scope IDs to the same directory");
}

function retainedTaskLineage(root: string, head: string, from: string, to: string) {
  let prior: string | undefined;
  let searched = false;
  return (before: string, after: string): boolean => {
    if (!searched) {
      searched = true;
      const scope = scopeAtRevision(root, head).find(({ id }) => id === from);
      if (!scope) return false;
      try {
        prior = retainedScope(root, to, from, scope.path);
      } catch (error) {
        if (!(error instanceof StateConflict)) throw error;
      }
    }
    if (!prior) return false;
    const source = treeTasks(root, head, before).get(before);
    const destination = treeTasks(root, prior, after).get(after);
    if (!source || source.path !== destination?.path) return false;
    // A reused task number after a deletion cannot inherit the former task's decisions.
    return !gitBytes(root, [
      "--literal-pathspecs",
      "log",
      "--first-parent",
      "--no-renames",
      "--diff-filter=D",
      "--format=",
      "--name-only",
      "-z",
      `${prior}..${head}`,
      "--",
      source.path,
    ]).length;
  };
}

function linkedScopes(root: string, scope: string, checkouts: readonly string[]): string[] {
  return checkouts.filter(
    (path) => canonicalProject(path) !== root && readProjects(path).some(({ id }) => id === scope),
  );
}

function checkLinkedPlanQueues(linked: readonly string[], targets: ReadonlySet<string>): void {
  if (!targets.size) return;
  for (const path of linked)
    if (readTaskQueue(path).entries.some(({ reference }) => targets.has(reference)))
      throw new StateConflict(`${path}: release and remove queued named plans before renaming the shared scope`);
}

function scopeReviewMoves(targets: readonly ReviewTarget[], before: string, after: string) {
  return planReviewMoves(
    targets,
    (reference) => after + reference.slice(before.length),
    (location) => renamedReviewLocation(location, before, after),
  );
}

function observeRename(root: string, oldId: string | undefined, newId: string, selector?: string) {
  root = canonicalProject(root);
  const relocation = selector ? inspectProjectRelocation(selector, root, true) : undefined;
  oldId ??= relocation?.oldScope;
  if (!oldId || !projectIdPattern.test(oldId) || !projectIdPattern.test(newId) || oldId === newId)
    throw new InvalidInput("Supply distinct project IDs using lowercase letters, digits, underscores, or hyphens");
  if (activeGitOperation(root)) throw new StateConflict("Finish the current Git operation before renaming a project");
  if (relocation && relocation.oldScope !== oldId)
    throw new StateConflict("The relocation selected another root scope");
  const registration = projectRegistrySnapshot().atPath(relocation?.previous ?? root);
  if (registration?.state !== Registration.Registered)
    throw new InvalidInput("Register this checkout before renaming one of its scopes");
  const head = gitRevision(root, "HEAD");
  if (!head) throw new InvalidInput("The project needs a retained Git revision before renaming");
  const branch = checkoutBranch(root);
  const scopes = readProjects(root);
  const before = scopes.find(({ id }) => id === oldId);
  const after = scopes.find(({ id }) => id === newId);
  if (!before && !after) throw new InvalidInput("Neither project scope exists in this checkout");
  if (before && after) throw new StateConflict("The new project ID is already in use");
  const repair = !before;
  const selected = before ?? after;
  if (!selected) throw new InvalidInput("The project scope is missing");
  const pending = pendingTaskAssociation(root);
  const prior = repair ? retainedScope(root, oldId, newId, selected.path, pending.tip) : undefined;
  const files = inspectRenameFiles(root, oldId, newId, repair);
  const worktrees = gitWorktrees(root);
  const checkouts = planningCheckouts(root, worktrees);
  const plans = observePlanningRename(root, oldId, newId, worktrees);
  const queue = readTaskQueue(relocation?.previous ?? root);
  const reviewMoves = scopeReviewMoves(plans.reviews, oldId, newId);
  for (const checkout of checkouts) new DocumentReviewStore(checkout).checkRekeys(reviewMoves);
  const history = prior ? treeTasks(root, prior) : undefined;
  const tasks = recordInventory(root, selected.path, "TSK").flatMap((task): [string, string][] => {
    const suffix = ":TSK-" + task.number;
    const previous = oldId + suffix;
    if (history) {
      const old = history.get(previous);
      const path = relative(root, task.path).replaceAll("\\", "/");
      if (old?.path !== path) return [];
    }
    return [[previous, newId + suffix]];
  });
  const planTargets = new Set(plans.targets);
  const taskTargets = new Map(tasks);
  const decisionUpdates = renamedTaskDecisions(root, taskTargets, retainedTaskLineage(root, head, oldId, newId));
  const implementationUpdates = renamedTaskImplementations(root, taskTargets);
  for (const reference of [
    ...queue.entries.map((entry) => entry.reference),
    ...(queue.approvalRequests ?? []),
    ...pending.tasks,
  ]) {
    if (!reference.startsWith(oldId + ":")) continue;
    if (!taskTargets.has(reference) && !planTargets.has(reference))
      throw new StateConflict(`Cannot establish the renamed identity of ${reference}`);
  }
  const linked = linkedScopes(root, oldId, checkouts);
  checkLinkedPlanQueues(linked, planTargets);
  const mapping = renameMapping(oldId, newId, tasks, plans.targets);
  const queueAfter = queueDigest(mappedQueue(queue, mapping));
  const description = {
    registration: registration.id,
    previous: relocation?.previous ?? root,
    destination: relocation?.destination ?? root,
    oldScope: oldId,
    newScope: newId,
    repair,
    files: files.renamed.map(({ path }) => path),
    generated: files.generated.map(({ path }) => path),
    staged: files.staged,
    externalReferences: files.externalReferences,
    queued: queue.entries.filter(({ reference }) => mapping.has(reference)).map(({ reference }) => reference),
    pending: pending.tasks.filter((reference) => taskTargets.has(reference)),
    plans: plans.targets.filter((reference) => !reference.slice(reference.indexOf(":plan/") + 6).includes("/")),
    linked,
  };
  const key = digest([
    description,
    files,
    [...plans.inventory.refs],
    queueDigest(queue),
    queueAfter,
    pending.digest,
    tasks,
    decisionUpdates,
    implementationUpdates,
    head,
    branch,
    relocation?.digest,
  ]);
  return {
    preview: { ...description, digest: key },
    head,
    branch,
    files,
    plans,
    queue,
    queueAfter,
    pending,
    tasks,
    relocation,
  };
}

const checkoutBranch = (root: string) =>
  gitBytes(root, ["rev-parse", "--symbolic-full-name", "HEAD"]).toString().trim();

export type ProjectRenamePreview = ReturnType<typeof observeRename>["preview"];
export function inspectProjectRename(
  root: string,
  oldId: string | undefined,
  newId: string,
  selector?: string,
): ProjectRenamePreview {
  return withConfigurationSnapshot(() => observeRename(root, oldId, newId, selector).preview, { fresh: true });
}

export function inspectProjectRenameEdits(root: string, oldId: string | undefined, newId: string, selector?: string) {
  return withConfigurationSnapshot(
    () => {
      const { preview, files } = observeRename(root, oldId, newId, selector);
      return { preview, edits: [...files.renamed, ...files.generated] };
    },
    { fresh: true },
  );
}

function operationStore(root: string) {
  const path = repositoryStatePath(root, "project-rename-operation.json");
  return new BoundedState<RenameOperation | undefined>(
    () => path,
    16 * 1024 * 1024,
    (input) => {
      const value = record(input, "Invalid project rename operation");
      decodeCheckoutOwner({ checkoutId: value.registration, checkout: value.checkout });
      if (
        value.version !== 1 ||
        typeof value.id !== "string" ||
        !/^[a-f0-9-]{36}$/.test(value.id) ||
        typeof value.completed !== "boolean" ||
        typeof value.branch !== "string" ||
        typeof value.before !== "string" ||
        !projectIdPattern.test(value.before) ||
        typeof value.after !== "string" ||
        !projectIdPattern.test(value.after) ||
        !(hex(value.head, 40) || hex(value.head, 64)) ||
        !hex(value.registration, 24) ||
        !hex(value.pending, 64) ||
        !hex(value.queue, 64) ||
        !hex(value.queueAfter, 64)
      )
        throw new InvalidInput("Invalid project rename operation identity");
      for (const file of records(value.files, "Invalid rename files")) {
        if (typeof file.path !== "string" || file.path.split("/").includes(".git"))
          throw new InvalidInput("Invalid project rename file");
        relativePath(file.path, "project rename");
        if ((file.before !== undefined && typeof file.before !== "string") || typeof file.contents !== "string")
          throw new InvalidInput("Invalid recorded file contents");
      }
      for (const change of records(value.plans, "Invalid planning ref changes")) {
        if (
          typeof change.ref !== "string" ||
          !/^refs\/(?:heads|workbench)\/[^\s]+$/.test(change.ref) ||
          [change.before, change.after].some((id) => id !== undefined && !hex(id, 40) && !hex(id, 64))
        )
          throw new InvalidInput("Invalid planning ref change");
      }
      if (
        !Array.isArray(value.planTargets) ||
        value.planTargets.some((p: unknown) => typeof p !== "string") ||
        !Array.isArray(value.tasks) ||
        value.tasks.some(
          (pair: unknown) =>
            !Array.isArray(pair) || pair.length !== 2 || pair.some((p: unknown) => typeof p !== "string"),
        )
      )
        throw new InvalidInput("Invalid renamed record identities");
      if (value.planReviews !== undefined)
        for (const target of records(value.planReviews, "Invalid renamed plan reviews"))
          if (
            target.unit !== "plan" ||
            typeof target.target !== "string" ||
            !value.planTargets.includes(target.target) ||
            (target.instance !== undefined && !hex(target.instance, 40) && !hex(target.instance, 64))
          )
            throw new InvalidInput("Invalid renamed plan review identity");
      if (value.relocation !== undefined) {
        const moved = record(value.relocation, "Invalid relocation");
        if (!hex(moved.selector, 24) || !hex(moved.expected, 64)) throw new InvalidInput("Invalid relocation");
      }
      return value as unknown as RenameOperation;
    },
    () => undefined,
  );
}

function readyRenameFiles(root: string, files: readonly RenameFile[]): CheckedFile[] {
  return files.flatMap((entry) => {
    const current = renameFileText(root, entry.path);
    const contents = Buffer.from(entry.contents, "base64");
    if (current?.equals(contents)) return [];
    const before = entry.before === undefined ? undefined : Buffer.from(entry.before, "base64");
    if (current ? !before?.equals(current) : before !== undefined)
      throw new StateConflict(`${entry.path} changed during rename; preserve the edit before recovery`);
    const path = ownedPath(root, entry.path);
    const mode = lstatSync(path, { throwIfNoEntry: false })?.mode;
    return [{ path, contents, expected: before, ...(mode === undefined ? {} : { mode: mode & 0o777 }) }];
  });
}

function renameMapping(before: string, after: string, tasks: [string, string][], targets: string[]) {
  const mapping = new Map(tasks);
  for (const target of targets) mapping.set(target, after + target.slice(before.length));
  return mapping;
}

function mappedQueue(queue: TaskQueue, mapping: ReadonlyMap<string, string>): TaskQueue {
  const entries = queue.entries.map((entry) => {
    const reference = mapping.get(entry.reference);
    return reference ? { ...entry, reference } : entry;
  });
  const requests = queue.approvalRequests?.map((ref) => mapping.get(ref) ?? ref);
  if (
    !queue.approvalRequests?.some((ref) => mapping.has(ref)) &&
    entries.every((entry, index) => entry === queue.entries[index])
  )
    return queue;
  if (new Set(entries.map(({ reference }) => reference)).size !== entries.length)
    throw new StateConflict("The new scope already has conflicting queue entries");
  return { ...queue, revision: queue.revision + 1, entries, ...(requests ? { approvalRequests: requests } : {}) };
}

function preparedQueue(root: string, operation: RenameOperation, mapping: ReadonlyMap<string, string>) {
  const queue = readTaskQueue(root);
  const current = queueDigest(queue);
  if (current === operation.queueAfter) return;
  if (current !== operation.queue)
    throw new StateConflict("Task queue changed during project rename; preserve it before recovery");
  const next = mappedQueue(queue, mapping);
  if (queueDigest(next) !== operation.queueAfter)
    throw new StateConflict("The recovered task queue differs from the rename preview");
  return next;
}

export async function recoverProjectRename(root: string, signal?: AbortSignal): Promise<boolean> {
  root = canonicalProject(root);
  const storage = operationStore(root);
  const operation = storage.read();
  if (!operation) return false;
  const owner = decodeCheckoutOwner({ checkoutId: operation.registration, checkout: operation.checkout });
  requireCheckoutOwner(root, owner, "this project rename");
  if (!operation.completed) {
    recoverAbandonedProjectRegistry();
    if (activeGitOperation(root))
      throw new StateConflict("Finish the current Git operation before recovering the rename");
    if (gitRevision(root, "HEAD") !== operation.head || checkoutBranch(root) !== operation.branch)
      throw new StateConflict("The checkout revision changed; preserve the new commits before recovering the rename");
    if (operation.relocation && projectRegistrySnapshot().atPath(root)?.id !== operation.registration) {
      readyRenameFiles(root, operation.files);
      await relocateConsumingProject(operation.relocation.selector, root, operation.relocation.expected, signal, true);
    }
    const taskMapping = new Map(operation.tasks);
    const mapping = renameMapping(operation.before, operation.after, operation.tasks, operation.planTargets);

    withRepositoryOperation(
      root,
      () => {
        withTaskLock(root, () => {
          const current = storage.read();
          if (!current || current.completed) return;
          if (current.id !== operation.id) throw new StateConflict("A different project rename is pending");
          if (gitRevision(root, "HEAD") !== operation.head || checkoutBranch(root) !== operation.branch)
            throw new StateConflict(
              "The checkout revision changed; preserve the new commits before recovering the rename",
            );
          const checkouts = planningCheckouts(root);
          if (operation.planTargets.length)
            checkLinkedPlanQueues(linkedScopes(root, operation.before, checkouts), new Set(operation.planTargets));
          const queue = preparedQueue(root, operation, mapping);
          const planning = preparePlanningRenameUpdates(root, operation.plans);
          const pending = pendingTaskAssociation(root);
          if (pending.tasks.some((reference) => taskMapping.has(reference)) && pending.digest !== operation.pending)
            throw new StateConflict("Pending publication associations changed during project rename");
          const reviewTargets =
            operation.planReviews ?? operation.planTargets.map((target) => ({ unit: "plan", target }));
          const reviewMoves = scopeReviewMoves(reviewTargets, operation.before, operation.after);
          const stores = checkouts.map((checkout) => new DocumentReviewStore(checkout));
          for (const store of stores) store.checkRekeys(reviewMoves);
          const sameRetainedTask = retainedTaskLineage(root, operation.head, operation.before, operation.after);
          renamedTaskDecisions(root, taskMapping, sameRetainedTask);
          renamedTaskImplementations(root, taskMapping);
          publishCheckedFiles(readyRenameFiles(root, operation.files), (path) =>
            ownedPath(root, relative(root, path).replaceAll("\\", "/")),
          );
          transaction(root, planning);
          renamedTaskDecisions(root, taskMapping, sameRetainedTask, true);
          renamedTaskImplementations(root, taskMapping, true);
          renamePendingTaskAssociations(root, taskMapping, operation.pending);
          if (queue) writeTaskQueue(root, queue);
          const rewriteLocation = (location: string) =>
            renamedReviewLocation(location, operation.before, operation.after);
          const checkoutPath = projectPathComparison(root);
          for (const store of stores) store.rekeyAll(reviewMoves);
          for (const checkout of checkouts)
            new DocumentReviewStore(checkout).renameScope(
              operation.before,
              operation.after,
              rewriteLocation,
              projectPathComparison(canonicalProject(checkout)) !== checkoutPath,
            );
        });
      },
      "project-rename",
    );
    await withConfigurationSnapshot(() => registerConsumingProject(root, signal), { fresh: true });
  }
  withRepositoryOperation(
    root,
    () => {
      const current = storage.read();
      if (!current) return;
      if (current.id !== operation.id) throw new StateConflict("A different project rename is pending");
      storage.write({ ...current, completed: true });
      rmSync(repositoryStatePath(root, "project-rename-operation.json"), { force: true });
    },
    "project-rename",
  );
  return true;
}

export async function renameProjectScope(
  root: string,
  oldId: string | undefined,
  newId: string,
  expected: string,
  selector?: string,
  signal?: AbortSignal,
) {
  root = canonicalProject(root);
  const preview = withRepositoryOperation(
    root,
    () => {
      const storage = operationStore(root);
      if (storage.read()) throw new StateConflict("Use workbench project recover to finish the pending rename");
      const observed = withConfigurationSnapshot(() => observeRename(root, oldId, newId, selector), { fresh: true });
      if (observed.preview.digest !== expected)
        throw new StateConflict("The project rename preview is stale; inspect it again");
      const before = observed.preview.oldScope;
      const plans = preparePlanningRename(root, before, newId, observed.plans);
      storage.write({
        version: 1,
        id: randomUUID(),
        completed: false,
        checkout: root,
        head: observed.head,
        branch: observed.branch,
        before,
        after: newId,
        registration: observed.preview.registration,
        ...(observed.relocation
          ? { relocation: { selector: observed.relocation.registration, expected: observed.relocation.digest } }
          : {}),
        files: [...observed.files.renamed, ...observed.files.generated],
        plans,
        planTargets: observed.plans.targets,
        planReviews: observed.plans.reviews,
        tasks: observed.tasks,
        pending: observed.pending.digest,
        queue: queueDigest(observed.queue),
        queueAfter: observed.queueAfter,
      });
      return observed.preview;
    },
    "project-rename",
  );
  await recoverProjectRename(root, signal);
  return preview;
}
