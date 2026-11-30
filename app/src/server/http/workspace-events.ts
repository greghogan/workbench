import { eventStream, heartbeatInterval, keepalive } from "./event-stream.js";
import { InputWatch } from "../workspace/input-watch.js";
import { taskTransitionProblem } from "../../core/tasks/task-service.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import { ReadingReviews } from "../review/reading-reviews.js";
import { sourceSelection, Route, type RouteQuery } from "../routes/routes.js";
import { DiagnosticOperation, DiagnosticOutcome, LogLevel, diagnostic } from "../../core/diagnostics/diagnostics.mjs";
import { type ServerResponse } from "node:http";
import { MissingResource } from "../../core/runtime/input-errors.js";
import { WebActions } from "../projects/actions.js";
import { send } from "./http.js";
import { WorkspaceMonitor } from "../workspace/live.js";
import { withProjectPaths } from "../routes/project-paths.js";
import { WebMetrics } from "./observability.js";
import { workflowUpdates } from "../workspace/workflow-updates.js";

/** A single watch per workspace, only while subscribers need reading-review updates. */
export function workspaceEvents(
  monitor: WorkspaceMonitor,
  readingReviews: ReadingReviews,
  metrics: WebMetrics,
  actions: Pick<WebActions, "setDecisionOpen">,
  basePath: string,
) {
  let closing = false;
  const clients = new Map<
    ServerResponse,
    {
      query: RouteQuery<typeof Route.Events>;
      workflow: ReturnType<typeof workflowUpdates> | undefined;
    }
  >();
  let readingRevision = readingReviews.store.openRevision();
  const workflowFor = (query: RouteQuery<typeof Route.Events>) => {
    if (!monitor.index) return;
    try {
      const selected = monitor.index.select(sourceSelection(query));
      return withProjectPaths(basePath, () => workflowUpdates(selected, query.workflow, readingRevision));
    } catch (error) {
      if (error instanceof MissingResource) return;
      throw error;
    }
  };
  // The live streams already track open tabs. Check eligibility against the current
  // snapshot so a stale tab cannot keep a worker alive after a decision elsewhere.
  function syncDecisionWorker() {
    const index = monitor.index;
    if (closing || !index) return;
    const open = [...clients.values()].some(({ query: { decision } }) => {
      if (!decision || index.snapshot.tasks.problem) return false;
      const task = index.taskGraph.byReference.get(decision);
      if (!task || task.archived || task.planning?.implementation || task.planning?.problem) return false;
      const state = index.taskStates.get(decision);
      if (state === TaskLifecycle.AwaitingAcceptance)
        return !taskTransitionProblem(task, index.taskReadiness, "Accepted");
      return (
        (state === TaskLifecycle.AwaitingApproval || state === TaskLifecycle.Planned) &&
        (!!task.planning || !taskTransitionProblem(task, index.taskReadiness, "Approved"))
      );
    });
    actions.setDecisionOpen(open);
  }

  const { openStream, sendEvent } = eventStream(metrics, (response) => {
    const subscription = clients.get(response);
    if (!subscription) return;
    clients.delete(response);
    syncReadingWatch();
    if (subscription.query.decision) syncDecisionWorker();
  });
  const broadcast = (revision: string) => {
    syncDecisionWorker();
    const projections = new Map<string, ReturnType<typeof workflowFor>>();
    for (const [response, subscription] of clients) {
      const scope = JSON.stringify([sourceSelection(subscription.query), subscription.query.workflow]);
      if (!projections.has(scope)) projections.set(scope, workflowFor(subscription.query));
      const previous = subscription.workflow,
        current = projections.get(scope);
      subscription.workflow = current;
      if (!subscription.query.workflow || !current || previous?.key !== current.key)
        sendEvent(response, `event: revision\ndata: ${revision}\n\n`);
      if (previous && current) {
        const known = new Set(previous.decisions.map((item) => item.key));
        const added = current.decisions.filter((item) => !known.has(item.key));
        if (added.length)
          sendEvent(
            response,
            `event: attention\ndata: ${JSON.stringify({ revision, count: added.length, items: added.slice(0, 10) })}\n\n`,
          );
      }
    }
  };
  monitor.on("change", broadcast);
  const freshness = () => {
    const data = JSON.stringify({
      refreshing: monitor.refreshing,
      problem: monitor.problem,
      collectedAt: monitor.index?.snapshot.collectedAt ?? "",
    });
    for (const response of clients.keys()) sendEvent(response, `event: freshness\ndata: ${data}\n\n`);
  };
  monitor.on("freshness", freshness);

  function broadcastReadingReviews() {
    const next = readingReviews.store.openRevision();
    if (next === readingRevision) return;
    readingRevision = next;
    for (const [response, subscription] of clients) {
      if (subscription.query.workflow !== "reviews" && subscription.query.workflow !== "plans") continue;
      sendEvent(response, `event: reading-reviews\ndata: ${next}\n\n`);
    }
  }
  const readingWatch = new InputWatch(broadcastReadingReviews);
  let watchingReviews = false;
  function syncReadingWatch() {
    const interested =
      !closing && [...clients.values()].some(({ query }) => query.workflow === "reviews" || query.workflow === "plans");
    if (interested === watchingReviews) return;
    watchingReviews = interested;
    readingWatch.update(interested ? readingReviews.store.openInputs() : []);
    if (interested) broadcastReadingReviews();
  }
  function reconcile() {
    if (watchingReviews) readingWatch.reconcile();
  }
  monitor.on("reconciled", reconcile);
  const heartbeat = setInterval(() => {
    for (const response of clients.keys()) {
      sendEvent(response, keepalive);
    }
  }, heartbeatInterval);
  heartbeat.unref();

  function subscribe(response: ServerResponse, query: RouteQuery<typeof Route.Events>, requestId: string) {
    if (clients.size >= 32) {
      metrics.count("rejectedConnections");
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WebEvents,
        DiagnosticOutcome.Rejected,
        { maximumClients: 32, requestId },
        undefined,
        "connection capacity exhausted",
      );
      send(response, 503, "text/plain", "Too many live browser connections.");
      return;
    }
    if (!openStream(response, `event: revision\ndata: ${monitor.revision}\n\n`)) return;
    if (query.workflow === "reviews" || query.workflow === "plans") {
      broadcastReadingReviews();
      if (!sendEvent(response, `event: reading-reviews\ndata: ${readingRevision}\n\n`)) return;
    }
    clients.set(response, { query, workflow: workflowFor(query) });
    syncReadingWatch();
    if (query.decision) syncDecisionWorker();
  }
  function close() {
    closing = true;
    monitor.off("change", broadcast);
    monitor.off("freshness", freshness);
    monitor.off("reconciled", reconcile);
    clearInterval(heartbeat);
    readingWatch.close();
    for (const response of clients.keys()) response.end();
    clients.clear();
  }
  return { subscribe, broadcastReadingReviews, syncDecisionWorker, close };
}
