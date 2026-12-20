import { PublicationBlocker, type ReviewFinding } from "../git/publication-blocker.js";
import { isDeepStrictEqual } from "node:util";
import { gitAncestor, gitRevision } from "../git/refs.js";
import { withReceiptRetention } from "./review-retention.js";
import { acceptedAgentContext } from "./review-authority.js";
import { projectPaths } from "../projects/project-paths.js";
import { defaultReviewPolicy } from "../configuration/config-schema.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { parse as parseToml } from "smol-toml";
import { commitVersion } from "./review-units.js";
import { checkProvisionalPush, pendingMergeParents, retainedProvisionalCommits } from "../git/commit-history.js";
import { gitBytes, readCommitTrees, readGitObjects, stagedReviewTree, workingReviewTree } from "../git/git-snapshot.js";
import { repositoryLocation, withRepositoryReads } from "../git/repository-reads.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { record, records, string, strings } from "../runtime/values.mjs";
import { BoundedState } from "../storage/bounded-state.js";
import { withCacheLocksSync } from "../storage/cache-lock.js";
import { readTaskQueue } from "../tasks/task-queue.js";
import { readTaskDecisions } from "../tasks/task-decisions.js";
import { taskDecisionEvidence, taskDecisionsByReference } from "../tasks/task-approvals.js";
import { baselineTasks, tasksByLogicalPath, treeTasks } from "../tasks/task-snapshot.js";
import { checkSerializedTaskHistory } from "../git/serialized-tasks.js";

export enum AgentReviewKind {
  Changes = "changes",
  Task = "task",
}
export interface AgentReview {
  kind: AgentReviewKind;
  base: string;
  tree: string;
  parentTrees?: string[];
  tasks: string[];
  summary: string;
  verification: string;
  reviewed: string;
}
export interface ReviewPolicy {
  changes: boolean;
  tasks: boolean;
  task_approvals: boolean;
  serialized_tasks: boolean;
}
const oid = (value: unknown) => {
  const text = string(value, "Missing Git tree identity");
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(text)) throw new InvalidInput("Invalid Git tree identity");
  return text;
};
type ChangeContext = Pick<AgentReview, "base" | "tree" | "parentTrees">;
const changeContextKey = ({ base, tree, parentTrees }: ChangeContext) =>
  JSON.stringify([base, tree, ...(parentTrees ? [parentTrees] : [])]);
const sameParents = (left?: string[], right?: string[]) => JSON.stringify(left) === JSON.stringify(right);

export const reviewIdentity = (review: Pick<AgentReview, "kind" | "base" | "tree" | "tasks" | "parentTrees">) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        review.kind,
        review.base,
        review.tree,
        [...review.tasks].sort(),
        ...(review.parentTrees ? [review.parentTrees] : []),
      ]),
    )
    .digest("hex");
const git = (root: string, args: string[], input?: string) => gitBytes(root, args, input).toString().trim();
export function reviewTree(root: string, revision: string): string {
  if (revision.startsWith("-") || /[\0\r\n]/.test(revision)) throw new InvalidInput("Invalid review revision");
  return oid(git(root, ["rev-parse", "--verify", `${revision}^{tree}`]));
}
export function emptyReviewTree(root: string): string {
  return oid(git(root, ["mktree"], ""));
}
type ReviewHead = Pick<ReturnType<typeof commitVersion>, "revision" | "tree" | "parents">;

function reviewHead(root: string): ReviewHead | undefined {
  let line: string;
  try {
    line = git(root, ["log", "-1", "--no-show-signature", "--format=%H %T %P", "HEAD", "--"]);
  } catch (error) {
    if (!gitRevision(root, "HEAD")) return undefined;
    throw error;
  }
  const [revision, tree, ...parents] = line.split(" ");
  return { revision: oid(revision), tree: oid(tree), parents: parents.map(oid) };
}
function proposedParents(root: string, head: ReviewHead | undefined, amend = false): string[] {
  if (!head) return [];
  return amend ? head.parents : [head.revision, ...pendingMergeParents(root)];
}
function mergeParentTrees(root: string, parents: readonly string[], first?: string): string[] | undefined {
  if (parents.length > 256) throw new InvalidInput("Too many merge parents to retain a review context");
  return parents.length > 1
    ? parents.map((parent, index) => (index === 0 && first ? first : reviewTree(root, parent)))
    : undefined;
}
function firstParentTree(root: string, parents: readonly string[]): string {
  return parents[0] ? reviewTree(root, parents[0]) : emptyReviewTree(root);
}
function contextForParents(root: string, tree: string, parents: readonly string[]): ChangeContext {
  const parentTrees = mergeParentTrees(root, parents);
  return { base: parentTrees?.[0] ?? firstParentTree(root, parents), tree, ...(parentTrees ? { parentTrees } : {}) };
}
interface AgentReviewSelection {
  base?: string;
  amend?: boolean;
  staged?: boolean;
  tasks?: string[];
  commit?: string;
}

/** A receipt, its baseline and the outgoing tip can name the same immutable tree.
 * Keep parsed task records only for the lifetime of this review operation. */
function reviewTasks(root: string) {
  const snapshots = new Map<string, ReturnType<typeof treeTasks>>();
  return (tree: string, baseline = false) => {
    const key = (baseline ? "before:" : "current:") + tree;
    let tasks = snapshots.get(key);
    if (!tasks) {
      tasks = baseline ? baselineTasks(root, tree) : treeTasks(root, tree);
      // A serialized push advances by one tree per delivery. Keep adjacent
      // snapshots and a baseline without retaining every historical task body.
      if (snapshots.size >= 3) snapshots.delete(snapshots.keys().next().value ?? "");
      snapshots.set(key, tasks);
    }
    return tasks;
  };
}

function captureAgentReview(root: string, kind: AgentReviewKind, options: AgentReviewSelection) {
  if (
    options.commit !== undefined &&
    ((kind === AgentReviewKind.Changes && options.base !== undefined) || options.amend || options.staged)
  )
    throw new InvalidInput("Select a retained commit or current files, without mixing review boundaries");
  const unit = options.commit !== undefined ? commitVersion(root, options.commit) : undefined;
  const head = (kind === AgentReviewKind.Changes ? !unit : !options.base) ? reviewHead(root) : undefined;
  const parents = kind === AgentReviewKind.Changes ? (unit?.parents ?? proposedParents(root, head, options.amend)) : [];
  const first = options.amend ? undefined : head?.tree;
  const parentTrees = mergeParentTrees(root, parents, first);
  if (parentTrees && options.base !== undefined)
    throw new InvalidInput("Review the merge against all of its parents without selecting a separate base");
  let base: string;
  if (options.base) base = reviewTree(root, options.base);
  else if (kind === AgentReviewKind.Changes) base = parentTrees?.[0] ?? first ?? firstParentTree(root, parents);
  else if (!head) base = emptyReviewTree(root);
  else if (options.amend) base = firstParentTree(root, head.parents);
  else throw new InvalidInput("Task review requires --base naming the start of the accumulated work");
  const tree = unit?.tree ?? (options.staged ? stagedReviewTree(root) : workingReviewTree(root, head?.tree));
  const tasksAt = reviewTasks(root);
  const readTasks = () => tasksAt(tree);
  const associated = [...(options.tasks ?? [])];
  if (kind !== AgentReviewKind.Task || !associated.length) {
    const tasks = readTasks(),
      previous = tasksAt(base, true);
    for (const [reference, task] of tasks) {
      const prior = previous.get(reference);
      if (
        ["Approved", "Accepted"].includes(task.status) &&
        (prior?.digest !== task.digest || prior.workDigest !== task.workDigest)
      )
        associated.push(reference);
    }
    for (const entry of unit ? [] : readTaskQueue(root).entries)
      if (["Active", "Implemented"].includes(entry.state) && tasks.get(entry.reference)?.status === "Approved")
        associated.push(entry.reference);
    if (kind === AgentReviewKind.Task) associated.push(...pendingTasks(root, unit?.revision));
  }
  const review: AgentReview = {
    kind,
    base,
    tree,
    ...(parentTrees ? { parentTrees } : {}),
    tasks: [...new Set(associated)].sort(),
    summary: "",
    verification: "",
    reviewed: new Date().toISOString(),
  };
  return { review, readTasks, head };
}

export function proposedAgentReview(
  root: string,
  kind: AgentReviewKind,
  options: AgentReviewSelection = {},
): AgentReview {
  return withRepositoryReads(() => captureAgentReview(root, kind, options).review);
}
export function receiptPath(root: string): string {
  const path = "workbench/agent-reviews.json";
  return repositoryLocation(root, path, () => resolve(root, git(root, ["rev-parse", "--git-path", path])));
}
interface ReviewState {
  version: 3;
  reviews: AgentReview[];
  pending: { scope: string; tip: string; tasks: string[] }[];
}
function decode(input: unknown): ReviewState {
  const value = record(input, "Invalid agent review receipts");
  if (value.version !== 3) throw new InvalidInput("Unsupported agent review receipt version");
  const entries = records(value.reviews, "Invalid agent reviews");
  if (entries.length > 4096) throw new InvalidInput("Agent review receipt limit exceeded");
  const reviews = entries.map((entry) => {
    const kind = Object.values(AgentReviewKind).find((kind) => kind === entry.kind);
    if (!kind) throw new InvalidInput("Invalid agent review kind");
    const tasks = strings(entry.tasks, "Invalid reviewed tasks");
    if (tasks.some((task) => !/^[a-z][a-z0-9_-]*:TSK-[0-9A-Z]+$/.test(task)))
      throw new InvalidInput("Invalid reviewed task reference");
    const summary = string(entry.summary, "Missing review summary"),
      verification = string(entry.verification, "Missing review verification"),
      reviewed = string(entry.reviewed, "Missing review time");
    if (
      !summary.trim() ||
      !verification.trim() ||
      summary.length > 16384 ||
      verification.length > 16384 ||
      !Number.isFinite(Date.parse(reviewed))
    )
      throw new InvalidInput("Invalid review assessment");
    const base = oid(entry.base);
    const parentTrees =
      entry.parentTrees === undefined ? undefined : strings(entry.parentTrees, "Invalid merge parent trees").map(oid);
    if (
      parentTrees &&
      (kind !== AgentReviewKind.Changes ||
        parentTrees.length < 2 ||
        parentTrees.length > 256 ||
        parentTrees[0] !== base)
    )
      throw new InvalidInput("Invalid merge review context");
    return {
      kind,
      base,
      tree: oid(entry.tree),
      ...(parentTrees ? { parentTrees } : {}),
      tasks,
      summary,
      verification,
      reviewed,
    };
  });
  if (new Set(reviews.map(reviewIdentity)).size !== reviews.length)
    throw new InvalidInput("Duplicate agent review kind");
  const pending = records(value.pending, "Invalid pending task associations").map((entry) => ({
    scope: string(entry.scope, "Missing work scope"),
    tip: oid(entry.tip),
    tasks: strings(entry.tasks, "Invalid pending tasks"),
  }));
  if (
    new Set(pending.map((entry) => entry.scope)).size !== pending.length ||
    pending.some(
      (entry) =>
        !entry.scope ||
        /[\0\r\n]/.test(entry.scope) ||
        entry.tasks.some((task) => !/^[a-z][a-z0-9_-]*:TSK-[0-9A-Z]+$/.test(task)),
    )
  )
    throw new InvalidInput("Invalid pending task associations");
  return { version: 3, reviews, pending };
}
const store = (path: string) =>
  new BoundedState<ReviewState>(
    () => path,
    64 * 1024 * 1024,
    decode,
    () => ({ version: 3, reviews: [], pending: [] }),
  );
function withReviewState(root: string, update: (state: ReviewState, target: BoundedState<ReviewState>) => void) {
  const path = receiptPath(root),
    target = store(path);
  withCacheLocksSync([path], () => {
    update(target.read(), target);
  });
}
function readReviews(root: string): AgentReview[] {
  return store(receiptPath(root)).read().reviews;
}
/** Validate local receipt data with the application selected for an update, without changing attestations. */
export function validateAgentReviewState(root: string): void {
  store(receiptPath(root)).read();
}
function retainAgentReviews(
  root: string,
  previous: AgentReview[],
  options: AgentReviewSelection,
  { review, head }: ReturnType<typeof captureAgentReview>,
) {
  // Recording immutable history should never have to snapshot unrelated, possibly unreadable work.
  // Normal staged and working reviews prune obsolete receipts with the current checkout in hand.
  if (options.commit !== undefined) return previous;
  let retained: Set<string> | undefined;
  let committed: Set<string> | undefined;
  let taskHistoryIncomplete = false;
  let stagedTree = options.staged ? review.tree : undefined;
  let workingTree = !options.staged ? review.tree : undefined;
  return withReceiptRetention(
    () =>
      previous.filter((entry) => {
        if (entry.tree === review.tree) return true;
        if (entry.kind === AgentReviewKind.Task) {
          if (taskHistoryIncomplete) return true;
          if (!committed) {
            const tip = review.kind === AgentReviewKind.Changes ? head?.revision : gitRevision(root, "HEAD");
            const trees = tip
              ? git(root, ["log", "--format=%T", "--max-count=4097", "--branches", tip]).trimEnd().split("\n")
              : [];
            if (trees.length > 4096) {
              taskHistoryIncomplete = true;
              return true;
            }
            committed = new Set(trees);
          }
          if (committed.has(entry.tree)) return true;
        } else if ((retained ??= retainedChangeContexts(root)).has(changeContextKey(entry))) return true;
        stagedTree ??= stagedReviewTree(root);
        if (entry.tree === stagedTree) return true;
        workingTree ??= workingReviewTree(root);
        return entry.tree === workingTree;
      }),
    () => previous,
  );
}
export function recordAgentReview(
  root: string,
  kind: AgentReviewKind,
  options: AgentReviewSelection,
  { expected, summary, verification }: { expected: string; summary: string; verification: string },
): AgentReview {
  return withRepositoryReads(() => {
    // The receipt names this immutable tree. A later commit still checks its own staged tree.
    const observed = readReviews(root);
    const captured = captureAgentReview(root, kind, options);
    const { review, readTasks } = captured;
    if (reviewIdentity(review) !== expected)
      throw new StateConflict("Review snapshot changed; inspect it again before recording review");
    for (const task of review.tasks)
      if (!readTasks().has(task)) throw new InvalidInput(`Reviewed task not found in the selected snapshot: ${task}`);
    review.summary = summary;
    review.verification = verification;
    // History and a private-index capture can take seconds on network storage.
    // Never hold the receipt lock for either, or delete evidence added during the scan.
    const other = (entry: AgentReview) => reviewIdentity(entry) !== expected;
    const retained = retainAgentReviews(root, observed.filter(other), options, captured);
    withReviewState(root, (state, target) => {
      const entries = isDeepStrictEqual(state.reviews, observed) ? retained : state.reviews.filter(other);
      target.write({ ...state, reviews: [...entries, review] });
    });
    return review;
  });
}
function workScope(root: string): string {
  const result = spawnSync("git", ["-C", root, "symbolic-ref", "--quiet", "HEAD"], { encoding: "utf8" });
  if (result.status === 0) return result.stdout.trim();
  if (result.status === 1) return "detached";
  throw new InvalidInput("Cannot identify current work scope");
}
export function pendingTaskAssociation(root: string) {
  const selected = store(receiptPath(root))
    .read()
    .pending.find((entry) => entry.scope === workScope(root));
  return {
    tasks: selected?.tasks ?? [],
    tip: selected?.tip,
    digest: createHash("sha256")
      .update(JSON.stringify(selected ?? null))
      .digest("hex"),
  };
}

export function renamePendingTaskAssociations(
  root: string,
  mapping: ReadonlyMap<string, string>,
  expected: string,
): void {
  const scope = workScope(root);
  withReviewState(root, (state, target) => {
    const selected = state.pending.find((entry) => entry.scope === scope);
    if (!selected?.tasks.some((reference) => mapping.has(reference))) return;
    if (createHash("sha256").update(JSON.stringify(selected)).digest("hex") !== expected)
      throw new StateConflict("Pending publication associations changed during project rename");
    selected.tasks = [...new Set(selected.tasks.map((reference) => mapping.get(reference) ?? reference))].sort();
    target.write(state);
  });
}

function pendingTasks(root: string, tip?: string): string[] {
  const state = store(receiptPath(root)).read();
  if (!tip) return state.pending.find((entry) => entry.scope === workScope(root))?.tasks ?? [];
  const refs = new Map(
    git(root, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"])
      .split("\n")
      .filter(Boolean)
      .map((row) => row.split(" ")) as [string, string][],
  );
  const revision = git(root, ["rev-parse", "--verify", `${tip}^{commit}`]);
  const detachedTip = workScope(root) === "detached" ? git(root, ["rev-parse", "HEAD"]) : undefined;
  return [
    ...new Set(
      state.pending
        .filter(
          (entry) =>
            refs.get(entry.scope) === revision ||
            entry.tip === revision ||
            (entry.scope === "detached" && detachedTip === revision),
        )
        .flatMap((entry) => entry.tasks),
    ),
  ];
}
export function finishAgentCommit(root: string, expected?: string): void {
  const head = reviewHead(root);
  if (expected !== undefined && head?.revision !== expected) throw new Error("HEAD changed after the commit was saved");
  if (!head) return;
  const retained = retainedChangeContexts(root);
  const { tree: committed, revision: tip } = head,
    parentTrees = mergeParentTrees(root, head.parents),
    scope = workScope(root);
  withReviewState(root, (state, target) => {
    const original = JSON.stringify(state);
    const consumed = state.reviews.filter(
      (entry) =>
        entry.kind === AgentReviewKind.Changes &&
        entry.tree === committed &&
        sameParents(entry.parentTrees, parentTrees),
    );
    const tasks = [
      ...new Set([
        ...(state.pending.find((entry) => entry.scope === scope)?.tasks ?? []),
        ...consumed.flatMap((entry) => entry.tasks),
      ]),
    ];
    const published =
      tasks.length || state.reviews.some((entry) => entry.kind === AgentReviewKind.Task)
        ? publishedReviewState(root, scope)
        : undefined;
    const live = new Set(git(root, ["for-each-ref", "--format=%(refname)", "refs/heads"]).split("\n"));
    state.pending = state.pending.filter(
      (entry) => entry.scope !== scope && (entry.scope === "detached" || live.has(entry.scope)),
    );
    const pending =
      published && tasks.length
        ? gitAncestor(root, tip, published.upstream)
          ? []
          : unpublishedTasks(tasks, baselineTasks(root, published.upstream), treeTasks(root, committed))
        : tasks;
    if (pending.length) state.pending.push({ scope, tip, tasks: pending });
    state.reviews = state.reviews.filter((entry) =>
      entry.kind === AgentReviewKind.Task
        ? !published?.obsolete.has(entry.tree)
        : retained.has(changeContextKey(entry)),
    );
    if (JSON.stringify(state) !== original) target.write(state);
  });
}
export function reviewPolicy(root: string, tree: string): ReviewPolicy {
  return decodeReviewPolicy(
    readGitObjects(root, [`${tree}:${projectPaths.config}`]).get(`${tree}:${projectPaths.config}`),
  );
}
function decodeReviewPolicy(contents: Buffer | undefined): ReviewPolicy {
  // A parent predating adoption (including the empty tree) contributes no policy.
  if (!contents) return { changes: false, tasks: false, task_approvals: false, serialized_tasks: false };
  const config = parseToml(contents.toString());
  const value = record(config.review ?? {}, "Invalid review policy");
  for (const key of ["changes", "tasks", "task_approvals", "serialized_tasks"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      throw new InvalidInput(`Invalid review policy: ${key} must be a boolean`);
  return {
    changes: typeof value.changes === "boolean" ? value.changes : defaultReviewPolicy.changes,
    tasks: typeof value.tasks === "boolean" ? value.tasks : defaultReviewPolicy.tasks,
    task_approvals:
      typeof value.task_approvals === "boolean" ? value.task_approvals : defaultReviewPolicy.task_approvals,
    serialized_tasks:
      typeof value.serialized_tasks === "boolean" ? value.serialized_tasks : defaultReviewPolicy.serialized_tasks,
  };
}
function loadReviewPolicies(root: string, trees: Iterable<string>, cache: Map<string, ReviewPolicy>): void {
  const missing = [...new Set(trees)].filter((tree) => !cache.has(tree));
  if (!missing.length) return;
  const objects = readGitObjects(
    root,
    missing.map((tree) => `${tree}:${projectPaths.config}`),
  );
  const decoded = new Map<Buffer | undefined, ReviewPolicy>();
  for (const tree of missing) {
    const bytes = objects.get(`${tree}:${projectPaths.config}`);
    const policy = decoded.get(bytes) ?? decodeReviewPolicy(bytes);
    decoded.set(bytes, policy);
    cache.set(tree, policy);
  }
}
export function checkAgentCommit(root: string, tree?: string, provisional = false): void {
  withRepositoryReads(() => {
    const selected = tree ?? stagedReviewTree(root);
    const head = reviewHead(root);
    const parentTrees = mergeParentTrees(root, proposedParents(root, head), head?.tree);
    const context = {
      base: head?.tree ?? emptyReviewTree(root),
      tree: selected,
      ...(parentTrees ? { parentTrees } : {}),
    };
    const policy = reviewContextPolicy(root, context);
    if (!policy.changes && !policy.task_approvals) return;
    let associated: string[] = [];
    if (policy.changes) {
      const contexts = new Set([changeContextKey(context)]);
      if (!context.parentTrees) contexts.add(changeContextKey(contextForParents(root, selected, head?.parents ?? [])));
      const matched = readReviews(root).filter(
        (entry) => entry.kind === AgentReviewKind.Changes && contexts.has(changeContextKey(entry)),
      );
      if (!matched.length)
        throw new InvalidInput(
          "Change review is required for this staged snapshot. Complete the review, then record it with 'workbench review changes --record'.",
        );
      associated = [...new Set(matched.flatMap((entry) => entry.tasks))];
    }
    if (policy.task_approvals) {
      const tasksAt = reviewTasks(root);
      const issues = taskDecisionIssues(root, {
        tasks: tasksAt(selected),
        previous: tasksAt(context.base, true),
        associated: new Set(associated),
        provisional,
      });
      if (issues.size) throw new InvalidInput([...issues.values()].map((issue) => issue.message).join("\n"));
    }
  });
}

function reviewContextPolicy(
  root: string,
  { base, tree, parentTrees }: ChangeContext,
  cache = new Map<string, ReviewPolicy>(),
): ReviewPolicy {
  const trees = [base, tree, ...(parentTrees?.slice(1) ?? [])];
  loadReviewPolicies(root, trees, cache);
  const policy = { changes: false, tasks: false, task_approvals: false, serialized_tasks: false };
  for (const tree of trees) {
    const other = cache.get(tree);
    if (!other) throw new Error("Review policy was not loaded");
    policy.changes ||= other.changes;
    policy.tasks ||= other.tasks;
    policy.task_approvals ||= other.task_approvals;
    policy.serialized_tasks ||= other.serialized_tasks;
  }
  return policy;
}

function taskDecisionIssues(
  root: string,
  {
    tasks,
    previous,
    associated,
    publishing,
    only,
    provisional,
  }: {
    tasks: ReturnType<typeof treeTasks>;
    previous: ReturnType<typeof treeTasks>;
    associated: ReadonlySet<string>;
    publishing?: boolean;
    only?: ReadonlySet<string> | undefined;
    provisional?: boolean;
  },
): Map<string, ReviewFinding> {
  const decisions = taskDecisionsByReference(readTaskDecisions(root));
  const issues = new Map<string, ReviewFinding>();
  function report(task: string, reason: ReviewFinding["reason"], message: string, remedy: string) {
    issues.set(task, { task, reason, message, remedy });
  }
  for (const reference of associated)
    if (!tasks.has(reference))
      report(
        reference,
        "missing-task",
        `${reference}: associated task is missing from the reviewed snapshot.`,
        "Restore the task record or correct the review association.",
      );
  for (const [reference, task] of tasks) {
    if (only && !only.has(reference)) continue;
    const prior = previous.get(reference);
    const associatedTask = associated.has(reference);
    const decided = task.status === "Approved" || task.status === "Accepted";
    if (!associatedTask && (!decided || (prior?.digest === task.digest && prior.workDigest === task.workDigest)))
      continue;
    if (!decided) {
      report(
        reference,
        "approval",
        `${reference}: approve the plan for the associated implementation.`,
        "Review and approve the plan.",
      );
      continue;
    }
    if (associatedTask && publishing && task.status !== "Accepted") {
      report(
        reference,
        "acceptance",
        `${reference}: human acceptance is required before publishing implementation.`,
        "Review and accept the outcome.",
      );
      continue;
    }
    const { approval, latest, latestAccepted, accepted, acceptanceUnavailable, snapshot, matches, approvedScope } =
      taskDecisionEvidence(root, decisions.get(reference) ?? [], task.digest, task.outcome, task.planScope);
    if (approval?.source === "developer-requested-review" && !approvedScope) {
      report(
        reference,
        "scope",
        `${reference}: the project review scope changed; obtain approval of the revised plan.`,
        "Review and approve the revised plan.",
      );
      continue;
    }
    const samePriorPlan =
      prior && ["Approved", "Accepted"].includes(prior.status) && prior.planScope() === task.planScope();
    const renewedPlan = provisional && prior?.status === "Accepted" && latest === approval && approvedScope;
    if (task.status === "Accepted" && !latest) {
      report(
        reference,
        "missing-evidence",
        `${reference}: the accepted task has no recorded human decision. Use 'workbench task accept ${reference}' or Accept outcome on the task page to review the delivered work.`,
        "Review and accept the current outcome.",
      );
    } else if (!latestAccepted && (snapshot ? !matches : !samePriorPlan && approval?.digest !== task.digest)) {
      report(
        reference,
        "approval",
        `${reference}: human plan approval is required for the current version; use 'workbench task approve' or the task page.`,
        "Review and approve the current plan.",
      );
    } else if (publishing && task.status !== "Accepted") {
      report(
        reference,
        "acceptance",
        `${reference}: human acceptance is required before publishing implementation.`,
        "Review and accept the outcome.",
      );
    } else if (task.status === "Accepted" && !accepted && !renewedPlan) {
      report(
        reference,
        acceptanceUnavailable ? "missing-evidence" : "outdated-outcome",
        acceptanceUnavailable
          ? `${reference}: previous human acceptance evidence is unavailable. Review the current outcome.`
          : `${reference}: human acceptance does not cover the current task record and its supporting files. Review the current outcome.`,
        "Review and accept the current outcome.",
      );
    }
  }
  return issues;
}
export function checkAgentPush(root: string, tip: string, remote: string, published?: () => string[]): void {
  withRepositoryReads(() => {
    checkProvisionalPush(root, tip, remote);
    checkAgentPublication(root, tip, remote, published ? { receiverCommits: published } : {});
  });
}

function publicationReviewRange(
  newDestination: boolean,
  base: string,
  empty: string,
  boundary: string | undefined,
  remote: string,
  tip: string,
) {
  const start = newDestination ? (base === empty ? empty : (boundary ?? base)) : remote;
  const command = `workbench review task --base ${start} --commit ${tip}`;
  const range = newDestination
    ? base === empty
      ? "new destination, full snapshot"
      : "new destination, shared boundary"
    : "existing destination, remote tip";
  return { command, range, start };
}

/** Only immutable tree contents and repository policy are shared by this invocation's branch ranges. */
export function publicationSnapshot(root: string) {
  return { policies: new Map<string, ReviewPolicy>(), tasksAt: reviewTasks(root) };
}

function outgoingHistory(
  root: string,
  tip: string,
  remote: string,
  receiverCommits: (() => string[]) | undefined,
  policies: Map<string, ReviewPolicy>,
) {
  const newDestination = /^0+$/.test(remote);
  const published = newDestination ? (receiverCommits?.() ?? []) : [remote];
  const rows = git(
    root,
    ["log", "--topo-order", "--no-show-signature", "--format=%H %T %P", "--stdin"],
    [tip, ...published.map((revision) => `^${revision}`)].join("\n") + "\n",
  )
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [commit, contents, ...parents] = row.trim().split(" ");
      if (!commit || !contents) throw new InvalidInput("Invalid outgoing Git history");
      return { commit, contents: oid(contents), parents };
    });
  const tree = rows[0]?.contents;
  if (!tree) return undefined;
  const knownTrees = new Map(rows.map((row) => [row.commit, row.contents]));
  const frontier = [...new Set(rows.flatMap((row) => row.parents.filter((parent) => !knownTrees.has(parent))))];
  // Resolve the shared boundary of a merge in a single Git read.
  const boundaryTrees = readCommitTrees(root, frontier);
  for (const parent of frontier) knownTrees.set(parent, boundaryTrees.get(parent) ?? reviewTree(root, parent));
  const empty = emptyReviewTree(root);
  // A single published boundary proves the complete outgoing range. A disconnected or
  // multi-parent frontier can still be reviewed against the complete tree.
  const [boundary] = frontier;
  const base = newDestination
    ? frontier.length === 1 && boundary && rows.every(({ parents }) => parents.length > 0)
      ? (knownTrees.get(boundary) ?? empty)
      : empty
    : (knownTrees.get(remote) ?? reviewTree(root, remote));
  loadReviewPolicies(root, [base, tree, empty, ...knownTrees.values()], policies);
  const policy = reviewContextPolicy(root, { base, tree }, policies);
  const commits = rows.map(({ commit, contents, parents }) => {
    const parentTrees = parents.map((parent) => knownTrees.get(parent) ?? reviewTree(root, parent));
    const required = reviewContextPolicy(
      root,
      {
        base: parentTrees[0] ?? empty,
        tree: contents,
        ...(parentTrees.length > 1 ? { parentTrees } : {}),
      },
      policies,
    );
    policy.tasks ||= required.tasks;
    policy.task_approvals ||= required.task_approvals;
    return { commit, contents, parentTrees, serialized: required.serialized_tasks };
  });
  return { tree, base, empty, boundary, newDestination, knownTrees, policy, commits };
}

/** Restrict older-history reads to receipts that could still cover a missing delivery. */
function creditTaskReceipts(
  root: string,
  tip: string,
  taskReviews: AgentReview[],
  tasksAt: ReturnType<typeof reviewTasks>,
  base: string,
  empty: string,
  ancestors: Set<string>,
  uncovered: Set<string>,
  selectedTasks: ReturnType<typeof treeTasks>,
) {
  const selectedByPath = tasksByLogicalPath(selectedTasks);
  // Both trees must be reachable, but a rewrite or merge can change their
  // traversal order. Index each missing tree before walking older history.
  const changedWork = new Set<string>();
  const latest = new Map<string, AgentReview>();
  const waiting = new Map<string, AgentReview[]>();
  const needsBase = (entry: AgentReview) => entry.base !== base && entry.base !== empty && !ancestors.has(entry.base);
  const numbers = new Set([...uncovered].map((reference) => reference.split(":")[1]));
  const credit = (entry: AgentReview) => {
    const reviewed = tasksAt(entry.tree);
    for (const reference of entry.tasks) {
      const prior = reviewed.get(reference);
      if (!prior) continue;
      // A scope rename retains the task's record path. Credit the original receipt only for exact reviewed work.
      const current = selectedByPath.get(prior.path);
      if (current) {
        if (current.task.workDigest === prior.workDigest) uncovered.delete(current.reference);
        else changedWork.add(current.reference);
      }
    }
  };
  for (const entry of taskReviews) {
    if (!uncovered.size) break;
    if (!entry.tasks.some((reference) => numbers.has(reference.split(":")[1]))) continue;
    for (const reference of entry.tasks) {
      if (uncovered.has(reference) && entry.reviewed > (latest.get(reference)?.reviewed ?? ""))
        latest.set(reference, entry);
    }
    const missing = new Set<string>();
    if (!ancestors.has(entry.tree)) missing.add(entry.tree);
    if (needsBase(entry)) missing.add(entry.base);
    if (!missing.size) credit(entry);
    for (const tree of missing) {
      const entries = waiting.get(tree) ?? [];
      entries.push(entry);
      waiting.set(tree, entries);
    }
  }

  // Git normally supplies both boundaries in the outgoing range. Page older
  // history only if a task still depends on evidence from before that range.
  for (let skip = 0, limit = 128; waiting.size && uncovered.size; skip += limit, limit = Math.min(limit * 2, 8192)) {
    const page = git(root, [
      "log",
      "--no-show-signature",
      "--format=%T",
      "--skip=" + String(skip),
      "--max-count=" + String(limit),
      tip,
    ])
      .trim()
      .split("\n");
    for (const tree of page) {
      const entries = waiting.get(tree);
      if (!entries) continue;
      waiting.delete(tree);
      ancestors.add(tree);
      for (const entry of entries) if (ancestors.has(entry.tree) && !needsBase(entry)) credit(entry);
      if (!uncovered.size) break;
    }
    if (page.length < limit) break;
  }
  const unreachableEvidence = new Set<string>();
  for (const pending of waiting.values())
    for (const review of pending)
      for (const task of review.tasks) if (uncovered.has(task)) unreachableEvidence.add(task);
  return (reference: string) => {
    const reason = changedWork.has(reference)
      ? "the reviewed task or its supporting files changed"
      : unreachableEvidence.has(reference)
        ? "a review depends on a tree outside the outgoing ancestry"
        : undefined;
    if (reason) {
      const old = latest.get(reference)?.tree;
      // Detached receipt trees may already have been pruned. A diagnostic
      // comparison can explain a rewrite, but never grants publication credit.
      if (old && gitRevision(root, old + "^{tree}") === old)
        return reason + ". Compare the last reviewed snapshot with git diff " + old + " " + tip + " --";
      return reason;
    }
    return "no applicable review covers the delivery";
  };
}

export function checkAgentPublication(
  root: string,
  tip: string,
  remote: string,
  {
    finalizingTasks,
    receiverCommits,
    assessTaskHistory,
    snapshot = publicationSnapshot(root),
  }: {
    snapshot?: ReturnType<typeof publicationSnapshot>;
    finalizingTasks?: ReadonlySet<string>;
    receiverCommits?: () => string[];
    assessTaskHistory?: (check: () => void) => void;
  } = {},
): void {
  const { policies, tasksAt } = snapshot;
  const rangeInfo = outgoingHistory(root, tip, remote, receiverCommits, policies);
  if (!rangeInfo) return;
  const { tree, base, empty, boundary, newDestination, knownTrees, policy, commits } = rangeInfo;
  assessTaskHistory?.(() => {
    checkSerializedTaskHistory(commits, empty, tasksAt);
  });
  const receipts = readReviews(root);
  const taskReviews = receipts.filter((entry) => entry.kind === AgentReviewKind.Task),
    aggregate = taskReviews.filter((entry) => entry.tree === tree && entry.base === base),
    ancestors = new Set(knownTrees.values()),
    selectedTasks = tasksAt(tree),
    associated = new Set(
      finalizingTasks ?? unpublishedTasks(pendingTasks(root, tip), tasksAt(base, true), selectedTasks),
    );
  if (!finalizingTasks) for (const receipt of aggregate) for (const task of receipt.tasks) associated.add(task);
  const wholeSnapshotReviewed = aggregate.some((entry) => !entry.tasks.length);
  const uncovered = new Set(policy.tasks && !wholeSnapshotReviewed ? associated : []);
  const gap = creditTaskReceipts(root, tip, taskReviews, tasksAt, base, empty, ancestors, uncovered, selectedTasks);
  const decisions =
    policy.task_approvals || finalizingTasks?.size
      ? taskDecisionIssues(root, {
          tasks: selectedTasks,
          previous: tasksAt(base, true),
          associated,
          publishing: true,
          only: finalizingTasks,
        })
      : new Map<string, ReviewFinding>();
  // The destination may lack tasks that have no pending local receipt.
  const findings = [...decisions.values()];
  const issues = findings.map((issue) => issue.message);
  const blockedTasks = new Set(decisions.keys());
  const commands: string[] = [];
  if (policy.tasks && !wholeSnapshotReviewed && (!associated.size || uncovered.size)) {
    const { command, range, start } = publicationReviewRange(newDestination, base, empty, boundary, remote, tip);
    commands.push(command);
    const missing = [...uncovered].map((task) => {
      blockedTasks.add(task);
      const message = task + ": " + gap(task) + ".";
      findings.push({ reason: "accumulated-review", task, message, remedy: command });
      return message;
    });
    const subject = uncovered.size ? [...uncovered].join(", ") : "the outgoing snapshot";
    if (!uncovered.size)
      findings.push({ reason: "accumulated-review", message: "Accumulated work review is required.", remedy: command });
    issues.push(
      `Accumulated work review is required for ${subject}. Inspect ${command}. After review, repeat with --record, --expected, --summary and --verification.` +
        (uncovered.size ? "" : " Task records are optional."),
      "Review range (" + range + "): " + start + " to " + tip + ".",
      ...missing,
    );
  }
  if (issues.length)
    throw new PublicationBlocker({
      kind: "review",
      findings,
      message: issues.join("\n"),
      commits: [tip],
      tasks: [...blockedTasks],
      commands,
    });
}

/** Exact parent/tree evidence survives commit-ID rewrites, but never a changed project snapshot. */
export function checkAgentUnit(
  root: string,
  unit: Pick<ReturnType<typeof commitVersion>, "parents" | "tree">,
): string[] {
  const context = contextForParents(root, unit.tree, unit.parents);
  const key = changeContextKey(context);
  const policy = reviewContextPolicy(root, context);
  const matching = readReviews(root).filter(
    (entry) => entry.kind === AgentReviewKind.Changes && changeContextKey(entry) === key,
  );
  if (
    policy.changes &&
    !matching.length &&
    (context.parentTrees || !acceptedAgentContext(root, context.base, context.tree))
  )
    throw new InvalidInput(
      "Agent change review and verification are required for this commit; use workbench review changes --commit <revision> --record",
    );
  return [...new Set(matching.flatMap((entry) => entry.tasks))];
}

function retainedChangeContexts(root: string): Set<string> {
  return new Set(
    retainedProvisionalCommits(root).map((revision) => {
      const unit = commitVersion(root, revision);
      return changeContextKey(contextForParents(root, unit.tree, unit.parents));
    }),
  );
}
function unpublishedTasks(
  tasks: string[],
  published: ReturnType<typeof treeTasks>,
  selected: ReturnType<typeof treeTasks>,
): string[] {
  return tasks.filter((reference) => {
    const previous = published.get(reference);
    return previous?.status !== "Accepted" || previous.workDigest !== selected.get(reference)?.workDigest;
  });
}

/** Upstream tracking is advanced by a confirmed fetch or push. Keep trees still reachable from unpublished work. */
function publishedReviewState(root: string, scope: string) {
  if (scope === "detached") return;
  const ref = git(root, ["for-each-ref", "--format=%(upstream)", scope]);
  if (!/^refs\/remotes\/[^\r\n]+$/.test(ref)) return;
  const upstream = gitRevision(root, ref);
  if (!upstream) return;
  const published = new Set(git(root, ["log", "--format=%T", "--max-count=4096", upstream]).split("\n"));
  const local = git(root, [
    "log",
    "--format=%T",
    "--max-count=4097",
    "HEAD",
    "--branches",
    "--tags",
    "--not",
    upstream,
  ]).split("\n");
  const obsolete = local.length > 4096 ? new Set<string>() : published;
  for (const tree of local) obsolete.delete(tree);
  return { obsolete, upstream };
}

export function remapAgentTasks(root: string, mapping: ReadonlyMap<string, string>, tip: string): void {
  withReviewState(root, (state, target) => {
    const selected = state.pending.find((entry) => entry.scope === workScope(root));
    if (!selected) return;
    selected.tasks = [...new Set(selected.tasks.map((reference) => mapping.get(reference) ?? reference))];
    selected.tip = tip;
    target.write(state);
  });
}

/** Discard only associations owned by this checkout branch after verified removal of its unpublished task history. */
export function discardAgentTasks(root: string, references: ReadonlySet<string>): void {
  const scope = workScope(root),
    tip = git(root, ["rev-parse", "HEAD"]);
  withReviewState(root, (state, target) => {
    state.pending = state.pending.flatMap((entry) => {
      if (entry.scope !== scope) return [entry];
      const tasks = entry.tasks.filter((reference) => !references.has(reference));
      return tasks.length ? [{ ...entry, tip, tasks }] : [];
    });
    target.write(state);
  });
}
