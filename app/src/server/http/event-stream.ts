import type { ServerResponse } from "node:http";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import type { WebMetrics } from "./observability.js";

const byteLimit = 64 * 1024;
export const heartbeatInterval = 15_000;
export const keepalive = ": keepalive\n\n";

/** One failed subscriber must not interrupt delivery to the rest of the audience. */
export function eventStream(metrics: WebMetrics, disconnect: (response: ServerResponse) => void) {
  function drop(response: ServerResponse) {
    disconnect(response);
    response.destroy();
  }
  function failed(response: ServerResponse) {
    metrics.count("streamFailures");
    drop(response);
  }
  function sendEvent(response: ServerResponse, message: string) {
    if (response.destroyed || response.writableEnded) {
      disconnect(response);
      return false;
    }
    if (response.writableLength > byteLimit) {
      metrics.count("slowClientDisconnects");
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WebEvents,
        DiagnosticOutcome.Dropped,
        {
          requestId: String(response.getHeader("x-workbench-request-id") ?? "unavailable"),
          bufferedBytes: response.writableLength,
          bufferLimitBytes: byteLimit,
        },
        undefined,
        "slow client disconnected; queued events unavailable",
      );
      drop(response);
      return false;
    }
    try {
      response.write(message);
      return true;
    } catch {
      failed(response);
      return false;
    }
  }
  function openStream(response: ServerResponse, initial: string) {
    response.once("close", () => {
      disconnect(response);
    });
    response.once("error", () => {
      failed(response);
    });
    response.writeHead(200, {
      "content-type": "text/event-stream",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    return sendEvent(response, initial);
  }
  return { openStream, sendEvent };
}
