// Generated from owned-child.mts; edit the TypeScript source.
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { finished } from "node:stream/promises";
import { spawnWindowsProcess, WindowsSupervisorStartupLost } from "./windows-process.mjs";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";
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
    child.stdout.pipe(process.stdout, { end: false });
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
      ...options.windowsAdmission === void 0 ? {} : { machineJobId: options.windowsAdmission.jobId }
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
  if (process.platform === "win32") {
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
      detached: !options.inheritProcessGroup,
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
      process.kill(options.inheritProcessGroup ? child.pid : -child.pid, signal);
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
  const abort = () => {
    stop("SIGINT");
    timers.push(
      setTimeout(() => {
        stop("SIGTERM");
      }, 5e3),
      setTimeout(() => {
        stop("SIGKILL");
      }, 1e4)
    );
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
    if (child.pid !== void 0 && !options.inheritProcessGroup) {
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
    for (const timer of timers) clearTimeout(timer);
  }
}
async function captureOwnedChild(command, args, options, limit = 1024 * 1024) {
  const stdout = [], stderr = [];
  let bytes = 0;
  const outcome = await runOwnedChild(command, args, {
    ...options,
    output: (out, err) => {
      for (const [stream, chunks] of [
        [out, stdout],
        [err, stderr]
      ])
        stream.on("data", (chunk) => {
          bytes += chunk.length;
          if (bytes <= limit) chunks.push(chunk);
        });
    }
  });
  return {
    ...outcome,
    ...bytes > limit ? { error: new Error(`Captured command output exceeds ${String(limit)} bytes`) } : {},
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8")
  };
}
export {
  captureOwnedChild,
  processCancellation,
  runOwnedChild
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm93bmVkLWNoaWxkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3biwgdHlwZSBDaGlsZFByb2Nlc3NCeVN0ZGlvIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHR5cGUgeyBSZWFkYWJsZSwgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHNldFRpbWVvdXQgYXMgZGVsYXkgfSBmcm9tIFwibm9kZTp0aW1lcnMvcHJvbWlzZXNcIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NMb2NrIH0gZnJvbSBcIi4uL3N0b3JhZ2UvcHJvY2Vzcy1sb2NrLmpzXCI7XG5pbXBvcnQgeyBzcGF3bldpbmRvd3NQcm9jZXNzLCBXaW5kb3dzU3VwZXJ2aXNvclN0YXJ0dXBMb3N0LCB0eXBlIFdpbmRvd3NQcm9jZXNzIH0gZnJvbSBcIi4vd2luZG93cy1wcm9jZXNzLm1qc1wiO1xuaW1wb3J0IHsgY29tYmluZUZhaWx1cmVzIH0gZnJvbSBcIi4uL2RpYWdub3N0aWNzL2RpYWdub3N0aWMtZXJyb3JzLm1qc1wiO1xuXG50eXBlIE93bmVkQ2hpbGQgPSBDaGlsZFByb2Nlc3NCeVN0ZGlvPFdyaXRhYmxlIHwgbnVsbCwgUmVhZGFibGUgfCBudWxsLCBSZWFkYWJsZSB8IG51bGw+O1xuXG5leHBvcnQgaW50ZXJmYWNlIENoaWxkT3V0Y29tZSB7XG4gIHBpZDogbnVtYmVyO1xuICBzdGF0dXM6IG51bWJlciB8IG51bGw7XG4gIHNpZ25hbDogTm9kZUpTLlNpZ25hbHMgfCBudWxsO1xuICBlcnJvcj86IEVycm9yO1xuICBkZXNjZW5kYW50c0FjdGl2ZT86IGJvb2xlYW47XG59XG5leHBvcnQgaW50ZXJmYWNlIE93bmVkQ2hpbGRPcHRpb25zIHtcbiAgY3dkOiBzdHJpbmc7XG4gIGVudjogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIHNpZ25hbDogQWJvcnRTaWduYWw7XG4gIG93bmVyPzogUHJvY2Vzc0xvY2s7XG4gIGlucHV0Pzogc3RyaW5nIHwgUmVhZGFibGU7XG4gIGluaGVyaXRJbnB1dD86IGJvb2xlYW47XG4gIGluaGVyaXRPdXRwdXQ/OiBib29sZWFuO1xuICBzaHV0ZG93bj86IFwiY2FuY2VsXCIgfCBcImRyYWluXCI7XG4gIGluaGVyaXRQcm9jZXNzR3JvdXA/OiBib29sZWFuO1xuICBzdG9wRGVzY2VuZGFudHNPbkV4aXQ/OiBib29sZWFuO1xuICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM/OiBib29sZWFuO1xuICB3aW5kb3dzQWRtaXNzaW9uPzoge1xuICAgIGpvYklkOiBzdHJpbmc7XG4gICAgd2FpdChwaWQ6IG51bWJlciwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8dm9pZD47XG4gIH07XG4gIG91dHB1dD86IChzdGRvdXQ6IFJlYWRhYmxlLCBzdGRlcnI6IFJlYWRhYmxlKSA9PiB2b2lkO1xuICBvblNwYXduPzogKHBpZDogbnVtYmVyKSA9PiB2b2lkO1xufVxuZXhwb3J0IGZ1bmN0aW9uIHByb2Nlc3NDYW5jZWxsYXRpb24oKSB7XG4gIGNvbnN0IGNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGludGVycnVwdCA9ICgpID0+IHtcbiAgICBjb250cm9sbGVyLmFib3J0KCk7XG4gIH07XG4gIHByb2Nlc3Mub24oXCJTSUdJTlRcIiwgaW50ZXJydXB0KTtcbiAgcHJvY2Vzcy5vbihcIlNJR1RFUk1cIiwgaW50ZXJydXB0KTtcbiAgcmV0dXJuIHtcbiAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxuICAgIGNsb3NlOiAoKSA9PiB7XG4gICAgICBwcm9jZXNzLm9mZihcIlNJR0lOVFwiLCBpbnRlcnJ1cHQpO1xuICAgICAgcHJvY2Vzcy5vZmYoXCJTSUdURVJNXCIsIGludGVycnVwdCk7XG4gICAgfSxcbiAgfTtcbn1cblxuZnVuY3Rpb24gY29ubmVjdElucHV0KFxuICBjaGlsZDogT3duZWRDaGlsZCxcbiAgaW5wdXQ6IE93bmVkQ2hpbGRPcHRpb25zW1wiaW5wdXRcIl0sXG4gIGZhaWw6IChlcnJvcjogRXJyb3IpID0+IHZvaWQsXG4gIHN0b3A6ICgpID0+IHZvaWQsXG4pOiAoKCkgPT4gUHJvbWlzZTx2b2lkPikgfCB1bmRlZmluZWQge1xuICBpZiAodHlwZW9mIGlucHV0ID09PSBcInN0cmluZ1wiKSB7XG4gICAgY2hpbGQuc3RkaW4/LmVuZChpbnB1dCk7XG4gICAgcmV0dXJuO1xuICB9XG4gIGlmICghaW5wdXQpIHJldHVybjtcbiAgY29uc3QgZmFpbGVkID0gKGVycm9yOiBFcnJvcikgPT4ge1xuICAgIGZhaWwoZXJyb3IpO1xuICAgIGlmIChjaGlsZC5leGl0Q29kZSA9PT0gbnVsbCAmJiBjaGlsZC5zaWduYWxDb2RlID09PSBudWxsKSBzdG9wKCk7XG4gIH07XG4gIGlucHV0Lm9uY2UoXCJlcnJvclwiLCBmYWlsZWQpO1xuICBjaGlsZC5zdGRpbj8ub25jZShcImVycm9yXCIsIGZhaWxlZCk7XG4gIGNvbnN0IGNsb3NlZCA9IGZpbmlzaGVkKGlucHV0LCB7IGNsZWFudXA6IHRydWUsIHJlYWRhYmxlOiB0cnVlLCB3cml0YWJsZTogZmFsc2UgfSkuY2F0Y2goKGVycm9yOiB1bmtub3duKSA9PiB7XG4gICAgaWYgKChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgIT09IFwiRVJSX1NUUkVBTV9QUkVNQVRVUkVfQ0xPU0VcIilcbiAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgaW5wdXQgY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICB9KTtcbiAgaWYgKGlucHV0LmVycm9yZWQpIGZhaWxlZChpbnB1dC5lcnJvcmVkKTtcbiAgZWxzZSBpZiAoaW5wdXQuZGVzdHJveWVkKSBjaGlsZC5zdGRpbj8uZW5kKCk7XG4gIGVsc2UgaWYgKGNoaWxkLnN0ZGluKSBpbnB1dC5waXBlKGNoaWxkLnN0ZGluKTtcbiAgcmV0dXJuIGFzeW5jICgpID0+IHtcbiAgICBpZiAoY2hpbGQuc3RkaW4pIGlucHV0LnVucGlwZShjaGlsZC5zdGRpbik7XG4gICAgaW5wdXQuZGVzdHJveSgpO1xuICAgIGF3YWl0IGNsb3NlZDtcbiAgICBpbnB1dC5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWxlZCk7XG4gICAgY2hpbGQuc3RkaW4/LnJlbW92ZUxpc3RlbmVyKFwiZXJyb3JcIiwgZmFpbGVkKTtcbiAgfTtcbn1cbmZ1bmN0aW9uIGNvbm5lY3RPdXRwdXQoY2hpbGQ6IE93bmVkQ2hpbGQsIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zKTogdm9pZCB7XG4gIGlmIChvcHRpb25zLmluaGVyaXRPdXRwdXQpIHJldHVybjtcbiAgaWYgKCFjaGlsZC5zdGRvdXQgfHwgIWNoaWxkLnN0ZGVycikgdGhyb3cgbmV3IEVycm9yKFwiT3duZWQgY29tbWFuZCBvdXRwdXQgcmVxdWlyZXMgcmVhZGFibGUgcGlwZXNcIik7XG4gIGlmIChvcHRpb25zLm91dHB1dCkgb3B0aW9ucy5vdXRwdXQoY2hpbGQuc3Rkb3V0LCBjaGlsZC5zdGRlcnIpO1xuICBlbHNlIHtcbiAgICBjaGlsZC5zdGRvdXQucGlwZShwcm9jZXNzLnN0ZG91dCwgeyBlbmQ6IGZhbHNlIH0pO1xuICAgIGNoaWxkLnN0ZGVyci5waXBlKHByb2Nlc3Muc3RkZXJyLCB7IGVuZDogZmFsc2UgfSk7XG4gIH1cbn1cblxuLyoqIFRoZSBzdXBlcnZpc29yIHJldGFpbnMgYSBqb2IgaGFuZGxlIHVudGlsIGFsbCBkZXNjZW5kYW50cyBhcmUgZ29uZTsgUElEIGV4aXQgaXMgbm90IGRyYWluYWdlIHByb29mLiAqL1xuYXN5bmMgZnVuY3Rpb24gcnVuV2luZG93c093bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zLFxuKTogUHJvbWlzZTxDaGlsZE91dGNvbWU+IHtcbiAgb3B0aW9ucy5vd25lcj8uYmVmb3JlU3Bhd24oKTtcbiAgbGV0IHJ1bm5pbmc6IFdpbmRvd3NQcm9jZXNzO1xuICB0cnkge1xuICAgIHJ1bm5pbmcgPSBhd2FpdCBzcGF3bldpbmRvd3NQcm9jZXNzKGNvbW1hbmQsIGFyZ3MsIHtcbiAgICAgIGN3ZDogb3B0aW9ucy5jd2QsXG4gICAgICBlbnY6IG9wdGlvbnMuZW52LFxuICAgICAgc3RkaW46IG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZCA/IFwicGlwZVwiIDogb3B0aW9ucy5pbmhlcml0SW5wdXQgPyBcImluaGVyaXRcIiA6IFwiaWdub3JlXCIsXG4gICAgICBvdXRwdXQ6IG9wdGlvbnMuaW5oZXJpdE91dHB1dCA/IFwiaW5oZXJpdFwiIDogXCJwaXBlXCIsXG4gICAgICAuLi4ob3B0aW9ucy53aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHMgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IHt9XG4gICAgICAgIDogeyB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM6IG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzIH0pLFxuICAgICAgLi4uKG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0ID09PSB1bmRlZmluZWQgPyB7fSA6IHsgc3RvcERlc2NlbmRhbnRzT25FeGl0OiBvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdCB9KSxcbiAgICAgIC4uLihvcHRpb25zLndpbmRvd3NBZG1pc3Npb24gPT09IHVuZGVmaW5lZCA/IHt9IDogeyBtYWNoaW5lSm9iSWQ6IG9wdGlvbnMud2luZG93c0FkbWlzc2lvbi5qb2JJZCB9KSxcbiAgICB9KTtcbiAgfSBjYXRjaCAoZmFpbHVyZSkge1xuICAgIHRyeSB7XG4gICAgICBvcHRpb25zLm93bmVyPy5zcGF3bmVkKHVuZGVmaW5lZCwgZmFsc2UpO1xuICAgIH0gY2F0Y2ggKGNsZWFudXApIHtcbiAgICAgIHRocm93IGNvbWJpbmVGYWlsdXJlcyhmYWlsdXJlLCBjbGVhbnVwLCBcIldpbmRvd3MgcHJvY2VzcyBwcmVwYXJhdGlvbiBhbmQgb3duZXJzaGlwIGNsZWFudXAgZmFpbGVkXCIpO1xuICAgIH1cbiAgICB0aHJvdyBmYWlsdXJlO1xuICB9XG4gIGNvbnN0IGNoaWxkID0gcnVubmluZy5jaGlsZDtcbiAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICBjb25zdCByZXBvcnRlZCA9IG5ldyBTZXQ8RXJyb3I+KCk7XG4gIGNvbnN0IGZhaWwgPSAoZXJyb3I6IEVycm9yKSA9PiB7XG4gICAgaWYgKHJlcG9ydGVkLmhhcyhlcnJvcikpIHJldHVybjtcbiAgICByZXBvcnRlZC5hZGQoZXJyb3IpO1xuICAgIGZhaWx1cmUgPSBmYWlsdXJlID8gY29tYmluZUZhaWx1cmVzKGZhaWx1cmUsIGVycm9yLCBcIldpbmRvd3MgY29tbWFuZCBhbmQgY2xlYW51cCBmYWlsZWRcIikgOiBlcnJvcjtcbiAgfTtcbiAgY2hpbGQub24oXCJlcnJvclwiLCBmYWlsKTtcbiAgY2hpbGQuc3RkaW4/Lm9uKFwiZXJyb3JcIiwgZmFpbCk7XG4gIGxldCBjb21wbGV0ZWQ6ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgbGV0IHJlbGVhc2VJbnB1dDogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkO1xuICBjb25zdCBjYW5jZWxsaW5nID0gb3B0aW9ucy5zaHV0ZG93biAhPT0gXCJkcmFpblwiO1xuICBjb25zdCBjYW5jZWwgPSAoKSA9PiB7XG4gICAgcnVubmluZy5jYW5jZWwoKTtcbiAgfTtcbiAgdHJ5IHtcbiAgICB0cnkge1xuICAgICAgY29tcGxldGVkID0gb3B0aW9ucy5vd25lcj8uc3Bhd25lZChjaGlsZC5waWQsIGZhbHNlLCB0cnVlKTtcbiAgICAgIGNvbm5lY3RPdXRwdXQoY2hpbGQsIG9wdGlvbnMpO1xuICAgICAgaWYgKGNhbmNlbGxpbmcpIHtcbiAgICAgICAgb3B0aW9ucy5zaWduYWwuYWRkRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGNhbmNlbCwgeyBvbmNlOiB0cnVlIH0pO1xuICAgICAgICBpZiAob3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgY2FuY2VsKCk7XG4gICAgICB9XG4gICAgICBpZiAob3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uKSB7XG4gICAgICAgIGF3YWl0IHJ1bm5pbmcucmVhZHk7XG4gICAgICAgIGlmICghY2hpbGQucGlkKSB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgV2luZG93cyBqb2Igc3VwZXJ2aXNvciBoYXMgbm8gcHJvY2VzcyBJRFwiKTtcbiAgICAgICAgY29uc3Qgc3RvcHBlZCA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgICAgICAgdm9pZCBydW5uaW5nLmNvbXBsZXRpb24udGhlbigoKSA9PiB7XG4gICAgICAgICAgc3RvcHBlZC5hYm9ydChuZXcgRXJyb3IoXCJUaGUgV2luZG93cyBqb2Igc3VwZXJ2aXNvciBlbmRlZCB3aGlsZSBhd2FpdGluZyBtYWNoaW5lIGFkbWlzc2lvblwiKSk7XG4gICAgICAgIH0pO1xuICAgICAgICBhd2FpdCBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24ud2FpdChjaGlsZC5waWQsIEFib3J0U2lnbmFsLmFueShbb3B0aW9ucy5zaWduYWwsIHN0b3BwZWQuc2lnbmFsXSkpO1xuICAgICAgfVxuICAgICAgYXdhaXQgcnVubmluZy5hZG1pdCgpO1xuICAgICAgcmVsZWFzZUlucHV0ID0gY29ubmVjdElucHV0KGNoaWxkLCBvcHRpb25zLmlucHV0LCBmYWlsLCBjYW5jZWwpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIldpbmRvd3MgY29tbWFuZCBzZXR1cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgY2hpbGQuc3Rkb3V0Py5yZXN1bWUoKTtcbiAgICAgIGNoaWxkLnN0ZGVycj8ucmVzdW1lKCk7XG4gICAgICBjYW5jZWwoKTtcbiAgICB9XG4gICAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1bm5pbmcuY29tcGxldGlvbjtcbiAgICBpZiAob3V0Y29tZS5lcnJvcikgZmFpbChvdXRjb21lLmVycm9yKTtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICAgIHJlbGVhc2VJbnB1dCA9IHVuZGVmaW5lZDtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIGNvbW1hbmQgaW5wdXQgY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgIH1cbiAgICBpZiAoIW91dGNvbWUuam9iRW1wdHkpIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIG9wdGlvbnMub3duZXI/Lm1hcmtVbmNlcnRhaW4oKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2Fubm90IHJldGFpbiB1bmNlcnRhaW4gcHJvY2VzcyBvd25lcnNoaXBcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgfVxuICAgICAgZmFpbChuZXcgRXJyb3IoYFdpbmRvd3MgcHJvY2VzcyB0ZXJtaW5hdGlvbiBpcyB1bmNlcnRhaW47IHByZXNlcnZpbmcgJHtydW5uaW5nLmRpcmVjdG9yeX1gKSk7XG4gICAgfSBlbHNlIHtcbiAgICAgIHRyeSB7XG4gICAgICAgIGF3YWl0IHJ1bm5pbmcuZGlzcG9zZSgpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIHByb2Nlc3Mgc2NyYXRjaCBjbGVhbnVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICB9XG4gICAgICB0cnkge1xuICAgICAgICBjb21wbGV0ZWQ/LigpO1xuICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIHByb2Nlc3Mgb3duZXJzaGlwIGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIHBpZDogb3V0Y29tZS5waWQsXG4gICAgICBzdGF0dXM6IG91dGNvbWUuc3RhdHVzLFxuICAgICAgc2lnbmFsOiBudWxsLFxuICAgICAgLi4uKGZhaWx1cmUgPyB7IGVycm9yOiBmYWlsdXJlIH0gOiB7fSksXG4gICAgICAuLi4oIW91dGNvbWUuam9iRW1wdHkgPyB7IGRlc2NlbmRhbnRzQWN0aXZlOiB0cnVlIH0gOiB7fSksXG4gICAgfTtcbiAgfSBmaW5hbGx5IHtcbiAgICBhd2FpdCByZWxlYXNlSW5wdXQ/LigpO1xuICAgIG9wdGlvbnMuc2lnbmFsLnJlbW92ZUV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYW5jZWwpO1xuICB9XG59XG5cbi8qKiBPd24gdGhlIGNvbXBsZXRlIGNoaWxkIGdyb3VwIHRocm91Z2ggY2FuY2VsbGF0aW9uIGFuZCByZWFwaW5nLCBiZWZvcmUgaXRzIHNjcmF0Y2ggZGF0YSBjYW4gYmUgcmVsZWFzZWQuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcnVuT3duZWRDaGlsZChcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiBzdHJpbmdbXSxcbiAgb3B0aW9uczogT3duZWRDaGlsZE9wdGlvbnMsXG4pOiBQcm9taXNlPENoaWxkT3V0Y29tZT4ge1xuICBvcHRpb25zLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICBpZiAob3B0aW9ucy5pbnB1dCAhPT0gdW5kZWZpbmVkICYmIG9wdGlvbnMuaW5oZXJpdElucHV0KVxuICAgIHRocm93IG5ldyBFcnJvcihcIkNoaWxkIGlucHV0IG11c3QgYmUgc3VwcGxpZWQgb3IgaW5oZXJpdGVkLCBub3QgYm90aFwiKTtcbiAgaWYgKG9wdGlvbnMuaW5oZXJpdE91dHB1dCAmJiBvcHRpb25zLm91dHB1dCkgdGhyb3cgbmV3IEVycm9yKFwiQ2hpbGQgb3V0cHV0IG11c3QgYmUgY2FwdHVyZWQgb3IgaW5oZXJpdGVkLCBub3QgYm90aFwiKTtcbiAgaWYgKG9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCAmJiAob3B0aW9ucy5vd25lciB8fCBvcHRpb25zLnNodXRkb3duICE9PSBcImRyYWluXCIgfHwgb3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQpKVxuICAgIHRocm93IG5ldyBFcnJvcihcIk9ubHkgYSBkcmFpbmluZyBjaGlsZCB3aXRob3V0IGEgc2VwYXJhdGUgb3duZXIgY2FuIGluaGVyaXQgaXRzIHByb2Nlc3MgZ3JvdXBcIik7XG4gIGlmIChwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIpIHtcbiAgICBjb25zdCBpbnB1dCA9IHR5cGVvZiBvcHRpb25zLmlucHV0ID09PSBcInN0cmluZ1wiID8gdW5kZWZpbmVkIDogb3B0aW9ucy5pbnB1dDtcbiAgICAvLyBUaGUgc3VwZXJ2aXNvciBzdGFydHMgYXN5bmNocm9ub3VzbHkuIFRoZSBjYWxsZXIgbWF5IGRlc3Ryb3kgdGhlIHN0cmVhbSBiZWZvcmUgaXQgY29ubmVjdHMuXG4gICAgY29uc3Qgd2FpdEZvckNvbm5lY3Rpb24gPSAoKSA9PiB1bmRlZmluZWQ7XG4gICAgaW5wdXQ/Lm9uKFwiZXJyb3JcIiwgd2FpdEZvckNvbm5lY3Rpb24pO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBmaXJzdCA9IGF3YWl0IHJ1bldpbmRvd3NPd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIG9wdGlvbnMpO1xuICAgICAgaWYgKCEoZmlyc3QuZXJyb3IgaW5zdGFuY2VvZiBXaW5kb3dzU3VwZXJ2aXNvclN0YXJ0dXBMb3N0KSB8fCBvcHRpb25zLnNpZ25hbC5hYm9ydGVkKSByZXR1cm4gZmlyc3Q7XG4gICAgICAvLyBUaGUgc3VwZXJ2aXNvciBjbG9zZWQgYmVmb3JlIHRoZSB0YXJnZXQgd2FzIGFkbWl0dGVkLiBJdHMgc2NyYXRjaCBhbmQgb3duZXJzaGlwIGhhdmUgYmVlbiByZWxlYXNlZC5cbiAgICAgIGNvbnN0IHJldHJ5ID0gYXdhaXQgcnVuV2luZG93c093bmVkQ2hpbGQoY29tbWFuZCwgYXJncywgb3B0aW9ucyk7XG4gICAgICByZXR1cm4gcmV0cnkuZXJyb3JcbiAgICAgICAgPyB7IC4uLnJldHJ5LCBlcnJvcjogY29tYmluZUZhaWx1cmVzKGZpcnN0LmVycm9yLCByZXRyeS5lcnJvciwgXCJXaW5kb3dzIHN1cGVydmlzb3IgcmV0cnkgZmFpbGVkXCIpIH1cbiAgICAgICAgOiByZXRyeTtcbiAgICB9IGZpbmFsbHkge1xuICAgICAgaW5wdXQ/Lm9mZihcImVycm9yXCIsIHdhaXRGb3JDb25uZWN0aW9uKTtcbiAgICB9XG4gIH1cbiAgb3B0aW9ucy5vd25lcj8uYmVmb3JlU3Bhd24oKTtcbiAgY29uc3QgY2FuY2VsbGluZyA9IG9wdGlvbnMuc2h1dGRvd24gIT09IFwiZHJhaW5cIjtcbiAgbGV0IGNoaWxkOiBPd25lZENoaWxkO1xuICB0cnkge1xuICAgIGNvbnN0IHNldHRpbmdzID0ge1xuICAgICAgY3dkOiBvcHRpb25zLmN3ZCxcbiAgICAgIGVudjogb3B0aW9ucy5lbnYsXG4gICAgICBkZXRhY2hlZDogIW9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCxcbiAgICAgIC8vIENSRUFURV9OT19XSU5ET1cgd291bGQgZGV0YWNoIGNvbXBpbGVyIHdvcmtlcnMgZnJvbSB0aGVpciBwcml2YXRlIFVURi04IGNvbnNvbGUuXG4gICAgICB3aW5kb3dzSGlkZTogb3B0aW9ucy5lbnYuV09SS0JFTkNIX05BVElWRV9VVEY4X0NPTlNPTEUgIT09IFwiMVwiLFxuICAgICAgd2luZG93c1ZlcmJhdGltQXJndW1lbnRzOiBvcHRpb25zLndpbmRvd3NWZXJiYXRpbUFyZ3VtZW50cyA/PyBmYWxzZSxcbiAgICB9O1xuICAgIGNvbnN0IG91dHB1dCA9IG9wdGlvbnMuaW5oZXJpdE91dHB1dCA/IFwiaW5oZXJpdFwiIDogXCJwaXBlXCI7XG4gICAgY2hpbGQgPVxuICAgICAgb3B0aW9ucy5pbnB1dCAhPT0gdW5kZWZpbmVkXG4gICAgICAgID8gc3Bhd24oY29tbWFuZCwgYXJncywgeyAuLi5zZXR0aW5ncywgc3RkaW86IFtcInBpcGVcIiwgb3V0cHV0LCBvdXRwdXRdIH0pXG4gICAgICAgIDogc3Bhd24oY29tbWFuZCwgYXJncywgeyAuLi5zZXR0aW5ncywgc3RkaW86IFtvcHRpb25zLmluaGVyaXRJbnB1dCA/IFwiaW5oZXJpdFwiIDogXCJpZ25vcmVcIiwgb3V0cHV0LCBvdXRwdXRdIH0pO1xuICB9IGNhdGNoIChlcnJvcikge1xuICAgIG9wdGlvbnMub3duZXI/LnNwYXduZWQodW5kZWZpbmVkLCBmYWxzZSk7XG4gICAgdGhyb3cgZXJyb3I7XG4gIH1cbiAgbGV0IGZhaWx1cmU6IEVycm9yIHwgdW5kZWZpbmVkO1xuICBsZXQgZGVzY2VuZGFudHNBY3RpdmUgPSBmYWxzZTtcbiAgY29uc3Qgc3RvcCA9IChzaWduYWw6IE5vZGVKUy5TaWduYWxzKSA9PiB7XG4gICAgaWYgKGNoaWxkLnBpZCA9PT0gdW5kZWZpbmVkKSByZXR1cm47XG4gICAgdHJ5IHtcbiAgICAgIHByb2Nlc3Mua2lsbChvcHRpb25zLmluaGVyaXRQcm9jZXNzR3JvdXAgPyBjaGlsZC5waWQgOiAtY2hpbGQucGlkLCBzaWduYWwpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBpZiAoKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZSAhPT0gXCJFU1JDSFwiKVxuICAgICAgICBmYWlsdXJlID8/PSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJDaGlsZCB0ZXJtaW5hdGlvbiBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSk7XG4gICAgfVxuICB9O1xuICBjb25zdCB0aW1lcnM6IFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+W10gPSBbXTtcbiAgaWYgKG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0KVxuICAgIGNoaWxkLm9uY2UoXCJleGl0XCIsICgpID0+IHtcbiAgICAgIHN0b3AoXCJTSUdURVJNXCIpO1xuICAgICAgdGltZXJzLnB1c2goXG4gICAgICAgIHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgICAgICB9LCAyMDAwKSxcbiAgICAgICk7XG4gICAgfSk7XG4gIGNvbnN0IGFib3J0ID0gKCkgPT4ge1xuICAgIHN0b3AoXCJTSUdJTlRcIik7XG4gICAgdGltZXJzLnB1c2goXG4gICAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgc3RvcChcIlNJR1RFUk1cIik7XG4gICAgICB9LCA1MDAwKSxcbiAgICAgIHNldFRpbWVvdXQoKCkgPT4ge1xuICAgICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICAgIH0sIDEwMDAwKSxcbiAgICApO1xuICB9O1xuICBjaGlsZC5vbihcImVycm9yXCIsIChlcnJvcikgPT4ge1xuICAgIGZhaWx1cmUgPz89IGVycm9yO1xuICB9KTtcbiAgY2hpbGQuc3RkaW4/Lm9uKFwiZXJyb3JcIiwgKGVycm9yKSA9PiB7XG4gICAgZmFpbHVyZSA/Pz0gZXJyb3I7XG4gIH0pO1xuICBjb25zdCBjbG9zZWQgPSBuZXcgUHJvbWlzZTxDaGlsZE91dGNvbWU+KChyZXNvbHZlKSA9PiB7XG4gICAgY2hpbGQub25jZShcImNsb3NlXCIsIChzdGF0dXMsIHNpZ25hbCkgPT4ge1xuICAgICAgcmVzb2x2ZSh7IHBpZDogY2hpbGQucGlkID8/IDAsIHN0YXR1cywgc2lnbmFsIH0pO1xuICAgIH0pO1xuICB9KTtcbiAgbGV0IGNvbXBsZXRlZDogKCgpID0+IHZvaWQpIHwgdW5kZWZpbmVkO1xuICBsZXQgcmVsZWFzZUlucHV0OiAoKCkgPT4gUHJvbWlzZTx2b2lkPikgfCB1bmRlZmluZWQ7XG4gIHRyeSB7XG4gICAgY29tcGxldGVkID0gb3B0aW9ucy5vd25lcj8uc3Bhd25lZChjaGlsZC5waWQsIHRydWUpO1xuICB9IGNhdGNoIChlcnJvcikge1xuICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgIGF3YWl0IGNsb3NlZDtcbiAgICB0aHJvdyBlcnJvcjtcbiAgfVxuICB0cnkge1xuICAgIHRyeSB7XG4gICAgICBjb25uZWN0T3V0cHV0KGNoaWxkLCBvcHRpb25zKTtcbiAgICAgIGlmIChjaGlsZC5waWQgIT09IHVuZGVmaW5lZCkgb3B0aW9ucy5vblNwYXduPy4oY2hpbGQucGlkKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbHVyZSA9IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIG91dHB1dCBzZXR1cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSk7XG4gICAgICBjaGlsZC5zdGRvdXQ/LnJlc3VtZSgpO1xuICAgICAgY2hpbGQuc3RkZXJyPy5yZXN1bWUoKTtcbiAgICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgIH1cbiAgICBpZiAoY2FuY2VsbGluZykge1xuICAgICAgb3B0aW9ucy5zaWduYWwuYWRkRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGFib3J0LCB7IG9uY2U6IHRydWUgfSk7XG4gICAgICBpZiAob3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgYWJvcnQoKTtcbiAgICB9XG4gICAgcmVsZWFzZUlucHV0ID0gY29ubmVjdElucHV0KFxuICAgICAgY2hpbGQsXG4gICAgICBvcHRpb25zLmlucHV0LFxuICAgICAgKGVycm9yKSA9PiB7XG4gICAgICAgIGZhaWx1cmUgPz89IGVycm9yO1xuICAgICAgfSxcbiAgICAgICgpID0+IHtcbiAgICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgICB9LFxuICAgICk7XG4gICAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IGNsb3NlZDtcbiAgICBhd2FpdCByZWxlYXNlSW5wdXQ/LigpO1xuICAgIHJlbGVhc2VJbnB1dCA9IHVuZGVmaW5lZDtcbiAgICBpZiAoY2FuY2VsbGluZyAmJiBvcHRpb25zLnNpZ25hbC5hYm9ydGVkKSBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICBpZiAoY2hpbGQucGlkICE9PSB1bmRlZmluZWQgJiYgIW9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCkge1xuICAgICAgY29uc3QgZGVhZGxpbmUgPSBEYXRlLm5vdygpICsgNTAwMDtcbiAgICAgIGZvciAoOzspIHtcbiAgICAgICAgdHJ5IHtcbiAgICAgICAgICBwcm9jZXNzLmtpbGwoLWNoaWxkLnBpZCwgMCk7XG4gICAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgICAgY29uc3QgY29kZSA9IChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGU7XG4gICAgICAgICAgaWYgKGNvZGUgPT09IFwiRVNSQ0hcIikgYnJlYWs7XG4gICAgICAgICAgLy8gRGFyd2luIGNhbiByZXBvcnQgRVBFUk0gd2hpbGUgYSB0ZXJtaW5hdGVkIHByb2Nlc3MgZ3JvdXAgaXMgYmVpbmcgcmVhcGVkLlxuICAgICAgICAgIC8vIEtlZXAgb3duZXJzaGlwIHVudGlsIGFic2VuY2UgaXMgY29uZmlybWVkLCBpbmNsdWRpbmcgb24gY2FuY2VsbGF0aW9uLlxuICAgICAgICAgIGlmIChwcm9jZXNzLnBsYXRmb3JtICE9PSBcImRhcndpblwiIHx8IGNvZGUgIT09IFwiRVBFUk1cIikgdGhyb3cgZXJyb3I7XG4gICAgICAgIH1cbiAgICAgICAgaWYgKERhdGUubm93KCkgPj0gZGVhZGxpbmUpIHtcbiAgICAgICAgICBkZXNjZW5kYW50c0FjdGl2ZSA9IHRydWU7XG4gICAgICAgICAgZmFpbHVyZSA/Pz0gbmV3IEVycm9yKFwiQ2hpbGQgZGVzY2VuZGFudHMgcmVtYWluIGFjdGl2ZTsgcHJlc2VydmluZyBvd25lZCBzY3JhdGNoXCIpO1xuICAgICAgICAgIGJyZWFrO1xuICAgICAgICB9XG4gICAgICAgIGF3YWl0IGRlbGF5KDEwKTtcbiAgICAgIH1cbiAgICB9XG4gICAgdHJ5IHtcbiAgICAgIGlmICghZGVzY2VuZGFudHNBY3RpdmUpIGNvbXBsZXRlZD8uKCk7XG4gICAgfSBjYXRjaCAoY2F1c2UpIHtcbiAgICAgIGNvbnN0IG93bmVyc2hpcCA9IGNhdXNlIGluc3RhbmNlb2YgRXJyb3IgPyBjYXVzZSA6IG5ldyBFcnJvcihcIkNoaWxkIG93bmVyc2hpcCB1cGRhdGUgZmFpbGVkXCIsIHsgY2F1c2UgfSk7XG4gICAgICBmYWlsdXJlID0gZmFpbHVyZVxuICAgICAgICA/IG5ldyBBZ2dyZWdhdGVFcnJvcihbZmFpbHVyZSwgb3duZXJzaGlwXSwgXCJDaGlsZCBleGVjdXRpb24gYW5kIG93bmVyc2hpcCB1cGRhdGUgZmFpbGVkXCIsIHsgY2F1c2U6IGZhaWx1cmUgfSlcbiAgICAgICAgOiBvd25lcnNoaXA7XG4gICAgfVxuICAgIHJldHVybiB7XG4gICAgICAuLi5vdXRjb21lLFxuICAgICAgLi4uKGZhaWx1cmUgPyB7IGVycm9yOiBmYWlsdXJlIH0gOiB7fSksXG4gICAgICAuLi4oZGVzY2VuZGFudHNBY3RpdmUgPyB7IGRlc2NlbmRhbnRzQWN0aXZlOiB0cnVlIH0gOiB7fSksXG4gICAgfTtcbiAgfSBmaW5hbGx5IHtcbiAgICBhd2FpdCByZWxlYXNlSW5wdXQ/LigpO1xuICAgIG9wdGlvbnMuc2lnbmFsLnJlbW92ZUV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBhYm9ydCk7XG4gICAgZm9yIChjb25zdCB0aW1lciBvZiB0aW1lcnMpIGNsZWFyVGltZW91dCh0aW1lcik7XG4gIH1cbn1cblxuLyoqIENhcHR1cmUgb25seSBzbWFsbCBwcm90b2NvbC9xdWVyeSBvdXRwdXQuIEVmZmVjdGZ1bCB2ZXJib3NlIGNvbW1hbmRzIHNob3VsZCByZXRhaW4gc3RyZWFtZWQgbG9ncyBpbnN0ZWFkLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGNhcHR1cmVPd25lZENoaWxkKFxuICBjb21tYW5kOiBzdHJpbmcsXG4gIGFyZ3M6IHN0cmluZ1tdLFxuICBvcHRpb25zOiBPbWl0PE93bmVkQ2hpbGRPcHRpb25zLCBcIm91dHB1dFwiIHwgXCJpbmhlcml0T3V0cHV0XCI+LFxuICBsaW1pdCA9IDEwMjQgKiAxMDI0LFxuKSB7XG4gIGNvbnN0IHN0ZG91dDogQnVmZmVyW10gPSBbXSxcbiAgICBzdGRlcnI6IEJ1ZmZlcltdID0gW107XG4gIGxldCBieXRlcyA9IDA7XG4gIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Pd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIHtcbiAgICAuLi5vcHRpb25zLFxuICAgIG91dHB1dDogKG91dCwgZXJyKSA9PiB7XG4gICAgICBmb3IgKGNvbnN0IFtzdHJlYW0sIGNodW5rc10gb2YgW1xuICAgICAgICBbb3V0LCBzdGRvdXRdLFxuICAgICAgICBbZXJyLCBzdGRlcnJdLFxuICAgICAgXSBhcyBjb25zdClcbiAgICAgICAgc3RyZWFtLm9uKFwiZGF0YVwiLCAoY2h1bms6IEJ1ZmZlcikgPT4ge1xuICAgICAgICAgIGJ5dGVzICs9IGNodW5rLmxlbmd0aDtcbiAgICAgICAgICBpZiAoYnl0ZXMgPD0gbGltaXQpIGNodW5rcy5wdXNoKGNodW5rKTtcbiAgICAgICAgfSk7XG4gICAgfSxcbiAgfSk7XG4gIHJldHVybiB7XG4gICAgLi4ub3V0Y29tZSxcbiAgICAuLi4oYnl0ZXMgPiBsaW1pdCA/IHsgZXJyb3I6IG5ldyBFcnJvcihgQ2FwdHVyZWQgY29tbWFuZCBvdXRwdXQgZXhjZWVkcyAke1N0cmluZyhsaW1pdCl9IGJ5dGVzYCkgfSA6IHt9KSxcbiAgICBzdGRvdXQ6IEJ1ZmZlci5jb25jYXQoc3Rkb3V0KS50b1N0cmluZyhcInV0ZjhcIiksXG4gICAgc3RkZXJyOiBCdWZmZXIuY29uY2F0KHN0ZGVycikudG9TdHJpbmcoXCJ1dGY4XCIpLFxuICB9O1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxhQUF1QztBQUVoRCxTQUFTLGNBQWMsYUFBYTtBQUNwQyxTQUFTLGdCQUFnQjtBQUV6QixTQUFTLHFCQUFxQixvQ0FBeUQ7QUFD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
