import { type ExperimentProtocolSummary } from "../../core/experiments/experiment-plans.js";
import { checkoutReviewUnits } from "../review/task-review-groups.js";
import { type PlanningRecord } from "../../core/tasks/planning/planning-read-model.js";
import type { ReviewPreparation } from "../review/review-state.js";
import { workerFailure } from "../http/error-response.js";
import { type TaskApprovalView } from "../../core/tasks/task-approvals.js";
import { type PolicyCompatibilityReport } from "../../core/collections/policy-compatibility.js";
import { type TaskRecord } from "../../core/tasks/task-model.js";
import { type TaskQueue } from "../../core/tasks/task-queue.js";
import { type CitationDocumentSource } from "../../core/citations/citations.js";
import type { CollectionPin } from "../../core/collections/collection-schema.js";
import { type LocalCollectionScope } from "../../core/collections/collections.js";
import { type Project } from "../../core/projects/project-model.js";
import { type BrowserRecord } from "../../core/records/record-service.js";
import { reviewStatus } from "../../core/review/review-service.js";
import { type CollectionComparison } from "../review/collection-comparison.js";
import { type ComparisonResult, type ReviewBaseline } from "../review/comparison-result.js";
import { type SvgSize } from "../documents/document-image.js";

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
  review: ReturnType<typeof reviewStatus> & {
    samples?: ReadonlyMap<string, import("../../core/review/attachment-sample.js").AttachmentSample & { oid: string }>;
  };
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
