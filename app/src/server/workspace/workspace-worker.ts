import { taskCommits } from "../../core/git/history.js";
import { RecordBodySearch } from "./record-search.js";
import { StateConflict } from "../../core/runtime/input-errors.js";
import { PreparationState } from "../review/review-state.js";
import { workerFailure } from "../http/error-response.js";
import { MessagePort, parentPort } from "node:worker_threads";
import { diagnosticError } from "../../core/diagnostics/diagnostics.mjs";
import { performance } from "node:perf_hooks";
import { checkReviewFormatting } from "./review-preparation.js";
import { ReviewFormatter } from "../../core/review/review-formatting.js";
import { WorkspaceCollector } from "./workspace-service.js";
import { WorkspaceRequest, type WorkspaceResponse } from "./workspace-protocol.js";
import { retryWorkspaceInputs } from "../../core/projects/workspace-inputs.js";

/** One worker owns the disposable catalog and diff caches for the lifetime of the service. */
export function serveWorkspaceWorker(root: string): void {
  const port = parentPort;
  if (!port) throw new Error("workspace acquisition requires a worker port");
  const collector = new WorkspaceCollector(root);
  const formatter = new ReviewFormatter();
  const search = new RecordBodySearch();
  let queued = Promise.resolve();
  let retryFormatting = false;
  let gitOperationActive = false;
  let finalizationRevision = "";
  let capture: ReturnType<WorkspaceCollector["collect"]> | undefined;
  let previous: ReturnType<WorkspaceCollector["collect"]> | undefined;
  port.on("message", (request: unknown) => {
    if (request && typeof request === "object" && "lookup" in request) {
      const data = request.lookup;
      if (!data || typeof data !== "object" || !("reply" in data) || !(data.reply instanceof MessagePort)) return;
      const reply = data.reply;
      const cancellation = new AbortController();
      reply.once("message", () => {
        cancellation.abort();
      });
      reply.once("close", () => {
        cancellation.abort();
      });
      queued = queued.then(async () => {
        try {
          cancellation.signal.throwIfAborted();
          if ("kind" in data && data.kind === "history") {
            if (
              !("path" in data) ||
              typeof data.path !== "string" ||
              !("tip" in data) ||
              typeof data.tip !== "string" ||
              data.tip.length > 1024 ||
              !("offset" in data) ||
              typeof data.offset !== "number"
            )
              throw new Error("Invalid task history request");
            if (!previous?.records.some((r) => r.type === "TSK" && !r.collection && !r.local && r.path === data.path))
              throw new StateConflict("The task moved or was removed. Refresh to see the current records.");
            reply.postMessage(taskCommits(root, data.path, data.tip, data.offset));
            return;
          }
          if (!("revision" in data) || !previous || data.revision !== previous.revision)
            throw new StateConflict("Records changed during search. Refresh to search the current snapshot.");
          if (
            !("query" in data) ||
            typeof data.query !== "string" ||
            data.query.length > 4096 ||
            !("references" in data) ||
            !Array.isArray(data.references) ||
            data.references.length > 100000 ||
            !data.references.every((id: unknown): id is string => typeof id === "string")
          )
            throw new Error("Invalid workspace search request");
          const matches = await search.find(previous, data.references, data.query, cancellation.signal);
          reply.postMessage({ matches });
        } catch (error) {
          reply.postMessage(workerFailure(error));
        } finally {
          reply.close();
        }
      });
      return;
    }
    queued = queued.then(async () => {
      if (request === WorkspaceRequest.Close) {
        port.close();
        return;
      }
      const changed =
        request &&
        typeof request === "object" &&
        "changed" in request &&
        Array.isArray(request.changed) &&
        request.changed.length <= 256 &&
        request.changed.every((path: unknown) => typeof path === "string")
          ? request.changed
          : undefined;
      if (
        request !== WorkspaceRequest.Idle &&
        request !== WorkspaceRequest.Refresh &&
        request !== WorkspaceRequest.Fresh &&
        changed === undefined
      ) {
        port.postMessage({
          ok: false,
          status: 500,
          error: diagnosticError(new Error("invalid workspace worker request")),
        } satisfies WorkspaceResponse);
        return;
      }
      try {
        const started = performance.now();
        const next = await retryWorkspaceInputs(() =>
          request === WorkspaceRequest.Idle
            ? collector.poll()
            : collector.collect(request === WorkspaceRequest.Fresh, changed),
        );
        const captureReused = next === capture;
        const collected = performance.now();
        const snapshot =
          captureReused && previous && !retryFormatting ? previous : await checkReviewFormatting(next, formatter);
        // The visible revision can stay the same when the set of watched
        // inputs changes. The listener must still receive the new watch set.
        const publicationReused =
          snapshot.revision === previous?.revision &&
          (captureReused ||
            (previous.inputs.size === snapshot.inputs.size &&
              [...snapshot.inputs.keys()].every((path) => previous?.inputs.has(path)) &&
              JSON.stringify(previous.directories) === JSON.stringify(snapshot.directories)));
        const timings = { collect: collected - started, formatting: performance.now() - collected };
        const response: WorkspaceResponse = publicationReused
          ? {
              ok: true,
              unchanged: { revision: snapshot.revision, collectedAt: new Date().toISOString() },
            }
          : { ok: true, snapshot };
        port.postMessage({
          ...response,
          ...(gitOperationActive && !collector.gitOperationActive ? { gitOperationFinished: true } : {}),
          ...(finalizationRevision && finalizationRevision !== collector.finalizationRevision
            ? { finalizationChanged: true }
            : {}),
          timings,
          cache: { captureReused, publicationReused },
        } satisfies WorkspaceResponse);
        finalizationRevision = collector.finalizationRevision;
        gitOperationActive = collector.gitOperationActive;
        capture = next;
        previous = snapshot;
        retryFormatting = [...snapshot.reviewPreparation.files.values()].some(
          (entry) => entry.state === PreparationState.Unavailable,
        );
      } catch (error) {
        port.postMessage({ ok: false, ...workerFailure(error) } satisfies WorkspaceResponse);
      }
    });
  });
}
