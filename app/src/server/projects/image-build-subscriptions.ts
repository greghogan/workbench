import { activeImageBuilds } from "../../core/artifacts/image-build-progress.js";
import type { ServerResponse } from "node:http";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";

export function imageBuildSubscriptions(sendEvent: (response: ServerResponse, message: string) => void) {
  const buildClients = new Map<ServerResponse, { scope: string; last?: string }>();
  // Workspace/Reviews clients do not subscribe; scoped cache pages inspect only their checkout.
  const buildHistory = new Map<string, string[]>();
  const buildReads = new Map<string, Promise<string[]>>();
  function imageBuilds(scope = "all"): Promise<string[]> {
    const existing = buildReads.get(scope);
    if (existing) return existing;
    const read = activeImageBuilds(scope === "all" ? undefined : scope)
      .then((labels) => {
        if ([...buildClients.values()].some((client) => client.scope === scope)) buildHistory.set(scope, labels);
        return labels;
      })
      .catch((error: unknown) => {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WorkspaceRefresh,
          DiagnosticOutcome.Failed,
          { operation: "inspect active image builds" },
          error,
        );
        return [...(buildHistory.get(scope) ?? []), "Build status unavailable. The list may be out of date."];
      })
      .finally(() => {
        buildReads.delete(scope);
      });
    buildReads.set(scope, read);
    return read;
  }
  async function sendBuilds(response: ServerResponse) {
    const client = buildClients.get(response);
    if (!client) return;
    const current = JSON.stringify(await imageBuilds(client.scope));
    if (buildClients.get(response) !== client) return;
    if (!response.destroyed && current !== client.last) {
      sendEvent(response, `event: image-builds\ndata: ${current}\n\n`);
      client.last = current;
    }
  }

  return {
    read: imageBuilds,
    disconnect(response: ServerResponse) {
      const subscription = buildClients.get(response);
      buildClients.delete(response);
      if (subscription && ![...buildClients.values()].some((client) => client.scope === subscription.scope))
        buildHistory.delete(subscription.scope);
    },
    subscribe(response: ServerResponse, scope: string) {
      buildClients.set(response, { scope });
      return sendBuilds(response);
    },
    poll() {
      for (const response of buildClients.keys()) void sendBuilds(response);
    },
  };
}
