import { decideCompatibilityFinding } from "../../core/collections/policy-findings.js";
import { policyCompatibilityReceipt } from "../../core/collections/policy-compatibility.js";
import { Worker, parentPort } from "node:worker_threads";
import { join } from "node:path";
import { distributionRoot } from "../../core/projects/project-context.js";
import { applicationWorkerFile } from "../../core/distribution/bundle-layout.mts";
import { combineFailures } from "../../core/diagnostics/diagnostic-errors.mjs";
import { approvePresentedReview, type ReviewReceiptTiming } from "../../core/review/review-service.js";
import { decodeWorkerFailure, workerFailure } from "../http/error-response.js";
import { formatPendingReviews } from "../../core/review/review-formatting.js";

import { decodeReviewRequest, type ReviewRequest } from "./review-protocol.js";
import { WebAction } from "../../core/diagnostics/diagnostics.mjs";
import { prepareTaskReview } from "../../core/tasks/task-formatting.js";
import { changeTaskStatus } from "../../core/tasks/task-service.js";

export interface ReviewWorkerTiming extends ReviewReceiptTiming {
  startup: number;
  exit: number;
}
const clock = () => Number(process.hrtime.bigint()) / 1e6;

/** A single admitted review operation owns its worker until exit, including after a client disconnect. */
export function runReviewWorker(request: ReviewRequest, bundle?: string): Promise<ReviewWorkerTiming | undefined> {
  return new Promise((resolve, reject) => {
    const started = clock();
    const worker = new Worker(bundle ?? join(distributionRoot(request.root), "bundle", applicationWorkerFile), {
      workerData: { workbenchReview: request },
    });
    let received = false;
    let timing: (ReviewReceiptTiming & { startup: number; finished: number }) | undefined;
    let failure: Error | undefined;
    const failed = (error: unknown) => {
      const current = error instanceof Error ? error : new Error(String(error));
      failure = failure ? combineFailures(failure, current, "Review worker and result reporting failed") : current;
    };
    worker.on("message", (value: unknown) => {
      try {
        if (received) throw new Error("Repeated review worker result");
        received = true;
        if (!value || typeof value !== "object") throw new Error("Invalid review worker result");
        if ("error" in value) failure = decodeWorkerFailure(value);
        else if (!("ok" in value) || value.ok !== true) throw new Error("Invalid review worker result");
        else if (
          "receipt" in value &&
          "retention" in value &&
          "started" in value &&
          typeof value.started === "number" &&
          "finished" in value &&
          typeof value.finished === "number" &&
          typeof value.receipt === "number" &&
          Number.isFinite(value.receipt) &&
          value.receipt >= 0 &&
          typeof value.retention === "number" &&
          Number.isFinite(value.retention) &&
          value.retention >= 0
        )
          timing = {
            receipt: value.receipt,
            retention: value.retention,
            startup: value.started - started,
            finished: value.finished,
          };
      } catch (error) {
        failed(error);
      }
    });
    worker.once("error", (error: Error) => {
      failed(error);
    });
    worker.once("exit", (code) => {
      if (failure) reject(failure);
      else if (code !== 0 || !received) reject(new Error(`Review worker stopped without a result (${String(code)})`));
      else if (timing)
        resolve({
          receipt: timing.receipt,
          retention: timing.retention,
          startup: timing.startup,
          exit: clock() - timing.finished,
        });
      else resolve(undefined);
    });
  });
}

export async function serveReviewWorker(input: unknown): Promise<void> {
  const started = clock();
  const port = parentPort;
  if (!port) throw new Error("review requires a worker port");
  try {
    const request = decodeReviewRequest(input);
    let timing: ReviewReceiptTiming | undefined;
    switch (request.operation) {
      case WebAction.Task: {
        const { root, reference, state, expected, reason } = request;
        changeTaskStatus(root, reference, state, expected, true, reason);
        break;
      }
      case WebAction.ReviewPrepare:
        if (request.task) await prepareTaskReview(request.root, request.task.reference, request.task.expected);
        else await formatPendingReviews(request.root, join(request.root, request.path));
        break;
      case WebAction.Review:
        timing = approvePresentedReview(request.root, request.version, request.digest, request.humanWritten);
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
    port.postMessage({ ok: true, ...timing, started, finished: clock() });
  } catch (error) {
    port.postMessage(workerFailure(error));
  } finally {
    port.close();
  }
}
