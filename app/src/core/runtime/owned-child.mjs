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
  if (options.inheritWindowsJob && (!(options.inheritWindowsJob instanceof InheritedWindowsJob) || process.platform !== "win32" || options.owner || options.stopDescendantsOnExit || options.windowsAdmission || options.shareWindowsJob))
    throw new Error("An inherited Windows job owns descendant processes and admission");
  const inherited = options.inheritWindowsJob !== void 0;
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
  processCancellation,
  runOwnedChild
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm93bmVkLWNoaWxkLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3biwgdHlwZSBDaGlsZFByb2Nlc3NCeVN0ZGlvIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHR5cGUgeyBSZWFkYWJsZSwgV3JpdGFibGUgfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHNldFRpbWVvdXQgYXMgZGVsYXkgfSBmcm9tIFwibm9kZTp0aW1lcnMvcHJvbWlzZXNcIjtcbmltcG9ydCB7IGZpbmlzaGVkIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NMb2NrIH0gZnJvbSBcIi4uL3N0b3JhZ2UvcHJvY2Vzcy1sb2NrLmpzXCI7XG5pbXBvcnQge1xuICBJbmhlcml0ZWRXaW5kb3dzSm9iLFxuICBzcGF3bldpbmRvd3NQcm9jZXNzLFxuICBXaW5kb3dzU3VwZXJ2aXNvclN0YXJ0dXBMb3N0LFxuICB0eXBlIFdpbmRvd3NQcm9jZXNzLFxufSBmcm9tIFwiLi93aW5kb3dzLXByb2Nlc3MubWpzXCI7XG5pbXBvcnQgeyBjb21iaW5lRmFpbHVyZXMgfSBmcm9tIFwiLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5cbnR5cGUgT3duZWRDaGlsZCA9IENoaWxkUHJvY2Vzc0J5U3RkaW88V3JpdGFibGUgfCBudWxsLCBSZWFkYWJsZSB8IG51bGwsIFJlYWRhYmxlIHwgbnVsbD47XG5cbmV4cG9ydCBpbnRlcmZhY2UgQ2hpbGRPdXRjb21lIHtcbiAgcGlkOiBudW1iZXI7XG4gIHN0YXR1czogbnVtYmVyIHwgbnVsbDtcbiAgc2lnbmFsOiBOb2RlSlMuU2lnbmFscyB8IG51bGw7XG4gIGVycm9yPzogRXJyb3I7XG4gIGRlc2NlbmRhbnRzQWN0aXZlPzogYm9vbGVhbjtcbn1cblxuZXhwb3J0IGNsYXNzIENoaWxkRHJhaW5VbmNvbmZpcm1lZCBleHRlbmRzIEVycm9yIHtcbiAgY29uc3RydWN0b3IoY29tbWFuZDogc3RyaW5nLCBjYXVzZT86IEVycm9yKSB7XG4gICAgc3VwZXIoYENhbm5vdCBjb25maXJtIHNodXRkb3duIG9mICR7Y29tbWFuZH07IHByZXNlcnZpbmcgb3duZWQgZmlsZXNgLCB7IGNhdXNlIH0pO1xuICB9XG59XG5leHBvcnQgaW50ZXJmYWNlIE93bmVkQ2hpbGRPcHRpb25zIHtcbiAgY3dkOiBzdHJpbmc7XG4gIGVudjogTm9kZUpTLlByb2Nlc3NFbnY7XG4gIHNpZ25hbDogQWJvcnRTaWduYWw7XG4gIG93bmVyPzogUHJvY2Vzc0xvY2s7XG4gIGlucHV0Pzogc3RyaW5nIHwgUmVhZGFibGU7XG4gIGluaGVyaXRJbnB1dD86IGJvb2xlYW47XG4gIGluaGVyaXRPdXRwdXQ/OiBib29sZWFuO1xuICBzaHV0ZG93bj86IFwiY2FuY2VsXCIgfCBcImRyYWluXCI7XG4gIGluaGVyaXRXaW5kb3dzSm9iPzogSW5oZXJpdGVkV2luZG93c0pvYjtcbiAgc2hhcmVXaW5kb3dzSm9iPzogdHJ1ZTtcbiAgc3RvcERlc2NlbmRhbnRzT25FeGl0PzogYm9vbGVhbjtcbiAgd2luZG93c1ZlcmJhdGltQXJndW1lbnRzPzogYm9vbGVhbjtcbiAgd2luZG93c0FkbWlzc2lvbj86IHtcbiAgICBqb2JJZDogc3RyaW5nO1xuICAgIHdhaXQocGlkOiBudW1iZXIsIHNpZ25hbDogQWJvcnRTaWduYWwpOiBQcm9taXNlPHZvaWQ+O1xuICB9O1xuICBvdXRwdXQ/OiAoc3Rkb3V0OiBSZWFkYWJsZSwgc3RkZXJyOiBSZWFkYWJsZSkgPT4gdm9pZDtcbn1cbmV4cG9ydCBmdW5jdGlvbiBwcm9jZXNzQ2FuY2VsbGF0aW9uKCkge1xuICBjb25zdCBjb250cm9sbGVyID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCBpbnRlcnJ1cHQgPSAoKSA9PiB7XG4gICAgY29udHJvbGxlci5hYm9ydCgpO1xuICB9O1xuICBwcm9jZXNzLm9uKFwiU0lHSU5UXCIsIGludGVycnVwdCk7XG4gIHByb2Nlc3Mub24oXCJTSUdURVJNXCIsIGludGVycnVwdCk7XG4gIHJldHVybiB7XG4gICAgc2lnbmFsOiBjb250cm9sbGVyLnNpZ25hbCxcbiAgICBjbG9zZTogKCkgPT4ge1xuICAgICAgcHJvY2Vzcy5vZmYoXCJTSUdJTlRcIiwgaW50ZXJydXB0KTtcbiAgICAgIHByb2Nlc3Mub2ZmKFwiU0lHVEVSTVwiLCBpbnRlcnJ1cHQpO1xuICAgIH0sXG4gIH07XG59XG5cbmZ1bmN0aW9uIGNvbm5lY3RJbnB1dChcbiAgY2hpbGQ6IE93bmVkQ2hpbGQsXG4gIGlucHV0OiBPd25lZENoaWxkT3B0aW9uc1tcImlucHV0XCJdLFxuICBmYWlsOiAoZXJyb3I6IEVycm9yKSA9PiB2b2lkLFxuICBzdG9wOiAoKSA9PiB2b2lkLFxuKTogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkIHtcbiAgaWYgKHR5cGVvZiBpbnB1dCA9PT0gXCJzdHJpbmdcIikge1xuICAgIGNoaWxkLnN0ZGluPy5lbmQoaW5wdXQpO1xuICAgIHJldHVybjtcbiAgfVxuICBpZiAoIWlucHV0KSByZXR1cm47XG4gIGNvbnN0IGZhaWxlZCA9IChlcnJvcjogRXJyb3IpID0+IHtcbiAgICBmYWlsKGVycm9yKTtcbiAgICBpZiAoY2hpbGQuZXhpdENvZGUgPT09IG51bGwgJiYgY2hpbGQuc2lnbmFsQ29kZSA9PT0gbnVsbCkgc3RvcCgpO1xuICB9O1xuICBpbnB1dC5vbmNlKFwiZXJyb3JcIiwgZmFpbGVkKTtcbiAgY2hpbGQuc3RkaW4/Lm9uY2UoXCJlcnJvclwiLCBmYWlsZWQpO1xuICBjb25zdCBjbG9zZWQgPSBmaW5pc2hlZChpbnB1dCwgeyBjbGVhbnVwOiB0cnVlLCByZWFkYWJsZTogdHJ1ZSwgd3JpdGFibGU6IGZhbHNlIH0pLmNhdGNoKChlcnJvcjogdW5rbm93bikgPT4ge1xuICAgIGlmICgoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlICE9PSBcIkVSUl9TVFJFQU1fUFJFTUFUVVJFX0NMT1NFXCIpXG4gICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNoaWxkIGlucHV0IGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgfSk7XG4gIGlmIChpbnB1dC5lcnJvcmVkKSBmYWlsZWQoaW5wdXQuZXJyb3JlZCk7XG4gIGVsc2UgaWYgKGlucHV0LmRlc3Ryb3llZCkgY2hpbGQuc3RkaW4/LmVuZCgpO1xuICBlbHNlIGlmIChjaGlsZC5zdGRpbikgaW5wdXQucGlwZShjaGlsZC5zdGRpbik7XG4gIHJldHVybiBhc3luYyAoKSA9PiB7XG4gICAgaWYgKGNoaWxkLnN0ZGluKSBpbnB1dC51bnBpcGUoY2hpbGQuc3RkaW4pO1xuICAgIGlucHV0LmRlc3Ryb3koKTtcbiAgICBhd2FpdCBjbG9zZWQ7XG4gICAgaW5wdXQucmVtb3ZlTGlzdGVuZXIoXCJlcnJvclwiLCBmYWlsZWQpO1xuICAgIGNoaWxkLnN0ZGluPy5yZW1vdmVMaXN0ZW5lcihcImVycm9yXCIsIGZhaWxlZCk7XG4gIH07XG59XG5mdW5jdGlvbiBjb25uZWN0T3V0cHV0KGNoaWxkOiBPd25lZENoaWxkLCBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyk6IHZvaWQge1xuICBpZiAob3B0aW9ucy5pbmhlcml0T3V0cHV0KSByZXR1cm47XG4gIGlmICghY2hpbGQuc3Rkb3V0IHx8ICFjaGlsZC5zdGRlcnIpIHRocm93IG5ldyBFcnJvcihcIk93bmVkIGNvbW1hbmQgb3V0cHV0IHJlcXVpcmVzIHJlYWRhYmxlIHBpcGVzXCIpO1xuICBpZiAob3B0aW9ucy5vdXRwdXQpIG9wdGlvbnMub3V0cHV0KGNoaWxkLnN0ZG91dCwgY2hpbGQuc3RkZXJyKTtcbiAgZWxzZSB7XG4gICAgY2hpbGQuc3Rkb3V0LnBpcGUocHJvY2Vzcy5zdGRvdXQsIHsgZW5kOiBmYWxzZSB9KTtcbiAgICBjaGlsZC5zdGRlcnIucGlwZShwcm9jZXNzLnN0ZGVyciwgeyBlbmQ6IGZhbHNlIH0pO1xuICB9XG59XG5cbi8qKiBUaGUgc3VwZXJ2aXNvciByZXRhaW5zIGEgam9iIGhhbmRsZSB1bnRpbCBhbGwgZGVzY2VuZGFudHMgYXJlIGdvbmU7IFBJRCBleGl0IGlzIG5vdCBkcmFpbmFnZSBwcm9vZi4gKi9cbmFzeW5jIGZ1bmN0aW9uIHJ1bldpbmRvd3NPd25lZENoaWxkKFxuICBjb21tYW5kOiBzdHJpbmcsXG4gIGFyZ3M6IHN0cmluZ1tdLFxuICBvcHRpb25zOiBPd25lZENoaWxkT3B0aW9ucyxcbik6IFByb21pc2U8Q2hpbGRPdXRjb21lPiB7XG4gIG9wdGlvbnMub3duZXI/LmJlZm9yZVNwYXduKCk7XG4gIGxldCBydW5uaW5nOiBXaW5kb3dzUHJvY2VzcztcbiAgdHJ5IHtcbiAgICBydW5uaW5nID0gYXdhaXQgc3Bhd25XaW5kb3dzUHJvY2Vzcyhjb21tYW5kLCBhcmdzLCB7XG4gICAgICBjd2Q6IG9wdGlvbnMuY3dkLFxuICAgICAgZW52OiBvcHRpb25zLmVudixcbiAgICAgIHN0ZGluOiBvcHRpb25zLmlucHV0ICE9PSB1bmRlZmluZWQgPyBcInBpcGVcIiA6IG9wdGlvbnMuaW5oZXJpdElucHV0ID8gXCJpbmhlcml0XCIgOiBcImlnbm9yZVwiLFxuICAgICAgb3V0cHV0OiBvcHRpb25zLmluaGVyaXRPdXRwdXQgPyBcImluaGVyaXRcIiA6IFwicGlwZVwiLFxuICAgICAgLi4uKG9wdGlvbnMud2luZG93c1ZlcmJhdGltQXJndW1lbnRzID09PSB1bmRlZmluZWRcbiAgICAgICAgPyB7fVxuICAgICAgICA6IHsgd2luZG93c1ZlcmJhdGltQXJndW1lbnRzOiBvcHRpb25zLndpbmRvd3NWZXJiYXRpbUFyZ3VtZW50cyB9KSxcbiAgICAgIC4uLihvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdCA9PT0gdW5kZWZpbmVkID8ge30gOiB7IHN0b3BEZXNjZW5kYW50c09uRXhpdDogb3B0aW9ucy5zdG9wRGVzY2VuZGFudHNPbkV4aXQgfSksXG4gICAgICAuLi4ob3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uID09PSB1bmRlZmluZWQgPyB7fSA6IHsgbWFjaGluZUpvYklkOiBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24uam9iSWQgfSksXG4gICAgICAuLi4ob3B0aW9ucy5zaGFyZVdpbmRvd3NKb2IgPyB7IHNoYXJlSm9iOiB0cnVlIH0gOiB7fSksXG4gICAgfSk7XG4gIH0gY2F0Y2ggKGZhaWx1cmUpIHtcbiAgICB0cnkge1xuICAgICAgb3B0aW9ucy5vd25lcj8uc3Bhd25lZCh1bmRlZmluZWQsIGZhbHNlKTtcbiAgICB9IGNhdGNoIChjbGVhbnVwKSB7XG4gICAgICB0aHJvdyBjb21iaW5lRmFpbHVyZXMoZmFpbHVyZSwgY2xlYW51cCwgXCJXaW5kb3dzIHByb2Nlc3MgcHJlcGFyYXRpb24gYW5kIG93bmVyc2hpcCBjbGVhbnVwIGZhaWxlZFwiKTtcbiAgICB9XG4gICAgdGhyb3cgZmFpbHVyZTtcbiAgfVxuICBjb25zdCBjaGlsZCA9IHJ1bm5pbmcuY2hpbGQ7XG4gIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgY29uc3QgcmVwb3J0ZWQgPSBuZXcgU2V0PEVycm9yPigpO1xuICBjb25zdCBmYWlsID0gKGVycm9yOiBFcnJvcikgPT4ge1xuICAgIGlmIChyZXBvcnRlZC5oYXMoZXJyb3IpKSByZXR1cm47XG4gICAgcmVwb3J0ZWQuYWRkKGVycm9yKTtcbiAgICBmYWlsdXJlID0gZmFpbHVyZSA/IGNvbWJpbmVGYWlsdXJlcyhmYWlsdXJlLCBlcnJvciwgXCJXaW5kb3dzIGNvbW1hbmQgYW5kIGNsZWFudXAgZmFpbGVkXCIpIDogZXJyb3I7XG4gIH07XG4gIGNoaWxkLm9uKFwiZXJyb3JcIiwgZmFpbCk7XG4gIGNoaWxkLnN0ZGluPy5vbihcImVycm9yXCIsIGZhaWwpO1xuICBsZXQgY29tcGxldGVkOiAoKCkgPT4gdm9pZCkgfCB1bmRlZmluZWQ7XG4gIGxldCByZWxlYXNlSW5wdXQ6ICgoKSA9PiBQcm9taXNlPHZvaWQ+KSB8IHVuZGVmaW5lZDtcbiAgY29uc3QgY2FuY2VsbGluZyA9IG9wdGlvbnMuc2h1dGRvd24gIT09IFwiZHJhaW5cIjtcbiAgY29uc3QgY2FuY2VsID0gKCkgPT4ge1xuICAgIHJ1bm5pbmcuY2FuY2VsKCk7XG4gIH07XG4gIHRyeSB7XG4gICAgdHJ5IHtcbiAgICAgIGNvbXBsZXRlZCA9IG9wdGlvbnMub3duZXI/LnNwYXduZWQoY2hpbGQucGlkLCBmYWxzZSwgdHJ1ZSk7XG4gICAgICBjb25uZWN0T3V0cHV0KGNoaWxkLCBvcHRpb25zKTtcbiAgICAgIGlmIChjYW5jZWxsaW5nKSB7XG4gICAgICAgIG9wdGlvbnMuc2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBjYW5jZWwsIHsgb25jZTogdHJ1ZSB9KTtcbiAgICAgICAgaWYgKG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIGNhbmNlbCgpO1xuICAgICAgfVxuICAgICAgaWYgKG9wdGlvbnMud2luZG93c0FkbWlzc2lvbikge1xuICAgICAgICBhd2FpdCBydW5uaW5nLnJlYWR5O1xuICAgICAgICBpZiAoIWNoaWxkLnBpZCkgdGhyb3cgbmV3IEVycm9yKFwiVGhlIFdpbmRvd3Mgam9iIHN1cGVydmlzb3IgaGFzIG5vIHByb2Nlc3MgSURcIik7XG4gICAgICAgIGNvbnN0IHN0b3BwZWQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gICAgICAgIHZvaWQgcnVubmluZy5jb21wbGV0aW9uLnRoZW4oKCkgPT4ge1xuICAgICAgICAgIHN0b3BwZWQuYWJvcnQobmV3IEVycm9yKFwiVGhlIFdpbmRvd3Mgam9iIHN1cGVydmlzb3IgZW5kZWQgd2hpbGUgYXdhaXRpbmcgbWFjaGluZSBhZG1pc3Npb25cIikpO1xuICAgICAgICB9KTtcbiAgICAgICAgYXdhaXQgb3B0aW9ucy53aW5kb3dzQWRtaXNzaW9uLndhaXQoY2hpbGQucGlkLCBBYm9ydFNpZ25hbC5hbnkoW29wdGlvbnMuc2lnbmFsLCBzdG9wcGVkLnNpZ25hbF0pKTtcbiAgICAgIH1cbiAgICAgIGF3YWl0IHJ1bm5pbmcuYWRtaXQoKTtcbiAgICAgIHJlbGVhc2VJbnB1dCA9IGNvbm5lY3RJbnB1dChjaGlsZCwgb3B0aW9ucy5pbnB1dCwgZmFpbCwgY2FuY2VsKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgZmFpbChlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJXaW5kb3dzIGNvbW1hbmQgc2V0dXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIGNoaWxkLnN0ZG91dD8ucmVzdW1lKCk7XG4gICAgICBjaGlsZC5zdGRlcnI/LnJlc3VtZSgpO1xuICAgICAgY2FuY2VsKCk7XG4gICAgfVxuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5uaW5nLmNvbXBsZXRpb247XG4gICAgaWYgKG91dGNvbWUuZXJyb3IpIGZhaWwob3V0Y29tZS5lcnJvcik7XG4gICAgdHJ5IHtcbiAgICAgIGF3YWl0IHJlbGVhc2VJbnB1dD8uKCk7XG4gICAgICByZWxlYXNlSW5wdXQgPSB1bmRlZmluZWQ7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBjb21tYW5kIGlucHV0IGNsZWFudXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICB9XG4gICAgaWYgKCFvdXRjb21lLmpvYkVtcHR5KSB7XG4gICAgICB0cnkge1xuICAgICAgICBvcHRpb25zLm93bmVyPy5tYXJrVW5jZXJ0YWluKCk7XG4gICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICBmYWlsKGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihcIkNhbm5vdCByZXRhaW4gdW5jZXJ0YWluIHByb2Nlc3Mgb3duZXJzaGlwXCIsIHsgY2F1c2U6IGVycm9yIH0pKTtcbiAgICAgIH1cbiAgICAgIGZhaWwobmV3IEVycm9yKGBXaW5kb3dzIHByb2Nlc3MgdGVybWluYXRpb24gaXMgdW5jZXJ0YWluOyBwcmVzZXJ2aW5nICR7cnVubmluZy5kaXJlY3Rvcnl9YCkpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBydW5uaW5nLmRpc3Bvc2UoKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBwcm9jZXNzIHNjcmF0Y2ggY2xlYW51cCBmYWlsZWRcIiwgeyBjYXVzZTogZXJyb3IgfSkpO1xuICAgICAgfVxuICAgICAgdHJ5IHtcbiAgICAgICAgY29tcGxldGVkPy4oKTtcbiAgICAgIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgICAgIGZhaWwoZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiV2luZG93cyBwcm9jZXNzIG93bmVyc2hpcCBjbGVhbnVwIGZhaWxlZFwiLCB7IGNhdXNlOiBlcnJvciB9KSk7XG4gICAgICB9XG4gICAgfVxuICAgIHJldHVybiB7XG4gICAgICBwaWQ6IG91dGNvbWUucGlkLFxuICAgICAgc3RhdHVzOiBvdXRjb21lLnN0YXR1cyxcbiAgICAgIHNpZ25hbDogbnVsbCxcbiAgICAgIC4uLihmYWlsdXJlID8geyBlcnJvcjogZmFpbHVyZSB9IDoge30pLFxuICAgICAgLi4uKCFvdXRjb21lLmpvYkVtcHR5ID8geyBkZXNjZW5kYW50c0FjdGl2ZTogdHJ1ZSB9IDoge30pLFxuICAgIH07XG4gIH0gZmluYWxseSB7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICBvcHRpb25zLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgY2FuY2VsKTtcbiAgfVxufVxuXG4vKiogT3duIHRoZSBjb21wbGV0ZSBjaGlsZCBncm91cCB0aHJvdWdoIGNhbmNlbGxhdGlvbiBhbmQgcmVhcGluZywgYmVmb3JlIGl0cyBzY3JhdGNoIGRhdGEgY2FuIGJlIHJlbGVhc2VkLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJ1bk93bmVkQ2hpbGQoXG4gIGNvbW1hbmQ6IHN0cmluZyxcbiAgYXJnczogc3RyaW5nW10sXG4gIG9wdGlvbnM6IE93bmVkQ2hpbGRPcHRpb25zLFxuKTogUHJvbWlzZTxDaGlsZE91dGNvbWU+IHtcbiAgb3B0aW9ucy5zaWduYWwudGhyb3dJZkFib3J0ZWQoKTtcbiAgaWYgKG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZCAmJiBvcHRpb25zLmluaGVyaXRJbnB1dClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJDaGlsZCBpbnB1dCBtdXN0IGJlIHN1cHBsaWVkIG9yIGluaGVyaXRlZCwgbm90IGJvdGhcIik7XG4gIGlmIChvcHRpb25zLmluaGVyaXRPdXRwdXQgJiYgb3B0aW9ucy5vdXRwdXQpIHRocm93IG5ldyBFcnJvcihcIkNoaWxkIG91dHB1dCBtdXN0IGJlIGNhcHR1cmVkIG9yIGluaGVyaXRlZCwgbm90IGJvdGhcIik7XG4gIGlmIChcbiAgICBvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iICYmXG4gICAgKCEob3B0aW9ucy5pbmhlcml0V2luZG93c0pvYiBpbnN0YW5jZW9mIEluaGVyaXRlZFdpbmRvd3NKb2IpIHx8XG4gICAgICBwcm9jZXNzLnBsYXRmb3JtICE9PSBcIndpbjMyXCIgfHxcbiAgICAgIG9wdGlvbnMub3duZXIgfHxcbiAgICAgIG9wdGlvbnMuc3RvcERlc2NlbmRhbnRzT25FeGl0IHx8XG4gICAgICBvcHRpb25zLndpbmRvd3NBZG1pc3Npb24gfHxcbiAgICAgIG9wdGlvbnMuc2hhcmVXaW5kb3dzSm9iKVxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiQW4gaW5oZXJpdGVkIFdpbmRvd3Mgam9iIG93bnMgZGVzY2VuZGFudCBwcm9jZXNzZXMgYW5kIGFkbWlzc2lvblwiKTtcbiAgY29uc3QgaW5oZXJpdGVkID0gb3B0aW9ucy5pbmhlcml0V2luZG93c0pvYiAhPT0gdW5kZWZpbmVkO1xuICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmICFvcHRpb25zLmluaGVyaXRXaW5kb3dzSm9iKSB7XG4gICAgY29uc3QgaW5wdXQgPSB0eXBlb2Ygb3B0aW9ucy5pbnB1dCA9PT0gXCJzdHJpbmdcIiA/IHVuZGVmaW5lZCA6IG9wdGlvbnMuaW5wdXQ7XG4gICAgLy8gVGhlIHN1cGVydmlzb3Igc3RhcnRzIGFzeW5jaHJvbm91c2x5LiBUaGUgY2FsbGVyIG1heSBkZXN0cm95IHRoZSBzdHJlYW0gYmVmb3JlIGl0IGNvbm5lY3RzLlxuICAgIGNvbnN0IHdhaXRGb3JDb25uZWN0aW9uID0gKCkgPT4gdW5kZWZpbmVkO1xuICAgIGlucHV0Py5vbihcImVycm9yXCIsIHdhaXRGb3JDb25uZWN0aW9uKTtcbiAgICB0cnkge1xuICAgICAgY29uc3QgZmlyc3QgPSBhd2FpdCBydW5XaW5kb3dzT3duZWRDaGlsZChjb21tYW5kLCBhcmdzLCBvcHRpb25zKTtcbiAgICAgIGlmICghKGZpcnN0LmVycm9yIGluc3RhbmNlb2YgV2luZG93c1N1cGVydmlzb3JTdGFydHVwTG9zdCkgfHwgb3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgcmV0dXJuIGZpcnN0O1xuICAgICAgLy8gVGhlIHN1cGVydmlzb3IgY2xvc2VkIGJlZm9yZSB0aGUgdGFyZ2V0IHdhcyBhZG1pdHRlZC4gSXRzIHNjcmF0Y2ggYW5kIG93bmVyc2hpcCBoYXZlIGJlZW4gcmVsZWFzZWQuXG4gICAgICBjb25zdCByZXRyeSA9IGF3YWl0IHJ1bldpbmRvd3NPd25lZENoaWxkKGNvbW1hbmQsIGFyZ3MsIG9wdGlvbnMpO1xuICAgICAgcmV0dXJuIHJldHJ5LmVycm9yXG4gICAgICAgID8geyAuLi5yZXRyeSwgZXJyb3I6IGNvbWJpbmVGYWlsdXJlcyhmaXJzdC5lcnJvciwgcmV0cnkuZXJyb3IsIFwiV2luZG93cyBzdXBlcnZpc29yIHJldHJ5IGZhaWxlZFwiKSB9XG4gICAgICAgIDogcmV0cnk7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGlucHV0Py5vZmYoXCJlcnJvclwiLCB3YWl0Rm9yQ29ubmVjdGlvbik7XG4gICAgfVxuICB9XG4gIG9wdGlvbnMub3duZXI/LmJlZm9yZVNwYXduKCk7XG4gIGNvbnN0IGNhbmNlbGxpbmcgPSBvcHRpb25zLnNodXRkb3duICE9PSBcImRyYWluXCI7XG4gIGxldCBjaGlsZDogT3duZWRDaGlsZDtcbiAgdHJ5IHtcbiAgICBjb25zdCBzZXR0aW5ncyA9IHtcbiAgICAgIGN3ZDogb3B0aW9ucy5jd2QsXG4gICAgICBlbnY6IG9wdGlvbnMuZW52LFxuICAgICAgZGV0YWNoZWQ6ICFpbmhlcml0ZWQsXG4gICAgICAvLyBDUkVBVEVfTk9fV0lORE9XIHdvdWxkIGRldGFjaCBjb21waWxlciB3b3JrZXJzIGZyb20gdGhlaXIgcHJpdmF0ZSBVVEYtOCBjb25zb2xlLlxuICAgICAgd2luZG93c0hpZGU6IG9wdGlvbnMuZW52LldPUktCRU5DSF9OQVRJVkVfVVRGOF9DT05TT0xFICE9PSBcIjFcIixcbiAgICAgIHdpbmRvd3NWZXJiYXRpbUFyZ3VtZW50czogb3B0aW9ucy53aW5kb3dzVmVyYmF0aW1Bcmd1bWVudHMgPz8gZmFsc2UsXG4gICAgfTtcbiAgICBjb25zdCBvdXRwdXQgPSBvcHRpb25zLmluaGVyaXRPdXRwdXQgPyBcImluaGVyaXRcIiA6IFwicGlwZVwiO1xuICAgIGNoaWxkID1cbiAgICAgIG9wdGlvbnMuaW5wdXQgIT09IHVuZGVmaW5lZFxuICAgICAgICA/IHNwYXduKGNvbW1hbmQsIGFyZ3MsIHsgLi4uc2V0dGluZ3MsIHN0ZGlvOiBbXCJwaXBlXCIsIG91dHB1dCwgb3V0cHV0XSB9KVxuICAgICAgICA6IHNwYXduKGNvbW1hbmQsIGFyZ3MsIHsgLi4uc2V0dGluZ3MsIHN0ZGlvOiBbb3B0aW9ucy5pbmhlcml0SW5wdXQgPyBcImluaGVyaXRcIiA6IFwiaWdub3JlXCIsIG91dHB1dCwgb3V0cHV0XSB9KTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBvcHRpb25zLm93bmVyPy5zcGF3bmVkKHVuZGVmaW5lZCwgZmFsc2UpO1xuICAgIHRocm93IGVycm9yO1xuICB9XG4gIGxldCBmYWlsdXJlOiBFcnJvciB8IHVuZGVmaW5lZDtcbiAgbGV0IGRlc2NlbmRhbnRzQWN0aXZlID0gZmFsc2U7XG4gIGNvbnN0IHN0b3AgPSAoc2lnbmFsOiBOb2RlSlMuU2lnbmFscykgPT4ge1xuICAgIGlmIChjaGlsZC5waWQgPT09IHVuZGVmaW5lZCkgcmV0dXJuO1xuICAgIHRyeSB7XG4gICAgICBwcm9jZXNzLmtpbGwoaW5oZXJpdGVkID8gY2hpbGQucGlkIDogLWNoaWxkLnBpZCwgc2lnbmFsKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgaWYgKChlcnJvciBhcyBOb2RlSlMuRXJybm9FeGNlcHRpb24pLmNvZGUgIT09IFwiRVNSQ0hcIilcbiAgICAgICAgZmFpbHVyZSA/Pz0gZXJyb3IgaW5zdGFuY2VvZiBFcnJvciA/IGVycm9yIDogbmV3IEVycm9yKFwiQ2hpbGQgdGVybWluYXRpb24gZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pO1xuICAgIH1cbiAgfTtcbiAgY29uc3QgdGltZXJzOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRUaW1lb3V0PltdID0gW107XG4gIGlmIChvcHRpb25zLnN0b3BEZXNjZW5kYW50c09uRXhpdClcbiAgICBjaGlsZC5vbmNlKFwiZXhpdFwiLCAoKSA9PiB7XG4gICAgICBzdG9wKFwiU0lHVEVSTVwiKTtcbiAgICAgIHRpbWVycy5wdXNoKFxuICAgICAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICAgICAgfSwgMjAwMCksXG4gICAgICApO1xuICAgIH0pO1xuICBjb25zdCBhYm9ydCA9ICgpID0+IHtcbiAgICBzdG9wKFwiU0lHSU5UXCIpO1xuICAgIHRpbWVycy5wdXNoKFxuICAgICAgc2V0VGltZW91dCgoKSA9PiB7XG4gICAgICAgIHN0b3AoXCJTSUdURVJNXCIpO1xuICAgICAgfSwgNTAwMCksXG4gICAgICBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgICAgc3RvcChcIlNJR0tJTExcIik7XG4gICAgICB9LCAxMDAwMCksXG4gICAgKTtcbiAgfTtcbiAgY2hpbGQub24oXCJlcnJvclwiLCAoZXJyb3IpID0+IHtcbiAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgfSk7XG4gIGNoaWxkLnN0ZGluPy5vbihcImVycm9yXCIsIChlcnJvcikgPT4ge1xuICAgIGZhaWx1cmUgPz89IGVycm9yO1xuICB9KTtcbiAgY29uc3QgY2xvc2VkID0gbmV3IFByb21pc2U8Q2hpbGRPdXRjb21lPigocmVzb2x2ZSkgPT4ge1xuICAgIGNoaWxkLm9uY2UoXCJjbG9zZVwiLCAoc3RhdHVzLCBzaWduYWwpID0+IHtcbiAgICAgIHJlc29sdmUoeyBwaWQ6IGNoaWxkLnBpZCA/PyAwLCBzdGF0dXMsIHNpZ25hbCB9KTtcbiAgICB9KTtcbiAgfSk7XG4gIGxldCBjb21wbGV0ZWQ6ICgoKSA9PiB2b2lkKSB8IHVuZGVmaW5lZDtcbiAgbGV0IHJlbGVhc2VJbnB1dDogKCgpID0+IFByb21pc2U8dm9pZD4pIHwgdW5kZWZpbmVkO1xuICB0cnkge1xuICAgIGNvbXBsZXRlZCA9IG9wdGlvbnMub3duZXI/LnNwYXduZWQoY2hpbGQucGlkLCB0cnVlKTtcbiAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICBhd2FpdCBjbG9zZWQ7XG4gICAgdGhyb3cgZXJyb3I7XG4gIH1cbiAgdHJ5IHtcbiAgICB0cnkge1xuICAgICAgY29ubmVjdE91dHB1dChjaGlsZCwgb3B0aW9ucyk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGZhaWx1cmUgPSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoXCJDaGlsZCBvdXRwdXQgc2V0dXAgZmFpbGVkXCIsIHsgY2F1c2U6IGVycm9yIH0pO1xuICAgICAgY2hpbGQuc3Rkb3V0Py5yZXN1bWUoKTtcbiAgICAgIGNoaWxkLnN0ZGVycj8ucmVzdW1lKCk7XG4gICAgICBzdG9wKFwiU0lHS0lMTFwiKTtcbiAgICB9XG4gICAgaWYgKGNhbmNlbGxpbmcpIHtcbiAgICAgIG9wdGlvbnMuc2lnbmFsLmFkZEV2ZW50TGlzdGVuZXIoXCJhYm9ydFwiLCBhYm9ydCwgeyBvbmNlOiB0cnVlIH0pO1xuICAgICAgaWYgKG9wdGlvbnMuc2lnbmFsLmFib3J0ZWQpIGFib3J0KCk7XG4gICAgfVxuICAgIHJlbGVhc2VJbnB1dCA9IGNvbm5lY3RJbnB1dChcbiAgICAgIGNoaWxkLFxuICAgICAgb3B0aW9ucy5pbnB1dCxcbiAgICAgIChlcnJvcikgPT4ge1xuICAgICAgICBmYWlsdXJlID8/PSBlcnJvcjtcbiAgICAgIH0sXG4gICAgICAoKSA9PiB7XG4gICAgICAgIHN0b3AoXCJTSUdLSUxMXCIpO1xuICAgICAgfSxcbiAgICApO1xuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBjbG9zZWQ7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICByZWxlYXNlSW5wdXQgPSB1bmRlZmluZWQ7XG4gICAgaWYgKGNhbmNlbGxpbmcgJiYgb3B0aW9ucy5zaWduYWwuYWJvcnRlZCkgc3RvcChcIlNJR0tJTExcIik7XG4gICAgaWYgKGNoaWxkLnBpZCAhPT0gdW5kZWZpbmVkICYmICFpbmhlcml0ZWQpIHtcbiAgICAgIGNvbnN0IGRlYWRsaW5lID0gRGF0ZS5ub3coKSArIDUwMDA7XG4gICAgICBmb3IgKDs7KSB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgcHJvY2Vzcy5raWxsKC1jaGlsZC5waWQsIDApO1xuICAgICAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgICAgIGNvbnN0IGNvZGUgPSAoZXJyb3IgYXMgTm9kZUpTLkVycm5vRXhjZXB0aW9uKS5jb2RlO1xuICAgICAgICAgIGlmIChjb2RlID09PSBcIkVTUkNIXCIpIGJyZWFrO1xuICAgICAgICAgIC8vIERhcndpbiBjYW4gcmVwb3J0IEVQRVJNIHdoaWxlIGEgdGVybWluYXRlZCBwcm9jZXNzIGdyb3VwIGlzIGJlaW5nIHJlYXBlZC5cbiAgICAgICAgICAvLyBLZWVwIG93bmVyc2hpcCB1bnRpbCBhYnNlbmNlIGlzIGNvbmZpcm1lZCwgaW5jbHVkaW5nIG9uIGNhbmNlbGxhdGlvbi5cbiAgICAgICAgICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSAhPT0gXCJkYXJ3aW5cIiB8fCBjb2RlICE9PSBcIkVQRVJNXCIpIHRocm93IGVycm9yO1xuICAgICAgICB9XG4gICAgICAgIGlmIChEYXRlLm5vdygpID49IGRlYWRsaW5lKSB7XG4gICAgICAgICAgZGVzY2VuZGFudHNBY3RpdmUgPSB0cnVlO1xuICAgICAgICAgIGZhaWx1cmUgPz89IG5ldyBFcnJvcihcIkNoaWxkIGRlc2NlbmRhbnRzIHJlbWFpbiBhY3RpdmU7IHByZXNlcnZpbmcgb3duZWQgc2NyYXRjaFwiKTtcbiAgICAgICAgICBicmVhaztcbiAgICAgICAgfVxuICAgICAgICBhd2FpdCBkZWxheSgxMCk7XG4gICAgICB9XG4gICAgfVxuICAgIHRyeSB7XG4gICAgICBpZiAoIWRlc2NlbmRhbnRzQWN0aXZlKSBjb21wbGV0ZWQ/LigpO1xuICAgIH0gY2F0Y2ggKGNhdXNlKSB7XG4gICAgICBjb25zdCBvd25lcnNoaXAgPSBjYXVzZSBpbnN0YW5jZW9mIEVycm9yID8gY2F1c2UgOiBuZXcgRXJyb3IoXCJDaGlsZCBvd25lcnNoaXAgdXBkYXRlIGZhaWxlZFwiLCB7IGNhdXNlIH0pO1xuICAgICAgZmFpbHVyZSA9IGZhaWx1cmVcbiAgICAgICAgPyBuZXcgQWdncmVnYXRlRXJyb3IoW2ZhaWx1cmUsIG93bmVyc2hpcF0sIFwiQ2hpbGQgZXhlY3V0aW9uIGFuZCBvd25lcnNoaXAgdXBkYXRlIGZhaWxlZFwiLCB7IGNhdXNlOiBmYWlsdXJlIH0pXG4gICAgICAgIDogb3duZXJzaGlwO1xuICAgIH1cbiAgICByZXR1cm4ge1xuICAgICAgLi4ub3V0Y29tZSxcbiAgICAgIC4uLihmYWlsdXJlID8geyBlcnJvcjogZmFpbHVyZSB9IDoge30pLFxuICAgICAgLi4uKGRlc2NlbmRhbnRzQWN0aXZlID8geyBkZXNjZW5kYW50c0FjdGl2ZTogdHJ1ZSB9IDoge30pLFxuICAgIH07XG4gIH0gZmluYWxseSB7XG4gICAgYXdhaXQgcmVsZWFzZUlucHV0Py4oKTtcbiAgICBvcHRpb25zLnNpZ25hbC5yZW1vdmVFdmVudExpc3RlbmVyKFwiYWJvcnRcIiwgYWJvcnQpO1xuICAgIGZvciAoY29uc3QgdGltZXIgb2YgdGltZXJzKSBjbGVhclRpbWVvdXQodGltZXIpO1xuICB9XG59XG5cbi8qKiBDYXB0dXJlIG9ubHkgc21hbGwgcHJvdG9jb2wvcXVlcnkgb3V0cHV0LiBFZmZlY3RmdWwgdmVyYm9zZSBjb21tYW5kcyBzaG91bGQgcmV0YWluIHN0cmVhbWVkIGxvZ3MgaW5zdGVhZC4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBjYXB0dXJlT3duZWRDaGlsZChcbiAgY29tbWFuZDogc3RyaW5nLFxuICBhcmdzOiBzdHJpbmdbXSxcbiAgb3B0aW9uczogT21pdDxPd25lZENoaWxkT3B0aW9ucywgXCJvdXRwdXRcIiB8IFwiaW5oZXJpdE91dHB1dFwiPixcbiAgbGltaXQgPSAxMDI0ICogMTAyNCxcbiAgZm9yd2FyZFN0ZGVycj86IFdyaXRhYmxlLFxuKSB7XG4gIGNvbnN0IHN0ZG91dDogQnVmZmVyW10gPSBbXSxcbiAgICBzdGRlcnI6IEJ1ZmZlcltdID0gW107XG4gIGxldCBieXRlcyA9IDA7XG4gIGxldCBvdmVyZmxvdzogRXJyb3IgfCB1bmRlZmluZWQ7XG4gIGNvbnN0IGNhbmNlbGxhdGlvbiA9IG5ldyBBYm9ydENvbnRyb2xsZXIoKTtcbiAgY29uc3Qgb3V0Y29tZSA9IGF3YWl0IHJ1bk93bmVkQ2hpbGQoY29tbWFuZCwgYXJncywge1xuICAgIC4uLm9wdGlvbnMsXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC5hbnkoW29wdGlvbnMuc2lnbmFsLCBjYW5jZWxsYXRpb24uc2lnbmFsXSksXG4gICAgb3V0cHV0OiAob3V0LCBlcnIpID0+IHtcbiAgICAgIGlmIChmb3J3YXJkU3RkZXJyKSBlcnIucGlwZShmb3J3YXJkU3RkZXJyLCB7IGVuZDogZmFsc2UgfSk7XG4gICAgICBmb3IgKGNvbnN0IFtzdHJlYW0sIGNodW5rc10gb2YgW1xuICAgICAgICBbb3V0LCBzdGRvdXRdLFxuICAgICAgICBbZXJyLCBzdGRlcnJdLFxuICAgICAgXSBhcyBjb25zdClcbiAgICAgICAgc3RyZWFtLm9uKFwiZGF0YVwiLCAoY2h1bms6IEJ1ZmZlcikgPT4ge1xuICAgICAgICAgIGlmIChvdmVyZmxvdyB8fCAoZm9yd2FyZFN0ZGVyciAmJiBzdHJlYW0gPT09IGVycikpIHJldHVybjtcbiAgICAgICAgICBieXRlcyArPSBjaHVuay5sZW5ndGg7XG4gICAgICAgICAgaWYgKGJ5dGVzIDw9IGxpbWl0KSBjaHVua3MucHVzaChjaHVuayk7XG4gICAgICAgICAgZWxzZSB7XG4gICAgICAgICAgICBvdmVyZmxvdyA9IG5ldyBFcnJvcihgJHtjb21tYW5kfTogY2FwdHVyZWQgb3V0cHV0IGV4Y2VlZHMgJHtTdHJpbmcobGltaXQpfSBieXRlc2ApO1xuICAgICAgICAgICAgY2FuY2VsbGF0aW9uLmFib3J0KG92ZXJmbG93KTtcbiAgICAgICAgICB9XG4gICAgICAgIH0pO1xuICAgIH0sXG4gIH0pO1xuICByZXR1cm4ge1xuICAgIC4uLm91dGNvbWUsXG4gICAgLi4uKG92ZXJmbG93XG4gICAgICA/IHsgZXJyb3I6IG91dGNvbWUuZXJyb3IgPyBjb21iaW5lRmFpbHVyZXMob3ZlcmZsb3csIG91dGNvbWUuZXJyb3IsIG92ZXJmbG93Lm1lc3NhZ2UpIDogb3ZlcmZsb3cgfVxuICAgICAgOiB7fSksXG4gICAgc3Rkb3V0OiBCdWZmZXIuY29uY2F0KHN0ZG91dCkudG9TdHJpbmcoXCJ1dGY4XCIpLFxuICAgIHN0ZGVycjogQnVmZmVyLmNvbmNhdChzdGRlcnIpLnRvU3RyaW5nKFwidXRmOFwiKSxcbiAgfTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsYUFBdUM7QUFFaEQsU0FBUyxjQUFjLGFBQWE7QUFDcEMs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QztBQUN6RCxpQkFBVyxDQUFDLFFBQVEsTUFBTSxLQUFLO0FBQUEsUUFDN0IsQ0FBQyxLQUFLLE1BQU07QUFBQSxRQUNaLENBQUMsS0FBSyxNQUFNO0FBQUEsTUFDZDtBQUNFLGVBQU8sR0FBRyxRQUFRLENBQUMsVUFBa0I7QUFDbkMsY0FBSSxZQUFhLGlCQUFpQixXQUFXLElBQU07QUFDbkQsbUJBQVMsTUFBTTtBQUNmLGNBQUksU0FBUyxNQUFPLFFBQU8sS0FBSyxLQUFLO0FBQUEsZUFDaEM7QUFDSCx1QkFBVyxJQUFJLE1BQU0sR0FBRyxPQUFPLDZCQUE2QixPQUFPLEtBQUssQ0FBQyxRQUFRO0FBQ2pGLHlCQUFhLE1BQU0sUUFBUTtBQUFBLFVBQzdCO0FBQUEsUUFDRixDQUFDO0FBQUEsSUFDTDtBQUFBLEVBQ0YsQ0FBQztBQUNELFNBQU87QUFBQSxJQUNMLEdBQUc7QUFBQSxJQUNILEdBQUksV0FDQSxFQUFFLE9BQU8sUUFBUSxRQUFRLGdCQUFnQixVQUFVLFFBQVEsT0FBTyxTQUFTLE9BQU8sSUFBSSxTQUFTLElBQy9GLENBQUM7QUFBQSxJQUNMLFFBQVEsT0FBTyxPQUFPLE1BQU0sRUFBRSxTQUFTLE1BQU07QUFBQSxJQUM3QyxRQUFRLE9BQU8sT0FBTyxNQUFNLEVBQUUsU0FBUyxNQUFNO0FBQUEsRUFDL0M7QUFDRjsiLCJuYW1lcyI6WyJmYWlsdXJlIl0sImZpbGUiOiJhcHAvc3JjL2NvcmUvcnVudGltZS9vd25lZC1jaGlsZC5tanMifQ==
