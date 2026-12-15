import { InputWatch } from "../workspace/input-watch.js";
import { recordSearch } from "../routes/navigation-state.js";
import { taskTransitionProblem } from "../../core/tasks/task-service.js";
import { TaskLifecycle } from "../../core/tasks/task-workflow.js";
import { ReadingReviews, readingWorkflow } from "../review/reading-reviews.js";
import { readingReviewResponse } from "../views/reading-review.js";
import { taskOperationPage } from "../views/task-operation-page.js";
import { historyFile } from "../../core/git/history.js";
import { historyPage } from "../views/history-page.js";
import { taskHistoryPage } from "../views/task-history.js";
import { parsePlanReference, planningPaths } from "../../core/tasks/planning/plan-model.js";
import { readPlan } from "../../core/tasks/planning/planning-store.js";
import { readGitObjects, gitBytes } from "../../core/git/git-snapshot.js";
import { planPage, planFilePage } from "../views/plan-pages.js";
import { isExperimentProtocolReference } from "../../core/experiments/experiment-plans.js";
import { experimentPlanPage } from "../views/experiment-pages.js";
import { PreparationState } from "../review/review-state.js";
import { decodeReviewTarget, type ReviewTarget } from "../review/review-request.js";
import { performance } from "node:perf_hooks";
import { FormattingProblem } from "../../core/review/review-formatting.js";
import { recordURL } from "../routes/locations.js";
import { sourceURL } from "../routes/sources.js";
import { localEndpoint, createLocalServer, listenLocal, closeLocalServer } from "./http-listener.js";
import { compatibilityReviewPage } from "../views/compatibility-review.js";
import { WorkerGeneration, type RuntimeBundles } from "../workspace/worker-generation.js";
import { reviewPreparationPage, taskReviewPreparationPage } from "../views/review-page.js";
import { createReviewRunner } from "../review/review-worker.js";
import { prepareReviewPage, resolveReviewPage } from "../review/review-model.js";
import { plansPage, workPage } from "../views/workflow-pages.js";
import { reviewsPage } from "../views/review-list.js";
import {
  routeContracts,
  cleanBrowserLocation,
  decodeRequest,
  sourceSelection,
  type ActionResult,
  type DecodedRoute,
  Route,
  actionDefinition,
  type RouteQuery,
} from "../routes/routes.js";
import {
  ActionEffect,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  WebAction,
  diagnostic,
  settleCleanup,
} from "../../core/diagnostics/diagnostics.mjs";
import { WorkspaceView } from "../workspace/workspace-service.js";
import { afterReviewAcknowledgment, reviewLocation } from "../review/review-navigation.js";
import { randomBytes } from "node:crypto";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { basename, extname } from "node:path";
import { CacheBusy } from "../../core/storage/cache-lock.js";
import { InvalidInput, MissingResource, StateConflict } from "../../core/runtime/input-errors.js";
import { contentDigest, recordBytes, supportingFiles, previewLimit } from "../../core/records/record-service.js";
import { WebActions } from "../projects/actions.js";
import { serveAsset } from "./asset-response.js";
import { citationInputsCurrent } from "../documents/citation-freshness.js";
import { CitationDocuments } from "../documents/citation-documents.js";
import { isDocumentationSvg, isSvg, sendSandboxedSvg } from "../documents/document-image.js";
import type { runCollectionWorker } from "../projects/collection-runner.js";
import { sendDownload, sendArchivedDownload, sendGitDownload } from "./downloads.js";
import { WebError } from "./errors.js";
import { readForm, requestOrigin, secureResponse, send } from "./http.js";
import { WorkspaceMonitor } from "../workspace/live.js";
import {
  collectionProposalPage,
  collectionsPage,
  newCharterPage,
  chartersPage,
  recordPage,
  supportingFilePage,
  supportingDirectoryPage,
  recordsPage,
  reviewPage,
} from "../views/pages.js";
import { projectPath, withProjectPaths } from "../routes/project-paths.js";
import { renderWorkspaceNavigation, requestUnavailablePage, workspaceTitlePrefix } from "../views/page-frame.js";
import { type RecordViewContext } from "../workspace/view-context.js";
import { decodeWorkerFailure, errorResponse, isCanceledRead } from "./error-response.js";
import { logRequestFailure, RequestTimings, WebMetrics } from "./observability.js";
import { workflowUpdates } from "../workspace/workflow-updates.js";
import { liveReadingDigest, readingStatuses } from "../review/reading-status.js";

interface WebOptions {
  bundles?: RuntimeBundles;
  listen?: boolean;
  basePath?: string;
  projectName?: string;
  demonstration?: boolean;
  collectionDefaults?: { source: string; commit: string };
  host?: "127.0.0.1" | "::1";
  port?: number;
  pollInterval?: number;
  collectionRunner?: typeof runCollectionWorker;
  authorizeListener?: (authorization: string | undefined) => boolean;
}
export async function startWebServer(root: string, options: WebOptions = {}) {
  const { host, port } = localEndpoint(options);
  const { listen = true } = options;
  const readingReviews = new ReadingReviews(root);
  const csrf = randomBytes(32).toString("hex");
  const metrics = new WebMetrics();
  const generation = options.bundles ? undefined : new WorkerGeneration(root);
  const bundles = options.bundles ?? generation;
  const monitor = new WorkspaceMonitor(root, options.pollInterval, metrics, undefined, bundles?.workerPath);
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
      return withProjectPaths(options.basePath ?? "", () => workflowUpdates(selected, query.workflow, readingRevision));
    } catch (error) {
      if (error instanceof MissingResource) return;
      throw error;
    }
  };
  const citationDocuments = new CitationDocuments((id) => {
    const citation = monitor.index?.snapshot.documents.get(id)?.citation;
    if (citation?.error)
      throw citation.failure
        ? decodeWorkerFailure(citation.failure)
        : new WebError(503, "Citation metadata is unavailable; refresh after correcting the record");
    return citation?.sources ?? [];
  });
  const actions = new WebActions(
    root,
    options.collectionRunner,
    createReviewRunner(root, bundles?.workerPath),
    bundles?.cliPath,
    bundles?.owner,
  );
  try {
    await monitor.ready();
  } catch (error) {
    await settleCleanup([() => monitor.close(), () => generation?.close()], error);
    throw error;
  }
  let closing = false;
  let returnToReviews:
    { location: string; index: WeakRef<NonNullable<typeof monitor.index>>; until: number } | undefined;
  function consumeReturn(location: string) {
    const saved = returnToReviews;
    if (saved?.location !== projectPath(location)) return false;
    returnToReviews = undefined;
    const index = saved.index.deref();
    return !!index && performance.now() < saved.until && monitor.canReusePublication(index);
  }
  // The live streams already track open tabs. Check eligibility against the current
  // snapshot so a stale tab cannot keep a worker alive after a decision elsewhere.
  function syncDecisionWorker() {
    const index = monitor.index;
    if (closing || !index) return;
    const open = [...clients.values()].some(({ query: { decision } }) => {
      if (!decision || index.snapshot.tasks.problem) return false;
      const task = index.taskGraph.byReference.get(decision);
      if (!task || task.archived || task.planning?.problem) return false;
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

  const requireRunning = () => {
    if (closing) throw new WebError(503, "Service is stopping; no changes were applied.");
  };
  const context = (
    parameters: DecodedRoute["query"] = {},
    requestLocation?: string,
    reviewParameters = parameters,
  ): RecordViewContext => {
    if (!monitor.index) throw new WebError(503, "Workspace snapshot is not available.");
    return Object.assign(monitor.index.select(sourceSelection(parameters)), {
      csrf,
      taskHistory: monitor.taskHistory,
      readingReviews,
      workflow: "workflow" in parameters,
      requestLocation: requestLocation ?? Route.Charters,
      reviewTarget: {
        ...("id" in reviewParameters && reviewParameters.id ? { id: reviewParameters.id } : {}),
        ...("path" in reviewParameters && reviewParameters.path ? { path: reviewParameters.path } : {}),
      },
      refreshing: monitor.refreshing,
      problem: monitor.problem,
      basePath: options.basePath ?? "",
      projectName: options.projectName ?? "",
      demonstration: options.demonstration ?? false,
      ...(options.collectionDefaults ? { collectionDefaults: options.collectionDefaults } : {}),
    });
  };
  function destinationAfterRefresh(
    result: ActionResult,
    source: ReturnType<typeof sourceSelection>,
    previous: WorkspaceView | undefined,
    refreshed: boolean,
  ) {
    const { destination, redirect } = result;
    const index = monitor.index;
    if (!index || destination.kind === "direct") return redirect;
    if (destination.kind === "confirmed") {
      if (!previous) return redirect;
      const context = new WorkspaceView(index, previous.selection, previous.scope, previous.all);
      return refreshed ? afterReviewAcknowledgment(previous, context, destination) : sourceURL(context, Route.Reviews);
    }
    const current = index.select(source);
    switch (destination.kind) {
      case "prepared": {
        const { target } = destination;
        return reviewLocation(current, { path: target.path }, target.layout, target.view);
      }
      case "policy":
        if (current.pendingCompatibilityFindings.length) return redirect;
        return current.reviewQueue[0]
          ? reviewLocation(current, current.reviewQueue[0])
          : sourceURL(current, Route.Reviews);
      case "workflow":
        return sourceURL(
          current,
          destination.approved && current.workflowOutcomes.some((record) => record.id === destination.approved)
            ? Route.Reviews
            : redirect,
        );
    }
  }

  async function completeAction(
    result: ActionResult,
    source: ReturnType<typeof sourceSelection>,
    previous: WorkspaceView | undefined,
    requestId: string,
    timings: RequestTimings,
  ) {
    const { operation } = result;
    const beforeRefresh = finalizationWakes;
    const refreshed = await timings
      .measure("workspace", () => monitor.reconcileAfterChange(timings))
      .then(() => true)
      .catch((error: unknown) => {
        metrics.count("refreshAfterMutationFailures");
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebActionRefresh,
          DiagnosticOutcome.Unavailable,
          {
            requestId,
            operation,
            outcome: result.effect,
            observed: "previous snapshot retained",
          },
          error,
          "action completed; refreshed view unavailable",
        );
        if (result.operation === WebAction.ReviewPrepare) throw error;
        return false;
      });
    // A changed workspace has already signaled the local finalizer. A no-op
    // or failed refresh still owes a wake, as do any other linked checkouts.
    for (const checkout of result.finalization ?? []) {
      if (checkout !== root || !refreshed || beforeRefresh === finalizationWakes)
        void actions.resumeFinalization(checkout);
    }

    return timings.measure("redirect", () => {
      const redirect = projectPath(destinationAfterRefresh(result, source, previous, refreshed), options.basePath);
      if (refreshed && monitor.index && redirect.split(/[?#]/, 1)[0] === projectPath(Route.Reviews))
        returnToReviews = {
          location: redirect.split("#", 1)[0] ?? redirect,
          index: new WeakRef(monitor.index),
          until: performance.now() + 1000,
        };
      return {
        redirect,
        ...(!refreshed && result.destination.kind === "confirmed"
          ? { notice: "Confirmation saved. The refreshed review is temporarily unavailable." }
          : {}),
      };
    });
  }

  const handle = (request: IncomingMessage, response: ServerResponse) =>
    withProjectPaths(options.basePath ?? "", () => handleRequest(request, response));
  const handleRequest = async (request: IncomingMessage, response: ServerResponse) => {
    secureResponse(response);
    const requestId = metrics.request(request, response);
    const timings = new RequestTimings(response, metrics);
    let form: URLSearchParams | undefined;
    let url: URL | undefined;
    try {
      if (closing) {
        send(response, 503, "text/plain; charset=utf-8", "Service is stopping.");
        return;
      }
      const origin = requestOrigin(request);
      url = new URL(request.url ?? Route.Charters, origin);
      if (url.origin !== origin) throw new WebError(400, "request URL is outside this service");
      const cleanLocation = cleanBrowserLocation(url, request.method);
      if (cleanLocation) {
        response.writeHead(303, { location: projectPath(cleanLocation, options.basePath) });
        response.end();
        return;
      }
      const decoded = decodeRequest(url.pathname, url.searchParams);
      if (!decoded) {
        send(response, 404, "text/plain", "View not found.");
        return;
      }
      {
        const contract = routeContracts[decoded.route];
        if (!contract.methods.includes(request.method ?? "")) {
          response.setHeader("allow", contract.methods.join(", "));
          send(response, 405, "text/plain", "Method not allowed.");
          return;
        }
      }
      const { route, query } = decoded;
      if (route === Route.Style || route === Route.Client || route === Route.Diagrams) {
        await serveAsset(
          request,
          response,
          route === Route.Style ? "style" : route === Route.Client ? "client" : "diagrams",
          query.v,
        );
        return;
      }
      if (
        route === Route.CitationDocument ||
        route === Route.CitationOriginal ||
        route === Route.CitationOriginalContent
      ) {
        const id = query.id ?? "";
        if (!citationInputsCurrent(monitor.index, id))
          await timings.measure("workspace", () => monitor.reconcile(true));
        if (response.destroyed) return;
        if (monitor.index?.references.exact(id)?.type !== "CIT") throw new WebError(404, "citation record not found");
        const download = "download" in query && query.download === "1";
        await citationDocuments.serve(
          request,
          response,
          id,
          query.source ?? "",
          {
            view:
              route === Route.CitationOriginal
                ? "original"
                : route === Route.CitationOriginalContent
                  ? "original-content"
                  : "reader",
            download,
            images: "images" in query && query.images === "1",
            ...(route === Route.CitationOriginal && !download
              ? { project: workspaceTitlePrefix(context({ id })) }
              : {}),
          },
          timings,
        );
        return;
      }
      if (request.method === "GET") {
        if (route === Route.Metrics) {
          send(
            response,
            200,
            "application/json",
            JSON.stringify(
              metrics.snapshot({
                collectedAt: monitor.index?.snapshot.collectedAt,
                refreshing: monitor.refreshing,
                watchers: monitor.watcherCount,
                collectionsActive: actions.activeCollections,
              }),
            ),
          );
          return;
        }
        if (route === Route.Events) {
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
          response.writeHead(200, {
            "content-type": "text/event-stream",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          });
          response.write(`event: revision\ndata: ${monitor.revision}\n\n`);
          if (query.workflow === "reviews" || query.workflow === "plans") {
            broadcastReadingReviews();
            response.write(`event: reading-reviews\ndata: ${readingRevision}\n\n`);
          }
          clients.set(response, { query, workflow: workflowFor(query) });
          syncReadingWatch();
          if (query.decision) syncDecisionWorker();
          response.on("close", () => {
            clients.delete(response);
            syncReadingWatch();
            if (query.decision) syncDecisionWorker();
          });
          return;
        }
        if (route === Route.Favicon) {
          response.writeHead(204);
          response.end();
          return;
        }
        if (route === Route.DocumentImage) {
          const path = query.path ?? "";
          if (!isDocumentationSvg(path)) throw new WebError(404, "Documentation image not found");
          let bytes: Buffer;
          try {
            bytes = recordBytes({ directory: root, path });
          } catch (cause) {
            if (cause instanceof Error && "code" in cause && cause.code === "ENOENT")
              throw new WebError(404, "Documentation image not found", { cause });
            throw cause;
          }
          sendSandboxedSvg(response, bytes);
          return;
        }
        if (route === Route.ReviewFile) {
          const retained = actions.reviews.get(query.path ?? "", query.digest ?? "");
          const side = query.side;
          if (side !== "before" && side !== "after") throw new WebError(400, "select the previous or reviewed file");
          const encoded = side === "before" ? retained.before : retained.version.contents;
          if (encoded === null) throw new WebError(404, "file is absent in the selected version");
          const bytes = Buffer.from(encoded, "base64");
          response.setHeader(
            "content-disposition",
            `attachment; filename*=UTF-8''${encodeURIComponent(basename(retained.version.change.path))}`,
          );
          send(response, 200, "application/octet-stream", bytes);
          return;
        }
        if (route === Route.File) {
          const index = monitor.index;
          const record = index?.references.exact(query.id ?? ""),
            path = query.path ?? "";
          if (!record) throw new WebError(404, "record not found");
          const file = {
            directory: record.directory,
            path,
            ...(record.archive ? { archive: { ...record.archive, path } } : {}),
          };
          if (query.image) {
            const document = index?.snapshot.documents.get(record.id);
            if (query.download === "1" || !isSvg(path) || !document)
              throw new WebError(404, "supporting image not found");
            const previous = document.taskImages?.previous.get(path);
            if (previous?.digest === query.image) {
              sendSandboxedSvg(response, Buffer.from(previous.contents, "base64"));
              return;
            }
            const saved =
              index &&
              readingReviews.retainedImage(index.select({}).workingReadingUnit, record.path, path, query.image);
            if (saved) {
              sendSandboxedSvg(response, saved);
              return;
            }
            if (
              !document.files.some((entry) => entry.path === path && entry.size <= previewLimit) ||
              (query.image !== "1" &&
                !document.files.some((entry) => entry.path === path && entry.digest === query.image) &&
                document.taskImages?.current.get(path) !== query.image)
            )
              throw new WebError(404, "supporting image not found");
            const bytes = recordBytes(file);
            if (query.image !== "1" && contentDigest(bytes) !== query.image)
              throw new WebError(404, "supporting image changed");
            sendSandboxedSvg(response, bytes);
            return;
          }
          const files = supportingFiles(record);
          const base = record.path.slice(0, -extname(record.path).length);
          const directory =
            !files.some((file) => file.path === path) &&
            record.type !== "CHARTER" &&
            (path === base || (path.startsWith(base + "/") && files.some((file) => file.path.startsWith(path + "/"))));
          if (directory) {
            if (query.download === "1") throw new WebError(400, "Select a file to download");
            send(
              response,
              200,
              "text/html; charset=utf-8",
              supportingDirectoryPage(context(query, url.pathname + url.search), record, path, files),
            );
            return;
          }
          if (!files.some((file) => file.path === path)) throw new WebError(404, "supporting file not found");
          if (query.download === "1") {
            if (record.archive) sendArchivedDownload(response, record.archive, path);
            else sendDownload(response, record.directory, path);
            return;
          }
          const size = files.find((entry) => entry.path === path)?.size ?? Infinity;
          const bytes = size <= previewLimit ? recordBytes(file) : undefined;
          send(
            response,
            200,
            "text/html; charset=utf-8",
            supportingFilePage(
              context(query, url.pathname + url.search),
              record,
              path,
              bytes && !bytes.includes(0) ? bytes.toString("utf8") : undefined,
            ),
          );
          return;
        }
        const { scope, collection, id, all } = sourceSelection(query);
        const missingSource =
          (all !== "1" && !!scope && !monitor.index?.snapshot.projects.some((project) => project.id === scope)) ||
          (!!collection && !monitor.index?.sources.includes(collection));
        const missingRecord = route === Route.Record && !!id && !monitor.index?.references.exact(id);
        if (route === Route.Review || (route === Route.Record && query.view === "edit"))
          await timings.measure("workspace", () => monitor.reconcileAfterChange());
        else if (
          missingSource ||
          missingRecord ||
          route === Route.NewCharter ||
          (route === Route.Reviews && !consumeReturn(url.pathname + url.search))
        )
          await timings.measure("workspace", () => monitor.reconcile());
        if (response.destroyed) return;
        const selected = context(
          route === Route.Review || route === Route.History
            ? { ...(scope ? { scope } : {}), ...(collection ? { collection } : {}), ...(all === "1" ? { all } : {}) }
            : route === Route.ReviewStatus && !query.document && query.navigation === undefined
              ? {}
              : query,
          url.pathname + url.search,
          query,
        );
        const renderStarted = performance.now();
        let page: string;
        switch (route) {
          case Route.TaskOperation:
            page = await taskOperationPage(selected, query);
            break;
          case Route.HistoryFile: {
            const file = historyFile(root, query.commit ?? "", query.path ?? ""),
              entry = query.side === "before" ? file.before : file.after;
            if (!entry) throw new WebError(404, "Historical file version not found");
            if (query.image) {
              if (!isSvg(file.path) || !["100644", "100755"].includes(entry.mode))
                throw new WebError(404, "Historical image not found");
              const bytes = readGitObjects(root, [entry.oid], previewLimit, { omitOversized: true }).get(entry.oid);
              if (!bytes) throw new WebError(404, "Historical image is unavailable for preview");
              sendSandboxedSvg(response, bytes);
              return;
            }
            sendGitDownload(response, root, entry.oid, file.path);
            return;
          }
          case Route.History:
            page = historyPage(selected, query, actions.reviews);
            break;
          case Route.TaskHistory:
            page = await taskHistoryPage(selected, query, actions.reviews);
            break;
          case Route.NewCharter:
            page = newCharterPage(selected, query.project ?? "");
            break;
          case Route.Charters:
            page = chartersPage(selected);
            break;
          case Route.PlanFile: {
            const filePath = query.path ?? "",
              plan = readPlan(root, parsePlanReference(query.id ?? ""));
            const entry = (query.version === "approved" ? plan.approval?.entries : plan.entries)?.get(
              planningPaths.files + filePath,
            );
            if (query.image !== undefined && query.download !== "1") {
              if (!isSvg(filePath)) throw new WebError(404, "Plan image is unavailable for preview");
              const saved = readingReviews.retainedImage(
                "plan",
                plan.reference,
                filePath,
                query.image,
                plan.entries.get(planningPaths.instance)?.oid,
              );
              if (saved) {
                sendSandboxedSvg(response, saved);
                return;
              }
              if (entry?.oid !== query.image) throw new WebError(404, "This version of the plan image is unavailable");
              const bytes = readGitObjects(root, [entry.oid], previewLimit).get(entry.oid);
              if (!bytes) throw new WebError(404, "Plan image is unavailable for preview");
              sendSandboxedSvg(response, bytes);
              return;
            }
            if (!entry) throw new WebError(404, "Plan supporting file not found");
            if (
              query.download === "1" ||
              ![".md", ".markdown", ".txt", ".json", ".toml", ".yaml", ".yml"].includes(extname(filePath).toLowerCase())
            ) {
              sendGitDownload(response, root, entry.oid, filePath);
              return;
            }
            const size = Number(gitBytes(root, ["cat-file", "-s", entry.oid]).toString());
            if (!Number.isSafeInteger(size) || size < 0)
              throw new WebError(500, "Cannot inspect the plan supporting file");
            const bytes =
              size <= previewLimit ? readGitObjects(root, [entry.oid], previewLimit).get(entry.oid) : undefined;
            if (size <= previewLimit && !bytes) throw new WebError(404, "Plan supporting content is unavailable");
            page = planFilePage(selected, query, bytes?.toString());
            break;
          }
          case Route.Plan:
            page = isExperimentProtocolReference(query.id ?? "")
              ? experimentPlanPage(selected, query)
              : planPage(selected, query);
            break;
          case Route.Plans:
            page = plansPage(selected, query);
            break;
          case Route.Reviews: {
            const application = query.collection_applied ? actions.application(query.collection_applied) : undefined;
            if (application) selected.collectionApplication = application;
            page = reviewsPage(selected, query);
            break;
          }
          case Route.Work:
            page = workPage(selected, query);
            break;
          case Route.Records: {
            const cancellation = new AbortController();
            const disconnect = () => {
              cancellation.abort();
            };
            response.once("close", disconnect);
            try {
              const matching = await selected.searchRecords(recordSearch(query), (references, text) =>
                timings.measure("workspace", () =>
                  monitor.search(selected.revision, references, text, cancellation.signal),
                ),
              );
              cancellation.signal.throwIfAborted();
              page = recordsPage(selected, query, matching);
            } finally {
              response.off("close", disconnect);
            }
            break;
          }
          case Route.Record:
            page = taskReviewPreparationPage(selected, query.id ?? "", query) ?? (await recordPage(selected, query));
            break;
          case Route.ReviewStatus: {
            if (query.navigation !== undefined) {
              if (query.document || query.storage || query.compatibility || query.id || query.path)
                throw new WebError(400, "Select navigation or review status");
              const navigation = renderWorkspaceNavigation(selected, query.navigation, query.task_status);
              if (query.documents !== undefined) {
                const navigationRevision = contentDigest(navigation);
                send(
                  response,
                  200,
                  "application/json",
                  JSON.stringify({
                    navigationRevision,
                    ...(navigationRevision === query.navigation_revision ? {} : { navigation }),
                    documents: readingStatuses(selected, query.documents),
                  }),
                );
                return;
              }
              send(response, 200, "text/html; charset=utf-8", navigation);
              return;
            }
            if (query.document || query.storage) {
              if (!query.document || !query.storage || query.compatibility || query.id || query.path)
                throw new WebError(400, "Select one document to check for changes");
              const digest = liveReadingDigest(selected, query.storage, query.document);
              send(response, 200, "application/json", JSON.stringify({ digest }));
              return;
            }
            if (query.compatibility) {
              if (query.id || query.path) throw new WebError(400, "Select compatibility or a document review");
              const assessment = selected.compatibility.report?.assessment;
              send(
                response,
                200,
                "application/json",
                JSON.stringify({
                  policy_digest: assessment?.policy_digest ?? null,
                  findings: selected.pendingCompatibilityFindings.map((finding) => finding.id),
                }),
              );
              return;
            }
            if (query.id && query.path) throw new WebError(400, "select a record or a file, not both");
            const path = query.id ? selected.index.reviews.byId.get(query.id)?.path : query.path;
            const owner = path ? selected.index.reviewOwnerPath(path) : undefined;
            const group = owner ? selected.index.reviews.byOwner.get(owner) : undefined;
            send(
              response,
              200,
              "application/json",
              JSON.stringify({ versions: (group?.changes ?? []).map(({ path, digest }) => ({ path, digest })) }),
            );
            return;
          }
          case Route.Review: {
            if (query.compatibility) {
              if (query.id || query.path) throw new WebError(400, "Select compatibility or a document review");
              page = compatibilityReviewPage(selected);
              break;
            }
            const target = resolveReviewPage(selected, query);
            const preparation = target ? selected.index.snapshot.reviewPreparation.files.get(target.owner) : undefined;
            if (target && preparation?.state === PreparationState.Unavailable) {
              const error = new FormattingProblem(target.owner, preparation.problem);
              const record = selected.index.recordAt(target.owner);
              throw new WebError(409, error.message, {
                cause: error,
                recovery: {
                  href: record?.editable ? recordURL(record.id, { view: "edit" }) : url.pathname + url.search,
                  label: record?.editable ? "Edit record" : "Refresh review",
                },
              });
            }
            if (target && preparation?.state === PreparationState.Required) {
              page = reviewPreparationPage(selected, target, query.view);
              break;
            }
            const prepared = prepareReviewPage(selected, query, target);
            page = reviewPage(selected, query, prepared);
            actions.reviews.retainBatch(prepared?.presentations ?? [], selected.index.snapshot.review.head);
            break;
          }
          case Route.Collections:
            page = collectionsPage(selected);
            break;
          case Route.Proposal: {
            const token = query.token ?? "",
              saved = actions.proposal(token);
            page = collectionProposalPage(selected, token, saved.request, saved.plan);
            break;
          }
          case Route.PlanCancel:
          case Route.PlanDelete:
          case Route.TaskDisposition:
          case Route.PlanRename:
          case Route.PlanSave:
          case Route.PlanApprove:
          case Route.TaskState:
          case Route.QueueChange:
          case Route.Approve:
          case Route.ReviewPrepare:
          case Route.DocumentReview:
          case Route.PolicyResolution:
          case Route.CreateCharter:
          case Route.Apply:
          case Route.Preview:
          case Route.Save:
          case Route.WorkspaceRetry:
          case Route.Caches:
          case Route.ToolchainPins:
          case Route.ToolchainUpstream:
          case Route.CacheKeep:
          case Route.CachePrepare:
          case Route.CacheUnused:
          case Route.CacheRecover:
          case Route.Cleanup:
          case Route.CleanupApply:
          case Route.Demonstration:
          case Route.Inventory:
          case Route.Projects:
          case Route.ProjectAdd:
          case Route.ProjectRemove:
            send(response, 404, "text/plain; charset=utf-8", "View not found.");
            return;
        }
        timings.record("render", performance.now() - renderStarted);
        send(response, 200, "text/html; charset=utf-8", page);
        return;
      }
      if (request.method !== "POST") {
        response.setHeader("allow", "GET, POST");
        send(response, 405, "text/plain", "Method not allowed.");
        return;
      }
      form = await readForm(request);
      requireRunning();
      if (form.get("csrf") !== csrf) throw new WebError(403, "invalid browser review session; refresh this page");
      if (route === Route.DocumentReview) {
        const result = readingReviews.action(form, (location) =>
          readingWorkflow(location, (id) => monitor.index?.select({}).taskState(id) === TaskLifecycle.Planned),
        );
        if (result.kind === "closed" || result.kind === "submitted") broadcastReadingReviews();
        if (request.headers.accept?.includes("application/json")) {
          send(response, 200, "application/json", JSON.stringify(readingReviewResponse(result)));
        } else {
          const referer = request.headers.referer && new URL(request.headers.referer);
          const redirect =
            (result.kind === "submitted" ? result.redirect : undefined) ??
            (referer && referer.origin === origin ? referer.pathname + referer.search : projectPath(Route.Reviews));
          response.writeHead(303, { location: redirect });
          response.end();
        }
        return;
      }
      if (route === Route.WorkspaceRetry) {
        await monitor.retry();
        const redirect = projectPath(Route.Charters);
        if (request.headers.accept?.includes("application/json"))
          send(response, 200, "application/json", JSON.stringify({ redirect }));
        else {
          response.writeHead(303, { location: redirect });
          response.end();
        }
        return;
      }
      let preparation: ReviewTarget | undefined;
      if (route === Route.ReviewPrepare) {
        if (!monitor.index) throw new WebError(503, "Workspace is unavailable; refresh before preparing review");
        preparation = decodeReviewTarget(form, monitor.index);
      }
      const operation = actionDefinition(url.pathname)?.operation ?? WebAction.Unknown;
      const actionSource = {
        ...(form.get("record_source") ? { collection: form.get("record_source") ?? "" } : {}),
        ...(form.get("record_scope") ? { scope: form.get("record_scope") ?? "" } : {}),
        ...(form.get("record_all") === "1" ? { all: "1" } : {}),
      };
      const reviewContext = route === Route.Approve ? monitor.index?.select(actionSource) : undefined;
      const selectedId = form.get("id") ?? form.get("reference") ?? "",
        selectedPath = form.get("path") ?? "";
      const target =
        preparation?.path ??
        ((operation === WebAction.Save || operation === WebAction.Task) && monitor.index?.references.exact(selectedId)
          ? selectedId
          : operation === WebAction.Review && monitor.index?.reviews.byPath.has(selectedPath)
            ? selectedPath
            : operation === WebAction.Preview || operation === WebAction.Apply
              ? "collection"
              : operation === WebAction.PolicyResolution
                ? "policy-compatibility"
                : operation === WebAction.Queue
                  ? "task-queue"
                  : "unresolved");
      diagnostic(LogLevel.Info, DiagnosticOperation.WebAction, DiagnosticOutcome.Requested, {
        requestId,
        operation,
        target,
      });
      let result: ActionResult;
      try {
        const actionPath = url.pathname,
          actionForm = form;
        result = await timings.measure("action", () =>
          monitor.duringMutation(() =>
            actions.run(actionPath, actionForm, preparation, (review) => {
              if (review.receipt !== undefined) timings.record("reviewReceipt", review.receipt);
              timings.record("decisionProcessing", review.processing);
              timings.record("reviewWorkerStartup", review.startup);
              timings.record("reviewWorkerReply", review.reply);
            }),
          ),
        );
      } catch (error) {
        syncDecisionWorker();
        metrics.count("actionFailures");
        const rejected =
          error instanceof WebError ||
          error instanceof InvalidInput ||
          error instanceof StateConflict ||
          error instanceof MissingResource ||
          error instanceof CacheBusy;
        diagnostic(
          rejected ? LogLevel.Warn : LogLevel.Error,
          DiagnosticOperation.WebAction,
          rejected ? DiagnosticOutcome.Rejected : DiagnosticOutcome.Unconfirmed,
          {
            requestId,
            operation,
            desired: operation,
            observed: "operation did not report completion",
            outcome: rejected ? ActionEffect.Rejected : ActionEffect.Unconfirmed,
          },
          error,
          "failed; effects require inspection",
        );
        throw error;
      }
      metrics.count(result.effect === ActionEffect.Prepared ? "previewsPrepared" : "mutationsApplied");
      diagnostic(LogLevel.Info, DiagnosticOperation.WebAction, DiagnosticOutcome.Completed, {
        requestId,
        operation,
        target,
        desired: operation,
        observed: operation === WebAction.Preview ? "preview prepared" : "operation completed",
        outcome: result.effect,
      });
      const responseBody = await completeAction(result, actionSource, reviewContext, requestId, timings);
      if (request.headers.accept === "application/json")
        send(response, 200, "application/json", JSON.stringify(responseBody));
      else {
        response.writeHead(303, { location: responseBody.redirect });
        response.end();
      }
    } catch (error) {
      const { status, message: publicMessage, recovery } = errorResponse(error, requestId);
      if (isCanceledRead(error, request, response)) return;
      logRequestFailure(request, response, status, error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (request.headers.accept === "application/json") {
        send(
          response,
          status,
          "application/json",
          JSON.stringify({ error: publicMessage, requestId, ...(recovery ? { recovery } : {}) }),
        );
        return;
      }
      try {
        if (url?.pathname === Route.CreateCharter && form) {
          send(
            response,
            status,
            "text/html; charset=utf-8",
            newCharterPage(context(), form.get("project") ?? "", {
              contents: form.get("contents") ?? "",
              error: publicMessage,
            }),
          );
          return;
        }
        if (url?.pathname === Route.PlanSave && form) {
          const id = form.get("reference") ?? "";
          const render = isExperimentProtocolReference(id) ? experimentPlanPage : planPage;
          send(
            response,
            status,
            "text/html; charset=utf-8",
            render(
              context(),
              { id, view: "edit" },
              { contents: form.get("contents") ?? "", expected: form.get("expected") ?? "", error: publicMessage },
            ),
          );
          return;
        }
        if (url?.pathname === Route.Save && form) {
          send(
            response,
            status,
            "text/html; charset=utf-8",
            await recordPage(
              context({ id: form.get("id") ?? "" }),
              { id: form.get("id") ?? "", view: "edit" },
              {
                contents: form.get("contents") ?? "",
                expected: form.get("expected") ?? "",
                error: publicMessage,
              },
            ),
          );
          return;
        }
      } catch (renderError) {
        diagnostic(
          LogLevel.Error,
          DiagnosticOperation.WebErrorPage,
          DiagnosticOutcome.Fallback,
          { requestId },
          renderError,
          "fallback response required",
        );
      }
      send(response, status, "text/html; charset=utf-8", requestUnavailablePage(publicMessage, recovery));
    }
  };
  const authorizeListener = options.authorizeListener;
  const server = createLocalServer(
    authorizeListener
      ? (request, response) => {
          if (!authorizeListener(request.headers.authorization)) {
            secureResponse(response);
            send(response, 403, "text/plain", "This listener is private to the Workbench service.\n");
            return;
          }
          Reflect.deleteProperty(request.headers, "authorization");
          return handle(request, response);
        }
      : handle,
    metrics,
  );
  const slowClient = (response: ServerResponse): boolean => {
    if (response.writableLength <= 64 * 1024) return false;
    metrics.count("slowClientDisconnects");
    diagnostic(
      LogLevel.Warn,
      DiagnosticOperation.WebEvents,
      DiagnosticOutcome.Dropped,
      {
        requestId: String(response.getHeader("x-workbench-request-id") ?? "unavailable"),
        bufferedBytes: response.writableLength,
        bufferLimitBytes: 64 * 1024,
      },
      undefined,
      "slow client disconnected; queued events unavailable",
    );
    response.destroy();
    return true;
  };
  const broadcast = (revision: string) => {
    syncDecisionWorker();
    const projections = new Map<string, ReturnType<typeof workflowFor>>();
    for (const [response, subscription] of clients) {
      if (slowClient(response)) continue;
      const scope = JSON.stringify([sourceSelection(subscription.query), subscription.query.workflow]);
      if (!projections.has(scope)) projections.set(scope, workflowFor(subscription.query));
      const previous = subscription.workflow,
        current = projections.get(scope);
      subscription.workflow = current;
      if (!subscription.query.workflow || !current || previous?.key !== current.key)
        response.write(`event: revision\ndata: ${revision}\n\n`);
      if (previous && current) {
        const known = new Set(previous.decisions.map((item) => item.key));
        const added = current.decisions.filter((item) => !known.has(item.key));
        if (added.length)
          response.write(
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
    for (const response of clients.keys())
      if (!slowClient(response)) response.write(`event: freshness\ndata: ${data}\n\n`);
  };
  monitor.on("freshness", freshness);

  function broadcastReadingReviews() {
    const next = readingReviews.store.openRevision();
    if (next === readingRevision) return;
    readingRevision = next;
    for (const [response, subscription] of clients) {
      if (
        (subscription.query.workflow !== "reviews" && subscription.query.workflow !== "plans") ||
        slowClient(response)
      )
        continue;
      response.write(`event: reading-reviews\ndata: ${next}\n\n`);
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
  monitor.on("reconciled", () => {
    if (watchingReviews) readingWatch.reconcile();
  });
  let finalizationWakes = 0;
  const heartbeat = setInterval(() => {
    for (const response of clients.keys()) {
      if (!slowClient(response)) response.write(": keepalive\n\n");
    }
  }, 15_000);
  heartbeat.unref();
  try {
    if (listen) await listenLocal(server, host, port);
  } catch (error) {
    clearInterval(heartbeat);
    readingWatch.close();
    await settleCleanup([() => monitor.close(), () => generation?.close()], error);
    throw error;
  }
  const address = server.address();
  if (listen && (!address || typeof address === "string"))
    throw new Error("listener did not publish a local TCP address");
  if (!options.demonstration) {
    const resume = () => {
      finalizationWakes++;
      void actions.resumeFinalization();
    };
    monitor.on("finalizationChanged", resume);
    monitor.on("gitOperationFinished", () => {
      finalizationWakes++;
      void actions.resumeFinalization(root, true);
    });
    resume();
  }
  const remaining = new Set<() => unknown>([
    () => actions.close(),
    () => monitor.close(),
    () => {
      for (const response of clients.keys()) response.end();
      clients.clear();
    },
    () => closeLocalServer(server),
    () => {
      generation?.close();
    },
  ]);
  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed ??= (async () => {
      closing = true;
      if (listen)
        diagnostic(
          LogLevel.Info,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Stopping,
          {},
          undefined,
          "Stopping the server after admitted actions finish",
        );
      clearInterval(heartbeat);
      readingWatch.close();
      await settleCleanup(
        [...remaining].map((step) => async () => {
          await step();
          remaining.delete(step);
        }),
      );
      if (listen)
        diagnostic(
          LogLevel.Info,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Stopped,
          {},
          undefined,
          "Server stopped",
        );
    })().catch((error: unknown) => {
      closed = undefined;
      throw error;
    });
    return closed;
  };
  const publishedPort = address && typeof address !== "string" ? address.port : 0;
  if (listen)
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.WebService,
      DiagnosticOutcome.Listening,
      { host, port: publishedPort },
      undefined,
      "Listening for browser requests",
    );
  return {
    server,
    monitor,
    metrics,
    activeCollections: () => actions.activeCollections,
    handle,
    url: `http://${host === "::1" ? "[::1]" : host}:${String(publishedPort)}`,
    close,
  };
}
