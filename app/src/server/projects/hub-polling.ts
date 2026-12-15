import type { ServerResponse } from "node:http";
import { heartbeatInterval, keepalive, type eventStream } from "../http/event-stream.js";
import { diagnostic, LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../../core/diagnostics/diagnostics.mjs";
import { availableProjects, type ProjectDirectory } from "./project-directory.js";
import type { ProjectReviews } from "./project-reviews.js";
import type { OverviewService } from "../cache/overview-service.js";
import type { InventoryService } from "../cache/inventory-service.js";
import type { imageBuildSubscriptions } from "./image-build-subscriptions.js";

export function hubPolling(
  clients: ReadonlyMap<ServerResponse, "projects" | "caches">,
  sendEvent: ReturnType<typeof eventStream>["sendEvent"],
  builds: ReturnType<typeof imageBuildSubscriptions>,
  directory: ProjectDirectory,
  reviews: ProjectReviews,
  overview: OverviewService,
  inventories: InventoryService,
  closing: () => boolean,
) {
  const heartbeat = setInterval(() => {
    for (const response of clients.keys()) sendEvent(response, keepalive);
  }, heartbeatInterval);
  heartbeat.unref();

  // Liveness is independent of disk latency. One slow discovery must not accumulate followers.
  let refreshing = false;
  async function refreshSubscribers() {
    builds.poll();
    const activeViews = new Set(clients.values());
    if (activeViews.has("caches")) void inventories.read().catch(() => undefined);
    if (!activeViews.has("projects")) return;
    overview.read();
    try {
      const metadata = await directory.read("subscription");
      if ([...clients.values()].includes("projects")) reviews.read(availableProjects(metadata));
    } catch (error: unknown) {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WorkspaceRefresh,
        DiagnosticOutcome.Failed,
        { operation: "project review summaries" },
        error,
      );
    }
  }
  const refreshTimer = setInterval(() => {
    if (refreshing || !clients.size || closing()) return;
    refreshing = true;
    void refreshSubscribers().finally(() => {
      refreshing = false;
    });
  }, heartbeatInterval);
  refreshTimer.unref();
  return () => {
    clearInterval(heartbeat);
    clearInterval(refreshTimer);
  };
}
