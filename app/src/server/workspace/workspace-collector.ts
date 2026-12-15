import { acquireReview, type ReviewHistory } from "./workspace-review.js";
import { metadataObservation } from "../../core/runtime/file-identity.js";
import { createHash } from "node:crypto";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { withRepositoryReads } from "../../core/git/repository-reads.js";
import { experimentProtocolSummaries } from "../../core/experiments/experiment-plans.js";
import { checkoutReviewUnits, pendingCommitPaths } from "../review/task-review-groups.js";
import { readPlanOperations } from "../../core/tasks/planning/plan-operation-store.js";
import { checkoutOwnerLocation } from "../../core/projects/checkout-owner.js";
import { planningInputs } from "../../core/tasks/planning/planning-inputs.js";
import { readPlanningRecords } from "../../core/tasks/planning/planning-read-model.js";
import {
  applyRetainedDeliveries,
  coversTasks,
  observeTaskState,
  retainedDeliveries,
  taskRecordState,
} from "./task-state.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { pendingRecordOutputs } from "../../core/review/review-preparation-state.js";
import { existingParentResolver } from "./input-watch.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";

import { withConfigurationSnapshot } from "../../core/configuration/configuration-snapshot.js";
import { taskDecisionPath } from "../../core/tasks/task-decisions.js";
import { taskFileChanges, taskPlanFiles, taskReviewedVersion } from "../../core/tasks/task-approvals.js";
import { terminalTask } from "../../core/records/record-document.js";
import {
  captureProjectPolicy,
  assessPolicyCompatibility,
  policyCompatibilityReceipt,
  compatibilityFindingsPath,
} from "../../core/collections/policy-compatibility.js";
import { taskQueuePath } from "../../core/tasks/task-queue.js";
import { GitSnapshot, gitBytes } from "../../core/git/git-snapshot.js";

import { inputStamp, observeGitInputs, WorkspaceInputChanged } from "../../core/projects/workspace-inputs.js";
import { dirname, join, relative, sep } from "node:path";

import {
  localCollectionDirectories,
  localCollectionScope,
  resolveCollections,
} from "../../core/collections/collections.js";
import { readProjects, readConfig } from "../../core/projects/project-configuration.js";
import { userConfigPath } from "../../core/configuration/user-config.js";
import { StateConflict } from "../../core/runtime/input-errors.js";
import {
  contentDigest,
  previewLimit,
  recordBytes,
  RecordCatalog,
  type BrowserRecord,
} from "../../core/records/record-service.js";

import { CollectionComparisons } from "../review/collection-comparison.js";
import { acquireComparison } from "../review/comparison-result.js";
import { isSvg, svgSize } from "../documents/document-image.js";

import { type WorkspaceTasks, type WorkspaceSnapshot } from "./workspace-snapshot.js";

interface ObservedGit {
  inputs: Set<string>;
  layout: ReturnType<typeof observeGitInputs>;
  active: boolean;
  at: number;
}

/** A task write replaces its file and generated map. Directory timestamps change,
 * but the catalog observes the charter and each protected record root independently. */
function taskWriteInputs(snapshot: WorkspaceSnapshot, decisions: string | undefined, queue: string | undefined) {
  const writable = new Set([decisions, queue]);
  for (const task of snapshot.tasks.records) {
    if (task.archived) continue;
    writable.add(task.path);
    writable.add(dirname(task.path));
  }
  for (const project of snapshot.projects) writable.add(join(snapshot.root, project.path, "workbench"));
  return writable;
}

export type AcquiredCatalog = ReturnType<WorkspaceCollector["acquireRecords"]>;
export type Acquisition = Exclude<ReturnType<WorkspaceCollector["observeInputs"]>, { snapshot: WorkspaceSnapshot }>;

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
  private history?: ReviewHistory;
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
    observeTaskState(this.root, (path) => paths.add(path));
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
    const review = acquireReview(this.root, pass, catalog, this.comparisons, this.history);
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
    observeTaskState(this.root, observe);
    for (const path of planningInputs(this.root)) observe(path);
    const planOperations = readPlanOperations(this.root);
    const pendingPlan = planOperations.find((operation) => !operation.operation.completed);
    if (pendingPlan)
      throw new StateConflict(
        `Planning ${pendingPlan.operation.kind} requires recovery in ${checkoutOwnerLocation(pendingPlan.operation)}; retaining the last complete workspace`,
      );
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

  private acquireTasks(
    pass: Acquisition,
    catalog: ReturnType<WorkspaceCollector["acquireRecords"]>,
    reviewState: ReturnType<typeof acquireReview>,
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
      observe,
      readFiles,
    );
    const tasks: WorkspaceTasks = {
      ...state,
      plans,
      decisionsRequired: readConfig(this.root).review?.task_approvals === true,
    };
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
      const paths = pendingCommitPaths(statusFor(changes).changes);
      return { ...unit, paths, files: paths.length };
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
    reviewState: ReturnType<typeof acquireReview>,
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
        observed.get(taskDecisionPath(this.root) ?? ""),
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
