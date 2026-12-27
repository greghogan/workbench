import { searchRecordCandidates } from "./record-search.js";
import { orderRecords, type recordKey } from "../routes/record-listing.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { protocolState } from "../../core/experiments/experiment-plans.js";
import {
  taskReviewDecision,
  reviewTaskOwner,
  reviewTasksByPath,
  workingReviewTaskOwners,
} from "../review/task-review-groups.js";
import { taskLifecycle, TaskLifecycle, phaseForLifecycle, TaskPhase } from "../../core/tasks/task-workflow.js";
import { reviewRecordGroups } from "../../core/review/review-units.js";
import { workGraph } from "../../core/tasks/planning/work-plans.js";
import { planningBrowserRecord } from "../../core/tasks/planning/planning-read-model.js";
import { type TaskGraph, type TaskRecord } from "../../core/tasks/task-model.js";
import { inspectQueue, taskStarted, TaskReadiness } from "../../core/tasks/task-queue.js";
import { readGitObjects } from "../../core/git/git-snapshot.js";
import { resolve } from "node:path";
import { type Project } from "../../core/projects/project-model.js";
import { MissingResource, StateConflict } from "../../core/runtime/input-errors.js";
import { ProjectHierarchy, projectName } from "../../core/projects/project-hierarchy.js";
import { contentDigest, previewLimit, recordBytes, type BrowserRecord } from "../../core/records/record-service.js";
import { RecordLookup } from "../../core/records/record-lookup.js";
import { reviewFileContents, workingReviewContents, type ReviewChange } from "../../core/review/review-service.js";
import { type CollectionComparison } from "../review/collection-comparison.js";
import { acquireComparison } from "../review/comparison-result.js";
import { ReviewQueue, reviewCollection, type ReviewSection } from "../review/review-queue.js";
import { reviewScopes } from "../review/review-layout.js";
import {
  type RecordDocument,
  type ReviewDocument,
  type WorkspaceSnapshot,
  type ReviewGroup,
} from "./workspace-snapshot.js";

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
  readonly recordCounts: Partial<Record<BrowserRecord["type"], number>> = {};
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
    for (const { type } of this.selectedRecords) this.recordCounts[type] = (this.recordCounts[type] ?? 0) + 1;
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
      // Pair primary versions only. Supporting-file edits have their own
      // confirmations and must remain reachable even after the text is confirmed.
      const group = this.index.reviews.byOwner.get(file);
      if (group?.record?.type !== "ADR" || !this.index.reviews.byPath.has(file)) return;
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
      return task && !task.archived && phaseForLifecycle(this.index.taskStates.get(reference)) === TaskPhase.Work
        ? [task]
        : [];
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
      const decision = taskReviewDecision(this.taskState(task.reference));
      return decision ? [{ record, decision }] : [];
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
