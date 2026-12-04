// Generated from owned-child.mts; edit the TypeScript source.
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { finished } from "node:stream/promises";
import { spawnWindowsProcess } from "./windows-process.mjs";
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
      return await runWindowsOwnedChild(command, args, options);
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
    cancelEscalation?.();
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
  escalateChildTermination,
  processCancellation,
  runOwnedChild
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm93bmVkLWNoaWxkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3biwgdHlwZSBDaGlsZFByb2Nlc3NCeVN0ZGlvIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHR5cGUgeyBSZWFkYWJsZSwgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHNldFRpbWVvdXQgYXMgZGVsYXkgfSBmcm9tIFwibm9kZTp0aW1lcnMvcHJvbWlzZXNcIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NMb2NrIH0gZnJvbSBcIi4uL3N0b3JhZ2UvcHJvY2Vzcy1sb2NrLmpzXCI7XG5pbXBvcnQgeyBzcGF3bldpbmRvd3NQcm9jZXNzLCB0eXBlIFdpbmRvd3NQcm9jZXNzIH0gZnJvbSBcIi4vd2luZG93cy1wcm9jZXNzLm1qc1wiO1xuaW1wb3J0IHsgY29tYmluZUZhaWx1cmVzIH0gZnJvbSBcIi4uL2RpYWdub3N0aWNzL2RpYWdub3N0aWMtZXJyb3JzLm1qc1wiO1xuXG50eXBlIE93bmVkQ2hpbGQgPSBDaGlsZFByb2Nlc3NCeVN0ZGlvPFdyaXRhYmxlIHwgbnVsbCwgUmVhZGFibGUgfCBudWxsLCBSZWFkYWJsZSB8IG51bGw+O1xuXG5leHBvcnQgaW50ZXJmYWNlIENoaWxkT3V0Y29tZSB7XG4gIHBpZDogbnVtYmVyO1xuICBzdGF0dXM6IG51bWJlciB8IG51bGw7XG4gIHNpZ25hbDogTm9kZUpTLlNpZ25hbHMgfCBudWxsO1xuICBlcnJvcj86IEVycm9yO1xuICBkZXNjZW5kYW50c0FjdGl2ZT86IGJvb2xlYW47XG59XG5leHBvcnQgaW50ZXJmYWNlIE93bmVkQ2hpbGRPcHRpb25zIHtcbiAgY3dkOiBzdHJpbmc7XG4gIGVudjogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIHNpZ25hbDogQWJvcnRTaWduYWw7XG4gIG93bmVyPzogUHJvY2Vzc0xvY2s7XG4gIGlucHV0Pzogc3RyaW5nIHwgUmVhZGFibGU7XG4gIGluaGVyaXRJbnB1dD86IGJvb2xlYW47XG4gIGluaGVyaXRPdXRwdXQ/OiBib29sZWFuO1xuICBzaHV0ZG93bj86IFwiY2FuY2VsXCIgfCBcImRyYWluXCI7XG4gIGluaGVyaXRQcm9jZXNzR3JvdXA/OiBib29sZWFuO1xuICBzdG9wRGVzY2VuZGFudHNPbkV4aXQ/OiBib29sZWFuO1xuICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM/OiBib29sZWFuO1xuICB3aW5kb3dzQWRtaXNzaW9uPzoge1xuICAgIGpvYklkOiBzdHJpbmc7XG4gICAgd2FpdChwaWQ6IG51bWJlciwgc2lnbmFsOiBBYm9ydFNpZ25hbCk6IFByb21pc2U8dm9pZD47XG4gIH07XG4gIG91dHB1dD86IChzdGRvdXQ6IFJlYWRhYmxlLCBzdGRlcnI6IFJlYWRhYmxlKSA9PiB2b2lkO1xuICBvblNwYXduPzogKHBpZDogbnVtYmVyKSA9PiB2b2lkO1xufVxuZXhwb3J0IGZ1bmN0aW9uIHByb2Nlc3NDYW5jZWxsYXRpb24oKSB7XG4gIGNvbnN0IGNvbnRyb2xsZXIgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IGludGVycnVwdCA9ICgpID0+IHtcbiAgICBjb250cm9sbGVyLmFib3J0KCk7XG4gIH07XG4gIHByb2Nlc3Mub24oXCJTSUdJTlRcIiwgaW50ZXJydXB0KTtcbiAgcHJvY2Vzcy5vbihcIlNJR1RFUk1cIiwgaW50ZXJydXB0KTtcbiAgcmV0dXJuIHtcbiAgICBzaWduYWw6IGNvbnRyb2xsZXIuc2lnbmFsLFxuICAgIGNsb3NlOiAoKSA9PiB7XG4gICAgICBwcm9jZXNzLm9mZihcIlNJR0lOVFwiLCBpbnRlcnJ1cHQpO1xuICAgICAgcHJvY2Vzcy5vZmYoXCJTSUdURVJNXCIsIGludGVycnVwdCk7XG4gICAgfSxcbiAgfTtcbn1cblxuLyoqIEVzY2FsYXRlIGEgZ3JhY2VmdWwgc2h1dGRvd24gdGhhdCBsZWF2ZXMgdGhlIGNoaWxkIGFsaXZlLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIGVzY2FsYXRlQ2hpbGRUZXJtaW5hdGlvbihzdG9wOiAoc2lnbmFsOiBOb2RlSlMuU2lnbmFscykgPT4gdm9pZCk6ICgpID0+IHZvaWQge1xuICBjb25zdCB0ZXJtaW5hdGUgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICBzdG9wKFwiU0lHVEVSTVwiKTtcbiAgfSwgNV8wMDApO1xuICBjb25zdCBmb3JjZSA9IHNldFRpbWVvdXQoKCkgPT4ge1xuICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICB9LCAxMF8wMDApO1xuICByZXR1cm4gKCkgPT4ge1xuICAgIGNsZWFyVGltZW91dCh0ZXJtaW5hdGUpO1xuICAgIGNsZWFyVGltZW91dChmb3JjZSk7XG4gIH07XG59XG5cbmZ1bmN0aW9uIGNvbm5lY3RJbnB1dChcbiAgY2hpbGQ6IE93bmVkQ2hpbGQsXG4gIGlucHV0OiBPd25lZENoaWxkT3B0aW9uc1tcImlucHV0XCJdLFxuICBmYWlsOiAoZXJyb3I6IEVycm9yKSA9PiB2b2lkLFxuICBzdG9wOiAoKSA9PiB2b2lkLFxuKTogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHR5cGVvZiBpbnB1dCA9PT0gXCJzdHJpbmdcIikge1xuICAgIGNoaWxkLnN0ZGluPy5lbmQoaW5wdXQpO1xuICAgIHJldHVybjtcbiAgfVxuICBpZiAoIWlucHV0KSByZXR1cm47XG4gIGNvbnN0IGZhaWxlZCA9IChlcnJvcjogRXJyb3IpID0+IHtcbiAgICBmYWlsKGVycm9yKTtcbiAgICBpZiAoY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgY2hpbGQuc2lnbmFsQ29kZSA9PT0gbnVsbCkgc3RvcCgpO1xuICB9O1xuICBpbnB1dC5vbmNlKFwiZXJyb3JcIiwgZmFpbGVkKTtcbiAgY2hpbGQuc3RkaW4/Lm9uY2UoXCJlcnJvclwiLCBmYWlsZWQpO1xuICBjb25zdCBjbG9zZWQgPSBmaW5pc2hlZChpbnB1dCwgeyBjbGVhbnVwOiB0cnVlLCByZWFkYWJsZTogdHJ1ZSwgd3JpdGFibGU6IGZhbHNlIH0pLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgIGlmICgoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlICE9PSBcIkVSUl9TVFJFQU1fUFJFTUFUVVJFX0NMT1NFXCIpXG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIGlucHV0IGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgfSk7XG4gIGlmIChpbnB1dC5lcnJvcmVkKSBmYWlsZWQoaW5wdXQuZXJyb3JlZCk7XG4gIGVsc2UgaWYgKGlucHV0LmRlc3Ryb3llZCkgY2hpbGQuc3RkaW4/LmVuZCgpO1xuICBlbHNlIGlmIChjaGlsZC5zdGRpbikgaW5wdXQucGlwZShjaGlsZC5zdGRpbik7XG4gIHJldHVybiBhc3luYyAoKSA9PiB7XG4gICAgaWYgKGNoaWxkLnN0ZGluKSBpbnB1dC51bnBpcGUoY2hpbGQuc3RkaW4pO1xuICAgIGlucHV0LmRlc3Ryb3koKTtcbiAgICBhd2FpdCBjbG9zZWQ7XG4gICAgaW5wdXQucmVtb3ZlTGlzdGVuZXIoXCJlcnJvclwiLCBmYWlsZWQpO1xuICAgIGNoaWxkLnN0ZGluPy5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWxlZCk7XG4gIH07XG59XG5mdW5jdGlvbiBjb25uZWN0T3V0cHV0KGNoaWxkOiBPd25lZENoaWxkLCBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyk6IHZvaWQge1xuICBpZiAob3B0aW9ucy5pbmhlcml0T3V0cHV0KSByZXR1cm47XG4gIGlmICghY2hpbGQuc3Rkb3V0IHx8ICFjaGlsZC5zdGRlcnIpIHRocm93IG5ldyBFcnJvcihcIk93bmVkIGNvbW1hbmQgb3V0cHV0IHJlcXVpcmVzIHJlYWRhYmxlIHBpcGVzXCIpO1xuICBpZiAob3B0aW9ucy5vdXRwdXQpIG9wdGlvbnMub3V0cHV0KGNoaWxkLnN0ZG91dCwgY2hpbGQuc3RkZXJyKTtcbiAgZWxzZSB7XG4gICAgY2hpbGQuc3Rkb3V0LnBpcGUocHJvY2Vzcy5zdGRvdXQsIHsgZW5kOiBmYWxzZSB9KTtcbiAgICBjaGlsZC5zdGRlcnIucGlwZShwcm9jZXNzLnN0ZGVyciwgeyBlbmQ6IGZhbHNlIH0pO1xuICB9XG59XG5cbi8qKiBUaGUgc3VwZXJ2aXNvciByZXRhaW5zIGEgam9iIGhhbmRsZSB1bnRpbCBhbGwgZGVzY2VuZGFudHMgYXJlIGdvbmU7IFBJRCBleGl0IGlzIG5vdCBkcmFpbmFnZSBwcm9vZi4gKi9cbmFzeW5jIGZ1bmN0aW9uIHJ1bldpbmRvd3NPd25lZENoaWxkKFxuICBjb21tYW5kOiBzdHJpbmcsXG4gIGFyZ3M6IHN0cmluZ1tdLFxuICBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyxcbik6IFByb21pc2U8Q2hpbGRPdXRjb21lPiB7XG4gIG9wdGlvbnMub3duZXI/LmJlZm9yZVNwYXduKCk7XG4gIGxldCBydW5uaW5nOiBXaW5kb3dzUHJvY2VzcztcbiAgdHJ5IHtcbiAgICBydW5uaW5nID0gYXdhaXQgc3Bhd25XaW5kb3dzUHJvY2Vzcyhjb21tYW5kLCBhcmdzLCB7XG4gICAgICBjd2Q6IG9wdGlvbnMuY3dkLFxuICAgICAgZW52OiBvcHRpb25zLmVudixcbiAgICAgIHN0ZGluOiBvcHRpb25zLmlucHV0ICE9PSB1bmRlZmluZWQgPyBcInBpcGVcIiA6IG9wdGlvbnMuaW5oZXJpdElucHV0ID8gXCJpbmhlcml0XCIgOiBcImlnbm9yZVwiLFxuICAgICAgb3V0cHV0OiBvcHRpb25zLmluaGVyaXRPdXRwdXQgPyBcImluaGVyaXRcIiA6IFwicGlwZVwiLFxuICAgICAgLi4uKG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzID09PSB1bmRlZmluZWRcbiAgICAgICAgPyB7fVxuICAgICAgICA6IHsgd2luZG93c1ZlcmJhdGltQXJndW1lbnRzOiBvcHRpb25zLndpbmRvd3NWZXJiYXRpbUFyZ3VtZW50cyB9KSxcbiAgICAgIC4uLihvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdCA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHN0b3BEZXNjZW5kYW50c09uRXhpdDogb3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQgfSksXG4gICAgICAuLi4ob3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgbWFjaGluZUpvYklkOiBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24uam9iSWQgfSksXG4gICAgfSk7XG4gIH0gY2F0Y2ggKGZhaWx1cmUpIHtcbiAgICB0cnkge1xuICAgICAgb3B0aW9ucy5vd25lcj8uc3Bhd25lZCh1bmRlZmluZWQsIGZhbHNlKTtcbiAgICB9IGNhdGNoIChjbGVhbnVwKSB7XG4gICAgICB0aHJvdyBjb21iaW5lRmFpbHVyZXMoZmFpbHVyZSwgY2xlYW51cCwgXCJXaW5kb3dzIHByb2Nlc3MgcHJlcGFyYXRpb24gYW5kIG93bmVyc2hpcCBjbGVhbnVwIGZhaWxlZFwiKTtcbiAgICB9XG4gICAgdGhyb3cgZmFpbHVyZTtcbiAgfVxuICBjb25zdCBjaGlsZCA9IHJ1bm5pbmcuY2hpbGQ7XG4gIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgY29uc3QgcmVwb3J0ZWQgPSBuZXcgU2V0PEVycm9yPigpO1xuICBjb25zdCBmYWlsID0gKGVycm9yOiBFcnJvcikgPT4ge1xuICAgIGlmIChyZXBvcnRlZC5oYXMoZXJyb3IpKSByZXR1cm47XG4gICAgcmVwb3J0ZWQuYWRkKGVycm9yKTtcbiAgICBmYWlsdXJlID0gZmFpbHVyZSA/IGNvbWJpbmVGYWlsdXJlcyhmYWlsdXJlLCBlcnJvciwgXCJXaW5kb3dzIGNvbW1hbmQgYW5kIGNsZWFudXAgZmFpbGVkXCIpIDogZXJyb3I7XG4gIH07XG4gIGNoaWxkLm9uKFwiZXJyb3JcIiwgZmFpbCk7XG4gIGNoaWxkLnN0ZGluPy5vbihcImVycm9yXCIsIGZhaWwpO1xuICBsZXQgY29tcGxldGVkOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gIGxldCByZWxlYXNlSW5wdXQ6ICgoKSA9PiBQcm9taXNlPHZvaWQ+KSB8IHVuZGVmaW5lZDtcbiAgY29uc3QgY2FuY2VsbGluZyA9IG9wdGlvbnMuc2h1dGRvd24gIT09IFwiZHJhaW5cIjtcbiAgY29uc3QgY2FuY2VsID0gKCkgPT4ge1xuICAgIHJ1bm5pbmcuY2FuY2VsKCk7XG4gIH07XG4gIHRyeSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbXBsZXRlZCA9IG9wdGlvbnMub3duZXI/LnNwYXduZWQoY2hpbGQucGlkLCBmYWxzZSwgdHJ1ZSk7XG4gICAgICBjb25uZWN0T3V0cHV0KGNoaWxkLCBvcHRpb25zKTtcbiAgICAgIGlmIChjYW5jZWxsaW5nKSB7XG4gICAgICAgIG9wdGlvbnMuc2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYW5jZWwsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICAgICAgaWYgKG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIGNhbmNlbCgpO1xuICAgICAgfVxuICAgICAgaWYgKG9wdGlvbnMud2luZG93c0FkbWlzc2lvbikge1xuICAgICAgICBhd2FpdCBydW5uaW5nLnJlYWR5O1xuICAgICAgICBpZiAoIWNoaWxkLnBpZCkgdGhyb3cgbmV3IEVycm9yKFwiVGhlIFdpbmRvd3Mgam9iIHN1cGVydmlzb3IgaGFzIG5vIHByb2Nlc3MgSURcIik7XG4gICAgICAgIGNvbnN0IHN0b3BwZWQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gICAgICAgIHZvaWQgcnVubmluZy5jb21wbGV0aW9uLnRoZW4oKCkgPT4ge1xuICAgICAgICAgIHN0b3BwZWQuYWJvcnQobmV3IEVycm9yKFwiVGhlIFdpbmRvd3Mgam9iIHN1cGVydmlzb3IgZW5kZWQgd2hpbGUgYXdhaXRpbmcgbWFjaGluZSBhZG1pc3Npb25cIikpO1xuICAgICAgICB9KTtcbiAgICAgICAgYXdhaXQgb3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uLndhaXQoY2hpbGQucGlkLCBBYm9ydFNpZ25hbC5hbnkoW29wdGlvbnMuc2lnbmFsLCBzdG9wcGVkLnNpZ25hbF0pKTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IHJ1bm5pbmcuYWRtaXQoKTtcbiAgICAgIHJlbGVhc2VJbnB1dCA9IGNvbm5lY3RJbnB1dChjaGlsZCwgb3B0aW9ucy5pbnB1dCwgZmFpbCwgY2FuY2VsKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIGNvbW1hbmQgc2V0dXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIGNoaWxkLnN0ZG91dD8ucmVzdW1lKCk7XG4gICAgICBjaGlsZC5zdGRlcnI/LnJlc3VtZSgpO1xuICAgICAgY2FuY2VsKCk7XG4gICAgfVxuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5uaW5nLmNvbXBsZXRpb247XG4gICAgaWYgKG91dGNvbWUuZXJyb3IpIGZhaWwob3V0Y29tZS5lcnJvcik7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgICByZWxlYXNlSW5wdXQgPSB1bmRlZmluZWQ7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBjb21tYW5kIGlucHV0IGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICB9XG4gICAgaWYgKCFvdXRjb21lLmpvYkVtcHR5KSB7XG4gICAgICB0cnkge1xuICAgICAgICBvcHRpb25zLm93bmVyPy5tYXJrVW5jZXJ0YWluKCk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNhbm5vdCByZXRhaW4gdW5jZXJ0YWluIHByb2Nlc3Mgb3duZXJzaGlwXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIH1cbiAgICAgIGZhaWwobmV3IEVycm9yKGBXaW5kb3dzIHByb2Nlc3MgdGVybWluYXRpb24gaXMgdW5jZXJ0YWluOyBwcmVzZXJ2aW5nICR7cnVubmluZy5kaXJlY3Rvcnl9YCkpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBydW5uaW5nLmRpc3Bvc2UoKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBwcm9jZXNzIHNjcmF0Y2ggY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgY29tcGxldGVkPy4oKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBwcm9jZXNzIG93bmVyc2hpcCBjbGVhbnVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB7XG4gICAgICBwaWQ6IG91dGNvbWUucGlkLFxuICAgICAgc3RhdHVzOiBvdXRjb21lLnN0YXR1cyxcbiAgICAgIHNpZ25hbDogbnVsbCxcbiAgICAgIC4uLihmYWlsdXJlID8geyBlcnJvcjogZmFpbHVyZSB9IDoge30pLFxuICAgICAgLi4uKCFvdXRjb21lLmpvYkVtcHR5ID8geyBkZXNjZW5kYW50c0FjdGl2ZTogdHJ1ZSB9IDoge30pLFxuICAgIH07XG4gIH0gZmluYWxseSB7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICBvcHRpb25zLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2FuY2VsKTtcbiAgfVxufVxuXG4vKiogT3duIHRoZSBjb21wbGV0ZSBjaGlsZCBncm91cCB0aHJvdWdoIGNhbmNlbGxhdGlvbiBhbmQgcmVhcGluZywgYmVmb3JlIGl0cyBzY3JhdGNoIGRhdGEgY2FuIGJlIHJlbGVhc2VkLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bk93bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zLFxuKTogUHJvbWlzZTxDaGlsZE91dGNvbWU+IHtcbiAgb3B0aW9ucy5zaWduYWwudGhyb3dJZkFib3J0ZWQoKTtcbiAgaWYgKG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZCAmJiBvcHRpb25zLmluaGVyaXRJbnB1dClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDaGlsZCBpbnB1dCBtdXN0IGJlIHN1cHBsaWVkIG9yIGluaGVyaXRlZCwgbm90IGJvdGhcIik7XG4gIGlmIChvcHRpb25zLmluaGVyaXRPdXRwdXQgJiYgb3B0aW9ucy5vdXRwdXQpIHRocm93IG5ldyBFcnJvcihcIkNoaWxkIG91dHB1dCBtdXN0IGJlIGNhcHR1cmVkIG9yIGluaGVyaXRlZCwgbm90IGJvdGhcIik7XG4gIGlmIChvcHRpb25zLmluaGVyaXRQcm9jZXNzR3JvdXAgJiYgKG9wdGlvbnMub3duZXIgfHwgb3B0aW9ucy5zaHV0ZG93biAhPT0gXCJkcmFpblwiIHx8IG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0KSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJPbmx5IGEgZHJhaW5pbmcgY2hpbGQgd2l0aG91dCBhIHNlcGFyYXRlIG93bmVyIGNhbiBpbmhlcml0IGl0cyBwcm9jZXNzIGdyb3VwXCIpO1xuICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiKSB7XG4gICAgY29uc3QgaW5wdXQgPSB0eXBlb2Ygb3B0aW9ucy5pbnB1dCA9PT0gXCJzdHJpbmdcIiA/IHVuZGVmaW5lZCA6IG9wdGlvbnMuaW5wdXQ7XG4gICAgLy8gVGhlIHN1cGVydmlzb3Igc3RhcnRzIGFzeW5jaHJvbm91c2x5LiBUaGUgY2FsbGVyIG1heSBkZXN0cm95IHRoZSBzdHJlYW0gYmVmb3JlIGl0IGNvbm5lY3RzLlxuICAgIGNvbnN0IHdhaXRGb3JDb25uZWN0aW9uID0gKCkgPT4gdW5kZWZpbmVkO1xuICAgIGlucHV0Py5vbihcImVycm9yXCIsIHdhaXRGb3JDb25uZWN0aW9uKTtcbiAgICB0cnkge1xuICAgICAgcmV0dXJuIGF3YWl0IHJ1bldpbmRvd3NPd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIG9wdGlvbnMpO1xuICAgIH0gZmluYWxseSB7XG4gICAgICBpbnB1dD8ub2ZmKFwiZXJyb3JcIiwgd2FpdEZvckNvbm5lY3Rpb24pO1xuICAgIH1cbiAgfVxuICBvcHRpb25zLm93bmVyPy5iZWZvcmVTcGF3bigpO1xuICBjb25zdCBjYW5jZWxsaW5nID0gb3B0aW9ucy5zaHV0ZG93biAhPT0gXCJkcmFpblwiO1xuICBsZXQgY2hpbGQ6IE93bmVkQ2hpbGQ7XG4gIHRyeSB7XG4gICAgY29uc3Qgc2V0dGluZ3MgPSB7XG4gICAgICBjd2Q6IG9wdGlvbnMuY3dkLFxuICAgICAgZW52OiBvcHRpb25zLmVudixcbiAgICAgIGRldGFjaGVkOiAhb3B0aW9ucy5pbmhlcml0UHJvY2Vzc0dyb3VwLFxuICAgICAgLy8gQ1JFQVRFX05PX1dJTkRPVyB3b3VsZCBkZXRhY2ggY29tcGlsZXIgd29ya2VycyBmcm9tIHRoZWlyIHByaXZhdGUgVVRGLTggY29uc29sZS5cbiAgICAgIHdpbmRvd3NIaWRlOiBvcHRpb25zLmVudi5XT1JLQkVOQ0hfTkFUSVZFX1VURjhfQ09OU09MRSAhPT0gXCIxXCIsXG4gICAgICB3aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHM6IG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzID8/IGZhbHNlLFxuICAgIH07XG4gICAgY29uc3Qgb3V0cHV0ID0gb3B0aW9ucy5pbmhlcml0T3V0cHV0ID8gXCJpbmhlcml0XCIgOiBcInBpcGVcIjtcbiAgICBjaGlsZCA9XG4gICAgICBvcHRpb25zLmlucHV0ICE9PSB1bmRlZmluZWRcbiAgICAgICAgPyBzcGF3bihjb21tYW5kLCBhcmdzLCB7IC4uLnNldHRpbmdzLCBzdGRpbzogW1wicGlwZVwiLCBvdXRwdXQsIG91dHB1dF0gfSlcbiAgICAgICAgOiBzcGF3bihjb21tYW5kLCBhcmdzLCB7IC4uLnNldHRpbmdzLCBzdGRpbzogW29wdGlvbnMuaW5oZXJpdElucHV0ID8gXCJpbmhlcml0XCIgOiBcImlnbm9yZVwiLCBvdXRwdXQsIG91dHB1dF0gfSk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgb3B0aW9ucy5vd25lcj8uc3Bhd25lZCh1bmRlZmluZWQsIGZhbHNlKTtcbiAgICB0aHJvdyBlcnJvcjtcbiAgfVxuICBsZXQgZmFpbHVyZTogRXJyb3IgfCB1bmRlZmluZWQ7XG4gIGxldCBkZXNjZW5kYW50c0FjdGl2ZSA9IGZhbHNlO1xuICBjb25zdCBzdG9wID0gKHNpZ25hbDogTm9kZUpTLlNpZ25hbHMpID0+IHtcbiAgICBpZiAoY2hpbGQucGlkID09PSB1bmRlZmluZWQpIHJldHVybjtcbiAgICB0cnkge1xuICAgICAgcHJvY2Vzcy5raWxsKG9wdGlvbnMuaW5oZXJpdFByb2Nlc3NHcm91cCA/IGNoaWxkLnBpZCA6IC1jaGlsZC5waWQsIHNpZ25hbCk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGlmICgoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlICE9PSBcIkVTUkNIXCIpXG4gICAgICAgIGZhaWx1cmUgPz89IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIHRlcm1pbmF0aW9uIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KTtcbiAgICB9XG4gIH07XG4gIGNvbnN0IHRpbWVyczogUmV0dXJuVHlwZTx0eXBlb2Ygc2V0VGltZW91dD5bXSA9IFtdO1xuICBpZiAob3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQpXG4gICAgY2hpbGQub25jZShcImV4aXRcIiwgKCkgPT4ge1xuICAgICAgc3RvcChcIlNJR1RFUk1cIik7XG4gICAgICB0aW1lcnMucHVzaChcbiAgICAgICAgc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgICAgIH0sIDIwMDApLFxuICAgICAgKTtcbiAgICB9KTtcbiAgbGV0IGNhbmNlbEVzY2FsYXRpb246ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgY29uc3QgYWJvcnQgPSAoKSA9PiB7XG4gICAgc3RvcChcIlNJR0lOVFwiKTtcbiAgICBjYW5jZWxFc2NhbGF0aW9uID8/PSBlc2NhbGF0ZUNoaWxkVGVybWluYXRpb24oc3RvcCk7XG4gIH07XG4gIGNoaWxkLm9uKFwiZXJyb3JcIiwgKGVycm9yKSA9PiB7XG4gICAgZmFpbHVyZSA/Pz0gZXJyb3I7XG4gIH0pO1xuICBjaGlsZC5zdGRpbj8ub24oXCJlcnJvclwiLCAoZXJyb3IpID0+IHtcbiAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgfSk7XG4gIGNvbnN0IGNsb3NlZCA9IG5ldyBQcm9taXNlPENoaWxkT3V0Y29tZT4oKHJlc29sdmUpID0+IHtcbiAgICBjaGlsZC5vbmNlKFwiY2xvc2VcIiwgKHN0YXR1cywgc2lnbmFsKSA9PiB7XG4gICAgICByZXNvbHZlKHsgcGlkOiBjaGlsZC5waWQgPz8gMCwgc3RhdHVzLCBzaWduYWwgfSk7XG4gICAgfSk7XG4gIH0pO1xuICBsZXQgY29tcGxldGVkOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gIGxldCByZWxlYXNlSW5wdXQ6ICgoKSA9PiBQcm9taXNlPHZvaWQ+KSB8IHVuZGVmaW5lZDtcbiAgdHJ5IHtcbiAgICBjb21wbGV0ZWQgPSBvcHRpb25zLm93bmVyPy5zcGF3bmVkKGNoaWxkLnBpZCwgdHJ1ZSk7XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgYXdhaXQgY2xvc2VkO1xuICAgIHRocm93IGVycm9yO1xuICB9XG4gIHRyeSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbm5lY3RPdXRwdXQoY2hpbGQsIG9wdGlvbnMpO1xuICAgICAgaWYgKGNoaWxkLnBpZCAhPT0gdW5kZWZpbmVkKSBvcHRpb25zLm9uU3Bhd24/LihjaGlsZC5waWQpO1xuICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICBmYWlsdXJlID0gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgb3V0cHV0IHNldHVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KTtcbiAgICAgIGNoaWxkLnN0ZG91dD8ucmVzdW1lKCk7XG4gICAgICBjaGlsZC5zdGRlcnI/LnJlc3VtZSgpO1xuICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgfVxuICAgIGlmIChjYW5jZWxsaW5nKSB7XG4gICAgICBvcHRpb25zLnNpZ25hbC5hZGRFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgYWJvcnQsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICAgIGlmIChvcHRpb25zLnNpZ25hbC5hYm9ydGVkKSBhYm9ydCgpO1xuICAgIH1cbiAgICByZWxlYXNlSW5wdXQgPSBjb25uZWN0SW5wdXQoXG4gICAgICBjaGlsZCxcbiAgICAgIG9wdGlvbnMuaW5wdXQsXG4gICAgICAoZXJyb3IpID0+IHtcbiAgICAgICAgZmFpbHVyZSA/Pz0gZXJyb3I7XG4gICAgICB9LFxuICAgICAgKCkgPT4ge1xuICAgICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICAgIH0sXG4gICAgKTtcbiAgICBjb25zdCBvdXRjb21lID0gYXdhaXQgY2xvc2VkO1xuICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgcmVsZWFzZUlucHV0ID0gdW5kZWZpbmVkO1xuICAgIGlmIChjYW5jZWxsaW5nICYmIG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgIGlmIChjaGlsZC5waWQgIT09IHVuZGVmaW5lZCAmJiAhb3B0aW9ucy5pbmhlcml0UHJvY2Vzc0dyb3VwKSB7XG4gICAgICBjb25zdCBkZWFkbGluZSA9IERhdGUubm93KCkgKyA1MDAwO1xuICAgICAgZm9yICg7Oykge1xuICAgICAgICB0cnkge1xuICAgICAgICAgIHByb2Nlc3Mua2lsbCgtY2hpbGQucGlkLCAwKTtcbiAgICAgICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgICAgICBjb25zdCBjb2RlID0gKGVycm9yIGFzIE5vZGVKUy5FcnJub0V4Y2VwdGlvbikuY29kZTtcbiAgICAgICAgICBpZiAoY29kZSA9PT0gXCJFU1JDSFwiKSBicmVhaztcbiAgICAgICAgICAvLyBEYXJ3aW4gY2FuIHJlcG9ydCBFUEVSTSB3aGlsZSBhIHRlcm1pbmF0ZWQgcHJvY2VzcyBncm91cCBpcyBiZWluZyByZWFwZWQuXG4gICAgICAgICAgLy8gS2VlcCBvd25lcnNoaXAgdW50aWwgYWJzZW5jZSBpcyBjb25maXJtZWQsIGluY2x1ZGluZyBvbiBjYW5jZWxsYXRpb24uXG4gICAgICAgICAgaWYgKHByb2Nlc3MucGxhdGZvcm0gIT09IFwiZGFyd2luXCIgfHwgY29kZSAhPT0gXCJFUEVSTVwiKSB0aHJvdyBlcnJvcjtcbiAgICAgICAgfVxuICAgICAgICBpZiAoRGF0ZS5ub3coKSA+PSBkZWFkbGluZSkge1xuICAgICAgICAgIGRlc2NlbmRhbnRzQWN0aXZlID0gdHJ1ZTtcbiAgICAgICAgICBmYWlsdXJlID8/PSBuZXcgRXJyb3IoXCJDaGlsZCBkZXNjZW5kYW50cyByZW1haW4gYWN0aXZlOyBwcmVzZXJ2aW5nIG93bmVkIHNjcmF0Y2hcIik7XG4gICAgICAgICAgYnJlYWs7XG4gICAgICAgIH1cbiAgICAgICAgYXdhaXQgZGVsYXkoMTApO1xuICAgICAgfVxuICAgIH1cbiAgICB0cnkge1xuICAgICAgaWYgKCFkZXNjZW5kYW50c0FjdGl2ZSkgY29tcGxldGVkPy4oKTtcbiAgICB9IGNhdGNoIChjYXVzZSkge1xuICAgICAgY29uc3Qgb3duZXJzaGlwID0gY2F1c2UgaW5zdGFuY2VvZiBFcnJvciA/IGNhdXNlIDogbmV3IEVycm9yKFwiQ2hpbGQgb3duZXJzaGlwIHVwZGF0ZSBmYWlsZWRcIiwgeyBjYXVzZSB9KTtcbiAgICAgIGZhaWx1cmUgPSBmYWlsdXJlXG4gICAgICAgID8gbmV3IEFnZ3JlZ2F0ZUVycm9yKFtmYWlsdXJlLCBvd25lcnNoaXBdLCBcIkNoaWxkIGV4ZWN1dGlvbiBhbmQgb3duZXJzaGlwIHVwZGF0ZSBmYWlsZWRcIiwgeyBjYXVzZTogZmFpbHVyZSB9KVxuICAgICAgICA6IG93bmVyc2hpcDtcbiAgICB9XG4gICAgcmV0dXJuIHtcbiAgICAgIC4uLm91dGNvbWUsXG4gICAgICAuLi4oZmFpbHVyZSA/IHsgZXJyb3I6IGZhaWx1cmUgfSA6IHt9KSxcbiAgICAgIC4uLihkZXNjZW5kYW50c0FjdGl2ZSA/IHsgZGVzY2VuZGFudHNBY3RpdmU6IHRydWUgfSA6IHt9KSxcbiAgICB9O1xuICB9IGZpbmFsbHkge1xuICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgb3B0aW9ucy5zaWduYWwucmVtb3ZlRXZlbnRMaXN0ZW5lcihcImFib3J0XCIsIGFib3J0KTtcbiAgICBjYW5jZWxFc2NhbGF0aW9uPy4oKTtcbiAgICBmb3IgKGNvbnN0IHRpbWVyIG9mIHRpbWVycykgY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgfVxufVxuXG4vKiogQ2FwdHVyZSBvbmx5IHNtYWxsIHByb3RvY29sL3F1ZXJ5IG91dHB1dC4gRWZmZWN0ZnVsIHZlcmJvc2UgY29tbWFuZHMgc2hvdWxkIHJldGFpbiBzdHJlYW1lZCBsb2dzIGluc3RlYWQuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gY2FwdHVyZU93bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE9taXQ8T3duZWRDaGlsZE9wdGlvbnMsIFwib3V0cHV0XCIgfCBcImluaGVyaXRPdXRwdXRcIj4sXG4gIGxpbWl0ID0gMTAyNCAqIDEwMjQsXG4pIHtcbiAgY29uc3Qgc3Rkb3V0OiBCdWZmZXJbXSA9IFtdLFxuICAgIHN0ZGVycjogQnVmZmVyW10gPSBbXTtcbiAgbGV0IGJ5dGVzID0gMDtcbiAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoY29tbWFuZCwgYXJncywge1xuICAgIC4uLm9wdGlvbnMsXG4gICAgb3V0cHV0OiAob3V0LCBlcnIpID0+IHtcbiAgICAgIGZvciAoY29uc3QgW3N0cmVhbSwgY2h1bmtzXSBvZiBbXG4gICAgICAgIFtvdXQsIHN0ZG91dF0sXG4gICAgICAgIFtlcnIsIHN0ZGVycl0sXG4gICAgICBdIGFzIGNvbnN0KVxuICAgICAgICBzdHJlYW0ub24oXCJkYXRhXCIsIChjaHVuazogQnVmZmVyKSA9PiB7XG4gICAgICAgICAgYnl0ZXMgKz0gY2h1bmsubGVuZ3RoO1xuICAgICAgICAgIGlmIChieXRlcyA8PSBsaW1pdCkgY2h1bmtzLnB1c2goY2h1bmspO1xuICAgICAgICB9KTtcbiAgICB9LFxuICB9KTtcbiAgcmV0dXJuIHtcbiAgICAuLi5vdXRjb21lLFxuICAgIC4uLihieXRlcyA+IGxpbWl0ID8geyBlcnJvcjogbmV3IEVycm9yKGBDYXB0dXJlZCBjb21tYW5kIG91dHB1dCBleGNlZWRzICR7U3RyaW5nKGxpbWl0KX0gYnl0ZXNgKSB9IDoge30pLFxuICAgIHN0ZG91dDogQnVmZmVyLmNvbmNhdChzdGRvdXQpLnRvU3RyaW5nKFwidXRmOFwiKSxcbiAgICBzdGRlcnI6IEJ1ZmZlci5jb25jYXQoc3RkZXJyKS50b1N0cmluZyhcInV0ZjhcIiksXG4gIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLGFBQXVDO0FBRWhELFNBQVMsY0FBYyxhQUFhO0FBQ3BDLFNBQVMsZ0JBQWdCO0FBRXpCLFNBQVMsMkJBQWdEO0FBQ3pELFNBQVMsdUJBQXVCO0FBOEJ6QixTQUFTLHNCQUFzQjtBQUNwQyxRQUFNLGFBQWEsSUFBSSxnQkFBZ0I7QUFDdkMsUUFBTSxZQUFZLE1BQU07QUFDdEIsZUFBVyxNQUFNO0FBQUEsRUFDbkI7QUFDQSxVQUFRLEdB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
