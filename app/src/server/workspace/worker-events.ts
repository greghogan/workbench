import type { Worker } from "node:worker_threads";

export function watchWorker(
  worker: Worker,
  current: () => boolean,
  events: { message: (value: unknown) => void; error: (error: Error) => void; exit: (code: number) => void },
): void {
  worker.on("message", (value: unknown) => {
    if (current()) events.message(value);
  });
  worker.on("error", (error) => {
    if (current()) events.error(error);
  });
  worker.once("exit", (code) => {
    if (current()) events.exit(code);
  });
}
