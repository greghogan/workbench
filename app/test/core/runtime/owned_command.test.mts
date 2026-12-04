import { expect, test } from "vitest";
import { withProcessCancellation } from "../../../src/core/runtime/owned-child.mts";

test.each(["success", "failure", "interrupted"])(
  "owned operations release cancellation listeners after %s",
  async (result) => {
    const baseline = [process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")];
    const pending = withProcessCancellation(async (signal) => {
      await Promise.resolve();
      expect(process.listenerCount("SIGTERM")).toBe((baseline[1] ?? 0) + 1);
      if (result === "interrupted") {
        // Invoke only this scope's listener. Other test harness owners stay untouched.
        const interrupt = process.listeners("SIGTERM").at(-1);
        interrupt?.("SIGTERM");
        signal.throwIfAborted();
      }
      if (result === "failure") throw new Error("stage failed");
      return "ready";
    });
    if (result === "success") await expect(pending).resolves.toBe("ready");
    else await expect(pending).rejects.toThrow(result === "failure" ? /stage failed/ : /aborted/i);
    expect([process.listenerCount("SIGINT"), process.listenerCount("SIGTERM")]).toEqual(baseline);
  },
);
