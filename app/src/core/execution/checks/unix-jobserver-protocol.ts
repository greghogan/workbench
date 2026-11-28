import type { Socket } from "node:net";
import { join } from "node:path";

/** Client and service must agree on the authority for the socket and its two private directories. */
export function administratorOwned(owner: number | bigint): boolean {
  return owner === 0 || owner === 0n;
}

export const jobserverProtocol = 1;
export const jobserverClaim = /^[a-f0-9-]{36}$/;
export const jobserverProject = /^[a-f0-9]{64}$/;
export const maximumJobserverWorkers = 4096;
export const unixWorkerFifoSupported = process.platform === "linux" || process.platform === "darwin";

export function jobserverPaths(runtime: string) {
  return {
    socket: join(runtime, "jobs.sock"),
    inbox: join(runtime, "job-requests"),
    receipts: join(runtime, "job-leases"),
  };
}

export function jobserverWorkerPipe(runtime: string, claim: string): string {
  if (!jobserverClaim.test(claim)) throw new Error("Invalid machine job claim");
  return join(jobserverPaths(runtime).inbox, `${claim}.fifo`);
}

export function sendJobFrame(socket: Socket, value: unknown): void {
  socket.write(JSON.stringify(value) + "\n");
}

/** Each peer sends bounded line-delimited frames over the protected local socket. */
export function readJobFrames(socket: Socket, receive: (value: unknown) => void): void {
  let input = "";
  socket.setEncoding("utf8");
  socket.on("data", (part: string) => {
    let start = 0;
    while (start < part.length && !socket.destroyed) {
      const newline = part.indexOf("\n", start);
      input += part.slice(start, newline === -1 ? part.length : newline);
      if (Buffer.byteLength(input) > 4096) {
        socket.destroy(new Error("Oversized jobserver message"));
        return;
      }
      if (newline === -1) return;
      try {
        receive(JSON.parse(input) as unknown);
      } catch {
        socket.destroy(new Error("Invalid jobserver message"));
      }
      input = "";
      start = newline + 1;
    }
  });
}
