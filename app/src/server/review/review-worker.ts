import { approveExperimentProtocol, isExperimentProtocolReference } from "../../core/experiments/experiment-plans.js";
import { parsePlanReference } from "../../core/tasks/planning/plan-model.js";
import { approveAndQueuePlan, savePlanDraft } from "../../core/tasks/planning/planning-operations.js";
import { readPlan } from "../../core/tasks/planning/planning-store.js";
import { replaceRecordStatus } from "../../core/records/record-document.js";
import { isStringArray } from "../../core/runtime/values.mjs";
import { StateConflict } from "../../core/runtime/input-errors.js";
import { decideCompatibilityFinding } from "../../core/collections/policy-findings.js";
import { policyCompatibilityReceipt } from "../../core/collections/policy-compatibility.js";
import { withRepositoryReads } from "../../core/git/repository-reads.js";
import { committedReview } from "../../core/review/review-units.js";
import { reviewChangeDigest } from "../../core/review/review-snapshot.js";
import { queueAutomaticFinalization } from "../../core/git/finalization-requests.js";
import { Worker, parentPort, type MessagePort } from "node:worker_threads";
import { isAbsolute, join } from "node:path";
import { distributionRoot } from "../../core/projects/project-context.js";
import { applicationWorkerFile } from "../../core/distribution/bundle-layout.mts";
import { approvePresentedReview, type ReviewReceiptTiming } from "../../core/review/review-service.js";
import { decodeWorkerFailure, workerFailure } from "../http/error-response.js";
import { formatPendingReviews } from "../../core/review/review-formatting.js";

import { decodeReviewRequest, type ReviewRequest } from "./review-protocol.js";
import { WebAction } from "../../core/diagnostics/diagnostics.mjs";
import { prepareTaskReview } from "../../core/tasks/task-formatting.js";
import { changeTaskStatus } from "../../core/tasks/task-service.js";

export interface ReviewWorkerTiming {
  receipt?: number;
  processing: number;
  startup: number;
  reply: number;
}
const clock = () => Number(process.hrtime.bigint()) / 1e6;

type Result = { timing?: ReviewWorkerTiming; finalization: string[] } | undefined;
export type ReviewRunner = ((request: ReviewRequest) => Promise<Result>) & {
  setDecisionOpen?: (open: boolean) => void;
  close?: () => Promise<void>;
};

function reviewResult(value: unknown, started: number): Result {
  if (!value || typeof value !== "object") throw new Error("Invalid review worker result");
  if ("error" in value) throw decodeWorkerFailure(value);
  if (!("ok" in value) || value.ok !== true) throw new Error("Invalid review worker result");
  const finalization: unknown = "finalization" in value ? value.finalization : undefined;
  if (!isStringArray(finalization) || !finalization.every((root) => isAbsolute(root) && !root.includes("\0")))
    throw new Error("Invalid review worker finalization request");
  const receipt = "receipt" in value ? value.receipt : undefined;
  if (
    !("started" in value) ||
    typeof value.started !== "number" ||
    !("finished" in value) ||
    typeof value.finished !== "number" ||
    !Number.isFinite(value.started) ||
    !Number.isFinite(value.finished) ||
    value.finished < value.started ||
    (receipt !== undefined && (typeof receipt !== "number" || !Number.isFinite(receipt) || receipt < 0))
  )
    throw new Error("Invalid review worker timing");
  return {
    finalization,
    timing: {
      ...(receipt !== undefined ? { receipt } : {}),
      processing: value.finished - value.started,
      startup: Math.max(0, value.started - started),
      reply: Math.max(0, clock() - value.finished),
    },
  };
}

/** One idle thread per project. Live decision tabs reserve a fresh thread.
 * Only consecutive document confirmations reuse a thread that has done work. */
class ReviewWorkers {
  private idle: Worker | undefined;
  private expiry: NodeJS.Timeout | undefined;
  private wanted = false;
  private busy = false;
  private closed = false;
  constructor(
    private readonly root: string,
    private readonly bundle?: string,
  ) {}
  private start() {
    const worker = new Worker(this.bundle ?? join(distributionRoot(this.root), "bundle", applicationWorkerFile), {
      workerData: { workbenchReview: this.root },
    });
    const retire = () => {
      if (this.idle === worker) this.take();
    };
    worker.once("error", retire);
    worker.once("exit", retire);
    return worker;
  }
  private take() {
    const worker = this.idle;
    clearTimeout(this.expiry);
    this.expiry = undefined;
    this.idle = undefined;
    return worker;
  }
  private discard() {
    const worker = this.take();
    if (worker) return worker.terminate();
    return undefined;
  }
  setDecisionOpen(open: boolean) {
    this.wanted = open;
    if (this.closed) return;
    const reservedForDecision = this.idle && !this.expiry;
    if (this.idle && open !== reservedForDecision) void this.discard();
    if (!open || this.idle || this.busy) return;
    try {
      this.idle = this.start();
    } catch {
      // A speculative launch failure must not prevent reading the plan.
    }
  }
  async close() {
    this.closed = true;
    await this.discard();
  }
  async run(request: ReviewRequest): Promise<Result> {
    if (request.root !== this.root) throw new Error("Review belongs to another project");
    if (this.closed || this.busy) throw new Error("Review worker is unavailable");
    const decision =
      (request.operation === "plan-decision" && !request.revise) ||
      (request.operation === WebAction.Task && (request.state === "Accepted" || request.state === "Approved"));
    const confirmation = request.operation === WebAction.Review;
    const started = clock();
    const available = this.expiry ? confirmation : decision;
    const worker = (available ? this.take() : undefined) ?? this.start();
    // The requesting tab will navigate away. A new subscription during
    // processing, or a remaining eligible tab after publication, can reserve again.
    if (decision) this.wanted = false;
    this.busy = true;
    try {
      const value = await new Promise<unknown>((resolve, reject) => {
        const exited = (code: number) => {
          reject(new Error("Review worker stopped without a result (" + String(code) + ")"));
        };
        worker.once("exit", exited);
        worker.once("error", reject);
        worker.once("message", (message: unknown) => {
          worker.off("exit", exited);
          worker.off("error", reject);
          resolve(message);
        });
        worker.postMessage(request);
      });
      const result = reviewResult(value, started);
      if (confirmation) this.retainConfirmation(worker);
      return result;
    } finally {
      this.busy = false;
      if (this.idle !== worker) await worker.terminate();
      // Demand may have changed while another tab's request was running.
      this.setDecisionOpen(this.wanted);
    }
  }
  private retainConfirmation(worker: Worker) {
    if (this.wanted || this.idle || this.closed) return;
    this.idle = worker;
    this.expiry = setTimeout(() => {
      if (this.idle === worker) void this.discard();
    }, 3000);
    this.expiry.unref();
  }
}
export function createReviewRunner(root: string, bundle?: string): ReviewRunner {
  const pool = new ReviewWorkers(root, bundle);
  return Object.assign((request: ReviewRequest) => pool.run(request), {
    close: () => pool.close(),
    setDecisionOpen: (open: boolean) => {
      pool.setDecisionOpen(open);
    },
  });
}

export function serveReviewWorker(root: unknown): void {
  const port = parentPort;
  if (!port || typeof root !== "string") throw new Error("Review requires a project worker");
  port.on("message", (input: unknown) => {
    void processReview(port, root, input);
  });
}

async function processReview(port: MessagePort, root: string, input: unknown): Promise<void> {
  const started = clock();
  try {
    const request = decodeReviewRequest(input);
    if (request.root !== root) throw new Error("Review belongs to another project");
    let timing: ReviewReceiptTiming | undefined;
    let finalization: string[] = [];
    switch (request.operation) {
      case "plan-decision": {
        const { root, reference, expected, revise } = request;
        if (isExperimentProtocolReference(reference)) {
          if (revise) throw new StateConflict("An experiment protocol cannot be revised through plan approval");
          approveExperimentProtocol(root, reference, expected);
          break;
        }
        const identity = parsePlanReference(reference);
        if (!revise) {
          approveAndQueuePlan(root, identity, expected, true);
          break;
        }
        const plan = readPlan(root, identity);
        if (
          !plan.document ||
          plan.conflict ||
          plan.problem ||
          !["Approved", "Canceled"].includes(plan.document.metadata.status)
        )
          throw new StateConflict("This plan cannot return to planning in its current state");
        savePlanDraft(root, identity, replaceRecordStatus(plan.contents, "Planned"), { expected });
        break;
      }
      case WebAction.Task: {
        const { root, reference, state, expected, reason } = request;
        withRepositoryReads(() => {
          changeTaskStatus(root, reference, state, expected, true, reason);
          if (state === "Accepted") finalization = queueAutomaticFinalization(root, { tasks: [reference] });
        });
        break;
      }
      case WebAction.ReviewPrepare:
        if (request.task) await prepareTaskReview(request.root, request.task.reference, request.task.expected);
        else await formatPendingReviews(request.root, join(request.root, request.path));
        break;
      case WebAction.Review:
        if (
          request.commit &&
          !committedReview(root, request.commit).changes.some(
            (change) => change.digest === reviewChangeDigest(request.version.change),
          )
        )
          throw new StateConflict("The selected commit does not contain this reviewed version");
        timing = approvePresentedReview(request.root, request.version, request.digest, request.humanWritten);
        finalization = queueAutomaticFinalization(root, request.commit ? { revision: request.commit } : undefined);
        break;
      case WebAction.PolicyResolution:
        decideCompatibilityFinding(
          policyCompatibilityReceipt(request.root),
          request.policyDigest,
          request.finding,
          request.outcome,
        );
        break;
    }
    port.postMessage({ ok: true, ...timing, finalization, started, finished: clock() });
  } catch (error) {
    port.postMessage(workerFailure(error));
  }
}
