import { workspaceEvents } from "./workspace-events.js";
import { ReadingReviews } from "../review/reading-reviews.js";
import { localEndpoint, createLocalServer, listenLocal, closeLocalServer } from "./http-listener.js";
import { WorkerGeneration, type RuntimeBundles } from "../workspace/worker-generation.js";
import { createReviewRunner } from "../review/review-worker.js";
import {
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  diagnostic,
  settleCleanup,
} from "../../core/diagnostics/diagnostics.mjs";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { WebActions } from "../projects/actions.js";
import type { runCollectionWorker } from "../projects/collection-runner.js";
import { secureResponse, send } from "./http.js";
import { WorkspaceMonitor } from "../workspace/live.js";
import { WebMetrics } from "./observability.js";

export interface WebOptions {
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

interface RequestServices {
  monitor: WorkspaceMonitor;
  actions: WebActions;
  readingReviews: ReadingReviews;
  metrics: WebMetrics;
  events: ReturnType<typeof workspaceEvents>;
  lifecycle: { closing: boolean; finalizationWakes: number };
}

export async function startListener(
  root: string,
  options: WebOptions,
  createHandler: (services: RequestServices) => (request: IncomingMessage, response: ServerResponse) => Promise<void>,
) {
  const { host, port } = localEndpoint(options);
  const { listen = true } = options;
  const readingReviews = new ReadingReviews(root);
  const metrics = new WebMetrics();
  const generation = options.bundles ? undefined : new WorkerGeneration(root);
  const bundles = options.bundles ?? generation;
  const monitor = new WorkspaceMonitor(root, options.pollInterval, metrics, undefined, bundles?.workerPath);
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
  const lifecycle = { closing: false, finalizationWakes: 0 };
  const events = workspaceEvents(monitor, readingReviews, metrics, actions, options.basePath ?? "");
  const handle = createHandler({ monitor, actions, readingReviews, metrics, events, lifecycle });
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
  try {
    if (listen) await listenLocal(server, host, port);
  } catch (error) {
    events.close();
    await settleCleanup([() => monitor.close(), () => generation?.close()], error);
    throw error;
  }
  const address = server.address();
  if (listen && (!address || typeof address === "string"))
    throw new Error("listener did not publish a local TCP address");
  if (!options.demonstration) {
    const resume = () => {
      lifecycle.finalizationWakes++;
      void actions.resumeFinalization();
    };
    monitor.on("finalizationChanged", resume);
    monitor.on("gitOperationFinished", () => {
      lifecycle.finalizationWakes++;
      void actions.resumeFinalization(root, true);
    });
    resume();
  }
  const remaining = new Set<() => unknown>([
    () => actions.close(),
    () => monitor.close(),
    events.close,
    () => closeLocalServer(server),
    () => {
      generation?.close();
    },
  ]);
  let closed: Promise<void> | undefined;
  const close = (): Promise<void> => {
    closed ??= (async () => {
      lifecycle.closing = true;
      if (listen)
        diagnostic(
          LogLevel.Info,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Stopping,
          {},
          undefined,
          "Stopping the server after admitted actions finish",
        );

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
