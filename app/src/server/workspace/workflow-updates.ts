import type { BrowserRecord } from "../../core/records/record-service.js";
import { contentDigest } from "../../core/records/record-service.js";
import { approvalURL, workflowRecordURL } from "../review/review-navigation.js";
import type { WorkspaceView } from "./workspace-service.js";
export interface WorkflowDecision {
  key: string;
  title: string;
  href: string;
  kind: "plan" | "outcome";
}

export function workflowUpdates(context: WorkspaceView, page?: "plans" | "work" | "reviews", readingRevision?: string) {
  const plans = context.workflowPlans,
    approvals = context.workflowApprovals,
    outcomes = context.workflowOutcomes;
  const describe = (kind: WorkflowDecision["kind"], record: BrowserRecord): WorkflowDecision => ({
    key: `${kind}:${record.id}`,
    title: record.title,
    href: workflowRecordURL(context, record.id),
    kind,
  });
  const decisions = [
    ...context.pendingApprovals.map((row): WorkflowDecision => ({
      key: row.kind + ":" + row.id,
      title: row.title,
      href: approvalURL(context, row),
      kind: "plan",
    })),
    ...outcomes.map((record) => describe("outcome", record)),
  ];
  if (!page) return { key: "", decisions };
  const state = (record: BrowserRecord) => [
    record.id,
    record.title,
    record.status,
    record.summary,
    record.addedAt,
    context.index.taskGraph.byReference.get(record.id)?.parent,
  ];
  const reviewState = (group: WorkspaceView["reviewQueue"][number]) => [
    group.path,
    group.pending,
    group.record ? state(group.record) : undefined,
    group.changes.map((change) => change.digest),
  ];
  // Both pages link to agent feedback on the other page. Moving a plan can change
  // those counts without changing any comment or the reading-store revision.
  const readingQueues = () => [
    readingRevision,
    plans.map(state),
    context.experimentDrafts,
    approvals.map(state),
    context.experimentApprovals,
  ];
  const visible = {
    plans: readingQueues,
    work: () => [
      context.taskQueue.entries,
      context.taskQueue.digest,
      context.taskQueue.ready,
      context.workflowWork.map((task) => [
        task.reference,
        task.title,
        task.parent,
        context.taskState(task.reference),
        context.index.taskReadiness.blockers(task),
      ]),
    ],
    reviews: () => [
      ...readingQueues(),
      outcomes.map((record) => [state(record), context.taskDocumentReviews(record.id)]),
      context.standaloneCommitReviews,
      context.commitReviewProblems,
      context.reviewSections.map((section) => [section.key, section.title, section.groups.map(reviewState)]),
      context.pendingCompatibilityFindings,
      context.compatibilityNeedsHumanReview,
    ],
  };
  return {
    decisions,
    key: contentDigest(
      JSON.stringify([
        plans.length + context.experimentDrafts.length,
        context.workCount,
        context.pendingReviews,
        [...context.index.subprojectReviewCounts],
        context.index.snapshot.tasks.problem,
        context.projects,
        context.sources,
        context.selectedRecords.map((record) => record.type).sort(),
        visible[page](),
      ]),
    ),
  };
}
