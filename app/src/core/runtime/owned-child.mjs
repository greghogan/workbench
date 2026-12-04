// Generated from owned-child.mts; edit the TypeScript source.
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { finished } from "node:stream/promises";
import {
  InheritedWindowsJob,
  spawnWindowsProcess,
  WindowsSupervisorStartupLost
} from "./windows-process.mjs";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
class ChildDrainUnconfirmed extends Error {
  constructor(command, cause) {
    super(`Cannot confirm shutdown of ${command}; preserving owned files`, { cause });
  }
}
function processCancellation() {
  const controller = new AbortController();
  const interrupt = () => {
    controller.abort();
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  return {
    signal: controller.signal,
    close: () => {
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
    }
  };
}
function escalateChildTermination(stop) {
  const terminate = setTimeout(() => {
    stop("SIGTERM");
  }, 5e3);
  const force = setTimeout(() => {
    stop("SIGKILL");
  }, 1e4);
  return () => {
    clearTimeout(terminate);
    clearTimeout(force);
  };
}
function connectInput(child, input, fail, stop) {
  if (typeof input === "string") {
    child.stdin?.end(input);
    return;
  }
  if (!input) return;
  const failed = (error) => {
    fail(error);
    if (child.exitCode === null && child.signalCode === null) stop();
  };
  input.once("error", failed);
  child.stdin?.once("error", failed);
  const closed = finished(input, { cleanup: true, readable: true, writable: false }).catch((error) => {
    if (error.code !== "ERR_STREAM_PREMATURE_CLOSE")
      fail(error instanceof Error ? error : new Error("Child input cleanup failed", { cause: error }));
  });
  if (input.errored) failed(input.errored);
  else if (input.destroyed) child.stdin?.end();
  else if (child.stdin) input.pipe(child.stdin);
  return async () => {
    if (child.stdin) input.unpipe(child.stdin);
    input.destroy();
    await closed;
    input.removeListener("error", failed);
    child.stdin?.removeListener("error", failed);
  };
}
function connectOutput(child, options) {
  if (options.inheritOutput) return;
  if (!child.stdout || !child.stderr) throw new Error("Owned command output requires readable pipes");
  if (options.output) options.output(child.stdout, child.stderr);
  else {
    child.stdout.pipe(options.mergeToStderr ? process.stderr : process.stdout, { end: false });
    child.stderr.pipe(process.stderr, { end: false });
  }
}
async function runWindowsOwnedChild(command, args, options) {
  options.owner?.beforeSpawn();
  let running;
  try {
    running = await spawnWindowsProcess(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdin: options.input !== void 0 ? "pipe" : options.inheritInput ? "inherit" : "ignore",
      output: options.inheritOutput ? "inherit" : "pipe",
      ...options.windowsVerbatimArguments === void 0 ? {} : { windowsVerbatimArguments: options.windowsVerbatimArguments },
      ...options.stopDescendantsOnExit === void 0 ? {} : { stopDescendantsOnExit: options.stopDescendantsOnExit },
      ...options.windowsAdmission === void 0 ? {} : { machineJobId: options.windowsAdmission.jobId },
      ...options.shareWindowsJob ? { shareJob: true } : {}
    });
  } catch (failure2) {
    try {
      options.owner?.spawned(void 0, false);
    } catch (cleanup) {
      throw combineFailures(failure2, cleanup, "Windows process preparation and ownership cleanup failed");
    }
    throw failure2;
  }
  const child = running.child;
  let failure;
  const reported = /* @__PURE__ */ new Set();
  const fail = (error) => {
    if (reported.has(error)) return;
    reported.add(error);
    failure = failure ? combineFailures(failure, error, "Windows command and cleanup failed") : error;
  };
  child.on("error", fail);
  child.stdin?.on("error", fail);
  let completed;
  let releaseInput;
  const cancelling = options.shutdown !== "drain";
  const cancel = () => {
    running.cancel();
  };
  try {
    try {
      completed = options.owner?.spawned(child.pid, false, true);
      connectOutput(child, options);
      if (cancelling) {
        options.signal.addEventListener("abort", cancel, { once: true });
        if (options.signal.aborted) cancel();
      }
      if (options.windowsAdmission) {
        await running.ready;
        if (!child.pid) throw new Error("The Windows job supervisor has no process ID");
        const stopped = new AbortController();
        void running.completion.then(() => {
          stopped.abort(new Error("The Windows job supervisor ended while awaiting machine admission"));
        });
        await options.windowsAdmission.wait(child.pid, AbortSignal.any([options.signal, stopped.signal]));
      }
      await running.admit();
      releaseInput = connectInput(child, options.input, fail, cancel);
    } catch (error) {
      fail(error instanceof Error ? error : new Error("Windows command setup failed", { cause: error }));
      child.stdout?.resume();
      child.stderr?.resume();
      cancel();
    }
    const outcome = await running.completion;
    if (outcome.error) fail(outcome.error);
    try {
      await releaseInput?.();
      releaseInput = void 0;
    } catch (error) {
      fail(error instanceof Error ? error : new Error("Windows command input cleanup failed", { cause: error }));
    }
    if (!outcome.jobEmpty) {
      try {
        options.owner?.markUncertain();
      } catch (error) {
        fail(error instanceof Error ? error : new Error("Cannot retain uncertain process ownership", { cause: error }));
      }
      fail(new Error(`Windows process termination is uncertain; preserving ${running.directory}`));
    } else {
      try {
        await running.dispose();
      } catch (error) {
        fail(error instanceof Error ? error : new Error("Windows process scratch cleanup failed", { cause: error }));
      }
      try {
        completed?.();
      } catch (error) {
        fail(error instanceof Error ? error : new Error("Windows process ownership cleanup failed", { cause: error }));
      }
    }
    return {
      pid: outcome.pid,
      status: outcome.status,
      signal: null,
      ...failure ? { error: failure } : {},
      ...!outcome.jobEmpty ? { descendantsActive: true } : {}
    };
  } finally {
    await releaseInput?.();
    options.signal.removeEventListener("abort", cancel);
  }
}
async function runOwnedChild(command, args, options) {
  options.signal.throwIfAborted();
  if (options.input !== void 0 && options.inheritInput)
    throw new Error("Child input must be supplied or inherited, not both");
  if (options.inheritOutput && options.output) throw new Error("Child output must be captured or inherited, not both");
  if (options.inheritProcessGroup && (options.owner || options.shutdown !== "drain" || options.stopDescendantsOnExit))
    throw new Error("Only a draining child without a separate owner can inherit its process group");
  if (options.inheritWindowsJob && (!(options.inheritWindowsJob instanceof InheritedWindowsJob) || process.platform !== "win32" || options.owner || options.stopDescendantsOnExit || options.windowsAdmission || options.shareWindowsJob))
    throw new Error("An inherited Windows job owns descendant processes and admission");
  const inherited = options.inheritWindowsJob !== void 0 || options.inheritProcessGroup === true;
  if (process.platform === "win32" && !options.inheritWindowsJob) {
    const input = typeof options.input === "string" ? void 0 : options.input;
    const waitForConnection = () => void 0;
    input?.on("error", waitForConnection);
    try {
      const first = await runWindowsOwnedChild(command, args, options);
      if (!(first.error instanceof WindowsSupervisorStartupLost) || options.signal.aborted) return first;
      const retry = await runWindowsOwnedChild(command, args, options);
      return retry.error ? { ...retry, error: combineFailures(first.error, retry.error, "Windows supervisor retry failed") } : retry;
    } finally {
      input?.off("error", waitForConnection);
    }
  }
  options.owner?.beforeSpawn();
  const cancelling = options.shutdown !== "drain";
  let child;
  try {
    const settings = {
      cwd: options.cwd,
      env: options.env,
      detached: !inherited,
      // CREATE_NO_WINDOW would detach compiler workers from their private UTF-8 console.
      windowsHide: options.env.WORKBENCH_NATIVE_UTF8_CONSOLE !== "1",
      windowsVerbatimArguments: options.windowsVerbatimArguments ?? false
    };
    const output = options.inheritOutput ? "inherit" : "pipe";
    child = options.input !== void 0 ? spawn(command, args, { ...settings, stdio: ["pipe", output, output] }) : spawn(command, args, { ...settings, stdio: [options.inheritInput ? "inherit" : "ignore", output, output] });
  } catch (error) {
    options.owner?.spawned(void 0, false);
    throw error;
  }
  let failure;
  let descendantsActive = false;
  const stop = (signal) => {
    if (child.pid === void 0) return;
    try {
      process.kill(inherited ? child.pid : -child.pid, signal);
    } catch (error) {
      if (error.code !== "ESRCH")
        failure ??= error instanceof Error ? error : new Error("Child termination failed", { cause: error });
    }
  };
  const timers = [];
  if (options.stopDescendantsOnExit)
    child.once("exit", () => {
      stop("SIGTERM");
      timers.push(
        setTimeout(() => {
          stop("SIGKILL");
        }, 2e3)
      );
    });
  let cancelEscalation;
  const abort = () => {
    stop("SIGINT");
    cancelEscalation ??= escalateChildTermination(stop);
  };
  child.on("error", (error) => {
    failure ??= error;
  });
  child.stdin?.on("error", (error) => {
    failure ??= error;
  });
  const closed = new Promise((resolve) => {
    child.once("close", (status, signal) => {
      resolve({ pid: child.pid ?? 0, status, signal });
    });
  });
  let completed;
  let releaseInput;
  try {
    completed = options.owner?.spawned(child.pid, true);
  } catch (error) {
    stop("SIGKILL");
    await closed;
    throw error;
  }
  try {
    try {
      connectOutput(child, options);
      if (child.pid !== void 0) options.onSpawn?.(child.pid);
    } catch (error) {
      failure = error instanceof Error ? error : new Error("Child output setup failed", { cause: error });
      child.stdout?.resume();
      child.stderr?.resume();
      stop("SIGKILL");
    }
    if (cancelling) {
      options.signal.addEventListener("abort", abort, { once: true });
      if (options.signal.aborted) abort();
    }
    releaseInput = connectInput(
      child,
      options.input,
      (error) => {
        failure ??= error;
      },
      () => {
        stop("SIGKILL");
      }
    );
    const outcome = await closed;
    await releaseInput?.();
    releaseInput = void 0;
    if (cancelling && options.signal.aborted) stop("SIGKILL");
    if (child.pid !== void 0 && !inherited) {
      const deadline = Date.now() + 5e3;
      for (; ; ) {
        try {
          process.kill(-child.pid, 0);
        } catch (error) {
          const code = error.code;
          if (code === "ESRCH") break;
          if (process.platform !== "darwin" || code !== "EPERM") throw error;
        }
        if (Date.now() >= deadline) {
          descendantsActive = true;
          failure ??= new Error("Child descendants remain active; preserving owned scratch");
          break;
        }
        await delay(10);
      }
    }
    try {
      if (!descendantsActive) completed?.();
    } catch (cause) {
      const ownership = cause instanceof Error ? cause : new Error("Child ownership update failed", { cause });
      failure = failure ? new AggregateError([failure, ownership], "Child execution and ownership update failed", { cause: failure }) : ownership;
    }
    return {
      ...outcome,
      ...failure ? { error: failure } : {},
      ...descendantsActive ? { descendantsActive: true } : {}
    };
  } finally {
    await releaseInput?.();
    options.signal.removeEventListener("abort", abort);
    cancelEscalation?.();
    for (const timer of timers) clearTimeout(timer);
  }
}
async function captureOwnedChild(command, args, options, limit = 1024 * 1024, forwardStderr) {
  const stdout = [], stderr = [];
  let bytes = 0;
  let overflow;
  const cancellation = new AbortController();
  const outcome = await runOwnedChild(command, args, {
    ...options,
    signal: AbortSignal.any([options.signal, cancellation.signal]),
    output: (out, err) => {
      if (forwardStderr) err.pipe(forwardStderr, { end: false });
      for (const [stream, chunks] of [
        [out, stdout],
        [err, stderr]
      ])
        stream.on("data", (chunk) => {
          if (overflow || forwardStderr && stream === err) return;
          bytes += chunk.length;
          if (bytes <= limit) chunks.push(chunk);
          else {
            overflow = new Error(`${command}: captured output exceeds ${String(limit)} bytes`);
            cancellation.abort(overflow);
          }
        });
    }
  });
  return {
    ...outcome,
    ...overflow ? { error: outcome.error ? combineFailures(overflow, outcome.error, overflow.message) : overflow } : {},
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8")
  };
}
export {
  ChildDrainUnconfirmed,
  captureOwnedChild,
  escalateChildTermination,
  processCancellation,
  runOwnedChild
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm93bmVkLWNoaWxkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3biwgdHlwZSBDaGlsZFByb2Nlc3NCeVN0ZGlvIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHR5cGUgeyBSZWFkYWJsZSwgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHNldFRpbWVvdXQgYXMgZGVsYXkgfSBmcm9tIFwibm9kZTp0aW1lcnMvcHJvbWlzZXNcIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NMb2NrIH0gZnJvbSBcIi4uL3N0b3JhZ2UvcHJvY2Vzcy1sb2NrLmpzXCI7XG5pbXBvcnQge1xuICBJbmhlcml0ZWRXaW5kb3dzSm9iLFxuICBzcGF3bldpbmRvd3NQcm9jZXNzLFxuICBXaW5kb3dzU3VwZXJ2aXNvclN0YXJ0dXBMb3N0LFxuICB0eXBlIFdpbmRvd3NQcm9jZXNzLFxufSBmcm9tIFwiLi93aW5kb3dzLXByb2Nlc3MubWpzXCI7XG5pbXBvcnQgeyBjb21iaW5lRmFpbHVyZXMgfSBmcm9tIFwiLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5cbnR5cGUgT3duZWRDaGlsZCA9IENoaWxkUHJvY2Vzc0J5U3RkaW88V3JpdGFibGUgfCBudWxsLCBSZWFkYWJsZSB8IG51bGwsIFJlYWRhYmxlIHwgbnVsbD47XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ2hpbGRPdXRjb21lIHtcbiAgcGlkOiBudW1iZXI7XG4gIHN0YXR1czogbnVtYmVyIHwgbnVsbDtcbiAgc2lnbmFsOiBOb2RlSlMuU2lnbmFscyB8IG51bGw7XG4gIGVycm9yPzogRXJyb3I7XG4gIGRlc2NlbmRhbnRzQWN0aXZlPzogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGNsYXNzIENoaWxkRHJhaW5VbmNvbmZpcm1lZCBleHRlbmRzIEVycm9yIHtcbiAgY29uc3RydWN0b3IoY29tbWFuZDogc3RyaW5nLCBjYXVzZT86IEVycm9yKSB7XG4gICAgc3VwZXIoYENhbm5vdCBjb25maXJtIHNodXRkb3duIG9mICR7Y29tbWFuZH07IHByZXNlcnZpbmcgb3duZWQgZmlsZXNgLCB7IGNhdXNlIH0pO1xuICB9XG59XG5leHBvcnQgaW50ZXJmYWNlIE93bmVkQ2hpbGRPcHRpb25zIHtcbiAgY3dkOiBzdHJpbmc7XG4gIGVudjogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIHNpZ25hbDogQWJvcnRTaWduYWw7XG4gIG93bmVyPzogUHJvY2Vzc0xvY2s7XG4gIGlucHV0Pzogc3RyaW5nIHwgUmVhZGFibGU7XG4gIGluaGVyaXRJbnB1dD86IGJvb2xlYW47XG4gIGluaGVyaXRPdXRwdXQ/OiBib29sZWFuO1xuICBtZXJnZVRvU3RkZXJyPzogYm9vbGVhbjtcbiAgc2h1dGRvd24/OiBcImNhbmNlbFwiIHwgXCJkcmFpblwiO1xuICBpbmhlcml0UHJvY2Vzc0dyb3VwPzogYm9vbGVhbjtcbiAgaW5oZXJpdFdpbmRvd3NKb2I/OiBJbmhlcml0ZWRXaW5kb3dzSm9iO1xuICBzaGFyZVdpbmRvd3NKb2I/OiB0cnVlO1xuICBzdG9wRGVzY2VuZGFudHNPbkV4aXQ/OiBib29sZWFuO1xuICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM/OiBib29sZWFuO1xuICB3aW5kb3dzQWRtaXNzaW9uPzoge1xuICAgIGpvYklkOiBzdHJpbmc7XG4gICAgd2FpdChwaWQ6IG51bWJlciwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8dm9pZD47XG4gIH07XG4gIG91dHB1dD86IChzdGRvdXQ6IFJlYWRhYmxlLCBzdGRlcnI6IFJlYWRhYmxlKSA9PiB2b2lkO1xuICBvblNwYXduPzogKHBpZDogbnVtYmVyKSA9PiB2b2lkO1xufVxuZXhwb3J0IGZ1bmN0aW9uIHByb2Nlc3NDYW5jZWxsYXRpb24oKSB7XG4gIGNvbnN0IGNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGludGVycnVwdCA9ICgpID0+IHtcbiAgICBjb250cm9sbGVyLmFib3J0KCk7XG4gIH07XG4gIHByb2Nlc3Mub24oXCJTSUdJTlRcIiwgaW50ZXJydXB0KTtcbiAgcHJvY2Vzcy5vbihcIlNJR1RFUk1cIiwgaW50ZXJydXB0KTtcbiAgcmV0dXJuIHtcbiAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxuICAgIGNsb3NlOiAoKSA9PiB7XG4gICAgICBwcm9jZXNzLm9mZihcIlNJR0lOVFwiLCBpbnRlcnJ1cHQpO1xuICAgICAgcHJvY2Vzcy5vZmYoXCJTSUdURVJNXCIsIGludGVycnVwdCk7XG4gICAgfSxcbiAgfTtcbn1cblxuLyoqIEVzY2FsYXRlIGEgZ3JhY2VmdWwgc2h1dGRvd24gdGhhdCBsZWF2ZXMgdGhlIGNoaWxkIGFsaXZlLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGVzY2FsYXRlQ2hpbGRUZXJtaW5hdGlvbihzdG9wOiAoc2lnbmFsOiBOb2RlSlMuU2lnbmFscykgPT4gdm9pZCk6ICgpID0+IHZvaWQge1xuICBjb25zdCB0ZXJtaW5hdGUgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICBzdG9wKFwiU0lHVEVSTVwiKTtcbiAgfSwgNV8wMDApO1xuICBjb25zdCBmb3JjZSA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICB9LCAxMF8wMDApO1xuICByZXR1cm4gKCkgPT4ge1xuICAgIGNsZWFyVGltZW91dCh0ZXJtaW5hdGUpO1xuICAgIGNsZWFyVGltZW91dChmb3JjZSk7XG4gIH07XG59XG5cbmZ1bmN0aW9uIGNvbm5lY3RJbnB1dChcbiAgY2hpbGQ6IE93bmVkQ2hpbGQsXG4gIGlucHV0OiBPd25lZENoaWxkT3B0aW9uc1tcImlucHV0XCJdLFxuICBmYWlsOiAoZXJyb3I6IEVycm9yKSA9PiB2b2lkLFxuICBzdG9wOiAoKSA9PiB2b2lkLFxuKTogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHR5cGVvZiBpbnB1dCA9PT0gXCJzdHJpbmdcIikge1xuICAgIGNoaWxkLnN0ZGluPy5lbmQoaW5wdXQpO1xuICAgIHJldHVybjtcbiAgfVxuICBpZiAoIWlucHV0KSByZXR1cm47XG4gIGNvbnN0IGZhaWxlZCA9IChlcnJvcjogRXJyb3IpID0+IHtcbiAgICBmYWlsKGVycm9yKTtcbiAgICBpZiAoY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgY2hpbGQuc2lnbmFsQ29kZSA9PT0gbnVsbCkgc3RvcCgpO1xuICB9O1xuICBpbnB1dC5vbmNlKFwiZXJyb3JcIiwgZmFpbGVkKTtcbiAgY2hpbGQuc3RkaW4/Lm9uY2UoXCJlcnJvclwiLCBmYWlsZWQpO1xuICBjb25zdCBjbG9zZWQgPSBmaW5pc2hlZChpbnB1dCwgeyBjbGVhbnVwOiB0cnVlLCByZWFkYWJsZTogdHJ1ZSwgd3JpdGFibGU6IGZhbHNlIH0pLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgIGlmICgoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlICE9PSBcIkVSUl9TVFJFQU1fUFJFTUFUVVJFX0NMT1NFXCIpXG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIGlucHV0IGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgfSk7XG4gIGlmIChpbnB1dC5lcnJvcmVkKSBmYWlsZWQoaW5wdXQuZXJyb3JlZCk7XG4gIGVsc2UgaWYgKGlucHV0LmRlc3Ryb3llZCkgY2hpbGQuc3RkaW4/LmVuZCgpO1xuICBlbHNlIGlmIChjaGlsZC5zdGRpbikgaW5wdXQucGlwZShjaGlsZC5zdGRpbik7XG4gIHJldHVybiBhc3luYyAoKSA9PiB7XG4gICAgaWYgKGNoaWxkLnN0ZGluKSBpbnB1dC51bnBpcGUoY2hpbGQuc3RkaW4pO1xuICAgIGlucHV0LmRlc3Ryb3koKTtcbiAgICBhd2FpdCBjbG9zZWQ7XG4gICAgaW5wdXQucmVtb3ZlTGlzdGVuZXIoXCJlcnJvclwiLCBmYWlsZWQpO1xuICAgIGNoaWxkLnN0ZGluPy5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWxlZCk7XG4gIH07XG59XG5mdW5jdGlvbiBjb25uZWN0T3V0cHV0KGNoaWxkOiBPd25lZENoaWxkLCBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyk6IHZvaWQge1xuICBpZiAob3B0aW9ucy5pbmhlcml0T3V0cHV0KSByZXR1cm47XG4gIGlmICghY2hpbGQuc3Rkb3V0IHx8ICFjaGlsZC5zdGRlcnIpIHRocm93IG5ldyBFcnJvcihcIk93bmVkIGNvbW1hbmQgb3V0cHV0IHJlcXVpcmVzIHJlYWRhYmxlIHBpcGVzXCIpO1xuICBpZiAob3B0aW9ucy5vdXRwdXQpIG9wdGlvbnMub3V0cHV0KGNoaWxkLnN0ZG91dCwgY2hpbGQuc3RkZXJyKTtcbiAgZWxzZSB7XG4gICAgY2hpbGQuc3Rkb3V0LnBpcGUob3B0aW9ucy5tZXJnZVRvU3RkZXJyID8gcHJvY2Vzcy5zdGRlcnIgOiBwcm9jZXNzLnN0ZG91dCwgeyBlbmQ6IGZhbHNlIH0pO1xuICAgIGNoaWxkLnN0ZGVyci5waXBlKHByb2Nlc3Muc3RkZXJyLCB7IGVuZDogZmFsc2UgfSk7XG4gIH1cbn1cblxuLyoqIFRoZSBzdXBlcnZpc29yIHJldGFpbnMgYSBqb2IgaGFuZGxlIHVudGlsIGFsbCBkZXNjZW5kYW50cyBhcmUgZ29uZTsgUElEIGV4aXQgaXMgbm90IGRyYWluYWdlIHByb29mLiAqL1xuYXN5bmMgZnVuY3Rpb24gcnVuV2luZG93c093bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zLFxuKTogUHJvbWlzZTxDaGlsZE91dGNvbWU+IHtcbiAgb3B0aW9ucy5vd25lcj8uYmVmb3JlU3Bhd24oKTtcbiAgbGV0IHJ1bm5pbmc6IFdpbmRvd3NQcm9jZXNzO1xuICB0cnkge1xuICAgIHJ1bm5pbmcgPSBhd2FpdCBzcGF3bldpbmRvd3NQcm9jZXNzKGNvbW1hbmQsIGFyZ3MsIHtcbiAgICAgIGN3ZDogb3B0aW9ucy5jd2QsXG4gICAgICBlbnY6IG9wdGlvbnMuZW52LFxuICAgICAgc3RkaW46IG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZCA/IFwicGlwZVwiIDogb3B0aW9ucy5pbmhlcml0SW5wdXQgPyBcImluaGVyaXRcIiA6IFwiaWdub3JlXCIsXG4gICAgICBvdXRwdXQ6IG9wdGlvbnMuaW5oZXJpdE91dHB1dCA/IFwiaW5oZXJpdFwiIDogXCJwaXBlXCIsXG4gICAgICAuLi4ob3B0aW9ucy53aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHMgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IHt9XG4gICAgICAgIDogeyB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM6IG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzIH0pLFxuICAgICAgLi4uKG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0ID09PSB1bmRlZmluZWQgPyB7fSA6IHsgc3RvcERlc2NlbmRhbnRzT25FeGl0OiBvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdCB9KSxcbiAgICAgIC4uLihvcHRpb25zLndpbmRvd3NBZG1pc3Npb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBtYWNoaW5lSm9iSWQ6IG9wdGlvbnMud2luZG93c0FkbWlzc2lvbi5qb2JJZCB9KSxcbiAgICAgIC4uLihvcHRpb25zLnNoYXJlV2luZG93c0pvYiA/IHsgc2hhcmVKb2I6IHRydWUgfSA6IHt9KSxcbiAgICB9KTtcbiAgfSBjYXRjaCAoZmFpbHVyZSkge1xuICAgIHRyeSB7XG4gICAgICBvcHRpb25zLm93bmVyPy5zcGF3bmVkKHVuZGVmaW5lZCwgZmFsc2UpO1xuICAgIH0gY2F0Y2ggKGNsZWFudXApIHtcbiAgICAgIHRocm93IGNvbWJpbmVGYWlsdXJlcyhmYWlsdXJlLCBjbGVhbnVwLCBcIldpbmRvd3MgcHJvY2VzcyBwcmVwYXJhdGlvbiBhbmQgb3duZXJzaGlwIGNsZWFudXAgZmFpbGVkXCIpO1xuICAgIH1cbiAgICB0aHJvdyBmYWlsdXJlO1xuICB9XG4gIGNvbnN0IGNoaWxkID0gcnVubmluZy5jaGlsZDtcbiAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICBjb25zdCByZXBvcnRlZCA9IG5ldyBTZXQ8RXJyb3I+KCk7XG4gIGNvbnN0IGZhaWwgPSAoZXJyb3I6IEVycm9yKSA9PiB7XG4gICAgaWYgKHJlcG9ydGVkLmhhcyhlcnJvcikpIHJldHVybjtcbiAgICByZXBvcnRlZC5hZGQoZXJyb3IpO1xuICAgIGZhaWx1cmUgPSBmYWlsdXJlID8gY29tYmluZUZhaWx1cmVzKGZhaWx1cmUsIGVycm9yLCBcIldpbmRvd3MgY29tbWFuZCBhbmQgY2xlYW51cCBmYWlsZWRcIikgOiBlcnJvcjtcbiAgfTtcbiAgY2hpbGQub24oXCJlcnJvclwiLCBmYWlsKTtcbiAgY2hpbGQuc3RkaW4/Lm9uKFwiZXJyb3JcIiwgZmFpbCk7XG4gIGxldCBjb21wbGV0ZWQ6ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgbGV0IHJlbGVhc2VJbnB1dDogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkO1xuICBjb25zdCBjYW5jZWxsaW5nID0gb3B0aW9ucy5zaHV0ZG93biAhPT0gXCJkcmFpblwiO1xuICBjb25zdCBjYW5jZWwgPSAoKSA9PiB7XG4gICAgcnVubmluZy5jYW5jZWwoKTtcbiAgfTtcbiAgdHJ5IHtcbiAgICB0cnkge1xuICAgICAgY29tcGxldGVkID0gb3B0aW9ucy5vd25lcj8uc3Bhd25lZChjaGlsZC5waWQsIGZhbHNlLCB0cnVlKTtcbiAgICAgIGNvbm5lY3RPdXRwdXQoY2hpbGQsIG9wdGlvbnMpO1xuICAgICAgaWYgKGNhbmNlbGxpbmcpIHtcbiAgICAgICAgb3B0aW9ucy5zaWduYWwuYWRkRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGNhbmNlbCwgeyBvbmNlOiB0cnVlIH0pO1xuICAgICAgICBpZiAob3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgY2FuY2VsKCk7XG4gICAgICB9XG4gICAgICBpZiAob3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uKSB7XG4gICAgICAgIGF3YWl0IHJ1bm5pbmcucmVhZHk7XG4gICAgICAgIGlmICghY2hpbGQucGlkKSB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgV2luZG93cyBqb2Igc3VwZXJ2aXNvciBoYXMgbm8gcHJvY2VzcyBJRFwiKTtcbiAgICAgICAgY29uc3Qgc3RvcHBlZCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgICAgICAgdm9pZCBydW5uaW5nLmNvbXBsZXRpb24udGhlbigoKSA9PiB7XG4gICAgICAgICAgc3RvcHBlZC5hYm9ydChuZXcgRXJyb3IoXCJUaGUgV2luZG93cyBqb2Igc3VwZXJ2aXNvciBlbmRlZCB3aGlsZSBhd2FpdGluZyBtYWNoaW5lIGFkbWlzc2lvblwiKSk7XG4gICAgICAgIH0pO1xuICAgICAgICBhd2FpdCBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24ud2FpdChjaGlsZC5waWQsIEFib3J0U2lnbmFsLmFueShbb3B0aW9ucy5zaWduYWwsIHN0b3BwZWQuc2lnbmFsXSkpO1xuICAgICAgfVxuICAgICAgYXdhaXQgcnVubmluZy5hZG1pdCgpO1xuICAgICAgcmVsZWFzZUlucHV0ID0gY29ubmVjdElucHV0KGNoaWxkLCBvcHRpb25zLmlucHV0LCBmYWlsLCBjYW5jZWwpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIldpbmRvd3MgY29tbWFuZCBzZXR1cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgY2hpbGQuc3Rkb3V0Py5yZXN1bWUoKTtcbiAgICAgIGNoaWxkLnN0ZGVycj8ucmVzdW1lKCk7XG4gICAgICBjYW5jZWwoKTtcbiAgICB9XG4gICAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1bm5pbmcuY29tcGxldGlvbjtcbiAgICBpZiAob3V0Y29tZS5lcnJvcikgZmFpbChvdXRjb21lLmVycm9yKTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICAgIHJlbGVhc2VJbnB1dCA9IHVuZGVmaW5lZDtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIGNvbW1hbmQgaW5wdXQgY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgIH1cbiAgICBpZiAoIW91dGNvbWUuam9iRW1wdHkpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIG9wdGlvbnMub3duZXI/Lm1hcmtVbmNlcnRhaW4oKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2Fubm90IHJldGFpbiB1bmNlcnRhaW4gcHJvY2VzcyBvd25lcnNoaXBcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgfVxuICAgICAgZmFpbChuZXcgRXJyb3IoYFdpbmRvd3MgcHJvY2VzcyB0ZXJtaW5hdGlvbiBpcyB1bmNlcnRhaW47IHByZXNlcnZpbmcgJHtydW5uaW5nLmRpcmVjdG9yeX1gKSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bm5pbmcuZGlzcG9zZSgpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIHByb2Nlc3Mgc2NyYXRjaCBjbGVhbnVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICB9XG4gICAgICB0cnkge1xuICAgICAgICBjb21wbGV0ZWQ/LigpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIHByb2Nlc3Mgb3duZXJzaGlwIGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIHBpZDogb3V0Y29tZS5waWQsXG4gICAgICBzdGF0dXM6IG91dGNvbWUuc3RhdHVzLFxuICAgICAgc2lnbmFsOiBudWxsLFxuICAgICAgLi4uKGZhaWx1cmUgPyB7IGVycm9yOiBmYWlsdXJlIH0gOiB7fSksXG4gICAgICAuLi4oIW91dGNvbWUuam9iRW1wdHkgPyB7IGRlc2NlbmRhbnRzQWN0aXZlOiB0cnVlIH0gOiB7fSksXG4gICAgfTtcbiAgfSBmaW5hbGx5IHtcbiAgICBhd2FpdCByZWxlYXNlSW5wdXQ/LigpO1xuICAgIG9wdGlvbnMuc2lnbmFsLnJlbW92ZUV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYW5jZWwpO1xuICB9XG59XG5cbi8qKiBPd24gdGhlIGNvbXBsZXRlIGNoaWxkIGdyb3VwIHRocm91Z2ggY2FuY2VsbGF0aW9uIGFuZCByZWFwaW5nLCBiZWZvcmUgaXRzIHNjcmF0Y2ggZGF0YSBjYW4gYmUgcmVsZWFzZWQuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuT3duZWRDaGlsZChcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiBzdHJpbmdbXSxcbiAgb3B0aW9uczogT3duZWRDaGlsZE9wdGlvbnMsXG4pOiBQcm9taXNlPENoaWxkT3V0Y29tZT4ge1xuICBvcHRpb25zLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICBpZiAob3B0aW9ucy5pbnB1dCAhPT0gdW5kZWZpbmVkICYmIG9wdGlvbnMuaW5oZXJpdElucHV0KVxuICAgIHRocm93IG5ldyBFcnJvcihcIkNoaWxkIGlucHV0IG11c3QgYmUgc3VwcGxpZWQgb3IgaW5oZXJpdGVkLCBub3QgYm90aFwiKTtcbiAgaWYgKG9wdGlvbnMuaW5oZXJpdE91dHB1dCAmJiBvcHRpb25zLm91dHB1dCkgdGhyb3cgbmV3IEVycm9yKFwiQ2hpbGQgb3V0cHV0IG11c3QgYmUgY2FwdHVyZWQgb3IgaW5oZXJpdGVkLCBub3QgYm90aFwiKTtcbiAgaWYgKG9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCAmJiAob3B0aW9ucy5vd25lciB8fCBvcHRpb25zLnNodXRkb3duICE9PSBcImRyYWluXCIgfHwgb3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQpKVxuICAgIHRocm93IG5ldyBFcnJvcihcIk9ubHkgYSBkcmFpbmluZyBjaGlsZCB3aXRob3V0IGEgc2VwYXJhdGUgb3duZXIgY2FuIGluaGVyaXQgaXRzIHByb2Nlc3MgZ3JvdXBcIik7XG4gIGlmIChcbiAgICBvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iICYmXG4gICAgKCEob3B0aW9ucy5pbmhlcml0V2luZG93c0pvYiBpbnN0YW5jZW9mIEluaGVyaXRlZFdpbmRvd3NKb2IpIHx8XG4gICAgICBwcm9jZXNzLnBsYXRmb3JtICE9PSBcIndpbjMyXCIgfHxcbiAgICAgIG9wdGlvbnMub3duZXIgfHxcbiAgICAgIG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0IHx8XG4gICAgICBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24gfHxcbiAgICAgIG9wdGlvbnMuc2hhcmVXaW5kb3dzSm9iKVxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQW4gaW5oZXJpdGVkIFdpbmRvd3Mgam9iIG93bnMgZGVzY2VuZGFudCBwcm9jZXNzZXMgYW5kIGFkbWlzc2lvblwiKTtcbiAgY29uc3QgaW5oZXJpdGVkID0gb3B0aW9ucy5pbmhlcml0V2luZG93c0pvYiAhPT0gdW5kZWZpbmVkIHx8IG9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCA9PT0gdHJ1ZTtcbiAgaWYgKHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiAhb3B0aW9ucy5pbmhlcml0V2luZG93c0pvYikge1xuICAgIGNvbnN0IGlucHV0ID0gdHlwZW9mIG9wdGlvbnMuaW5wdXQgPT09IFwic3RyaW5nXCIgPyB1bmRlZmluZWQgOiBvcHRpb25zLmlucHV0O1xuICAgIC8vIFRoZSBzdXBlcnZpc29yIHN0YXJ0cyBhc3luY2hyb25vdXNseS4gVGhlIGNhbGxlciBtYXkgZGVzdHJveSB0aGUgc3RyZWFtIGJlZm9yZSBpdCBjb25uZWN0cy5cbiAgICBjb25zdCB3YWl0Rm9yQ29ubmVjdGlvbiA9ICgpID0+IHVuZGVmaW5lZDtcbiAgICBpbnB1dD8ub24oXCJlcnJvclwiLCB3YWl0Rm9yQ29ubmVjdGlvbik7XG4gICAgdHJ5IHtcbiAgICAgIGNvbnN0IGZpcnN0ID0gYXdhaXQgcnVuV2luZG93c093bmVkQ2hpbGQoY29tbWFuZCwgYXJncywgb3B0aW9ucyk7XG4gICAgICBpZiAoIShmaXJzdC5lcnJvciBpbnN0YW5jZW9mIFdpbmRvd3NTdXBlcnZpc29yU3RhcnR1cExvc3QpIHx8IG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIHJldHVybiBmaXJzdDtcbiAgICAgIC8vIFRoZSBzdXBlcnZpc29yIGNsb3NlZCBiZWZvcmUgdGhlIHRhcmdldCB3YXMgYWRtaXR0ZWQuIEl0cyBzY3JhdGNoIGFuZCBvd25lcnNoaXAgaGF2ZSBiZWVuIHJlbGVhc2VkLlxuICAgICAgY29uc3QgcmV0cnkgPSBhd2FpdCBydW5XaW5kb3dzT3duZWRDaGlsZChjb21tYW5kLCBhcmdzLCBvcHRpb25zKTtcbiAgICAgIHJldHVybiByZXRyeS5lcnJvclxuICAgICAgICA/IHsgLi4ucmV0cnksIGVycm9yOiBjb21iaW5lRmFpbHVyZXMoZmlyc3QuZXJyb3IsIHJldHJ5LmVycm9yLCBcIldpbmRvd3Mgc3VwZXJ2aXNvciByZXRyeSBmYWlsZWRcIikgfVxuICAgICAgICA6IHJldHJ5O1xuICAgIH0gZmluYWxseSB7XG4gICAgICBpbnB1dD8ub2ZmKFwiZXJyb3JcIiwgd2FpdEZvckNvbm5lY3Rpb24pO1xuICAgIH1cbiAgfVxuICBvcHRpb25zLm93bmVyPy5iZWZvcmVTcGF3bigpO1xuICBjb25zdCBjYW5jZWxsaW5nID0gb3B0aW9ucy5zaHV0ZG93biAhPT0gXCJkcmFpblwiO1xuICBsZXQgY2hpbGQ6IE93bmVkQ2hpbGQ7XG4gIHRyeSB7XG4gICAgY29uc3Qgc2V0dGluZ3MgPSB7XG4gICAgICBjd2Q6IG9wdGlvbnMuY3dkLFxuICAgICAgZW52OiBvcHRpb25zLmVudixcbiAgICAgIGRldGFjaGVkOiAhaW5oZXJpdGVkLFxuICAgICAgLy8gQ1JFQVRFX05PX1dJTkRPVyB3b3VsZCBkZXRhY2ggY29tcGlsZXIgd29ya2VycyBmcm9tIHRoZWlyIHByaXZhdGUgVVRGLTggY29uc29sZS5cbiAgICAgIHdpbmRvd3NIaWRlOiBvcHRpb25zLmVudi5XT1JLQkVOQ0hfTkFUSVZFX1VURjhfQ09OU09MRSAhPT0gXCIxXCIsXG4gICAgICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM6IG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzID8/IGZhbHNlLFxuICAgIH07XG4gICAgY29uc3Qgb3V0cHV0ID0gb3B0aW9ucy5pbmhlcml0T3V0cHV0ID8gXCJpbmhlcml0XCIgOiBcInBpcGVcIjtcbiAgICBjaGlsZCA9XG4gICAgICBvcHRpb25zLmlucHV0ICE9PSB1bmRlZmluZWRcbiAgICAgICAgPyBzcGF3bihjb21tYW5kLCBhcmdzLCB7IC4uLnNldHRpbmdzLCBzdGRpbzogW1wicGlwZVwiLCBvdXRwdXQsIG91dHB1dF0gfSlcbiAgICAgICAgOiBzcGF3bihjb21tYW5kLCBhcmdzLCB7IC4uLnNldHRpbmdzLCBzdGRpbzogW29wdGlvbnMuaW5oZXJpdElucHV0ID8gXCJpbmhlcml0XCIgOiBcImlnbm9yZVwiLCBvdXRwdXQsIG91dHB1dF0gfSk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgb3B0aW9ucy5vd25lcj8uc3Bhd25lZCh1bmRlZmluZWQsIGZhbHNlKTtcbiAgICB0aHJvdyBlcnJvcjtcbiAgfVxuICBsZXQgZmFpbHVyZTogRXJyb3IgfCB1bmRlZmluZWQ7XG4gIGxldCBkZXNjZW5kYW50c0FjdGl2ZSA9IGZhbHNlO1xuICBjb25zdCBzdG9wID0gKHNpZ25hbDogTm9kZUpTLlNpZ25hbHMpID0+IHtcbiAgICBpZiAoY2hpbGQucGlkID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgcHJvY2Vzcy5raWxsKGluaGVyaXRlZCA/IGNoaWxkLnBpZCA6IC1jaGlsZC5waWQsIHNpZ25hbCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGlmICgoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlICE9PSBcIkVTUkNIXCIpXG4gICAgICAgIGZhaWx1cmUgPz89IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIHRlcm1pbmF0aW9uIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KTtcbiAgICB9XG4gIH07XG4gIGNvbnN0IHRpbWVyczogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD5bXSA9IFtdO1xuICBpZiAob3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQpXG4gICAgY2hpbGQub25jZShcImV4aXRcIiwgKCkgPT4ge1xuICAgICAgc3RvcChcIlNJR1RFUk1cIik7XG4gICAgICB0aW1lcnMucHVzaChcbiAgICAgICAgc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgICAgIH0sIDIwMDApLFxuICAgICAgKTtcbiAgICB9KTtcbiAgbGV0IGNhbmNlbEVzY2FsYXRpb246ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgY29uc3QgYWJvcnQgPSAoKSA9PiB7XG4gICAgc3RvcChcIlNJR0lOVFwiKTtcbiAgICBjYW5jZWxFc2NhbGF0aW9uID8/PSBlc2NhbGF0ZUNoaWxkVGVybWluYXRpb24oc3RvcCk7XG4gIH07XG4gIGNoaWxkLm9uKFwiZXJyb3JcIiwgKGVycm9yKSA9PiB7XG4gICAgZmFpbHVyZSA/Pz0gZXJyb3I7XG4gIH0pO1xuICBjaGlsZC5zdGRpbj8ub24oXCJlcnJvclwiLCAoZXJyb3IpID0+IHtcbiAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgfSk7XG4gIGNvbnN0IGNsb3NlZCA9IG5ldyBQcm9taXNlPENoaWxkT3V0Y29tZT4oKHJlc29sdmUpID0+IHtcbiAgICBjaGlsZC5vbmNlKFwiY2xvc2VcIiwgKHN0YXR1cywgc2lnbmFsKSA9PiB7XG4gICAgICByZXNvbHZlKHsgcGlkOiBjaGlsZC5waWQgPz8gMCwgc3RhdHVzLCBzaWduYWwgfSk7XG4gICAgfSk7XG4gIH0pO1xuICBsZXQgY29tcGxldGVkOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gIGxldCByZWxlYXNlSW5wdXQ6ICgoKSA9PiBQcm9taXNlPHZvaWQ+KSB8IHVuZGVmaW5lZDtcbiAgdHJ5IHtcbiAgICBjb21wbGV0ZWQgPSBvcHRpb25zLm93bmVyPy5zcGF3bmVkKGNoaWxkLnBpZCwgdHJ1ZSk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgYXdhaXQgY2xvc2VkO1xuICAgIHRocm93IGVycm9yO1xuICB9XG4gIHRyeSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbm5lY3RPdXRwdXQoY2hpbGQsIG9wdGlvbnMpO1xuICAgICAgaWYgKGNoaWxkLnBpZCAhPT0gdW5kZWZpbmVkKSBvcHRpb25zLm9uU3Bhd24/LihjaGlsZC5waWQpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsdXJlID0gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgb3V0cHV0IHNldHVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KTtcbiAgICAgIGNoaWxkLnN0ZG91dD8ucmVzdW1lKCk7XG4gICAgICBjaGlsZC5zdGRlcnI/LnJlc3VtZSgpO1xuICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgfVxuICAgIGlmIChjYW5jZWxsaW5nKSB7XG4gICAgICBvcHRpb25zLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgYWJvcnQsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICAgIGlmIChvcHRpb25zLnNpZ25hbC5hYm9ydGVkKSBhYm9ydCgpO1xuICAgIH1cbiAgICByZWxlYXNlSW5wdXQgPSBjb25uZWN0SW5wdXQoXG4gICAgICBjaGlsZCxcbiAgICAgIG9wdGlvbnMuaW5wdXQsXG4gICAgICAoZXJyb3IpID0+IHtcbiAgICAgICAgZmFpbHVyZSA/Pz0gZXJyb3I7XG4gICAgICB9LFxuICAgICAgKCkgPT4ge1xuICAgICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICAgIH0sXG4gICAgKTtcbiAgICBjb25zdCBvdXRjb21lID0gYXdhaXQgY2xvc2VkO1xuICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgcmVsZWFzZUlucHV0ID0gdW5kZWZpbmVkO1xuICAgIGlmIChjYW5jZWxsaW5nICYmIG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgIGlmIChjaGlsZC5waWQgIT09IHVuZGVmaW5lZCAmJiAhaW5oZXJpdGVkKSB7XG4gICAgICBjb25zdCBkZWFkbGluZSA9IERhdGUubm93KCkgKyA1MDAwO1xuICAgICAgZm9yICg7Oykge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIHByb2Nlc3Mua2lsbCgtY2hpbGQucGlkLCAwKTtcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICBjb25zdCBjb2RlID0gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZTtcbiAgICAgICAgICBpZiAoY29kZSA9PT0gXCJFU1JDSFwiKSBicmVhaztcbiAgICAgICAgICAvLyBEYXJ3aW4gY2FuIHJlcG9ydCBFUEVSTSB3aGlsZSBhIHRlcm1pbmF0ZWQgcHJvY2VzcyBncm91cCBpcyBiZWluZyByZWFwZWQuXG4gICAgICAgICAgLy8gS2VlcCBvd25lcnNoaXAgdW50aWwgYWJzZW5jZSBpcyBjb25maXJtZWQsIGluY2x1ZGluZyBvbiBjYW5jZWxsYXRpb24uXG4gICAgICAgICAgaWYgKHByb2Nlc3MucGxhdGZvcm0gIT09IFwiZGFyd2luXCIgfHwgY29kZSAhPT0gXCJFUEVSTVwiKSB0aHJvdyBlcnJvcjtcbiAgICAgICAgfVxuICAgICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkge1xuICAgICAgICAgIGRlc2NlbmRhbnRzQWN0aXZlID0gdHJ1ZTtcbiAgICAgICAgICBmYWlsdXJlID8/PSBuZXcgRXJyb3IoXCJDaGlsZCBkZXNjZW5kYW50cyByZW1haW4gYWN0aXZlOyBwcmVzZXJ2aW5nIG93bmVkIHNjcmF0Y2hcIik7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgICAgYXdhaXQgZGVsYXkoMTApO1xuICAgICAgfVxuICAgIH1cbiAgICB0cnkge1xuICAgICAgaWYgKCFkZXNjZW5kYW50c0FjdGl2ZSkgY29tcGxldGVkPy4oKTtcbiAgICB9IGNhdGNoIChjYXVzZSkge1xuICAgICAgY29uc3Qgb3duZXJzaGlwID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlIDogbmV3IEVycm9yKFwiQ2hpbGQgb3duZXJzaGlwIHVwZGF0ZSBmYWlsZWRcIiwgeyBjYXVzZSB9KTtcbiAgICAgIGZhaWx1cmUgPSBmYWlsdXJlXG4gICAgICAgID8gbmV3IEFnZ3JlZ2F0ZUVycm9yKFtmYWlsdXJlLCBvd25lcnNoaXBdLCBcIkNoaWxkIGV4ZWN1dGlvbiBhbmQgb3duZXJzaGlwIHVwZGF0ZSBmYWlsZWRcIiwgeyBjYXVzZTogZmFpbHVyZSB9KVxuICAgICAgICA6IG93bmVyc2hpcDtcbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIC4uLm91dGNvbWUsXG4gICAgICAuLi4oZmFpbHVyZSA/IHsgZXJyb3I6IGZhaWx1cmUgfSA6IHt9KSxcbiAgICAgIC4uLihkZXNjZW5kYW50c0FjdGl2ZSA/IHsgZGVzY2VuZGFudHNBY3RpdmU6IHRydWUgfSA6IHt9KSxcbiAgICB9O1xuICB9IGZpbmFsbHkge1xuICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgb3B0aW9ucy5zaWduYWwucmVtb3ZlRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGFib3J0KTtcbiAgICBjYW5jZWxFc2NhbGF0aW9uPy4oKTtcbiAgICBmb3IgKGNvbnN0IHRpbWVyIG9mIHRpbWVycykgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgfVxufVxuXG4vKiogQ2FwdHVyZSBvbmx5IHNtYWxsIHByb3RvY29sL3F1ZXJ5IG91dHB1dC4gRWZmZWN0ZnVsIHZlcmJvc2UgY29tbWFuZHMgc2hvdWxkIHJldGFpbiBzdHJlYW1lZCBsb2dzIGluc3RlYWQuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2FwdHVyZU93bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE9taXQ8T3duZWRDaGlsZE9wdGlvbnMsIFwib3V0cHV0XCIgfCBcImluaGVyaXRPdXRwdXRcIj4sXG4gIGxpbWl0ID0gMTAyNCAqIDEwMjQsXG4gIGZvcndhcmRTdGRlcnI/OiBXcml0YWJsZSxcbikge1xuICBjb25zdCBzdGRvdXQ6IEJ1ZmZlcltdID0gW10sXG4gICAgc3RkZXJyOiBCdWZmZXJbXSA9IFtdO1xuICBsZXQgYnl0ZXMgPSAwO1xuICBsZXQgb3ZlcmZsb3c6IEVycm9yIHwgdW5kZWZpbmVkO1xuICBjb25zdCBjYW5jZWxsYXRpb24gPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Pd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIHtcbiAgICAuLi5vcHRpb25zLFxuICAgIHNpZ25hbDogQWJvcnRTaWduYWwuYW55KFtvcHRpb25zLnNpZ25hbCwgY2FuY2VsbGF0aW9uLnNpZ25hbF0pLFxuICAgIG91dHB1dDogKG91dCwgZXJyKSA9PiB7XG4gICAgICBpZiAoZm9yd2FyZFN0ZGVycikgZXJyLnBpcGUoZm9yd2FyZFN0ZGVyciwgeyBlbmQ6IGZhbHNlIH0pO1xuICAgICAgZm9yIChjb25zdCBbc3RyZWFtLCBjaHVua3NdIG9mIFtcbiAgICAgICAgW291dCwgc3Rkb3V0XSxcbiAgICAgICAgW2Vyciwgc3RkZXJyXSxcbiAgICAgIF0gYXMgY29uc3QpXG4gICAgICAgIHN0cmVhbS5vbihcImRhdGFcIiwgKGNodW5rOiBCdWZmZXIpID0+IHtcbiAgICAgICAgICBpZiAob3ZlcmZsb3cgfHwgKGZvcndhcmRTdGRlcnIgJiYgc3RyZWFtID09PSBlcnIpKSByZXR1cm47XG4gICAgICAgICAgYnl0ZXMgKz0gY2h1bmsubGVuZ3RoO1xuICAgICAgICAgIGlmIChieXRlcyA8PSBsaW1pdCkgY2h1bmtzLnB1c2goY2h1bmspO1xuICAgICAgICAgIGVsc2Uge1xuICAgICAgICAgICAgb3ZlcmZsb3cgPSBuZXcgRXJyb3IoYCR7Y29tbWFuZH06IGNhcHR1cmVkIG91dHB1dCBleGNlZWRzICR7U3RyaW5nKGxpbWl0KX0gYnl0ZXNgKTtcbiAgICAgICAgICAgIGNhbmNlbGxhdGlvbi5hYm9ydChvdmVyZmxvdyk7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICB9LFxuICB9KTtcbiAgcmV0dXJuIHtcbiAgICAuLi5vdXRjb21lLFxuICAgIC4uLihvdmVyZmxvd1xuICAgICAgPyB7IGVycm9yOiBvdXRjb21lLmVycm9yID8gY29tYmluZUZhaWx1cmVzKG92ZXJmbG93LCBvdXRjb21lLmVycm9yLCBvdmVyZmxvdy5tZXNzYWdlKSA6IG92ZXJmbG93IH1cbiAgICAgIDoge30pLFxuICAgIHN0ZG91dDogQnVmZmVyLmNvbmNhdChzdGRvdXQpLnRvU3RyaW5nKFwidXRmOFwiKSxcbiAgICBzdGRlcnI6IEJ1ZmZlci5jb25jYXQoc3RkZXJyKS50b1N0cmluZyhcInV0ZjhcIiksXG4gIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLGFBQXVDO0FBRWhELFNBQVMsY0FBYyxhQUFhO0FBQ3BDLFNBQVMsZ0JBQWdCO0FBRXpCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FFSztBQUNQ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
