import { readDistributionSource } from "../../core/distribution/distribution-identity.js";
import { processCancellation } from "../../core/runtime/owned-child.mjs";
import { toolPinIdentity } from "../../core/toolchains/tool-pin.js";
import { createWindowsAccountTransport } from "../http/windows-browser-relay.js";
import { startProjectHub } from "./project-hub.js";
import { workerToken, protocol } from "./pinned-workers.js";
export async function servePinnedWorker(distribution: string, socket: string): Promise<void> {
  const token = process.env[workerToken];
  Reflect.deleteProperty(process.env, workerToken);
  const source = readDistributionSource(distribution);
  if (!source || !token || !/^[a-f0-9]{64}$/.test(token) || !process.connected || !process.send)
    throw new Error("Missing authorized pinned Workbench worker launch");
  const cancellation = processCancellation();
  const disconnected = new AbortController();
  const stopping = AbortSignal.any([cancellation.signal, disconnected.signal]);
  const stop = () => {
    disconnected.abort();
  };
  process.once("disconnect", stop);
  try {
    const hub = await startProjectHub(distribution, {
      worker: {
        socket,
        token,
        ...(process.platform === "win32"
          ? { transport: (server) => createWindowsAccountTransport(server, token) }
          : {}),
      },
      pinned: source,
    });
    try {
      await new Promise<void>((done, fail) => {
        if (stopping.aborted) {
          done();
          return;
        }
        stopping.addEventListener(
          "abort",
          () => {
            done();
          },
          { once: true },
        );
        hub.server.once("error", fail);
        process.send?.({ protocol, source: toolPinIdentity(source) }, (error: Error | null) => {
          if (error) fail(error);
        });
      });
    } finally {
      await hub.close();
    }
  } finally {
    process.off("disconnect", stop);
    cancellation.close();
  }
}
