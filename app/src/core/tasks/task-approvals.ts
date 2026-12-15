import { spawnSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { relative } from "node:path";
import { readConfig } from "../projects/project-configuration.js";
import {
  ensureTaskDecisionPath,
  taskDecisionPath,
  readTaskDecisions,
  readTaskDecisionHistory,
  type TaskDecision,
} from "./task-decisions.js";
import {
  retainPlanApproval,
  readPlanApproval,
  taskPlanSnapshotLimit,
  type TaskPlanApproval,
} from "./task-approval-store.js";
import type { TaskRecord } from "./task-model.js";
import { taskPlanDigest, taskPlanApprovalDigest } from "./task-plan.js";
import { supportingFiles } from "../records/supporting-files.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { gitBytes } from "../git/git-snapshot.js";
import { gitRevision } from "../git/refs.js";
import { replaceRecordStatus } from "../records/record-document.js";
import { taskRepositoryDirectory } from "./task-project-state.js";
import { transferredFileModes } from "./planning/plan-operation-store.js";

import { acceptedTaskVersion, taskDigest, taskOutcomeDigest, treeTasks } from "./task-snapshot.js";

function canonicalFileModes(root: string): Map<string, string> | undefined {
  if (!taskRepositoryDirectory(root)) return;
  const mode = spawnSync("git", ["-C", root, "config", "--bool", "--get", "core.filemode"], { encoding: "utf8" });
  if (mode.error || (mode.status !== 0 && mode.status !== 1))
    throw new InvalidInput("Cannot inspect Git file mode policy", { cause: mode.error ?? new Error(mode.stderr) });
  if (mode.status === 1 || mode.stdout.trim() === "true") return;
  const modes = transferredFileModes(root);
  for (const row of gitBytes(root, ["ls-files", "--stage", "-z"]).toString().split("\0").filter(Boolean)) {
    const separator = row.indexOf("\t"),
      fields = row.slice(0, separator).split(" ");
    if (separator < 0 || fields.length !== 3) throw new InvalidInput("Cannot inspect Git file modes");
    if (fields[2] === "0" && fields[0]) modes.set(row.slice(separator + 1), fields[0]);
  }
  return modes;
}
export function taskPlanFiles(
  root: string,
  task: Pick<TaskRecord, "path">,
  inventory?: ReturnType<typeof supportingFiles>,
): TaskPlanApproval["files"] {
  const path = relative(root, task.path).replaceAll("\\", "/"),
    base = path.slice(0, -3) + "/";
  const files = inventory ?? supportingFiles({ type: "TSK", path, directory: root });
  if (!files.length) return [];
  const modes = canonicalFileModes(root);
  let bytes = 0;
  return files
    .map((file) => {
      bytes += file.size;
      if (bytes > taskPlanSnapshotLimit / 2)
        throw new InvalidInput("Task supporting files exceed the approval snapshot limit");
      const location = ownedPath(root, file.path),
        contents = readBoundedFile(location, file.size, "task supporting file");
      return {
        name: file.path.slice(base.length),
        contents: contents.toString("base64"),
        executable: modes ? modes.get(file.path) === "100755" : (lstatSync(location).mode & 0o111) !== 0,
      };
    })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
export function taskReviewVersion(root: string, task: Pick<TaskRecord, "path" | "contents">): string {
  return taskOutcomeDigest(task.contents, taskPlanFiles(root, task));
}
export const retainTaskPlanApproval = (root: string, snapshot: TaskPlanApproval): string =>
  retainPlanApproval(ensureTaskDecisionPath(root), snapshot);
export function readTaskPlanApproval(root: string, decision: TaskDecision): TaskPlanApproval | undefined {
  const path = taskDecisionPath(root);
  return path ? readPlanApproval(path, decision) : undefined;
}

export interface TaskApprovalView {
  at: string;
  contents: string;
  current: boolean;
  source?: TaskDecision["source"];
  files: { name: string; change: "added" | "changed" | "removed" }[];
}

export function taskFileChanges(
  beforeFiles: TaskPlanApproval["files"],
  afterFiles: TaskPlanApproval["files"],
): TaskApprovalView["files"] {
  const previous = new Map(beforeFiles.map((file) => [file.name, file])),
    current = new Map(afterFiles.map((file) => [file.name, file]));
  return [...new Set([...previous.keys(), ...current.keys()])].sort().flatMap((name): TaskApprovalView["files"] => {
    const before = previous.get(name),
      after = current.get(name);
    if (!before) return [{ name, change: "added" }];
    if (!after) return [{ name, change: "removed" }];
    return before.contents !== after.contents || before.executable !== after.executable
      ? [{ name, change: "changed" }]
      : [];
  });
}

export function latestTaskReviews(root: string, history = readTaskDecisionHistory(root)): Map<string, TaskDecision> {
  const latest = new Map<string, TaskDecision>();
  for (const decision of history) {
    const previous = latest.get(decision.reference);
    if (!previous || Date.parse(decision.updated) >= Date.parse(previous.updated))
      latest.set(decision.reference, decision);
  }
  return latest;
}

export function taskPlanMatches(scope: string, snapshot: TaskPlanApproval | undefined): boolean {
  return snapshot !== undefined && taskPlanApprovalDigest(snapshot.contents, snapshot.files) === scope;
}

export function taskDecisionsByReference(decisions: readonly TaskDecision[]): Map<string, TaskDecision[]> {
  const grouped = new Map<string, TaskDecision[]>();
  for (const decision of decisions) {
    const entries = grouped.get(decision.reference) ?? [];
    entries.push(decision);
    grouped.set(decision.reference, entries);
  }
  return grouped;
}

/** A branch can use any active approval covering its exact plan and supporting files. */
export function matchingTaskApproval(root: string, decisions: readonly TaskDecision[], scope: string) {
  const approvals = decisions.filter((decision) => decision.status === "Approved" && !decision.comparisonOnly);
  approvals.sort((a, b) => Date.parse(b.updated) - Date.parse(a.updated));
  let latest: { decision: TaskDecision; snapshot: TaskPlanApproval | undefined } | undefined;
  for (const decision of approvals) {
    const snapshot = readTaskPlanApproval(root, decision);
    const observed = { decision, snapshot };
    if (taskPlanMatches(scope, snapshot)) return { ...observed, matches: true };
    latest ??= observed;
  }
  return latest && { ...latest, matches: false };
}

export function taskDecisionEvidence(
  root: string,
  decisions: readonly TaskDecision[],
  digest: string,
  outcome: () => string,
  plan: () => string,
  recover?: (decision: TaskDecision) => TaskPlanApproval | undefined,
) {
  // One decision may serve as both the latest acceptance and the comparison baseline.
  const versions = new Map<TaskDecision, string | undefined>();
  const version = (decision: TaskDecision) => {
    if (!versions.has(decision)) versions.set(decision, acceptedTaskVersion(root, decision));
    return versions.get(decision);
  };
  let current: string | undefined;
  let acceptance: TaskDecision | undefined;
  let latest: TaskDecision | undefined;
  let accepted = false;
  for (const decision of decisions) {
    if (!latest || Date.parse(decision.updated) >= Date.parse(latest.updated)) latest = decision;
    if (decision.status === "Accepted") {
      if (!acceptance || Date.parse(decision.updated) >= Date.parse(acceptance.updated)) acceptance = decision;
      if (!accepted && decision.digest === digest) accepted = version(decision) === (current ??= outcome());
    }
  }
  const latestAccepted =
    latest?.status === "Accepted" && latest.digest === digest && version(latest) === (current ?? outcome());
  const acceptanceUnavailable = !!acceptance && !accepted && version(acceptance) === undefined;
  const previous =
    latest?.status === "Accepted" ? (recover ? recover(latest) : retainedAcceptancePlan(root, latest)) : undefined;
  const scope = previous || decisions.some((decision) => decision.status === "Approved") ? plan() : undefined;
  const approved = scope ? matchingTaskApproval(root, decisions, scope) : undefined;
  const approval = approved?.decision;
  const decision = previous ? latest : approval;
  const snapshot = previous ?? approved?.snapshot;
  const matches = !!scope && taskPlanMatches(scope, snapshot);
  const approvedScope = approved?.matches ?? false;
  return {
    approval,
    acceptance,
    latest,
    accepted,
    latestAccepted,
    acceptanceUnavailable,
    decision,
    snapshot,
    matches,
    approvedScope,
  };
}

export function retainedAcceptancePlan(root: string, decision: TaskDecision): TaskPlanApproval | undefined {
  const retained = readTaskPlanApproval(root, decision);
  if (retained && acceptedTaskVersion(root, decision) !== taskOutcomeDigest(retained.contents, retained.files))
    throw new InvalidInput("Retained task outcome differs from its acceptance receipt");
  return retained;
}

/** An older acceptance can supply a baseline only if its exact reviewed bytes can be verified. */
export function taskReviewedVersion(
  root: string,
  task: Pick<TaskRecord, "reference" | "path" | "contents" | "digest">,
  decision: TaskDecision,
  readFiles = taskPlanFiles,
): TaskPlanApproval | undefined {
  if (decision.status === "Approved") return readTaskPlanApproval(root, decision);
  const retained = retainedAcceptancePlan(root, decision);
  if (retained) return retained;
  const expected = acceptedTaskVersion(root, decision);
  if (!expected) return;
  if (task.digest === decision.digest) {
    const files = readFiles(root, task);
    if (taskOutcomeDigest(task.contents, files) === expected)
      return { reference: task.reference, at: decision.updated, contents: task.contents, files };
  }
  const tree = decision.tree ?? gitRevision(root, "HEAD^{tree}");
  if (!tree) return;
  const recordedReference = decision.recordedReference ?? task.reference;
  const committed = treeTasks(root, tree, recordedReference).get(recordedReference);
  if (!committed) return;
  const contents =
    committed.status === "Accepted" ? committed.contents : replaceRecordStatus(committed.contents, "Accepted");
  if (taskDigest(contents) !== decision.digest) return;
  const files = committed.files();
  return taskOutcomeDigest(contents, files) === expected
    ? { reference: task.reference, at: decision.updated, contents, files }
    : undefined;
}

export function attachTaskDecisions(
  root: string,
  tasks: TaskRecord[],
  history = readTaskDecisions(root),
  readFiles = taskPlanFiles,
): void {
  const decisions = taskDecisionsByReference(history);
  const enforce = readConfig(root).review?.task_approvals === true;
  for (const task of tasks) {
    if (task.archived) continue;
    const relevant = decisions.get(task.reference) ?? [];
    if (relevant.length) task.previouslyApproved = true;
    const files = readFiles(root, task);
    const outcome = taskOutcomeDigest(task.contents, files);
    const evidence = taskDecisionEvidence(
      root,
      enforce ? relevant : relevant.filter((decision) => decision.status === "Approved"),
      task.digest,
      () => outcome,
      () => taskPlanApprovalDigest(task.contents, files),
      (latest) =>
        task.metadata.status === "Planned" ? undefined : taskReviewedVersion(root, task, latest, () => files),
    );
    const { decision, snapshot } = evidence;
    task.reviewDigest = outcome;
    task.planDigest = taskPlanDigest(task.contents, files);
    if (task.metadata.status === "Accepted" && evidence.acceptance && !evidence.accepted) {
      task.acceptanceNeedsReview = true;
      if (evidence.acceptanceUnavailable) task.acceptanceEvidenceUnavailable = true;
    }
    if (!snapshot) continue;
    task.approval = {
      at: snapshot.at,
      contents: snapshot.contents,
      ...(decision?.source ? { source: decision.source } : {}),
      current: evidence.matches,
      files: taskFileChanges(snapshot.files, files),
    };
  }
}
