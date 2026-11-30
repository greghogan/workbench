import { WeightedCache } from "../../core/storage/weighted-cache.js";
import { rootOf } from "../../core/projects/project-context.js";
import { scan } from "../../core/records/record-files.js";
import { readText } from "../../core/runtime/files.js";
import { experimentProtocolSummaries, protocolState } from "../../core/experiments/experiment-plans.js";
import { reviewRecordCount } from "../../core/review/review-units.js";
import { taskReviewInventory } from "./task-review-inventory.js";
import { checkoutReviewUnits, pendingCommitPaths, reviewTaskOwner } from "../review/task-review-groups.js";
import { projectPaths } from "../../core/projects/project-paths.js";
import { existsSync, lstatSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { withConfigurationSnapshot } from "../../core/configuration/configuration-snapshot.js";
import { localCollectionDirectories, resolveLocalCollections } from "../../core/collections/collections.js";
import {
  policyCompatibility,
  policyCompatibilityReceipt,
  compatibilityFindingsPath,
} from "../../core/collections/policy-compatibility.js";
import { GitSnapshot } from "../../core/git/git-snapshot.js";
import { withRepositoryReads } from "../../core/git/repository-reads.js";
import { readConfig, readProjects } from "../../core/projects/project-configuration.js";
import { observeGitInputs, retryWorkspaceInputs, WorkspaceInputChanged } from "../../core/projects/workspace-inputs.js";
import { protectedRecordPaths, recordOwnerPath } from "../../core/records/staged-records.js";
import { ReviewFormatter } from "../../core/review/review-formatting.js";
import { pendingRecordOutputs } from "../../core/review/review-preparation-state.js";
import { reviewStatus, ReviewSource } from "../../core/review/review-service.js";
import { reviewFileLimit } from "../../core/review/review-snapshot.js";
import { inputStamp } from "../../core/runtime/file-identity.js";
import { readBoundedFile } from "../../core/runtime/file-reads.js";
import { retainedBytes } from "../../core/runtime/retained-bytes.js";
import { userConfigPath } from "../../core/configuration/user-config.js";
import { needsReview, PreparationState, type ReviewPreparation } from "../review/review-state.js";
import { reviewOwner, reviewRecordIdentity } from "../review/review-membership.js";
import { ProjectHierarchy } from "../../core/projects/project-hierarchy.js";
import { reviewCollection } from "../review/review-queue.js";

export interface ReviewInventoryResult {
  count: number;
  inputs: Map<string, string>;
}
interface Observation {
  value: ReviewInventoryResult;
  reconcileAt: number;
  gitInputs: Map<string, string>;
}
// Stamps drive normal refreshes. Spread the independent backstop over the
// next five to ten minutes, even when every project was opened at startup.
function reconciliationDeadline(root: string) {
  let hash = 0;
  for (const c of root) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0;
  return Date.now() + 300_000 + ((Math.imul(hash, 2654435761) >>> 0) % 300_000);
}
/** Keep just the stamps and count for projects displaced from the smaller pool of full readers. */
export function summaryObservations() {
  return new WeightedCache<Observation>(16 * 1024 * 1024, 256);
}

/** Observational caches never participate in commit gates or acknowledgment validation. */
export class ReviewInventory {
  private readonly hashes = new Map<string, { stamp: string; algorithm: string; hash: string }>();
  private readonly formatter = new ReviewFormatter();
  private readonly preparation = new Map<string, { stamp: string; width: number; required: boolean }>();
  private git: { snapshot: GitSnapshot; inputs: Map<string, string> } | undefined;
  constructor(
    private readonly root: string,
    private readonly observations = summaryObservations(),
  ) {}

  collect(
    shared?: Map<string, string>,
    report?: (state: "hit" | "changed" | "reconcile" | "cold") => void,
    progress?: () => void,
  ): Promise<ReviewInventoryResult> {
    const previous = this.observations.get(this.root);
    const reconcile = !!previous && Date.now() >= previous.reconcileAt;
    if (previous && !reconcile) {
      let current = true;
      for (const [path, stamp] of previous.value.inputs) {
        progress?.();
        // Share only external observations in a single hub sweep. Actual
        // acquisition and its final consistency check always use fresh reads.
        const cache = shared && !path.startsWith(this.root + sep) ? shared : undefined;
        const now = cache?.get(path) ?? inputStamp(path);
        cache?.set(path, now);
        if (now !== stamp) {
          current = false;
          break;
        }
      }
      if (current) {
        report?.("hit");
        return Promise.resolve(previous.value);
      }
    }
    report?.(!previous ? "cold" : reconcile ? "reconcile" : "changed");
    if (reconcile) {
      this.git = undefined;
      this.hashes.clear();
      this.preparation.clear();
    }
    return retryWorkspaceInputs(() =>
      withConfigurationSnapshot(async () => {
        const value = await withRepositoryReads(() =>
          this.acquire(reconcile ? undefined : previous?.gitInputs, progress),
        );
        if (this.git) {
          const observation = { value, gitInputs: this.git.inputs, reconcileAt: reconciliationDeadline(this.root) };
          this.observations.set(this.root, observation, retainedBytes(observation, 16 * 1024 * 1024));
        }
        if (retainedBytes([this.hashes, this.preparation], 16 * 1024 * 1024) > 16 * 1024 * 1024) {
          this.hashes.clear();
          this.preparation.clear();
        }
        return value;
      }),
    );
  }
  private async acquire(savedInputs?: Map<string, string>, progress?: () => void): Promise<ReviewInventoryResult> {
    const inputs = new Map<string, string>();
    const observe = (path: string) => {
      progress?.();
      if (!inputs.has(path)) inputs.set(path, inputStamp(path));
    };
    observe(join(this.root, projectPaths.config));
    observe(join(this.root, projectPaths.projects));
    observe(join(process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? this.root, projectPaths.local));
    observe(userConfigPath());
    if (!this.git || ![...this.git.inputs].every(([path, stamp]) => inputStamp(path) === stamp)) {
      const reusable = savedInputs && [...savedInputs].every(([path, stamp]) => inputStamp(path) === stamp);
      const paths = reusable ? savedInputs : new Map<string, string>();
      if (!reusable)
        observeGitInputs(this.root, (path) => {
          if (
            !paths.has(path) &&
            !(
              ["review.json", "review-preparation.json"].includes(basename(path)) &&
              basename(dirname(path)) === "workbench"
            )
          )
            paths.set(path, inputStamp(path));
        });
      this.git = { snapshot: new GitSnapshot(this.root, { staged: false }), inputs: paths };
    }
    for (const [path, stamp] of this.git.inputs) inputs.set(path, stamp);
    const projects = readProjects(this.root);
    const scopes = projects.map((project) => project.path);
    const config = readConfig(this.root);
    const sources = (config.collections?.sources ?? []).map((source) => source.id);
    const seen = new Set<string>();
    const status = reviewStatus(this.root, ReviewSource.Working, this.git.snapshot, (path, algorithm, read) => {
      observe(path);
      seen.add(path);
      const stamp = inputs.get(path) ?? inputStamp(path);
      const saved = this.hashes.get(path);
      if (saved?.stamp === stamp && saved.algorithm === algorithm) return saved.hash;
      const hash = read();
      this.hashes.set(path, { stamp, algorithm, hash });
      return hash;
    });
    for (const path of this.hashes.keys()) if (!seen.has(path)) this.hashes.delete(path);
    observe(status.receipt);
    const preparation = new Map<string, ReviewPreparation>(
      [...pendingRecordOutputs(this.root, observe)].map((path) => [path, { state: PreparationState.Required }]),
    );
    for (const change of status.changes) {
      observe(join(this.root, change.path));
      if (
        change.charter ||
        !change.approved ||
        change.after.startsWith("000000:") ||
        recordOwnerPath(change.path, scopes, sources) !== change.path
      )
        continue;
      const width = config.markdown?.wrap_width ?? 120,
        stamp = inputs.get(join(this.root, change.path)) ?? "missing";
      const saved = this.preparation.get(change.path);
      if (saved?.stamp === stamp && saved.width === width) {
        if (saved.required) preparation.set(change.path, { state: PreparationState.Required });
        continue;
      }
      const raw = readBoundedFile(join(this.root, change.path), reviewFileLimit, "review inventory");
      const result = await this.formatter.prepare(change.path, raw, width);
      if (result.state !== "current") preparation.set(change.path, { state: PreparationState.Required });
      if (result.state !== "unavailable")
        this.preparation.set(change.path, { stamp, width, required: result.state !== "current" });
    }
    const changed = new Set(status.changes.map((change) => change.path));
    for (const path of this.preparation.keys()) if (!changed.has(path)) this.preparation.delete(path);
    const pending = new Set<string>();
    for (const change of status.changes)
      if (needsReview(change, preparation))
        pending.add(
          reviewOwner(
            change.path,
            scopes,
            sources,
            (owner) => changed.has(owner) || existsSync(join(this.root, owner)),
          ),
        );
    const policyReceipt = policyCompatibilityReceipt(this.root);
    observe(policyReceipt);
    observe(compatibilityFindingsPath(policyReceipt));
    for (const base of localCollectionDirectories(this.root)) {
      observe(join(base, "index.toml"));
      observe(join(base, "AGENTS.md"));
    }
    for (const collection of resolveLocalCollections(this.root))
      for (const path of collection.files.keys()) observe(join(collection.directory, path));
    let compatibility = false;
    try {
      const report = policyCompatibility(this.root);
      compatibility =
        !!report.sources.length &&
        (!!report.conflicts.length || !!report.assessment?.findings.some((finding) => !finding.decision));
    } catch {
      // A failed compatibility analysis has no actionable human resolution, matching the document queue.
    }
    const protocols = experimentProtocolSummaries(
      this.root,
      projects.flatMap((project) => {
        const directory = rootOf(this.root, project);
        observe(join(directory, "workbench/experiments"));
        return scan(directory, "EXP").map((file) => {
          observe(file.path);
          return { id: project.id + ":EXP-" + file.number, read: () => readText(file.path) };
        });
      }),
      observe,
    );
    const approvals = protocols.filter((item) => protocolState(item) === "Awaiting approval").length;
    const tasks = taskReviewInventory(this.root, observe);
    if (tasks.workingOwners.size) {
      const hierarchy = new ProjectHierarchy(projects);
      for (const path of pending) {
        const scope = reviewCollection(path) || hierarchy.recordOwner(path)?.id;
        const id = scope && reviewRecordIdentity(scope, path);
        if (id && tasks.workingOwners.has(id)) pending.delete(path);
      }
    }
    for (const path of protectedRecordPaths(scopes, sources)) observe(join(this.root, path));
    const directories = new Set<string>(),
      ignoreDirectories = new Set<string>();
    for (const path of [...inputs.keys()]) {
      // External configuration files already have their own stamps. Their parents can contain unrelated work.
      if (!path.startsWith(this.root + sep)) continue;
      for (let directory = dirname(path); !directories.has(directory); directory = dirname(directory)) {
        directories.add(directory);
        observe(directory);
        if (lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) break;
        if (dirname(directory) === directory) break;
      }
      for (let directory = dirname(path); !ignoreDirectories.has(directory); directory = dirname(directory)) {
        ignoreDirectories.add(directory);
        observe(join(directory, ".gitignore"));
        if (directory === this.root || dirname(directory) === directory) break;
      }
    }
    const history = checkoutReviewUnits(this.root, status.head);
    let standalone = history.problems.length;
    for (const unit of history.commits) {
      const owner = reviewTaskOwner(unit.taskPaths, tasks.byPath);
      if (!owner || !tasks.outcomes.has(owner.reference))
        standalone += reviewRecordCount(pendingCommitPaths(unit.changes));
    }
    if (![...inputs].every(([path, stamp]) => inputStamp(path) === stamp))
      throw new WorkspaceInputChanged("Review inputs changed during acquisition");
    return {
      count: approvals + pending.size + standalone + tasks.approvals + tasks.outcomes.size + Number(compatibility),
      inputs,
    };
  }
}
