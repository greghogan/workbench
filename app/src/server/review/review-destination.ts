import type { WorkspaceIndex } from "../workspace/workspace-service.js";
import { Route, type ActionResult } from "../routes/routes.js";
import { sourceURL } from "../routes/sources.js";
import type { sourceSelection } from "../routes/routes.js";
import { afterReviewAcknowledgment, reviewLocation } from "./review-navigation.js";

export function destinationAfterRefresh(
  index: WorkspaceIndex | undefined,
  result: ActionResult,
  source: ReturnType<typeof sourceSelection>,
  previous: WorkspaceIndex | undefined,
  refreshed: boolean,
) {
  const { destination, redirect } = result;

  if (!index || destination.kind === "direct") return redirect;
  if (destination.kind === "confirmed" || destination.kind === "accepted") {
    if (!previous) return redirect;
    const prior = previous.select(source);
    const context = index.select(source);
    return refreshed ? afterReviewAcknowledgment(prior, context, destination) : sourceURL(context, Route.Reviews);
  }
  const current = index.select(source);
  switch (destination.kind) {
    case "prepared": {
      const { target } = destination;
      return reviewLocation(current, target, target.layout, target.view);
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
