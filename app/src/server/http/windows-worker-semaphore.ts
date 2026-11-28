import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname } from "node:path";
import { createInterface } from "node:readline";
import type { MachineLease } from "../../core/execution/checks/machine-admission.js";

export async function openWindowsWorkerSemaphore(
  helper: string,
  name: string,
  account: string,
  maximum: number,
  lease: MachineLease,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const child = spawn(helper, ["job-semaphore", name, account, String(Math.max(1, maximum))], {
    cwd: dirname(helper),
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const closed = new AbortController();
  const completed = once(child, "close").catch(() => undefined);
  void completed.then(() => {
    closed.abort(new Error("Windows worker semaphore helper exited"));
  });
  child.stdin.on("error", (error) => {
    closed.abort(error);
  });
  const lines = createInterface({ input: child.stdout });
  const close = async () => {
    lines.close();
    child.kill();
    await completed;
  };
  const response = async (command?: string): Promise<unknown> => {
    const replySignal = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(5000)]);
    const reply = once(lines, "line", { signal: replySignal });
    if (command) child.stdin.write(command + "\n");
    return (await reply)[0];
  };
  try {
    if ((await response()) !== "ready") throw new Error("Invalid Windows worker semaphore readiness");
  } catch (error) {
    await close();
    throw error;
  }

  let reserved = 0;
  return {
    async supply(limit: number) {
      const possible = Math.min(limit, maximum - reserved);
      if (!possible) return;
      const count = lease.reserveWorkers(possible);
      if (!count) return;
      reserved += count;
      if ((await response(`add ${String(count)}`)) !== String(count))
        throw new Error("Invalid Windows worker semaphore deposit");
    },
    async withdraw() {
      if (!reserved) return;
      const taken = await response("take");
      if (taken === "0") return;
      if (taken !== "1") throw new Error("Invalid Windows worker semaphore withdrawal");
      reserved--;
      lease.returnWorkers(1);
    },
    close,
  };
}
