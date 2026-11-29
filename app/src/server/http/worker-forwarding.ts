import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
const immediateConnectionHeaders = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

function forwardingHeaders(headers: IncomingMessage["headers"]) {
  const remove = new Set([
    ...immediateConnectionHeaders,
    ...(headers.connection ?? "").split(",").map((name) => name.trim().toLowerCase()),
  ]);
  return Object.fromEntries(Object.entries(headers).filter(([name]) => !remove.has(name)));
}

export function forwardAccountRequest(
  socket: string,
  token: string,
  request: IncomingMessage,
  response: ServerResponse,
  verified?: Socket,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const headers = {
      ...forwardingHeaders(request.headers),
      host: request.headers.host,
      authorization: `Bearer ${token}`,
    };
    const outgoing = httpRequest(
      {
        ...(verified ? { createConnection: () => verified } : { socketPath: socket }),
        path: request.url ?? "/",
        method: request.method,
        headers,
      },
      (incoming) => {
        response.writeHead(incoming.statusCode ?? 502, forwardingHeaders(incoming.headers));
        incoming.pipe(response);
        incoming.once("error", reject);
      },
    );
    outgoing.once("error", reject);
    request.once("aborted", () => {
      outgoing.destroy();
    });
    response.once("close", () => {
      outgoing.destroy();
      resolve();
    });
    request.pipe(outgoing);
  });
}
