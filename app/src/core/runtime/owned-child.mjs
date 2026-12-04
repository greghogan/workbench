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
async function withProcessCancellation(run) {
  const owner = processCancellation();
  try {
    return await run(owner.signal);
  } finally {
    owner.close();
  }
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
  runOwnedChild,
  withProcessCancellation
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm93bmVkLWNoaWxkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3biwgdHlwZSBDaGlsZFByb2Nlc3NCeVN0ZGlvIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHR5cGUgeyBSZWFkYWJsZSwgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHNldFRpbWVvdXQgYXMgZGVsYXkgfSBmcm9tIFwibm9kZTp0aW1lcnMvcHJvbWlzZXNcIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NMb2NrIH0gZnJvbSBcIi4uL3N0b3JhZ2UvcHJvY2Vzcy1sb2NrLmpzXCI7XG5pbXBvcnQge1xuICBJbmhlcml0ZWRXaW5kb3dzSm9iLFxuICBzcGF3bldpbmRvd3NQcm9jZXNzLFxuICBXaW5kb3dzU3VwZXJ2aXNvclN0YXJ0dXBMb3N0LFxuICB0eXBlIFdpbmRvd3NQcm9jZXNzLFxufSBmcm9tIFwiLi93aW5kb3dzLXByb2Nlc3MubWpzXCI7XG5pbXBvcnQgeyBjb21iaW5lRmFpbHVyZXMgfSBmcm9tIFwiLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5cbnR5cGUgT3duZWRDaGlsZCA9IENoaWxkUHJvY2Vzc0J5U3RkaW88V3JpdGFibGUgfCBudWxsLCBSZWFkYWJsZSB8IG51bGwsIFJlYWRhYmxlIHwgbnVsbD47XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ2hpbGRPdXRjb21lIHtcbiAgcGlkOiBudW1iZXI7XG4gIHN0YXR1czogbnVtYmVyIHwgbnVsbDtcbiAgc2lnbmFsOiBOb2RlSlMuU2lnbmFscyB8IG51bGw7XG4gIGVycm9yPzogRXJyb3I7XG4gIGRlc2NlbmRhbnRzQWN0aXZlPzogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGNsYXNzIENoaWxkRHJhaW5VbmNvbmZpcm1lZCBleHRlbmRzIEVycm9yIHtcbiAgY29uc3RydWN0b3IoY29tbWFuZDogc3RyaW5nLCBjYXVzZT86IEVycm9yKSB7XG4gICAgc3VwZXIoYENhbm5vdCBjb25maXJtIHNodXRkb3duIG9mICR7Y29tbWFuZH07IHByZXNlcnZpbmcgb3duZWQgZmlsZXNgLCB7IGNhdXNlIH0pO1xuICB9XG59XG5leHBvcnQgaW50ZXJmYWNlIE93bmVkQ2hpbGRPcHRpb25zIHtcbiAgY3dkOiBzdHJpbmc7XG4gIGVudjogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIHNpZ25hbDogQWJvcnRTaWduYWw7XG4gIG93bmVyPzogUHJvY2Vzc0xvY2s7XG4gIGlucHV0Pzogc3RyaW5nIHwgUmVhZGFibGU7XG4gIGluaGVyaXRJbnB1dD86IGJvb2xlYW47XG4gIGluaGVyaXRPdXRwdXQ/OiBib29sZWFuO1xuICBtZXJnZVRvU3RkZXJyPzogYm9vbGVhbjtcbiAgc2h1dGRvd24/OiBcImNhbmNlbFwiIHwgXCJkcmFpblwiO1xuICBpbmhlcml0UHJvY2Vzc0dyb3VwPzogYm9vbGVhbjtcbiAgaW5oZXJpdFdpbmRvd3NKb2I/OiBJbmhlcml0ZWRXaW5kb3dzSm9iO1xuICBzaGFyZVdpbmRvd3NKb2I/OiB0cnVlO1xuICBzdG9wRGVzY2VuZGFudHNPbkV4aXQ/OiBib29sZWFuO1xuICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM/OiBib29sZWFuO1xuICB3aW5kb3dzQWRtaXNzaW9uPzoge1xuICAgIGpvYklkOiBzdHJpbmc7XG4gICAgd2FpdChwaWQ6IG51bWJlciwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8dm9pZD47XG4gIH07XG4gIG91dHB1dD86IChzdGRvdXQ6IFJlYWRhYmxlLCBzdGRlcnI6IFJlYWRhYmxlKSA9PiB2b2lkO1xuICBvblNwYXduPzogKHBpZDogbnVtYmVyKSA9PiB2b2lkO1xufVxuZXhwb3J0IGZ1bmN0aW9uIHByb2Nlc3NDYW5jZWxsYXRpb24oKSB7XG4gIGNvbnN0IGNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGludGVycnVwdCA9ICgpID0+IHtcbiAgICBjb250cm9sbGVyLmFib3J0KCk7XG4gIH07XG4gIHByb2Nlc3Mub24oXCJTSUdJTlRcIiwgaW50ZXJydXB0KTtcbiAgcHJvY2Vzcy5vbihcIlNJR1RFUk1cIiwgaW50ZXJydXB0KTtcbiAgcmV0dXJuIHtcbiAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxuICAgIGNsb3NlOiAoKSA9PiB7XG4gICAgICBwcm9jZXNzLm9mZihcIlNJR0lOVFwiLCBpbnRlcnJ1cHQpO1xuICAgICAgcHJvY2Vzcy5vZmYoXCJTSUdURVJNXCIsIGludGVycnVwdCk7XG4gICAgfSxcbiAgfTtcbn1cblxuLyoqIE93biB0aGUgcHJvY2VzcyBsaXN0ZW5lcnMgb25seSBmb3IgdGhlIG91dGVybW9zdCBjb21tYW5kLiBOZXN0ZWQgb3BlcmF0aW9ucyB0YWtlIGl0cyBzaWduYWwuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gd2l0aFByb2Nlc3NDYW5jZWxsYXRpb248VD4ocnVuOiAoc2lnbmFsOiBBYm9ydFNpZ25hbCkgPT4gUHJvbWlzZTxUPik6IFByb21pc2U8VD4ge1xuICBjb25zdCBvd25lciA9IHByb2Nlc3NDYW5jZWxsYXRpb24oKTtcbiAgdHJ5IHtcbiAgICByZXR1cm4gYXdhaXQgcnVuKG93bmVyLnNpZ25hbCk7XG4gIH0gZmluYWxseSB7XG4gICAgb3duZXIuY2xvc2UoKTtcbiAgfVxufVxuXG4vKiogRXNjYWxhdGUgYSBncmFjZWZ1bCBzaHV0ZG93biB0aGF0IGxlYXZlcyB0aGUgY2hpbGQgYWxpdmUuICovXG5leHBvcnQgZnVuY3Rpb24gZXNjYWxhdGVDaGlsZFRlcm1pbmF0aW9uKHN0b3A6IChzaWduYWw6IE5vZGVKUy5TaWduYWxzKSA9PiB2b2lkKTogKCkgPT4gdm9pZCB7XG4gIGNvbnN0IHRlcm1pbmF0ZSA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgIHN0b3AoXCJTSUdURVJNXCIpO1xuICB9LCA1XzAwMCk7XG4gIGNvbnN0IGZvcmNlID0gc2V0VGltZW91dCgoKSA9PiB7XG4gICAgc3RvcChcIlNJR0tJTExcIik7XG4gIH0sIDEwXzAwMCk7XG4gIHJldHVybiAoKSA9PiB7XG4gICAgY2xlYXJUaW1lb3V0KHRlcm1pbmF0ZSk7XG4gICAgY2xlYXJUaW1lb3V0KGZvcmNlKTtcbiAgfTtcbn1cblxuZnVuY3Rpb24gY29ubmVjdElucHV0KFxuICBjaGlsZDogT3duZWRDaGlsZCxcbiAgaW5wdXQ6IE93bmVkQ2hpbGRPcHRpb25zW1wiaW5wdXRcIl0sXG4gIGZhaWw6IChlcnJvcjogRXJyb3IpID0+IHZvaWQsXG4gIHN0b3A6ICgpID0+IHZvaWQsXG4pOiAoKCkgPT4gUHJvbWlzZTx2b2lkPikgfCB1bmRlZmluZWQge1xuICBpZiAodHlwZW9mIGlucHV0ID09PSBcInN0cmluZ1wiKSB7XG4gICAgY2hpbGQuc3RkaW4/LmVuZChpbnB1dCk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGlmICghaW5wdXQpIHJldHVybjtcbiAgY29uc3QgZmFpbGVkID0gKGVycm9yOiBFcnJvcikgPT4ge1xuICAgIGZhaWwoZXJyb3IpO1xuICAgIGlmIChjaGlsZC5leGl0Q29kZSA9PT0gbnVsbCAmJiBjaGlsZC5zaWduYWxDb2RlID09PSBudWxsKSBzdG9wKCk7XG4gIH07XG4gIGlucHV0Lm9uY2UoXCJlcnJvclwiLCBmYWlsZWQpO1xuICBjaGlsZC5zdGRpbj8ub25jZShcImVycm9yXCIsIGZhaWxlZCk7XG4gIGNvbnN0IGNsb3NlZCA9IGZpbmlzaGVkKGlucHV0LCB7IGNsZWFudXA6IHRydWUsIHJlYWRhYmxlOiB0cnVlLCB3cml0YWJsZTogZmFsc2UgfSkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgaWYgKChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgIT09IFwiRVJSX1NUUkVBTV9QUkVNQVRVUkVfQ0xPU0VcIilcbiAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgaW5wdXQgY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICB9KTtcbiAgaWYgKGlucHV0LmVycm9yZWQpIGZhaWxlZChpbnB1dC5lcnJvcmVkKTtcbiAgZWxzZSBpZiAoaW5wdXQuZGVzdHJveWVkKSBjaGlsZC5zdGRpbj8uZW5kKCk7XG4gIGVsc2UgaWYgKGNoaWxkLnN0ZGluKSBpbnB1dC5waXBlKGNoaWxkLnN0ZGluKTtcbiAgcmV0dXJuIGFzeW5jICgpID0+IHtcbiAgICBpZiAoY2hpbGQuc3RkaW4pIGlucHV0LnVucGlwZShjaGlsZC5zdGRpbik7XG4gICAgaW5wdXQuZGVzdHJveSgpO1xuICAgIGF3YWl0IGNsb3NlZDtcbiAgICBpbnB1dC5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWxlZCk7XG4gICAgY2hpbGQuc3RkaW4/LnJlbW92ZUxpc3RlbmVyKFwiZXJyb3JcIiwgZmFpbGVkKTtcbiAgfTtcbn1cbmZ1bmN0aW9uIGNvbm5lY3RPdXRwdXQoY2hpbGQ6IE93bmVkQ2hpbGQsIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zKTogdm9pZCB7XG4gIGlmIChvcHRpb25zLmluaGVyaXRPdXRwdXQpIHJldHVybjtcbiAgaWYgKCFjaGlsZC5zdGRvdXQgfHwgIWNoaWxkLnN0ZGVycikgdGhyb3cgbmV3IEVycm9yKFwiT3duZWQgY29tbWFuZCBvdXRwdXQgcmVxdWlyZXMgcmVhZGFibGUgcGlwZXNcIik7XG4gIGlmIChvcHRpb25zLm91dHB1dCkgb3B0aW9ucy5vdXRwdXQoY2hpbGQuc3Rkb3V0LCBjaGlsZC5zdGRlcnIpO1xuICBlbHNlIHtcbiAgICBjaGlsZC5zdGRvdXQucGlwZShvcHRpb25zLm1lcmdlVG9TdGRlcnIgPyBwcm9jZXNzLnN0ZGVyciA6IHByb2Nlc3Muc3Rkb3V0LCB7IGVuZDogZmFsc2UgfSk7XG4gICAgY2hpbGQuc3RkZXJyLnBpcGUocHJvY2Vzcy5zdGRlcnIsIHsgZW5kOiBmYWxzZSB9KTtcbiAgfVxufVxuXG4vKiogVGhlIHN1cGVydmlzb3IgcmV0YWlucyBhIGpvYiBoYW5kbGUgdW50aWwgYWxsIGRlc2NlbmRhbnRzIGFyZSBnb25lOyBQSUQgZXhpdCBpcyBub3QgZHJhaW5hZ2UgcHJvb2YuICovXG5hc3luYyBmdW5jdGlvbiBydW5XaW5kb3dzT3duZWRDaGlsZChcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiBzdHJpbmdbXSxcbiAgb3B0aW9uczogT3duZWRDaGlsZE9wdGlvbnMsXG4pOiBQcm9taXNlPENoaWxkT3V0Y29tZT4ge1xuICBvcHRpb25zLm93bmVyPy5iZWZvcmVTcGF3bigpO1xuICBsZXQgcnVubmluZzogV2luZG93c1Byb2Nlc3M7XG4gIHRyeSB7XG4gICAgcnVubmluZyA9IGF3YWl0IHNwYXduV2luZG93c1Byb2Nlc3MoY29tbWFuZCwgYXJncywge1xuICAgICAgY3dkOiBvcHRpb25zLmN3ZCxcbiAgICAgIGVudjogb3B0aW9ucy5lbnYsXG4gICAgICBzdGRpbjogb3B0aW9ucy5pbnB1dCAhPT0gdW5kZWZpbmVkID8gXCJwaXBlXCIgOiBvcHRpb25zLmluaGVyaXRJbnB1dCA/IFwiaW5oZXJpdFwiIDogXCJpZ25vcmVcIixcbiAgICAgIG91dHB1dDogb3B0aW9ucy5pbmhlcml0T3V0cHV0ID8gXCJpbmhlcml0XCIgOiBcInBpcGVcIixcbiAgICAgIC4uLihvcHRpb25zLndpbmRvd3NWZXJiYXRpbUFyZ3VtZW50cyA9PT0gdW5kZWZpbmVkXG4gICAgICAgID8ge31cbiAgICAgICAgOiB7IHdpbmRvd3NWZXJiYXRpbUFyZ3VtZW50czogb3B0aW9ucy53aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHMgfSksXG4gICAgICAuLi4ob3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBzdG9wRGVzY2VuZGFudHNPbkV4aXQ6IG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0IH0pLFxuICAgICAgLi4uKG9wdGlvbnMud2luZG93c0FkbWlzc2lvbiA9PT0gdW5kZWZpbmVkID8ge30gOiB7IG1hY2hpbmVKb2JJZDogb3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uLmpvYklkIH0pLFxuICAgICAgLi4uKG9wdGlvbnMuc2hhcmVXaW5kb3dzSm9iID8geyBzaGFyZUpvYjogdHJ1ZSB9IDoge30pLFxuICAgIH0pO1xuICB9IGNhdGNoIChmYWlsdXJlKSB7XG4gICAgdHJ5IHtcbiAgICAgIG9wdGlvbnMub3duZXI/LnNwYXduZWQodW5kZWZpbmVkLCBmYWxzZSk7XG4gICAgfSBjYXRjaCAoY2xlYW51cCkge1xuICAgICAgdGhyb3cgY29tYmluZUZhaWx1cmVzKGZhaWx1cmUsIGNsZWFudXAsIFwiV2luZG93cyBwcm9jZXNzIHByZXBhcmF0aW9uIGFuZCBvd25lcnNoaXAgY2xlYW51cCBmYWlsZWRcIik7XG4gICAgfVxuICAgIHRocm93IGZhaWx1cmU7XG4gIH1cbiAgY29uc3QgY2hpbGQgPSBydW5uaW5nLmNoaWxkO1xuICBsZXQgZmFpbHVyZTogRXJyb3IgfCB1bmRlZmluZWQ7XG4gIGNvbnN0IHJlcG9ydGVkID0gbmV3IFNldDxFcnJvcj4oKTtcbiAgY29uc3QgZmFpbCA9IChlcnJvcjogRXJyb3IpID0+IHtcbiAgICBpZiAocmVwb3J0ZWQuaGFzKGVycm9yKSkgcmV0dXJuO1xuICAgIHJlcG9ydGVkLmFkZChlcnJvcik7XG4gICAgZmFpbHVyZSA9IGZhaWx1cmUgPyBjb21iaW5lRmFpbHVyZXMoZmFpbHVyZSwgZXJyb3IsIFwiV2luZG93cyBjb21tYW5kIGFuZCBjbGVhbnVwIGZhaWxlZFwiKSA6IGVycm9yO1xuICB9O1xuICBjaGlsZC5vbihcImVycm9yXCIsIGZhaWwpO1xuICBjaGlsZC5zdGRpbj8ub24oXCJlcnJvclwiLCBmYWlsKTtcbiAgbGV0IGNvbXBsZXRlZDogKCgpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuICBsZXQgcmVsZWFzZUlucHV0OiAoKCkgPT4gUHJvbWlzZTx2b2lkPikgfCB1bmRlZmluZWQ7XG4gIGNvbnN0IGNhbmNlbGxpbmcgPSBvcHRpb25zLnNodXRkb3duICE9PSBcImRyYWluXCI7XG4gIGNvbnN0IGNhbmNlbCA9ICgpID0+IHtcbiAgICBydW5uaW5nLmNhbmNlbCgpO1xuICB9O1xuICB0cnkge1xuICAgIHRyeSB7XG4gICAgICBjb21wbGV0ZWQgPSBvcHRpb25zLm93bmVyPy5zcGF3bmVkKGNoaWxkLnBpZCwgZmFsc2UsIHRydWUpO1xuICAgICAgY29ubmVjdE91dHB1dChjaGlsZCwgb3B0aW9ucyk7XG4gICAgICBpZiAoY2FuY2VsbGluZykge1xuICAgICAgICBvcHRpb25zLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2FuY2VsLCB7IG9uY2U6IHRydWUgfSk7XG4gICAgICAgIGlmIChvcHRpb25zLnNpZ25hbC5hYm9ydGVkKSBjYW5jZWwoKTtcbiAgICAgIH1cbiAgICAgIGlmIChvcHRpb25zLndpbmRvd3NBZG1pc3Npb24pIHtcbiAgICAgICAgYXdhaXQgcnVubmluZy5yZWFkeTtcbiAgICAgICAgaWYgKCFjaGlsZC5waWQpIHRocm93IG5ldyBFcnJvcihcIlRoZSBXaW5kb3dzIGpvYiBzdXBlcnZpc29yIGhhcyBubyBwcm9jZXNzIElEXCIpO1xuICAgICAgICBjb25zdCBzdG9wcGVkID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICAgICAgICB2b2lkIHJ1bm5pbmcuY29tcGxldGlvbi50aGVuKCgpID0+IHtcbiAgICAgICAgICBzdG9wcGVkLmFib3J0KG5ldyBFcnJvcihcIlRoZSBXaW5kb3dzIGpvYiBzdXBlcnZpc29yIGVuZGVkIHdoaWxlIGF3YWl0aW5nIG1hY2hpbmUgYWRtaXNzaW9uXCIpKTtcbiAgICAgICAgfSk7XG4gICAgICAgIGF3YWl0IG9wdGlvbnMud2luZG93c0FkbWlzc2lvbi53YWl0KGNoaWxkLnBpZCwgQWJvcnRTaWduYWwuYW55KFtvcHRpb25zLnNpZ25hbCwgc3RvcHBlZC5zaWduYWxdKSk7XG4gICAgICB9XG4gICAgICBhd2FpdCBydW5uaW5nLmFkbWl0KCk7XG4gICAgICByZWxlYXNlSW5wdXQgPSBjb25uZWN0SW5wdXQoY2hpbGQsIG9wdGlvbnMuaW5wdXQsIGZhaWwsIGNhbmNlbCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBjb21tYW5kIHNldHVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICBjaGlsZC5zdGRvdXQ/LnJlc3VtZSgpO1xuICAgICAgY2hpbGQuc3RkZXJyPy5yZXN1bWUoKTtcbiAgICAgIGNhbmNlbCgpO1xuICAgIH1cbiAgICBjb25zdCBvdXRjb21lID0gYXdhaXQgcnVubmluZy5jb21wbGV0aW9uO1xuICAgIGlmIChvdXRjb21lLmVycm9yKSBmYWlsKG91dGNvbWUuZXJyb3IpO1xuICAgIHRyeSB7XG4gICAgICBhd2FpdCByZWxlYXNlSW5wdXQ/LigpO1xuICAgICAgcmVsZWFzZUlucHV0ID0gdW5kZWZpbmVkO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIldpbmRvd3MgY29tbWFuZCBpbnB1dCBjbGVhbnVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgfVxuICAgIGlmICghb3V0Y29tZS5qb2JFbXB0eSkge1xuICAgICAgdHJ5IHtcbiAgICAgICAgb3B0aW9ucy5vd25lcj8ubWFya1VuY2VydGFpbigpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJDYW5ub3QgcmV0YWluIHVuY2VydGFpbiBwcm9jZXNzIG93bmVyc2hpcFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICB9XG4gICAgICBmYWlsKG5ldyBFcnJvcihgV2luZG93cyBwcm9jZXNzIHRlcm1pbmF0aW9uIGlzIHVuY2VydGFpbjsgcHJlc2VydmluZyAke3J1bm5pbmcuZGlyZWN0b3J5fWApKTtcbiAgICB9IGVsc2Uge1xuICAgICAgdHJ5IHtcbiAgICAgICAgYXdhaXQgcnVubmluZy5kaXNwb3NlKCk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIldpbmRvd3MgcHJvY2VzcyBzY3JhdGNoIGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIH1cbiAgICAgIHRyeSB7XG4gICAgICAgIGNvbXBsZXRlZD8uKCk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIldpbmRvd3MgcHJvY2VzcyBvd25lcnNoaXAgY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4ge1xuICAgICAgcGlkOiBvdXRjb21lLnBpZCxcbiAgICAgIHN0YXR1czogb3V0Y29tZS5zdGF0dXMsXG4gICAgICBzaWduYWw6IG51bGwsXG4gICAgICAuLi4oZmFpbHVyZSA/IHsgZXJyb3I6IGZhaWx1cmUgfSA6IHt9KSxcbiAgICAgIC4uLighb3V0Y29tZS5qb2JFbXB0eSA/IHsgZGVzY2VuZGFudHNBY3RpdmU6IHRydWUgfSA6IHt9KSxcbiAgICB9O1xuICB9IGZpbmFsbHkge1xuICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgb3B0aW9ucy5zaWduYWwucmVtb3ZlRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGNhbmNlbCk7XG4gIH1cbn1cblxuLyoqIE93biB0aGUgY29tcGxldGUgY2hpbGQgZ3JvdXAgdGhyb3VnaCBjYW5jZWxsYXRpb24gYW5kIHJlYXBpbmcsIGJlZm9yZSBpdHMgc2NyYXRjaCBkYXRhIGNhbiBiZSByZWxlYXNlZC4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5Pd25lZENoaWxkKFxuICBjb21tYW5kOiBzdHJpbmcsXG4gIGFyZ3M6IHN0cmluZ1tdLFxuICBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyxcbik6IFByb21pc2U8Q2hpbGRPdXRjb21lPiB7XG4gIG9wdGlvbnMuc2lnbmFsLnRocm93SWZBYm9ydGVkKCk7XG4gIGlmIChvcHRpb25zLmlucHV0ICE9PSB1bmRlZmluZWQgJiYgb3B0aW9ucy5pbmhlcml0SW5wdXQpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQ2hpbGQgaW5wdXQgbXVzdCBiZSBzdXBwbGllZCBvciBpbmhlcml0ZWQsIG5vdCBib3RoXCIpO1xuICBpZiAob3B0aW9ucy5pbmhlcml0T3V0cHV0ICYmIG9wdGlvbnMub3V0cHV0KSB0aHJvdyBuZXcgRXJyb3IoXCJDaGlsZCBvdXRwdXQgbXVzdCBiZSBjYXB0dXJlZCBvciBpbmhlcml0ZWQsIG5vdCBib3RoXCIpO1xuICBpZiAob3B0aW9ucy5pbmhlcml0UHJvY2Vzc0dyb3VwICYmIChvcHRpb25zLm93bmVyIHx8IG9wdGlvbnMuc2h1dGRvd24gIT09IFwiZHJhaW5cIiB8fCBvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdCkpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiT25seSBhIGRyYWluaW5nIGNoaWxkIHdpdGhvdXQgYSBzZXBhcmF0ZSBvd25lciBjYW4gaW5oZXJpdCBpdHMgcHJvY2VzcyBncm91cFwiKTtcbiAgaWYgKFxuICAgIG9wdGlvbnMuaW5oZXJpdFdpbmRvd3NKb2IgJiZcbiAgICAoIShvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iIGluc3RhbmNlb2YgSW5oZXJpdGVkV2luZG93c0pvYikgfHxcbiAgICAgIHByb2Nlc3MucGxhdGZvcm0gIT09IFwid2luMzJcIiB8fFxuICAgICAgb3B0aW9ucy5vd25lciB8fFxuICAgICAgb3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQgfHxcbiAgICAgIG9wdGlvbnMud2luZG93c0FkbWlzc2lvbiB8fFxuICAgICAgb3B0aW9ucy5zaGFyZVdpbmRvd3NKb2IpXG4gIClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJBbiBpbmhlcml0ZWQgV2luZG93cyBqb2Igb3ducyBkZXNjZW5kYW50IHByb2Nlc3NlcyBhbmQgYWRtaXNzaW9uXCIpO1xuICBjb25zdCBpbmhlcml0ZWQgPSBvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iICE9PSB1bmRlZmluZWQgfHwgb3B0aW9ucy5pbmhlcml0UHJvY2Vzc0dyb3VwID09PSB0cnVlO1xuICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmICFvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iKSB7XG4gICAgY29uc3QgaW5wdXQgPSB0eXBlb2Ygb3B0aW9ucy5pbnB1dCA9PT0gXCJzdHJpbmdcIiA/IHVuZGVmaW5lZCA6IG9wdGlvbnMuaW5wdXQ7XG4gICAgLy8gVGhlIHN1cGVydmlzb3Igc3RhcnRzIGFzeW5jaHJvbm91c2x5LiBUaGUgY2FsbGVyIG1heSBkZXN0cm95IHRoZSBzdHJlYW0gYmVmb3JlIGl0IGNvbm5lY3RzLlxuICAgIGNvbnN0IHdhaXRGb3JDb25uZWN0aW9uID0gKCkgPT4gdW5kZWZpbmVkO1xuICAgIGlucHV0Py5vbihcImVycm9yXCIsIHdhaXRGb3JDb25uZWN0aW9uKTtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZmlyc3QgPSBhd2FpdCBydW5XaW5kb3dzT3duZWRDaGlsZChjb21tYW5kLCBhcmdzLCBvcHRpb25zKTtcbiAgICAgIGlmICghKGZpcnN0LmVycm9yIGluc3RhbmNlb2YgV2luZG93c1N1cGVydmlzb3JTdGFydHVwTG9zdCkgfHwgb3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgcmV0dXJuIGZpcnN0O1xuICAgICAgLy8gVGhlIHN1cGVydmlzb3IgY2xvc2VkIGJlZm9yZSB0aGUgdGFyZ2V0IHdhcyBhZG1pdHRlZC4gSXRzIHNjcmF0Y2ggYW5kIG93bmVyc2hpcCBoYXZlIGJlZW4gcmVsZWFzZWQuXG4gICAgICBjb25zdCByZXRyeSA9IGF3YWl0IHJ1bldpbmRvd3NPd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIG9wdGlvbnMpO1xuICAgICAgcmV0dXJuIHJldHJ5LmVycm9yXG4gICAgICAgID8geyAuLi5yZXRyeSwgZXJyb3I6IGNvbWJpbmVGYWlsdXJlcyhmaXJzdC5lcnJvciwgcmV0cnkuZXJyb3IsIFwiV2luZG93cyBzdXBlcnZpc29yIHJldHJ5IGZhaWxlZFwiKSB9XG4gICAgICAgIDogcmV0cnk7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGlucHV0Py5vZmYoXCJlcnJvclwiLCB3YWl0Rm9yQ29ubmVjdGlvbik7XG4gICAgfVxuICB9XG4gIG9wdGlvbnMub3duZXI/LmJlZm9yZVNwYXduKCk7XG4gIGNvbnN0IGNhbmNlbGxpbmcgPSBvcHRpb25zLnNodXRkb3duICE9PSBcImRyYWluXCI7XG4gIGxldCBjaGlsZDogT3duZWRDaGlsZDtcbiAgdHJ5IHtcbiAgICBjb25zdCBzZXR0aW5ncyA9IHtcbiAgICAgIGN3ZDogb3B0aW9ucy5jd2QsXG4gICAgICBlbnY6IG9wdGlvbnMuZW52LFxuICAgICAgZGV0YWNoZWQ6ICFpbmhlcml0ZWQsXG4gICAgICAvLyBDUkVBVEVfTk9fV0lORE9XIHdvdWxkIGRldGFjaCBjb21waWxlciB3b3JrZXJzIGZyb20gdGhlaXIgcHJpdmF0ZSBVVEYtOCBjb25zb2xlLlxuICAgICAgd2luZG93c0hpZGU6IG9wdGlvbnMuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIixcbiAgICAgIHdpbmRvd3NWZXJiYXRpbUFyZ3VtZW50czogb3B0aW9ucy53aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHMgPz8gZmFsc2UsXG4gICAgfTtcbiAgICBjb25zdCBvdXRwdXQgPSBvcHRpb25zLmluaGVyaXRPdXRwdXQgPyBcImluaGVyaXRcIiA6IFwicGlwZVwiO1xuICAgIGNoaWxkID1cbiAgICAgIG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZFxuICAgICAgICA/IHNwYXduKGNvbW1hbmQsIGFyZ3MsIHsgLi4uc2V0dGluZ3MsIHN0ZGlvOiBbXCJwaXBlXCIsIG91dHB1dCwgb3V0cHV0XSB9KVxuICAgICAgICA6IHNwYXduKGNvbW1hbmQsIGFyZ3MsIHsgLi4uc2V0dGluZ3MsIHN0ZGlvOiBbb3B0aW9ucy5pbmhlcml0SW5wdXQgPyBcImluaGVyaXRcIiA6IFwiaWdub3JlXCIsIG91dHB1dCwgb3V0cHV0XSB9KTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBvcHRpb25zLm93bmVyPy5zcGF3bmVkKHVuZGVmaW5lZCwgZmFsc2UpO1xuICAgIHRocm93IGVycm9yO1xuICB9XG4gIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgbGV0IGRlc2NlbmRhbnRzQWN0aXZlID0gZmFsc2U7XG4gIGNvbnN0IHN0b3AgPSAoc2lnbmFsOiBOb2RlSlMuU2lnbmFscykgPT4ge1xuICAgIGlmIChjaGlsZC5waWQgPT09IHVuZGVmaW5lZCkgcmV0dXJuO1xuICAgIHRyeSB7XG4gICAgICBwcm9jZXNzLmtpbGwoaW5oZXJpdGVkID8gY2hpbGQucGlkIDogLWNoaWxkLnBpZCwgc2lnbmFsKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgaWYgKChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgIT09IFwiRVNSQ0hcIilcbiAgICAgICAgZmFpbHVyZSA/Pz0gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgdGVybWluYXRpb24gZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pO1xuICAgIH1cbiAgfTtcbiAgY29uc3QgdGltZXJzOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PltdID0gW107XG4gIGlmIChvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdClcbiAgICBjaGlsZC5vbmNlKFwiZXhpdFwiLCAoKSA9PiB7XG4gICAgICBzdG9wKFwiU0lHVEVSTVwiKTtcbiAgICAgIHRpbWVycy5wdXNoKFxuICAgICAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICAgICAgfSwgMjAwMCksXG4gICAgICApO1xuICAgIH0pO1xuICBsZXQgY2FuY2VsRXNjYWxhdGlvbjogKCgpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuICBjb25zdCBhYm9ydCA9ICgpID0+IHtcbiAgICBzdG9wKFwiU0lHSU5UXCIpO1xuICAgIGNhbmNlbEVzY2FsYXRpb24gPz89IGVzY2FsYXRlQ2hpbGRUZXJtaW5hdGlvbihzdG9wKTtcbiAgfTtcbiAgY2hpbGQub24oXCJlcnJvclwiLCAoZXJyb3IpID0+IHtcbiAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgfSk7XG4gIGNoaWxkLnN0ZGluPy5vbihcImVycm9yXCIsIChlcnJvcikgPT4ge1xuICAgIGZhaWx1cmUgPz89IGVycm9yO1xuICB9KTtcbiAgY29uc3QgY2xvc2VkID0gbmV3IFByb21pc2U8Q2hpbGRPdXRjb21lPigocmVzb2x2ZSkgPT4ge1xuICAgIGNoaWxkLm9uY2UoXCJjbG9zZVwiLCAoc3RhdHVzLCBzaWduYWwpID0+IHtcbiAgICAgIHJlc29sdmUoeyBwaWQ6IGNoaWxkLnBpZCA/PyAwLCBzdGF0dXMsIHNpZ25hbCB9KTtcbiAgICB9KTtcbiAgfSk7XG4gIGxldCBjb21wbGV0ZWQ6ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgbGV0IHJlbGVhc2VJbnB1dDogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkO1xuICB0cnkge1xuICAgIGNvbXBsZXRlZCA9IG9wdGlvbnMub3duZXI/LnNwYXduZWQoY2hpbGQucGlkLCB0cnVlKTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICBhd2FpdCBjbG9zZWQ7XG4gICAgdGhyb3cgZXJyb3I7XG4gIH1cbiAgdHJ5IHtcbiAgICB0cnkge1xuICAgICAgY29ubmVjdE91dHB1dChjaGlsZCwgb3B0aW9ucyk7XG4gICAgICBpZiAoY2hpbGQucGlkICE9PSB1bmRlZmluZWQpIG9wdGlvbnMub25TcGF3bj8uKGNoaWxkLnBpZCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWx1cmUgPSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJDaGlsZCBvdXRwdXQgc2V0dXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pO1xuICAgICAgY2hpbGQuc3Rkb3V0Py5yZXN1bWUoKTtcbiAgICAgIGNoaWxkLnN0ZGVycj8ucmVzdW1lKCk7XG4gICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICB9XG4gICAgaWYgKGNhbmNlbGxpbmcpIHtcbiAgICAgIG9wdGlvbnMuc2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBhYm9ydCwgeyBvbmNlOiB0cnVlIH0pO1xuICAgICAgaWYgKG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIGFib3J0KCk7XG4gICAgfVxuICAgIHJlbGVhc2VJbnB1dCA9IGNvbm5lY3RJbnB1dChcbiAgICAgIGNoaWxkLFxuICAgICAgb3B0aW9ucy5pbnB1dCxcbiAgICAgIChlcnJvcikgPT4ge1xuICAgICAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgICAgIH0sXG4gICAgICAoKSA9PiB7XG4gICAgICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgICAgfSxcbiAgICApO1xuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBjbG9zZWQ7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICByZWxlYXNlSW5wdXQgPSB1bmRlZmluZWQ7XG4gICAgaWYgKGNhbmNlbGxpbmcgJiYgb3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgc3RvcChcIlNJR0tJTExcIik7XG4gICAgaWYgKGNoaWxkLnBpZCAhPT0gdW5kZWZpbmVkICYmICFpbmhlcml0ZWQpIHtcbiAgICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIDUwMDA7XG4gICAgICBmb3IgKDs7KSB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgcHJvY2Vzcy5raWxsKC1jaGlsZC5waWQsIDApO1xuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICAgIGNvbnN0IGNvZGUgPSAoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlO1xuICAgICAgICAgIGlmIChjb2RlID09PSBcIkVTUkNIXCIpIGJyZWFrO1xuICAgICAgICAgIC8vIERhcndpbiBjYW4gcmVwb3J0IEVQRVJNIHdoaWxlIGEgdGVybWluYXRlZCBwcm9jZXNzIGdyb3VwIGlzIGJlaW5nIHJlYXBlZC5cbiAgICAgICAgICAvLyBLZWVwIG93bmVyc2hpcCB1bnRpbCBhYnNlbmNlIGlzIGNvbmZpcm1lZCwgaW5jbHVkaW5nIG9uIGNhbmNlbGxhdGlvbi5cbiAgICAgICAgICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSAhPT0gXCJkYXJ3aW5cIiB8fCBjb2RlICE9PSBcIkVQRVJNXCIpIHRocm93IGVycm9yO1xuICAgICAgICB9XG4gICAgICAgIGlmIChEYXRlLm5vdygpID49IGRlYWRsaW5lKSB7XG4gICAgICAgICAgZGVzY2VuZGFudHNBY3RpdmUgPSB0cnVlO1xuICAgICAgICAgIGZhaWx1cmUgPz89IG5ldyBFcnJvcihcIkNoaWxkIGRlc2NlbmRhbnRzIHJlbWFpbiBhY3RpdmU7IHByZXNlcnZpbmcgb3duZWQgc2NyYXRjaFwiKTtcbiAgICAgICAgICBicmVhaztcbiAgICAgICAgfVxuICAgICAgICBhd2FpdCBkZWxheSgxMCk7XG4gICAgICB9XG4gICAgfVxuICAgIHRyeSB7XG4gICAgICBpZiAoIWRlc2NlbmRhbnRzQWN0aXZlKSBjb21wbGV0ZWQ/LigpO1xuICAgIH0gY2F0Y2ggKGNhdXNlKSB7XG4gICAgICBjb25zdCBvd25lcnNoaXAgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UgOiBuZXcgRXJyb3IoXCJDaGlsZCBvd25lcnNoaXAgdXBkYXRlIGZhaWxlZFwiLCB7IGNhdXNlIH0pO1xuICAgICAgZmFpbHVyZSA9IGZhaWx1cmVcbiAgICAgICAgPyBuZXcgQWdncmVnYXRlRXJyb3IoW2ZhaWx1cmUsIG93bmVyc2hpcF0sIFwiQ2hpbGQgZXhlY3V0aW9uIGFuZCBvd25lcnNoaXAgdXBkYXRlIGZhaWxlZFwiLCB7IGNhdXNlOiBmYWlsdXJlIH0pXG4gICAgICAgIDogb3duZXJzaGlwO1xuICAgIH1cbiAgICByZXR1cm4ge1xuICAgICAgLi4ub3V0Y29tZSxcbiAgICAgIC4uLihmYWlsdXJlID8geyBlcnJvcjogZmFpbHVyZSB9IDoge30pLFxuICAgICAgLi4uKGRlc2NlbmRhbnRzQWN0aXZlID8geyBkZXNjZW5kYW50c0FjdGl2ZTogdHJ1ZSB9IDoge30pLFxuICAgIH07XG4gIH0gZmluYWxseSB7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICBvcHRpb25zLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgYWJvcnQpO1xuICAgIGNhbmNlbEVzY2FsYXRpb24/LigpO1xuICAgIGZvciAoY29uc3QgdGltZXIgb2YgdGltZXJzKSBjbGVhclRpbWVvdXQodGltZXIpO1xuICB9XG59XG5cbi8qKiBDYXB0dXJlIG9ubHkgc21hbGwgcHJvdG9jb2wvcXVlcnkgb3V0cHV0LiBFZmZlY3RmdWwgdmVyYm9zZSBjb21tYW5kcyBzaG91bGQgcmV0YWluIHN0cmVhbWVkIGxvZ3MgaW5zdGVhZC4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYXB0dXJlT3duZWRDaGlsZChcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiBzdHJpbmdbXSxcbiAgb3B0aW9uczogT21pdDxPd25lZENoaWxkT3B0aW9ucywgXCJvdXRwdXRcIiB8IFwiaW5oZXJpdE91dHB1dFwiPixcbiAgbGltaXQgPSAxMDI0ICogMTAyNCxcbiAgZm9yd2FyZFN0ZGVycj86IFdyaXRhYmxlLFxuKSB7XG4gIGNvbnN0IHN0ZG91dDogQnVmZmVyW10gPSBbXSxcbiAgICBzdGRlcnI6IEJ1ZmZlcltdID0gW107XG4gIGxldCBieXRlcyA9IDA7XG4gIGxldCBvdmVyZmxvdzogRXJyb3IgfCB1bmRlZmluZWQ7XG4gIGNvbnN0IGNhbmNlbGxhdGlvbiA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoY29tbWFuZCwgYXJncywge1xuICAgIC4uLm9wdGlvbnMsXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC5hbnkoW29wdGlvbnMuc2lnbmFsLCBjYW5jZWxsYXRpb24uc2lnbmFsXSksXG4gICAgb3V0cHV0OiAob3V0LCBlcnIpID0+IHtcbiAgICAgIGlmIChmb3J3YXJkU3RkZXJyKSBlcnIucGlwZShmb3J3YXJkU3RkZXJyLCB7IGVuZDogZmFsc2UgfSk7XG4gICAgICBmb3IgKGNvbnN0IFtzdHJlYW0sIGNodW5rc10gb2YgW1xuICAgICAgICBbb3V0LCBzdGRvdXRdLFxuICAgICAgICBbZXJyLCBzdGRlcnJdLFxuICAgICAgXSBhcyBjb25zdClcbiAgICAgICAgc3RyZWFtLm9uKFwiZGF0YVwiLCAoY2h1bms6IEJ1ZmZlcikgPT4ge1xuICAgICAgICAgIGlmIChvdmVyZmxvdyB8fCAoZm9yd2FyZFN0ZGVyciAmJiBzdHJlYW0gPT09IGVycikpIHJldHVybjtcbiAgICAgICAgICBieXRlcyArPSBjaHVuay5sZW5ndGg7XG4gICAgICAgICAgaWYgKGJ5dGVzIDw9IGxpbWl0KSBjaHVua3MucHVzaChjaHVuayk7XG4gICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICBvdmVyZmxvdyA9IG5ldyBFcnJvcihgJHtjb21tYW5kfTogY2FwdHVyZWQgb3V0cHV0IGV4Y2VlZHMgJHtTdHJpbmcobGltaXQpfSBieXRlc2ApO1xuICAgICAgICAgICAgY2FuY2VsbGF0aW9uLmFib3J0KG92ZXJmbG93KTtcbiAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgIH0sXG4gIH0pO1xuICByZXR1cm4ge1xuICAgIC4uLm91dGNvbWUsXG4gICAgLi4uKG92ZXJmbG93XG4gICAgICA/IHsgZXJyb3I6IG91dGNvbWUuZXJyb3IgPyBjb21iaW5lRmFpbHVyZXMob3ZlcmZsb3csIG91dGNvbWUuZXJyb3IsIG92ZXJmbG93Lm1lc3NhZ2UpIDogb3ZlcmZsb3cgfVxuICAgICAgOiB7fSksXG4gICAgc3Rkb3V0OiBCdWZmZXIuY29uY2F0KHN0ZG91dCkudG9TdHJpbmcoXCJ1dGY4XCIpLFxuICAgIHN0ZGVycjogQnVmZmVyLmNvbmNhdChzdGRlcnIpLnRvU3RyaW5nKFwidXRmOFwiKSxcbiAgfTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsYUFBdUM7QUFFaEQsU0FBUyxjQUFjLGFBQWE7QUFDcEMsU0FBUyxnQkFBZ0I7QUFFekI7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUVLO0FBQ1AsU0FBUyx1QkFBdUI7QUFZekIsTUFBTSw4QkFBOEIsTUFBTTtBQUFBLEVBQy9DLFlBQVksU0FBaUIsT0FBZTtBQUMxQyxVQUFNLDhCQUE4QixPQUFPLDRCQUE0QixFQUFFLE1BQU0sQ0FBQztBQUFBLEVBQ2xGO0FBQ0Y7QUF1Qk8sU0FBUyxzQkFBc0I7QUFDcEMsUUFBTSxhQUFhLElBQUksZ0JBQWdCO0FBQ3ZDLFFBQU0sWUFBWSxNQUFNO0FBQ3RCLGVBQVcsTUFBTTtBQUFBLEVBQ25CO0FBQ0EsVUFBUSxHQUFHLFVBQVUsU0FBUztBQUM5QixVQUFRLEdBQUcsV0FBVyxTQUFTO0FBQy9CLFNBQU87QUFBQSxJQUNMLFFBQVEsV0FBVztBQUFBLElBQ25CLE9BQU8sTUFBTTtBQUNYLGNBQVEsSUFBSSxVQUFVLFNBQVM7QUFDL0IsY0FBUSxJQUFJLFdBQVcsU0FBUztBQUFBLElBQ2xDO0FBQUEsRUFDRjtBQUNGO0FBR0EsZUFBc0Isd0JBQTJCLEtBQXNEO0FBQ3JHLFFBQU0sUUFBUSxvQkFBb0I7QUFDbEMsTUFBSTtBQUNGLFdBQU8sTUFBTSxJQUFJLE1BQU0sTUFBTTtBQUFBLEVBQy9CLFVBQUU7QUFDQSxVQUFNLE1BQU07QUFBQSxFQUNkO0FBQ0Y7QUFHTyxTQUFTLHlCQUF5QixNQUFvRDtBQUMzRixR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UUFBTyxLQUFLLEtBQUs7QUFBQSxlQUNoQztBQUNILHVCQUFXLElBQUksTUFBTSxHQUFHLE9BQU8sNkJBQTZCLE9BQU8sS0FBSyxDQUFDLFFBQVE7QUFDakYseUJBQWEsTUFBTSxRQUFRO0FBQUEsVUFDN0I7QUFBQSxRQUNGLENBQUM7QUFBQSxJQUNMO0FBQUEsRUFDRixDQUFDO0FBQ0QsU0FBTztBQUFBLElBQ0wsR0FBRztBQUFBLElBQ0gsR0FBSSxXQUNBLEVBQUUsT0FBTyxRQUFRLFFBQVEsZ0JBQWdCLFVBQVUsUUFBUSxPQUFPLFNBQVMsT0FBTyxJQUFJLFNBQVMsSUFDL0YsQ0FBQztBQUFBLElBQ0wsUUFBUSxPQUFPLE9BQU8sTUFBTSxFQUFFLFNBQVMsTUFBTTtBQUFBLElBQzdDLFFBQVEsT0FBTyxPQUFPLE1BQU0sRUFBRSxTQUFTLE1BQU07QUFBQSxFQUMvQztBQUNGOyIsIm5hbWVzIjpbImZhaWx1cmUiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qcyJ9
