import { metadataObservation } from "../../core/runtime/file-identity.js";
import { searchRecordCandidates } from "./record-search.js";
import { orderRecords, type recordKey } from "../routes/record-listing.js";
import { createHash } from "node:crypto";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { withRepositoryReads } from "../../core/git/repository-reads.js";
import {
  protocolState,
  experimentProtocolSummaries,
  type ExperimentProtocolSummary,
} from "../../core/experiments/experiment-plans.js";
import {
  checkoutReviewUnits,
  pendingCommitPaths,
  reviewTaskOwner,
  reviewTasksByPath,
  workingReviewTaskOwners,
} from "../review/task-review-groups.js";
import { taskLifecycle, TaskLifecycle, taskPhase, TaskPhase } from "../../core/tasks/task-workflow.js";
import { observeTaskVerifications } from "../../core/tasks/task-snapshot.js";
import { reviewRecordGroups } from "../../core/review/review-units.js";
import { readPlanOperations } from "../../core/tasks/planning/plan-operation-store.js";
import { workGraph } from "../../core/tasks/planning/work-plans.js";
import { planningInputs } from "../../core/tasks/planning/planning-inputs.js";
import {
  readPlanningRecords,
  planningBrowserRecord,
  type PlanningRecord,
} from "../../core/tasks/planning/planning-read-model.js";
import { applyRetainedDeliveries, coversTasks, retainedDeliveries, taskRecordState } from "./task-state.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { pendingRecordOutputs } from "../../core/review/review-preparation-state.js";
import { existingParentResolver } from "./input-watch.js";
import type { ReviewPreparation } from "../review/review-state.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import { workerFailure } from "../http/error-response.js";
import { withConfigurationSnapshot } from "../../core/configuration/configuration-snapshot.js";
import { taskImplementationPath } from "../../core/tasks/task-implementations.js";
import { taskDecisionPath } from "../../core/tasks/task-decisions.js";
import {
  taskFileChanges,
  taskPlanFiles,
  taskReviewedVersion,
  type TaskApprovalView,
} from "../../core/tasks/task-approvals.js";
import { terminalTask } from "../../core/records/record-document.js";
import {
  captureProjectPolicy,
  assessPolicyCompatibility,
  policyCompatibilityReceipt,
  compatibilityFindingsPath,
  type PolicyCompatibilityReport,
} from "../../core/collections/policy-compatibility.js";
import { type TaskGraph, type TaskRecord } from "../../core/tasks/task-model.js";
import {
  taskQueuePath,
  readTaskQueue,
  inspectQueue,
  taskStarted,
  TaskReadiness,
  type TaskQueue,
} from "../../core/tasks/task-queue.js";
import { GitSnapshot, gitBytes, readGitObjects } from "../../core/git/git-snapshot.js";
import { reviewText } from "../../core/review/review-snapshot.js";
import { inputStamp, observeGitInputs, WorkspaceInputChanged } from "../../core/projects/workspace-inputs.js";
import { dirname, join, relative, resolve, sep } from "node:path";
import { citationDocumentSources, type CitationDocumentSource } from "../../core/citations/citations.js";
import type { CollectionPin } from "../../core/collections/collection-schema.js";
import {
  localCollectionDirectories,
  localCollectionScope,
  resolveCollections,
  type LocalCollectionScope,
} from "../../core/collections/collections.js";
import { readProjects, readConfig } from "../../core/projects/project-configuration.js";
import { userConfigPath } from "../../core/configuration/user-config.js";
import { type Project } from "../../core/projects/project-model.js";
import { MissingResource, StateConflict } from "../../core/runtime/input-errors.js";
import { ProjectHierarchy, projectName } from "../../core/projects/project-hierarchy.js";
import {
  contentDigest,
  previewLimit,
  recordBytes,
  RecordCatalog,
  supportingFiles,
  type BrowserRecord,
} from "../../core/records/record-service.js";
import { RecordLookup } from "../../core/records/record-lookup.js";
import {
  reviewedBaselines,
  readReviewApprovals,
  reviewFileContents,
  ReviewSource,
  reviewStatus,
  reviewChangeStatus,
  presentedReviewDigest,
  workingReviewContents,
  type ReviewChange,
} from "../../core/review/review-service.js";
import { CollectionComparisons, type CollectionComparison } from "../review/collection-comparison.js";
import { acquireComparison, type ComparisonResult, type ReviewBaseline } from "../review/comparison-result.js";
import { ReviewQueue, reviewCollection, type ReviewSection } from "../review/review-queue.js";
import { reviewScopes } from "../review/review-layout.js";
import { isSvg, svgSize, type SvgSize } from "../documents/document-image.js";
import { ownedFileBytes } from "../../core/collections/collection-files.js";

type RecordBody =
  | { state: "loaded"; contents: string; object?: string }
  | { state: "deferred"; object?: string }
  | { state: "unavailable"; error: string };

export interface RecordDocument {
  body: RecordBody;
  digest: string;
  files: { path: string; size: number; digest?: string; svg?: SvgSize }[];
  reviewed: ComparisonResult;
  baseline: ReviewBaseline;
  taskFiles?: TaskApprovalView["files"];
  taskImages?: {
    previous: Map<string, { digest: string; contents: string; svg?: SvgSize }>;
    current: Map<string, string>;
  };
  modeChange?: { before: string; after: string };
  citation?: { sources: CitationDocumentSource[]; error: string; failure?: ReturnType<typeof workerFailure> };
}
export interface ReviewDocument {
  baseline: ReviewBaseline;
  baselineContents: string | null;
  before: string | null;
  after: string | null;
  lazy?: true;
  reviewed: ComparisonResult;
  error: string;
}
export interface WorkspaceTasks {
  plans: PlanningRecord[];
  decisionsRequired: boolean;
  records: TaskRecord[];
  errors: Map<string, string>;
  queue: TaskQueue;
  problem: string;
}
export interface WorkspaceSnapshot {
  retainedSize: number;
  compatibility: { report: PolicyCompatibilityReport | null; error: string };
  tasks: WorkspaceTasks;
  experiments: ExperimentProtocolSummary[];
  root: string;
  projects: Project[];
  revision: string;
  collectedAt: string;
  records: BrowserRecord[];
  collections: { pin: CollectionPin; local: boolean; directory: string; localScope?: LocalCollectionScope }[];
  review: ReturnType<typeof reviewStatus>;
  branch?: string;
  commitReviews: {
    revision: string;
    subject: string;
    paths: string[];
    files: number;
    taskPaths: string[];
    documents: Map<string, string>;
  }[];
  commitReviewProblems?: ReturnType<typeof checkoutReviewUnits>["problems"];
  documents: Map<string, RecordDocument>;
  reviewDocuments: Map<string, ReviewDocument>;
  comparisons: Map<string, CollectionComparison>;
  removedReviews: Map<string, ComparisonResult>;
  directories: string[];
  inputs: Map<string, string>;
  reviewPreparation: { width: number; pendingOutputs: string[]; files: Map<string, ReviewPreparation> };
}

export interface ReviewGroup {
  id: string | undefined;
  path: string;
  record: BrowserRecord | undefined;
  changes: WorkspaceSnapshot["review"]["changes"];
  scope: string;
  collection: string;
  pending: number;
}

/** Shared read model for interfaces. Publication replaces a complete snapshot and its indexes together. */
export class WorkspaceIndex {
  private readonly groupedCommitPaths = new WeakMap<
    readonly string[],
    ReturnType<WorkspaceIndex["groupCommitPaths"]>
  >();
  readonly commitsByTask = new Map<string, WorkspaceSnapshot["commitReviews"]>();
  readonly taskStates: ReadonlyMap<string, TaskLifecycle>;
  private scopedReviewCounts?: ReadonlyMap<string, number>;
  readonly hierarchy: ProjectHierarchy;
  readonly taskGraph: TaskGraph;
  readonly taskReadiness: TaskReadiness;
  readonly taskQueue: ReturnType<typeof inspectQueue>;
  readonly references: RecordLookup;
  readonly recordKeys: ReadonlyMap<string, ReturnType<typeof recordKey>>;
  readonly orderedRecords: BrowserRecord[];
  readonly sources: string[];
  readonly reviews: ReviewQueue;
  readonly reviewTaskOwners: ReadonlyMap<string, TaskRecord>;
  readonly workingReviewOwners: ReadonlyMap<string, TaskRecord>;
  private readonly reviewScopeOrder: ReadonlyMap<string, number>;
  private readonly bodies: WeightedCache<string>;
  constructor(
    readonly snapshot: WorkspaceSnapshot,
    previous?: WorkspaceIndex,
  ) {
    this.bodies = previous?.snapshot.root === snapshot.root ? previous.bodies : new WeightedCache(8 * 1024 ** 2);
    this.hierarchy = new ProjectHierarchy(snapshot.projects);
    this.reviewScopeOrder = new Map(this.hierarchy.ordered().map((project, position) => [project.id, position]));
    this.taskGraph = workGraph(snapshot.tasks.records, snapshot.tasks.plans);
    this.taskReadiness = new TaskReadiness(this.taskGraph, snapshot.tasks.queue);
    this.taskQueue = inspectQueue(this.taskReadiness);
    this.taskStates = new Map(
      this.taskGraph.tasks.map((task) => [
        task.reference,
        taskLifecycle(task, this.taskReadiness.entries.get(task.reference)),
      ]),
    );
    this.workingReviewOwners = workingReviewTaskOwners(
      (snapshot.tasks.problem ? [] : snapshot.tasks.records).filter(
        (task) => !task.archived && this.taskStates.get(task.reference) === TaskLifecycle.AwaitingAcceptance,
      ),
    );
    const taskPaths = reviewTasksByPath(snapshot.root, snapshot.tasks.records);
    this.reviewTaskOwners = new Map(
      (snapshot.tasks.problem ? [] : snapshot.commitReviews).flatMap((unit) => {
        const task = unit.paths.length ? reviewTaskOwner(unit.taskPaths, taskPaths) : undefined;
        if (!task) return [];
        const commits = this.commitsByTask.get(task.reference) ?? [];
        commits.push(unit);
        this.commitsByTask.set(task.reference, commits);
        return [[unit.revision, task] as const];
      }),
    );
    const adaptations = new Map(
      [...snapshot.comparisons.values()]
        .flatMap((comparison) => (comparison.state === "compared" ? comparison.decisions : []))
        .filter((decision) => decision.status === "modified" || decision.status === "added")
        .map((decision) => [decision.id, decision.status] as const),
    );
    const records = new Map(
      snapshot.records.map((record) => {
        const adaptation = adaptations.get(record.id);
        const current = adaptation === "modified" || adaptation === "added" ? { ...record, adaptation } : record;
        return [current.id, current];
      }),
    );
    for (const plan of snapshot.tasks.plans.filter(
      (plan) => !plan.implementation || !this.taskGraph.byReference.has(plan.implementation.task),
    ))
      records.set(
        plan.reference,
        planningBrowserRecord(
          snapshot.root,
          plan,
          this.taskGraph.byReference.get(plan.reference)?.metadata.status ?? plan.status,
        ),
      );
    this.references = new RecordLookup(records.values());
    const { ordered, keys } = orderRecords(records.values());
    this.recordKeys = keys;
    this.orderedRecords = ordered;
    this.sources = [
      ...new Set([
        ...snapshot.collections.map((collection) => collection.pin.id),
        ...snapshot.review.changes.map((change) => reviewCollection(change.path)).filter(Boolean),
      ]),
    ].sort();
    this.reviews = new ReviewQueue(
      this.hierarchy,
      (path) => this.recordAt(path),
      this.sources,
      snapshot.review.changes,
      snapshot.reviewPreparation.files,
      (path) => this.projectForPath(path),
    );
  }

  recordAt(path: string): BrowserRecord | undefined {
    const record = this.references.path(resolve(this.snapshot.root, path));
    return record && !record.local && record.path === path ? record : undefined;
  }

  recordDocument(record: BrowserRecord): RecordDocument | undefined {
    const document = this.snapshot.documents.get(record.id);
    if (document?.body.state !== "deferred") return document;
    const key = document.digest;
    const { object } = document.body;
    let contents = this.bodies.get(key);
    if (contents === undefined) {
      const bytes = object
        ? readGitObjects(this.snapshot.root, [object], previewLimit).get(object)
        : recordBytes(record);
      if (!bytes || contentDigest(bytes) !== document.digest)
        throw new StateConflict("Record changed since the workspace snapshot. Refresh to read the current version.");
      contents = bytes.toString("utf8");
      this.bodies.set(key, contents, contents.length * 2 + key.length * 2);
    }
    return {
      ...document,
      body: { state: "loaded", contents, ...(object ? { object } : {}) },
      reviewed:
        record.type === "ADR" && document.baseline.kind === "commit"
          ? acquireComparison(() => ({ before: contents, after: contents }))
          : document.reviewed,
    };
  }

  reviewChange(path: string) {
    return this.reviews.byPath.get(path);
  }
  reviewOwnerPath(path: string): string {
    return this.reviews.owner(path);
  }
  projectForPath(path: string): Project | undefined {
    return this.hierarchy.recordOwner(path);
  }
  commitReviewGroups(paths: readonly string[]) {
    const existing = this.groupedCommitPaths.get(paths);
    if (existing) return existing;
    const groups = this.groupCommitPaths(paths);
    this.groupedCommitPaths.set(paths, groups);
    return groups;
  }
  private groupCommitPaths(paths: readonly string[]) {
    return reviewRecordGroups(paths)
      .map((group) => ({
        group,
        position: reviewCollection(group.path)
          ? this.reviewScopeOrder.size
          : (this.reviewScopeOrder.get(this.projectForPath(group.path)?.id ?? "") ?? this.reviewScopeOrder.size),
      }))
      .sort((a, b) => a.position - b.position)
      .map(({ group }) => ({ ...group, record: this.recordAt(group.path) }));
  }
  /** Share scoped queue counts across page renders and live updates of this snapshot. */
  get subprojectReviewCounts(): ReadonlyMap<string, number> {
    this.scopedReviewCounts ??= new Map(
      this.snapshot.projects.flatMap((project) =>
        project.path === "." ? [] : [[project.id, this.select({ scope: project.id }).pendingReviews] as const],
      ),
    );
    return this.scopedReviewCounts;
  }
  select(parameters: { id?: string; path?: string; collection?: string; scope?: string; all?: string }): WorkspaceView {
    const record = parameters.id ? this.references.exact(parameters.id) : undefined;
    const review = parameters.id ? this.reviews.byId.get(parameters.id) : undefined;
    let selection = parameters.collection ?? "";
    let scope = parameters.scope ?? this.snapshot.projects[0]?.id ?? "";
    let all = parameters.all === "1";
    if (record) {
      selection = record.collection ? record.scope : "";
      const owner = this.snapshot.projects.find((project) => project.id === record.scope);
      const ancestor =
        owner && parameters.scope && this.hierarchy.lineage(owner).some((project) => project.id === parameters.scope);
      scope = record.collection ? "" : ancestor ? (parameters.scope ?? record.scope) : record.scope;
      all = !record.collection && parameters.all === "1";
    } else if (review && !all) {
      selection = review.collection;
      scope = review.scope;
    } else if (parameters.path && !all) {
      selection = reviewCollection(parameters.path);
      scope = selection ? "" : (this.projectForPath(parameters.path)?.id ?? scope);
      all = false;
    } else if (parameters.collection === undefined && parameters.id) {
      const namespace = parameters.id.split(":")[0];
      if (namespace && this.sources.includes(namespace)) selection = namespace;
      else if (namespace && this.snapshot.projects.some((project) => project.id === namespace)) scope = namespace;
    }
    if (selection && !this.sources.includes(selection)) throw new MissingResource("selected collection is unavailable");
    if (selection) {
      scope = "";
      all = false;
    } else if (all) scope = "";
    else if (!this.snapshot.projects.some((project) => project.id === scope))
      throw new MissingResource("selected project scope is unavailable");
    return new WorkspaceView(this, selection, scope, all);
  }
}
export class WorkspaceView {
  private scopedTasks?: ReturnType<WorkspaceView["selectTaskReviews"]>;
  private scopedCommits?: ReturnType<WorkspaceView["selectCommitReviews"]>;
  private deliveryIndex?: ReturnType<WorkspaceView["indexDeliveries"]>;
  readonly records: BrowserRecord[];
  readonly selectedRecords: BrowserRecord[];
  readonly reviewGroups: ReviewGroup[];
  readonly comparison: CollectionComparison | undefined;
  private readonly workflowScopes: ReadonlySet<string>;
  constructor(
    readonly index: WorkspaceIndex,
    readonly selection: string,
    readonly scope: string,
    readonly all: boolean,
  ) {
    this.records = [...index.references.values()];
    this.selectedRecords = this.records.filter((record) => !record.id.includes(":plan/") && this.recordInScope(record));
    this.workflowScopes = new Set(
      index.snapshot.projects
        .filter((project) => all || index.hierarchy.lineage(project).some((ancestor) => ancestor.id === scope))
        .map((project) => project.id),
    );
    this.reviewGroups =
      !selection && (all || scope === index.snapshot.projects[0]?.id)
        ? index.reviews.groups
        : index.reviews.groups.filter((group) => this.includesReview(group));
    this.comparison = index.snapshot.comparisons.get(selection);
  }
  get root() {
    return this.index.snapshot.root;
  }
  get revision() {
    return this.index.snapshot.revision;
  }
  get review() {
    return this.index.snapshot.review;
  }
  get workingReadingUnit(): string {
    return "working:" + (this.index.snapshot.branch ?? this.index.snapshot.review.head);
  }
  get collections() {
    return this.index.snapshot.collections;
  }
  get sources() {
    return this.index.sources;
  }
  get projects(): Project[] {
    return this.index.snapshot.projects;
  }
  get selectedProject(): Project | undefined {
    return this.projects.find((project) => project.id === this.scope);
  }
  get sourceName(): string {
    return this.all
      ? this.rootName
      : this.selection
        ? this.selection
        : this.selectedProject
          ? this.index.hierarchy.breadcrumb(this.selectedProject)
          : "Project records";
  }
  get rootName(): string {
    const root = this.projects[0];
    return root ? projectName(root) : "";
  }
  get reviewQueue(): ReviewGroup[] {
    if (this.reviewGroups === this.index.reviews.groups) return this.index.reviews.pending;
    return this.reviewGroups.filter((group) => group.pending > 0);
  }
  // Share one index between the sidebar, the queue and the detail routes. A task
  // can deliver a decision owned by another scope, so index its complete units.
  private indexDeliveries() {
    const byRecord = new Map<string, WorkspaceView["commitReviews"][number]>();
    const pairs = new Map<string, { commit: string; after: string; task?: string }[]>();
    const standalone: WorkspaceView["commitReviews"] = [];
    const tasks = new Set(this.workflowOutcomes.map((record) => record.id));
    const pair = (file: string, commit: string, after: string, task?: string) => {
      if (this.index.reviews.byOwner.get(file)?.record?.type !== "ADR" || !this.index.reviews.byPath.has(file)) return;
      const versions = pairs.get(file) ?? [];
      versions.push({ commit, after, ...(task ? { task } : {}) });
      pairs.set(file, versions);
    };
    for (const task of tasks)
      for (const unit of this.index.commitsByTask.get(task) ?? [])
        for (const [path, after] of unit.documents) pair(path, unit.revision, after, task);

    for (const unit of this.commitReviews) {
      for (const group of unit.groups) {
        if (!byRecord.has(group.path)) byRecord.set(group.path, unit);
        for (const path of group.paths) if (!byRecord.has(path)) byRecord.set(path, unit);
      }
      const task = this.index.reviewTaskOwners.get(unit.revision)?.reference;
      if (task && tasks.has(task)) continue;
      standalone.push(unit);
      if (task)
        for (const path of unit.paths) {
          const after = unit.documents.get(path);
          if (after) pair(path, unit.revision, after);
        }
    }
    return { byRecord, pairs, standalone };
  }
  private get deliveries() {
    this.deliveryIndex ??= this.indexDeliveries();
    return this.deliveryIndex;
  }
  workingDecisionVersions(path: string) {
    return this.deliveries.pairs.get(path) ?? [];
  }
  workingDecision(path: string, commit?: string) {
    const versions = this.workingDecisionVersions(path);
    return commit ? versions.find((item) => item.commit === commit) : versions[0];
  }
  get reviewSections(): ReviewSection[] {
    if (this.reviewGroups === this.index.reviews.groups && !this.index.workingReviewOwners.size)
      return this.index.reviews.sections;
    return this.index.reviews.sections
      .map((section) => ({
        ...section,
        groups: section.groups.filter((group) => !this.workingReviewOwner(group) && this.includesReview(group)),
      }))
      .filter((section) => section.groups.length > 0);
  }

  workingReviewOwner(group: ReviewGroup): TaskRecord | undefined {
    return group.id ? this.index.workingReviewOwners.get(group.id) : undefined;
  }
  includesReview(group: ReviewGroup): boolean {
    const task = this.workingReviewOwner(group);
    return (
      (task
        ? this.includesWorkflow(task.reference.split(":")[0] ?? "")
        : this.includesWorkflow(group.scope, group.collection)) || this.workingDecisionVersions(group.path).length > 0
    );
  }
  workingTaskReviews(reference: string): ReviewGroup[] {
    return this.reviewQueue.filter((group) => this.workingReviewOwner(group)?.reference === reference);
  }

  includesWorkflow(scope: string, collection = ""): boolean {
    if (this.selection) return collection === this.selection;
    return this.all || this.scope === this.projects[0]?.id || (!collection && this.workflowScopes.has(scope));
  }
  get taskQueue() {
    const queue = this.index.taskQueue;
    if (!this.selection && (this.all || this.scope === this.projects[0]?.id)) return queue;
    return {
      ...queue,
      entries: queue.entries.filter((entry) => this.includesWorkflow(entry.reference.split(":")[0] ?? "")),
      ready: queue.ready.filter((reference) => this.includesWorkflow(reference.split(":")[0] ?? "")),
    };
  }
  get workflowPlans() {
    return this.taskReviews
      .filter((item) => item.decision === "plan")
      .map((item) => item.record)
      .sort(
        (left, right) => (left.addedAt ?? "").localeCompare(right.addedAt ?? "") || left.id.localeCompare(right.id),
      );
  }
  taskState(reference: string): TaskLifecycle | undefined {
    return this.index.taskStates.get(reference);
  }
  taskHasDelivery(reference: string): boolean {
    return this.index.taskGraph.byReference.get(reference)?.committedDelivery === true;
  }
  get workflowApprovals() {
    const started = (record: BrowserRecord) =>
      taskStarted(this.index.taskReadiness.entries.get(record.id)) ||
      !!this.index.taskGraph.byReference.get(record.id)?.implementation;
    return this.taskReviews
      .filter((item) => item.decision === "reapproval")
      .map((item) => item.record)
      .sort(
        (left, right) =>
          Number(started(right)) - Number(started(left)) ||
          (left.addedAt ?? "").localeCompare(right.addedAt ?? "") ||
          left.id.localeCompare(right.id),
      );
  }
  get experimentProtocols() {
    return this.index.snapshot.experiments.filter((experiment) => this.includesWorkflow(experiment.scope));
  }
  get experimentDrafts() {
    return this.experimentProtocols.filter((experiment) => protocolState(experiment) === "Draft");
  }
  get experimentApprovals() {
    return this.experimentProtocols.filter((experiment) => protocolState(experiment) === "Awaiting approval");
  }
  /** This order is shared by the list, its navigation arrows and notifications. */
  get pendingApprovals() {
    return [
      ...this.workflowApprovals.map((record) => ({
        kind: "plan" as const,
        id: record.id,
        title: record.title,
        record,
      })),
      ...(this.compatibilityNeedsHumanReview
        ? [{ kind: "compatibility" as const, id: "compatibility", title: "Policy compatibility" }]
        : []),
      ...this.experimentApprovals.map((experiment) => ({
        kind: "experiment" as const,
        id: experiment.reference,
        title: experiment.title,
        experiment,
      })),
    ];
  }
  get workflowOutcomes() {
    const outcomes = this.taskReviews.filter((item) => item.decision === "outcome").map((item) => item.record);
    if (outcomes.length < 2) return outcomes;
    const order = new Map(this.index.hierarchy.ordered().map((project, position) => [project.id, position]));
    return outcomes.sort((a, b) => (order.get(a.scope) ?? 0) - (order.get(b.scope) ?? 0));
  }
  get workflowWork() {
    return this.taskQueue.entries.flatMap(({ reference }) => {
      const task = this.index.taskGraph.byReference.get(reference);
      return task && taskPhase(task, this.index.taskReadiness.entries.get(reference)) === TaskPhase.Work ? [task] : [];
    });
  }
  get workCount(): number {
    return this.workflowWork.length;
  }

  get compatibility() {
    return this.index.snapshot.compatibility;
  }
  get pendingCompatibilityFindings() {
    return this.compatibility.report?.assessment?.findings.filter((finding) => !finding.decision) ?? [];
  }
  get compatibilityNeedsHumanReview(): boolean {
    return (
      !this.selection &&
      (this.all || this.scope === this.projects[0]?.id) &&
      !!this.compatibility.report?.sources.length &&
      (!!this.compatibility.report.conflicts.length || this.pendingCompatibilityFindings.length > 0)
    );
  }
  get taskReviews() {
    this.scopedTasks ??= this.selectTaskReviews();
    return this.scopedTasks;
  }
  private selectTaskReviews() {
    const prepared = this.index.snapshot.tasks;
    const tasks = (prepared.problem ? [] : this.index.taskGraph.tasks).flatMap<{
      record: BrowserRecord;
      decision: "plan" | "reapproval" | "outcome";
    }>((task) => {
      const record = this.index.references.exact(task.reference);
      if (!record || task.archived || record.collection || record.local || !this.includesWorkflow(record.scope))
        return [];
      const state = this.taskState(task.reference);
      if (state === TaskLifecycle.Planned) return [{ record, decision: "plan" as const }];
      if (state === TaskLifecycle.AwaitingApproval) return [{ record, decision: "reapproval" as const }];
      if (state === TaskLifecycle.AwaitingAcceptance) return [{ record, decision: "outcome" as const }];
      return [];
    });
    return tasks;
  }
  get commitReviews() {
    this.scopedCommits ??= this.selectCommitReviews();
    return this.scopedCommits;
  }
  private selectCommitReviews() {
    if (this.all && !this.selection)
      return this.index.snapshot.commitReviews
        .filter(({ paths }) => paths.length)
        .map((unit) => ({
          ...unit,
          groups: this.index.commitReviewGroups(unit.paths),
        }));
    return this.index.snapshot.commitReviews
      .map((unit) => ({
        ...unit,
        paths: unit.paths.filter((path) => {
          const record = this.index.recordAt(path);
          if (record) return this.includesWorkflow(record.scope, record.collection ? record.scope : undefined);
          if (this.selection) return path.startsWith(`workbench/collections/${this.selection}/`);
          if (this.all || !this.scope || this.scope === this.projects[0]?.id) return true;
          const scope = this.selectedProject;
          return !!scope && path.startsWith(`${scope.path === "." ? "" : scope.path + "/"}workbench/`);
        }),
      }))
      .filter((unit) => unit.paths.length > 0)
      .map((unit) => ({
        ...unit,
        groups: this.index.commitReviewGroups(unit.paths),
      }));
  }
  get standaloneCommitReviews() {
    return this.deliveries.standalone;
  }
  taskDocumentReviews(reference: string) {
    return (this.index.commitsByTask.get(reference) ?? []).map((unit) => ({
      revision: unit.revision,
      subject: unit.subject,
      groups: this.index.commitReviewGroups(unit.paths),
    }));
  }
  commitReviewFor(path: string) {
    return this.deliveries.byRecord.get(path);
  }
  hasPendingReview(path: string): boolean {
    return this.index.reviews.pendingPaths.has(path) || this.commitReviewFor(path) !== undefined;
  }
  get commitReviewProblems() {
    return !this.selection && (this.all || !this.scope || this.scope === this.projects[0]?.id)
      ? (this.index.snapshot.commitReviewProblems ?? [])
      : [];
  }
  get pendingReviews(): number {
    return (
      reviewScopes(this).reduce(
        (count, scope) =>
          count + scope.panels.reduce((total, panel) => total + (panel.task ? 1 : panel.rows.length), 0),
        0,
      ) +
      this.pendingApprovals.length +
      this.commitReviewProblems.length
    );
  }

  private recordInScope(record: BrowserRecord): boolean {
    if (this.all) return !record.collection;
    return record.scope === (this.selection || this.scope) && record.collection === Boolean(this.selection);
  }

  async searchRecords(
    { type, scope, query }: { type: string; scope: string; query: string },
    readBodies: (references: string[], query: string) => Promise<string[]>,
  ): Promise<BrowserRecord[]> {
    const normalized = query.toLowerCase();
    const candidates = this.index.orderedRecords.filter(
      (record) =>
        (!type || type === record.type) &&
        (!scope || scope === record.scope) &&
        this.recordInScope(record) &&
        (normalized || !record.id.includes(":plan/")),
    );
    if (!normalized) return candidates;
    const { metadata, bodies } = searchRecordCandidates(candidates, normalized);
    const matches = new Set([...metadata, ...(await readBodies(bodies, normalized))]);
    return candidates.filter(({ id }) => matches.has(id));
  }
  document(id: string): Omit<RecordDocument, "body"> & { contents: string } {
    const record = this.index.references.exact(id);
    const document = record && this.index.recordDocument(record);
    if (!document) throw new MissingResource("record not found");
    if (document.body.state !== "loaded")
      throw new StateConflict(
        document.body.state === "unavailable" ? document.body.error : "Record contents are unavailable",
      );
    const { body, ...metadata } = document;
    return { ...metadata, contents: body.contents };
  }
  reviewDocument(change: ReviewChange & { digest: string }): ReviewDocument {
    const document = this.index.snapshot.reviewDocuments.get(change.digest);
    if (!document) throw new StateConflict("current file changed; refresh the review");
    if (document.error) throw new StateConflict(document.error);
    if (!document.lazy) return document;
    return {
      ...document,
      before: reviewFileContents(this.root, change.before)?.toString("base64") ?? null,
      after: workingReviewContents(this.root, change)?.toString("base64") ?? null,
    };
  }
}

interface ObservedGit {
  inputs: Set<string>;
  layout: ReturnType<typeof observeGitInputs>;
  active: boolean;
  at: number;
}

/** A task write replaces its file and generated map. Directory timestamps change,
 * but the catalog observes the charter and each protected record root independently. */
function taskWriteInputs(snapshot: WorkspaceSnapshot, decisions: string, queue: string) {
  const writable = new Set([decisions, queue]);
  for (const task of snapshot.tasks.records) {
    if (task.archived) continue;
    writable.add(task.path);
    writable.add(dirname(task.path));
  }
  for (const project of snapshot.projects) writable.add(join(snapshot.root, project.path, "workbench"));
  return writable;
}

type Acquisition = Exclude<ReturnType<WorkspaceCollector["observeInputs"]>, { snapshot: WorkspaceSnapshot }>;

interface ObservedPolicy {
  inputs: ReadonlySet<string>;
  capture: ReturnType<typeof captureProjectPolicy>;
}

/** Synchronous acquisition belongs to a dedicated worker, never the listener or a renderer. */
export class WorkspaceCollector {
  private operationActive = false;
  private finalizationInputs = "";
  get finalizationRevision(): string {
    return this.finalizationInputs;
  }
  get gitOperationActive(): boolean {
    return this.operationActive;
  }
  private readonly catalog: RecordCatalog;
  private readonly comparisons = new CollectionComparisons();
  private previous:
    | {
        snapshot: WorkspaceSnapshot;
        stamps: Map<string, string>;
        supportInputs: Map<string, ReadonlySet<string>>;
        catalogInputs: Set<string>;
        taskComparisons: Map<string, string>;
        hashes: Map<string, { algorithm: string; hash: string }>;
        policy?: ObservedPolicy;
        git: ObservedGit;
        acquiredAt: number;
      }
    | undefined;
  private history:
    | {
        key: string;
        at: number;
        baselines: ReturnType<typeof reviewedBaselines>;
        historical: ReturnType<typeof checkoutReviewUnits>;
        deliveries?: ReturnType<typeof retainedDeliveries>;
      }
    | undefined;
  constructor(private readonly root: string) {
    this.catalog = new RecordCatalog(root);
  }
  private partition = 0;
  /** Background probes rotate through record files. Watch events and explicit
   * refreshes bypass this sample, and the one-minute complete check still applies. */
  poll(): WorkspaceSnapshot {
    const previous = this.previous;
    if (!previous || previous.stamps.size <= 128) return this.collect();
    const paths = new Set(previous.git.inputs);
    paths.add(previous.git.layout.receiptPath);
    paths.add(taskDecisionPath(this.root));
    paths.add(taskQueuePath(this.root));
    const selected = this.partition++ % 4;
    let i = 0;
    for (const path of previous.stamps.keys()) if (i++ % 4 === selected) paths.add(path);
    return this.collect(false, [...paths]);
  }
  collect(fresh = false, changed: readonly string[] = []): WorkspaceSnapshot {
    return withRepositoryReads(() => withConfigurationSnapshot(() => this.acquire(fresh, changed)));
  }
  private acquire(fresh: boolean, changed: readonly string[]): WorkspaceSnapshot {
    const pass = this.observeInputs(fresh, changed);
    if (pass.snapshot) return pass.snapshot;
    const catalog = this.acquireRecords(pass);
    const review = this.acquireReview(pass, catalog);
    const tasks = this.acquireTasks(pass, catalog, review);
    return this.publish(pass, catalog, review, tasks);
  }
  private observeInputs(fresh: boolean, changed: readonly string[]) {
    const metadata = metadataObservation();
    const previous = this.previous;
    // Keep preflight observations only for paths still present in the new snapshot.
    // The independent final read below rejects edits made while rebuilding it.
    const preflight = new Map<string, string>();
    const inspect = (path: string) => {
      const stamp = preflight.get(path) ?? inputStamp(path, metadata);
      preflight.set(path, stamp);
      return stamp;
    };
    const dirty = new Set<string>();
    let receiptOnly = false;
    let taskOnly = false;
    if (!fresh && previous) {
      // Watch events can miss remote edits. At the safety deadline inspect every
      // recorded path and rediscover nested plan refs, even on a hinted request.
      const due = Date.now() - previous.acquiredAt >= 60_000;
      const candidates =
        !due && changed.length ? new Set(changed.flatMap((path) => [path, dirname(path)])) : previous.stamps.keys();
      for (const path of candidates) {
        const stamp = previous.stamps.get(path);
        if (stamp !== undefined && inspect(path) !== stamp) dirty.add(path);
        if (!changed.length && dirty.size > 1) break;
      }
      if (!dirty.size) {
        if (!due) return { snapshot: previous.snapshot };
        const prior = previous.snapshot;
        if (
          !prior.tasks.problem &&
          !prior.tasks.errors.size &&
          !prior.records.some((record) => record.previewError) &&
          ![...prior.documents.values()].some(
            (document) => document.body.state === "unavailable" || document.citation?.error,
          ) &&
          !prior.compatibility.error &&
          !prior.commitReviewProblems?.length &&
          planningInputs(this.root).every((path) => previous.stamps.get(path) === inspect(path))
        ) {
          previous.acquiredAt = Date.now();
          return { snapshot: prior };
        }
      }
      // Reusing a protected comparison requires checking every prior input, even
      // if the watcher only reported a task. Rebuild the task inventory below.
      if (!due && dirty.size) {
        const receipt = previous.git.layout.receiptPath;
        const edits = taskWriteInputs(previous.snapshot, taskDecisionPath(this.root), taskQueuePath(this.root));
        receiptOnly = dirty.has(receipt);
        taskOnly = !receiptOnly;
        for (const [path, stamp] of previous.stamps) {
          if (inspect(path) === stamp) continue;
          if (path !== receipt) receiptOnly = false;
          if (!edits.has(path)) taskOnly = false;
          if (!receiptOnly && !taskOnly) break;
        }
      }
    }
    const observed = new Map<string, string>();
    if (receiptOnly && previous) {
      for (const [path, stamp] of previous.stamps) {
        if (path !== previous.git.layout.receiptPath) observed.set(path, stamp);
      }
    }
    const ignoreDirectories = new Set<string>();
    const observeOne = (path: string) => {
      let stamp = observed.get(path);
      if (stamp === undefined) {
        stamp = preflight.get(path) ?? inputStamp(path, metadata);
        observed.set(path, stamp);
      }
      return stamp;
    };
    const observe = (path: string) => {
      observeOne(path);
      for (
        let directory = dirname(path);
        (directory === this.root || directory.startsWith(this.root + sep)) && !ignoreDirectories.has(directory);
        directory = dirname(directory)
      ) {
        ignoreDirectories.add(directory);
        observeOne(join(directory, ".gitignore"));
        if (directory === this.root) break;
      }
    };
    const policyReceipt = policyCompatibilityReceipt(this.root);
    observe(policyReceipt);
    observe(compatibilityFindingsPath(policyReceipt));
    observe(taskQueuePath(this.root));
    for (const path of planningInputs(this.root)) observe(path);
    const planOperations = readPlanOperations(this.root);
    const pendingPlan = planOperations.find((operation) => !operation.operation.completed);
    if (pendingPlan)
      throw new StateConflict(
        `Planning ${pendingPlan.operation.kind} requires recovery in ${pendingPlan.operation.checkout}; retaining the last complete workspace`,
      );
    observe(taskDecisionPath(this.root));
    const implementationPath = taskImplementationPath(this.root);
    if (implementationPath) observe(implementationPath);
    observe(join(this.root, projectPaths.config));
    observe(join(this.root, projectPaths.projects));
    observe(join(process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? this.root, projectPaths.local));
    observe(userConfigPath());
    for (const base of localCollectionDirectories(this.root)) {
      observe(join(base, "index.toml"));
      observe(join(base, "AGENTS.md"));
    }
    // Conditional includes and in-progress operations can change Git's inputs.
    // Reuse their locations only while the entire observation is still current.
    const priorGit = previous?.git;
    let gitInputs: ObservedGit;
    if (
      !fresh &&
      priorGit &&
      Date.now() - priorGit.at < 60_000 &&
      [...priorGit.inputs].every((path) => previous.stamps.get(path) === inspect(path))
    ) {
      gitInputs = priorGit;
      for (const path of priorGit.inputs) observe(path);
    } else {
      const inputs = new Set<string>();
      let active = false;
      const layout = observeGitInputs(
        this.root,
        (path) => {
          observe(path);
          inputs.add(path);
        },
        (path) => {
          if (observed.get(path) !== "missing") active = true;
        },
      );
      gitInputs = { inputs, layout, active, at: Date.now() };
    }
    const unchanged = (path: string) => !fresh && !dirty.has(path) && previous?.stamps.get(path) === observeOne(path);
    return {
      metadata,
      previous,
      observed,
      observe,
      unchanged,
      fresh,
      gitInputs,
      receiptOnly,
      taskOnly,
      planOperations,
    };
  }

  private acquireRecords(pass: Acquisition) {
    const { metadata, previous, observe, unchanged, fresh, receiptOnly, taskOnly } = pass;
    const projects = readProjects(this.root);
    const collections = resolveCollections(this.root);
    // Local collection manifests also cover files outside the rendered ADRs.
    for (const collection of collections) {
      if (!collection.local) continue;
      observe(join(collection.directory, "workbench/collection.toml"));
      for (const path of collection.files.keys()) observe(join(collection.directory, path));
    }
    const git = new GitSnapshot(this.root, { staged: false });
    const committedRecords = new Set([...git.committed.keys()].map((path) => join(this.root, path)));
    const oldRecords = new Map(previous?.snapshot.records.map((record) => [record.id, record]));
    const oldDocument = (record: BrowserRecord) => {
      const old = oldRecords.get(record.id);
      if (
        old?.directory !== record.directory ||
        old.path !== record.path ||
        old.archive?.revision !== record.archive?.revision ||
        old.archive?.path !== record.archive?.path
      )
        return undefined;
      const document = previous?.snapshot.documents.get(record.id);
      return document?.body.state === "unavailable" ? undefined : document;
    };
    const bodies = new Map<string, { contents: string; digest: string; object?: string }>();
    const captureBody = (record: BrowserRecord, captured?: Buffer) => {
      const saved = bodies.get(record.id);
      if (saved) return saved;
      const old = oldDocument(record);
      const value =
        old?.body.state === "loaded" && !fresh && (record.archive || unchanged(join(record.directory, record.path)))
          ? { contents: old.body.contents, digest: old.digest, ...(old.body.object ? { object: old.body.object } : {}) }
          : (() => {
              const bytes = captured ?? recordBytes(record);
              const oid =
                !record.archive && record.directory === this.root ? git.committed.get(record.path)?.oid : undefined;
              const exact =
                oid &&
                createHash(oid.length === 64 ? "sha256" : "sha1")
                  .update(`blob ${String(bytes.length)}\0`)
                  .update(bytes)
                  .digest("hex") === oid;
              return {
                contents: bytes.toString("utf8"),
                digest: contentDigest(bytes),
                ...(exact ? { object: oid } : {}),
              };
            })();
      bodies.set(record.id, value);
      return value;
    };
    const reuse = (receiptOnly || taskOnly) && previous?.snapshot.review.head === git.head ? previous : undefined;
    const catalogInputs = new Set<string>();
    const track = (path: string) => {
      catalogInputs.add(path);
      observe(path);
    };
    // Replaying discovery inputs is essential: a later add or removal must
    // still invalidate the inventory even if this pass skipped enumeration.
    if (reuse) {
      const taskRoots = projects.map((project) => join(this.root, project.path, "workbench", "tasks") + sep);
      for (const path of reuse.catalogInputs)
        if (receiptOnly || !taskRoots.some((root) => path.startsWith(root))) track(path);
    }
    const records =
      receiptOnly && reuse
        ? reuse.snapshot.records.map((record) => ({ ...record }))
        : this.catalog.records(
            collections,
            track,
            committedRecords,
            (record, captured) => captureBody(record, captured).contents,
            { inspect: metadata, ...(reuse ? { stable: reuse.snapshot.records } : {}) },
          );
    return { projects, collections, git, oldDocument, captureBody, records, catalogInputs, reuse };
  }

  private acquireReview(pass: Acquisition, catalog: ReturnType<WorkspaceCollector["acquireRecords"]>) {
    const { previous, observe, observed, unchanged, fresh, gitInputs, metadata } = pass;
    const { indexPath: gitIndex, receiptPath } = gitInputs.layout;
    const { collections, git, oldDocument, captureBody, records, reuse } = catalog;
    const primaryReviewPaths = new Set(records.map((record) => record.path));
    const hashes = new Map<string, { algorithm: string; hash: string }>();
    // Supporting files discovered by Git may be outside the rendered catalog.
    if (reuse) for (const path of reuse.hashes.keys()) observe(path);
    const approvals = readReviewApprovals(receiptPath);
    const statusFor = reviewChangeStatus(this.root, receiptPath, approvals);
    const status = reuse
      ? {
          ...reuse.snapshot.review,
          ...statusFor(reuse.snapshot.review.changes),
        }
      : reviewStatus(
          this.root,
          ReviewSource.Working,
          git,
          (path, algorithm, read) => {
            observe(path);
            const old = previous?.hashes.get(path);
            const hash = old?.algorithm === algorithm && unchanged(path) ? old.hash : read();
            hashes.set(path, { algorithm, hash });
            return hash;
          },
          statusFor,
        );
    const review = {
      ...status,
      changes: status.changes.map((change) => ({ ...change, digest: presentedReviewDigest(change, status.head) })),
    };
    git.prefetch([
      ...review.changes
        .filter((change) => primaryReviewPaths.has(change.path))
        .flatMap((change) =>
          [change.before]
            .filter((identity) => !identity.startsWith("000000:"))
            .map((identity) => identity.split(":")[1] ?? ""),
        ),
    ]);
    const documents = new Map<string, RecordDocument>(),
      reviewDocuments = new Map<string, ReviewDocument>();
    const comparisons = new Map<string, CollectionComparison>();
    const removedReviews = new Map<string, ComparisonResult>();
    let retained = 0;
    const charge = (...values: (string | null | undefined)[]) => {
      for (const value of values) if (value) retained += Buffer.byteLength(value);
      if (retained > 64 * 1024 * 1024)
        throw new Error("workspace browser snapshot exceeds 64 MiB; use the CLI for this workspace");
    };
    const head = git.head;
    const historyKey = contentDigest(
      JSON.stringify([
        head,
        [...gitInputs.inputs]
          .filter((path) => path !== gitIndex && path !== receiptPath)
          .map((path) => [path, observed.get(path)]),
      ]),
    );
    const savedHistory =
      !fresh && this.history?.key === historyKey && Date.now() - this.history.at < 60_000 ? this.history : undefined;
    const receiptChanged = !unchanged(receiptPath);
    const baselines =
      !receiptChanged && savedHistory
        ? savedHistory.baselines
        : reviewedBaselines(this.root, head, undefined, approvals);
    // A receipt can change for an unrelated file. Compare only the reader's
    // saved baseline for this path, without decoding the original Git blob.
    const unchangedBaseline = (path: string) => {
      if (!savedHistory) return false;
      if (!receiptChanged) return true;
      const before = savedHistory.baselines.get(path);
      const after = baselines.get(path);
      return (
        before?.approvedAt === after?.approvedAt && before?.contents === after?.contents && before?.mode === after?.mode
      );
    };
    const baselineFor = (path: string): ReviewBaseline => {
      const saved = baselines.get(path);
      return saved
        ? { kind: "review", approvedAt: saved.approvedAt }
        : { kind: git.committed.has(path) ? "commit" : "new" };
    };
    const recordComparisons = new Map<string, { contents: string; comparison: ComparisonResult }>();
    const compareCurrent = (path: string, contents: string): ComparisonResult => {
      const existing = recordComparisons.get(path);
      if (existing?.contents === contents) return existing.comparison;
      const comparison = acquireComparison(() => ({
        before: baselines.get(path)?.contents ?? git.committedBytes(path)?.toString("utf8") ?? "",
        after: contents,
      }));
      recordComparisons.set(path, { contents, comparison });
      return comparison;
    };
    const currentModes = new Map(review.changes.map((change) => [change.path, change.after.split(":")[0]]));
    const supportInputs = new Map<string, ReadonlySet<string>>();
    const supportDigests = new Map<string, string>();
    for (const record of records) {
      if (!record.archive) observe(join(record.directory, record.path));
      const mayDefer =
        (record.archive !== undefined || record.type !== "TSK") &&
        !currentModes.has(record.path) &&
        !baselines.has(record.path);
      let lazy = false,
        object: string | undefined,
        contents = "",
        digest = "",
        error = "",
        reviewedComparison = acquireComparison(() => null),
        baseline: ReviewBaseline = { kind: "new" },
        files: RecordDocument["files"] = [];
      try {
        const old = oldDocument(record);
        if (
          mayDefer &&
          old?.body.state === "deferred" &&
          !fresh &&
          (record.archive || unchanged(join(record.directory, record.path)))
        ) {
          digest = old.digest;
          object = old.body.object;
          lazy = true;
        } else {
          ({ contents, digest, object } = captureBody(record));
          lazy = mayDefer && (record.archive !== undefined || object !== undefined);
        }
        const tracked = previous?.supportInputs.get(record.id);
        if (!fresh && old && tracked && [...tracked].every(unchanged)) {
          files = old.files;
          supportInputs.set(record.id, tracked);
          for (const path of tracked) observe(path);
        } else {
          const tracked = new Set<string>();
          files = supportingFiles(
            record,
            (path) => {
              observe(path);
              tracked.add(path);
            },
            metadata,
          );
          supportInputs.set(record.id, tracked);
        }
        // The browser previews bounded files. Compare their bytes when an input stamp changes.
        const previousFiles = new Map(old?.files.map((file) => [file.path, file]));
        files = files.map((file) => {
          if (record.archive || file.size > previewLimit) return file;
          const path = join(record.directory, file.path);
          const saved = unchanged(path) ? previousFiles.get(file.path) : undefined;
          if (saved?.digest) {
            supportDigests.set(path, saved.digest);
            return saved;
          }
          const contents = ownedFileBytes(record.directory, file.path, previewLimit);
          const digest = contentDigest(contents);
          const svg = isSvg(file.path) ? svgSize(contents) : undefined;
          supportDigests.set(path, digest);
          return { ...file, digest, ...(svg ? { svg } : {}) };
        });
      } catch (cause) {
        error = String(cause);
      }
      if (!error && record.type === "ADR" && !record.local) {
        baseline = baselineFor(record.path);
        reviewedComparison =
          baseline.kind === "commit" && !currentModes.has(record.path)
            ? lazy
              ? acquireComparison(() => null)
              : acquireComparison(() => ({ before: contents, after: contents }))
            : compareCurrent(record.path, contents);
      }
      const beforeMode = baselines.get(record.path)?.mode ?? git.committed.get(record.path)?.mode;
      const afterMode = currentModes.get(record.path) ?? git.committed.get(record.path)?.mode;
      const modeChange =
        beforeMode && afterMode && beforeMode !== afterMode && beforeMode !== "000000" && afterMode !== "000000"
          ? { before: beforeMode, after: afterMode }
          : undefined;
      let citation: RecordDocument["citation"];
      if (record.type === "CIT") {
        try {
          const sources = citationDocumentSources(this.root, record.id);
          for (const source of sources) {
            observe(source.path);
            observe(source.originalPath);
          }
          citation = { sources, error: "" };
          record.citationPresence = {
            present: sources.filter((source) => source.present).length,
            total: sources.length,
          };
        } catch (cause) {
          const message = cause instanceof Error ? cause.message : String(cause);
          citation = { sources: [], error: message, failure: workerFailure(cause) };
          record.citationPresence = { error: message };
        }
      }
      charge(lazy ? undefined : contents, JSON.stringify(reviewedComparison), citation ? JSON.stringify(citation) : "");
      documents.set(record.id, {
        body: error
          ? { state: "unavailable", error }
          : lazy
            ? { state: "deferred", ...(object ? { object } : {}) }
            : { state: "loaded", contents, ...(object ? { object } : {}) },
        digest,
        reviewed: reviewedComparison,
        ...(modeChange ? { modeChange } : {}),
        baseline,
        files,
        ...(citation ? { citation } : {}),
      });
    }
    for (const collection of collections) {
      const comparison = this.comparisons.compare(this.root, collection, records);
      comparisons.set(collection.pin.id, comparison);
      if (comparison.state === "compared")
        for (const decision of comparison.decisions) {
          charge(decision.before, decision.after);
          if (decision.status === "removed") {
            const path = `workbench/collections/${collection.pin.id}/${decision.path}`;
            const comparison = compareCurrent(path, "");
            removedReviews.set(decision.id, comparison);
            charge(JSON.stringify(comparison));
          }
        }
    }
    for (const change of review.changes) {
      observe(join(this.root, change.path));
      if (!primaryReviewPaths.has(change.path) || !change.path.endsWith(".md")) {
        reviewDocuments.set(change.digest, {
          before: null,
          after: null,
          lazy: true,
          reviewed: acquireComparison(() => null),
          baseline: baselineFor(change.path),
          baselineContents: change.path.endsWith(".md") ? (baselines.get(change.path)?.contents ?? null) : null,
          error: "",
        });
        continue;
      }
      try {
        const old = !fresh ? previous?.snapshot.reviewDocuments.get(change.digest) : undefined;
        // The change digest covers both file versions. The reader's baseline
        // can advance independently when a review is acknowledged.
        if (old && !old.lazy && !old.error && old.reviewed.state === "available" && unchangedBaseline(change.path)) {
          charge(old.before, old.after, old.baselineContents, JSON.stringify(old.reviewed));
          reviewDocuments.set(change.digest, old);
          continue;
        }
        const { before: prior, after: current } =
          old && !old.error && !old.lazy
            ? old
            : {
                before: reviewFileContents(this.root, change.before, git)?.toString("base64") ?? null,
                after: workingReviewContents(this.root, change)?.toString("base64") ?? null,
              };
        const before = prior === null ? undefined : Buffer.from(prior, "base64");
        const after = current === null ? undefined : Buffer.from(current, "base64");
        const readableMarkdown =
          (before === undefined || reviewText(before)) && (after === undefined || reviewText(after));
        const baseline = baselineFor(change.path);
        const baselineContents = baselines.get(change.path)?.contents ?? before?.toString("utf8") ?? null;
        const reviewed = readableMarkdown
          ? compareCurrent(change.path, after?.toString("utf8") ?? "")
          : acquireComparison(() => null);
        charge(prior, current, baselineContents, JSON.stringify(reviewed));
        reviewDocuments.set(change.digest, {
          before: prior,
          after: current,
          reviewed,
          baseline,
          baselineContents,
          error: "",
        });
      } catch (cause) {
        reviewDocuments.set(change.digest, {
          before: null,
          after: null,
          reviewed: acquireComparison(() => null),
          baseline: baselineFor(change.path),
          baselineContents: null,
          error: String(cause),
        });
      }
    }
    return {
      review,
      documents,
      reviewDocuments,
      comparisons,
      removedReviews,
      hashes: reuse?.hashes ?? hashes,
      supportInputs,
      supportDigests,
      historyKey,
      savedHistory,
      baselines,
      baselineFor,
      compareCurrent,
      statusFor,
      charge,
    };
  }

  private acquireTasks(
    pass: Acquisition,
    catalog: ReturnType<WorkspaceCollector["acquireRecords"]>,
    reviewState: ReturnType<WorkspaceCollector["acquireReview"]>,
  ) {
    const { observe, planOperations } = pass;
    const { records, git, captureBody, reuse } = catalog;
    const { charge, documents, baselineFor, compareCurrent, savedHistory, statusFor } = reviewState;
    const head = git.head;
    const taskComparisons = new Map<string, string>();
    // Approval and comparison need the same bytes, but a large backlog
    // must not keep every attachment resident until the end of the pass.
    const fileSets = new WeightedCache<ReturnType<typeof taskPlanFiles>>(8 * 1024 ** 2);
    const byPath = new Map(
      records
        .filter((record) => record.type === "TSK")
        .map((record) => [join(record.directory, record.path), record.id]),
    );
    const readFiles: typeof taskPlanFiles = (root, task) => {
      const document = documents.get(byPath.get(task.path) ?? "");
      const inventory = document?.body.state === "unavailable" ? undefined : document?.files;
      if (inventory?.length === 0) return [];
      const cached = fileSets.get(task.path);
      if (cached) return cached;
      const files = taskPlanFiles(root, task, inventory);
      fileSets.set(task.path, files, retainedBytes(files, 8 * 1024 ** 2) + task.path.length * 2);
      return files;
    };
    const plans = readPlanningRecords(this.root, planOperations);
    for (const plan of plans) charge(plan.contents, plan.approval?.contents);
    const { reviews: taskReviews, ...state } = taskRecordState(
      this.root,
      records
        .filter((record) => record.type === "TSK")
        .map((record) => ({
          reference: record.id,
          path: join(record.directory, record.path),
          archived: !!record.archive,
          archiveOid: record.archive?.oid,
          read: () => {
            const document = documents.get(record.id);
            if (!document) throw new Error("Task document unavailable");
            const { body } = document;
            if (body.state === "unavailable") throw new Error(body.error);
            return body.state === "deferred" ? captureBody(record).contents : body.contents;
          },
        })),
      readFiles,
    );
    const tasks: WorkspaceTasks = {
      ...state,
      plans,
      decisionsRequired: readConfig(this.root).review?.task_approvals === true,
      queue: readTaskQueue(this.root),
    };
    observeTaskVerifications(this.root, tasks.records, tasks.queue.entries, observe);
    for (const task of tasks.records) {
      charge(task.approval?.contents);
      if (task.archived || (terminalTask.has(task.metadata.status) && !task.acceptanceNeedsReview)) continue;
      const document = documents.get(task.reference);
      if (!document) continue;
      const decision = tasks.problem ? undefined : taskReviews?.get(task.reference),
        path = relative(this.root, task.path).replaceAll("\\", "/");
      if (!decision) {
        document.baseline = baselineFor(path);
        if (document.baseline.kind !== "new") document.reviewed = compareCurrent(path, task.contents);
        continue;
      }
      const key = contentDigest(JSON.stringify([path, decision, task.reviewDigest]));
      const old =
        reuse?.taskComparisons.get(task.reference) === key ? reuse.snapshot.documents.get(task.reference) : undefined;
      document.baseline = { kind: "review", approvedAt: decision.updated };
      if (old?.reviewed.state === "available") {
        document.reviewed = old.reviewed;
        if (old.taskFiles) document.taskFiles = old.taskFiles;
        if (old.taskImages) document.taskImages = old.taskImages;
      } else
        document.reviewed = acquireComparison(() => {
          const prior = taskReviewedVersion(this.root, task, decision, readFiles);
          if (!prior) throw new Error("The previous task review is recorded, but its contents are unavailable.");
          const files = readFiles(this.root, task);
          document.taskFiles = taskFileChanges(prior.files, files);
          const base = path.slice(0, -3) + "/";
          const imageFiles = (files: typeof prior.files) =>
            files.filter(({ name, contents }) => isSvg(name) && Buffer.byteLength(contents, "base64") <= previewLimit);
          const previous = new Map(
            imageFiles(prior.files).map(({ name, contents }) => {
              const bytes = Buffer.from(contents, "base64");
              const svg = svgSize(bytes);
              return [base + name, { digest: contentDigest(bytes), contents, ...(svg ? { svg } : {}) }] as const;
            }),
          );
          const current = new Map(
            imageFiles(files).map(
              ({ name, contents }) => [base + name, contentDigest(Buffer.from(contents, "base64"))] as const,
            ),
          );
          if (previous.size || current.size) document.taskImages = { previous, current };
          return { before: prior.contents, after: task.contents };
        });
      taskComparisons.set(task.reference, key);
      charge(JSON.stringify(document.reviewed), JSON.stringify(document.taskFiles));
      for (const image of document.taskImages?.previous.values() ?? []) charge(image.contents);
    }
    const historical = savedHistory?.historical ?? checkoutReviewUnits(this.root, head);
    const commitReviews = historical.commits.map(({ changes, ...unit }) => {
      const current = statusFor(changes).changes;
      const paths = pendingCommitPaths(current);
      // The HTTP process does not share the collector's Git cache. Keep the
      // identities needed to read a paired document without reopening the commit.
      const documents = new Map(
        current.filter((file) => !file.approved && file.path.endsWith(".md")).map((file) => [file.path, file.after]),
      );
      return { ...unit, paths, files: paths.length, documents };
    });
    let deliveries = savedHistory?.deliveries;
    if (head && tasks.records.length) {
      try {
        if (!deliveries || !coversTasks(deliveries, tasks.records)) {
          const complete =
            !historical.problems.length &&
            gitBytes(this.root, ["rev-parse", "--is-shallow-repository"]).toString().trim() === "false";
          const pending = new Set(historical.commits.flatMap((unit) => unit.taskPaths));
          deliveries = retainedDeliveries(this.root, head, tasks.records, (path) => complete && !pending.has(path));
        }
        applyRetainedDeliveries(tasks.records, deliveries);
      } catch {
        // Unreadable history cannot establish finalization. Retry on the next acquisition.
        deliveries = undefined;
      }
    }

    return { plans, tasks, taskComparisons, deliveries, historical, commitReviews };
  }

  private publish(
    pass: Acquisition,
    catalog: ReturnType<WorkspaceCollector["acquireRecords"]>,
    reviewState: ReturnType<WorkspaceCollector["acquireReview"]>,
    taskState: ReturnType<WorkspaceCollector["acquireTasks"]>,
  ): WorkspaceSnapshot {
    const { previous, observe, unchanged, observed, gitInputs } = pass;
    const { projects, collections, git, records, captureBody, catalogInputs } = catalog;
    const {
      review,
      documents,
      reviewDocuments,
      comparisons,
      removedReviews,
      hashes,
      supportInputs,
      supportDigests,
      historyKey,
      savedHistory,
      baselines,
    } = reviewState;
    const { plans, tasks, taskComparisons, deliveries, historical, commitReviews } = taskState;
    const { branch } = gitInputs.layout,
      head = git.head;
    let policy: ObservedPolicy | undefined;
    let compatibility: WorkspaceSnapshot["compatibility"];
    try {
      if (previous?.policy && [...previous.policy.inputs].every(unchanged)) {
        policy = previous.policy;
      } else {
        const inputs = new Set<string>();
        const capture = captureProjectPolicy(this.root, (path) => {
          observe(path);
          inputs.add(path);
        });
        policy = { inputs, capture };
      }
      compatibility = { report: assessPolicyCompatibility(this.root, policy.capture), error: "" };
    } catch (error) {
      compatibility = { report: null, error: error instanceof Error ? error.message : String(error) };
    }
    const reviewPreparation = {
      width: readConfig(this.root).markdown?.wrap_width ?? 120,
      pendingOutputs: [...pendingRecordOutputs(this.root, observe)],
      files: new Map(),
    };
    const experiments = experimentProtocolSummaries(
      this.root,
      records
        .filter(
          (record) =>
            record.type === "EXP" &&
            record.status === "Planned" &&
            !record.local &&
            !record.collection &&
            !record.archive &&
            !record.previewError,
        )
        .map((record) => ({ id: record.id, read: () => captureBody(record).contents })),
      observe,
    );
    const existingParent = existingParentResolver();
    const directories = new Set<string>([join(this.root, "workbench")]);
    for (const path of observed.keys()) directories.add(existingParent(path));
    for (const [path, before] of observed)
      if (inputStamp(path) !== before) throw new WorkspaceInputChanged(`Workspace changed during refresh (${path})`);
    const stamps = [...observed].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const collectionViews = collections.map(({ pin, local, directory }) => ({
      pin,
      local,
      directory,
      ...(local ? { localScope: localCollectionScope(this.root, directory) } : {}),
    }));
    const snapshot: WorkspaceSnapshot = {
      retainedSize: 0,
      commitReviews,
      commitReviewProblems: historical.problems,
      compatibility,
      tasks,
      experiments,
      root: this.root,
      projects,
      ...(branch ? { branch } : {}),
      revision: contentDigest(
        JSON.stringify({
          compatibility,
          head,
          branch,
          commitReviews,
          commitReviewProblems: historical.problems,
          projects,
          collections: collectionViews,
          review: review.changes.map((change) => [change.digest, change.approved]),
          records,
          experiments,
          documents: [...documents].map(([id, document]) => [
            id,
            document.digest,
            document.body.state === "unavailable" ? document.body.error : "",
            document.baseline,
            document.modeChange,
            document.taskFiles,
            document.files,
            document.citation,
            document.reviewed.state === "available"
              ? ["available", contentDigest(document.reviewed.difference?.before ?? "")]
              : ["unavailable", document.reviewed.problem],
          ]),
          comparisons: [...comparisons].map(([id, comparison]) => [
            id,
            comparison.state,
            comparison.revision,
            comparison.state === "compared"
              ? comparison.decisions.map((decision) => [
                  decision.id,
                  decision.status,
                  contentDigest(decision.before ?? ""),
                  contentDigest(decision.after ?? ""),
                ])
              : comparison.message,
          ]),
          support: [...supportDigests],
          tasks: [
            tasks.queue,
            [...tasks.errors],
            tasks.problem,
            tasks.decisionsRequired,
            tasks.records.map((task) => ({
              ...task,
              contents: task.digest,
              approval: task.approval && { ...task.approval, contents: contentDigest(task.approval.contents) },
            })),
            plans.map((plan) => ({
              ...plan,
              contents: plan.digest,
              approval: plan.approval && { ...plan.approval, contents: contentDigest(plan.approval.contents) },
            })),
          ],
          reviewPreparation: [reviewPreparation.width, reviewPreparation.pendingOutputs],
          removed: [...removedReviews].map(([id, comparison]) => [id, comparison]),
        }),
      ),
      collectedAt: new Date().toISOString(),
      records,
      collections: collectionViews,
      review,
      documents,
      reviewDocuments,
      comparisons,
      removedReviews,
      directories: [...directories],
      inputs: new Map(stamps),
      reviewPreparation,
    };
    snapshot.retainedSize = retainedBytes(snapshot, 64 * 1024 * 1024);
    if (snapshot.retainedSize > 64 * 1024 * 1024)
      throw new Error("workspace browser snapshot exceeds 64 MiB; use the CLI for this workspace");
    this.history = {
      key: historyKey,
      at: savedHistory?.at ?? Date.now(),
      baselines,
      historical,
      ...(deliveries ? { deliveries } : {}),
    };
    // Only history, review authority and policy inputs can unblock a pending
    // finalization. Git operation completion is also signalled independently.
    this.finalizationInputs = contentDigest(
      JSON.stringify([
        head,
        branch,
        observed.get(gitInputs.layout.receiptPath),
        observed.get(taskDecisionPath(this.root)),
        compatibility.report?.status,
        review.changes.some((change) => change.approved),
        tasks.records
          .filter((task) => task.metadata.status === "Accepted")
          .map((task) => [task.reference, task.acceptanceNeedsReview]),
      ]),
    );
    this.operationActive = gitInputs.active;
    this.previous = {
      snapshot,
      stamps: snapshot.inputs,
      supportInputs,
      ...(policy ? { policy } : {}),
      hashes,
      catalogInputs,
      taskComparisons,
      git: gitInputs,
      acquiredAt: Date.now(),
    };
    return snapshot;
  }
}
