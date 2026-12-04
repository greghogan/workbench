import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { finished } from "node:stream/promises";
import type { ProcessLock } from "../storage/process-lock.js";
import {
  InheritedWindowsJob,
  spawnWindowsProcess,
  WindowsSupervisorStartupLost,
  type WindowsProcess,
} from "./windows-process.mjs";
import { combineFailures } from "../diagnostics/diagnostic-errors.mjs";

type OwnedChild = ChildProcessByStdio<Writable | null, Readable | null, Readable | null>;

export interface ChildOutcome {
  pid: number;
  status: number | null;
  signal: NodeJS.Signals | null;
  error?: Error;
  descendantsActive?: boolean;
}

export class ChildDrainUnconfirmed extends Error {
  constructor(command: string, cause?: Error) {
    super(`Cannot confirm shutdown of ${command}; preserving owned files`, { cause });
  }
}
export interface OwnedChildOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  owner?: ProcessLock;
  input?: string | Readable;
  inheritInput?: boolean;
  inheritOutput?: boolean;
  mergeToStderr?: boolean;
  shutdown?: "cancel" | "drain";
  inheritProcessGroup?: boolean;
  inheritWindowsJob?: InheritedWindowsJob;
  shareWindowsJob?: true;
  stopDescendantsOnExit?: boolean;
  windowsVerbatimArguments?: boolean;
  windowsAdmission?: {
    jobId: string;
    wait(pid: number, signal: AbortSignal): Promise<void>;
  };
  output?: (stdout: Readable, stderr: Readable) => void;
  onSpawn?: (pid: number) => void;
}
export function processCancellation() {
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
    },
  };
}

/** Own the process listeners only for the outermost command. Nested operations take its signal. */
export async function withProcessCancellation<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const owner = processCancellation();
  try {
    return await run(owner.signal);
  } finally {
    owner.close();
  }
}

/** Escalate a graceful shutdown that leaves the child alive. */
export function escalateChildTermination(stop: (signal: NodeJS.Signals) => void): () => void {
  const terminate = setTimeout(() => {
    stop("SIGTERM");
  }, 5_000);
  const force = setTimeout(() => {
    stop("SIGKILL");
  }, 10_000);
  return () => {
    clearTimeout(terminate);
    clearTimeout(force);
  };
}

function connectInput(
  child: OwnedChild,
  input: OwnedChildOptions["input"],
  fail: (error: Error) => void,
  stop: () => void,
): (() => Promise<void>) | undefined {
  if (typeof input === "string") {
    child.stdin?.end(input);
    return;
  }
  if (!input) return;
  const failed = (error: Error) => {
    fail(error);
    if (child.exitCode === null && child.signalCode === null) stop();
  };
  input.once("error", failed);
  child.stdin?.once("error", failed);
  const closed = finished(input, { cleanup: true, readable: true, writable: false }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ERR_STREAM_PREMATURE_CLOSE")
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
function connectOutput(child: OwnedChild, options: OwnedChildOptions): void {
  if (options.inheritOutput) return;
  if (!child.stdout || !child.stderr) throw new Error("Owned command output requires readable pipes");
  if (options.output) options.output(child.stdout, child.stderr);
  else {
    child.stdout.pipe(options.mergeToStderr ? process.stderr : process.stdout, { end: false });
    child.stderr.pipe(process.stderr, { end: false });
  }
}

/** The supervisor retains a job handle until all descendants are gone; PID exit is not drainage proof. */
async function runWindowsOwnedChild(
  command: string,
  args: string[],
  options: OwnedChildOptions,
): Promise<ChildOutcome> {
  options.owner?.beforeSpawn();
  let running: WindowsProcess;
  try {
    running = await spawnWindowsProcess(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdin: options.input !== undefined ? "pipe" : options.inheritInput ? "inherit" : "ignore",
      output: options.inheritOutput ? "inherit" : "pipe",
      ...(options.windowsVerbatimArguments === undefined
        ? {}
        : { windowsVerbatimArguments: options.windowsVerbatimArguments }),
      ...(options.stopDescendantsOnExit === undefined ? {} : { stopDescendantsOnExit: options.stopDescendantsOnExit }),
      ...(options.windowsAdmission === undefined ? {} : { machineJobId: options.windowsAdmission.jobId }),
      ...(options.shareWindowsJob ? { shareJob: true } : {}),
    });
  } catch (failure) {
    try {
      options.owner?.spawned(undefined, false);
    } catch (cleanup) {
      throw combineFailures(failure, cleanup, "Windows process preparation and ownership cleanup failed");
    }
    throw failure;
  }
  const child = running.child;
  let failure: Error | undefined;
  const reported = new Set<Error>();
  const fail = (error: Error) => {
    if (reported.has(error)) return;
    reported.add(error);
    failure = failure ? combineFailures(failure, error, "Windows command and cleanup failed") : error;
  };
  child.on("error", fail);
  child.stdin?.on("error", fail);
  let completed: (() => void) | undefined;
  let releaseInput: (() => Promise<void>) | undefined;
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
      releaseInput = undefined;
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
      ...(failure ? { error: failure } : {}),
      ...(!outcome.jobEmpty ? { descendantsActive: true } : {}),
    };
  } finally {
    await releaseInput?.();
    options.signal.removeEventListener("abort", cancel);
  }
}

/** Own the complete child group through cancellation and reaping, before its scratch data can be released. */
export async function runOwnedChild(
  command: string,
  args: string[],
  options: OwnedChildOptions,
): Promise<ChildOutcome> {
  options.signal.throwIfAborted();
  if (options.input !== undefined && options.inheritInput)
    throw new Error("Child input must be supplied or inherited, not both");
  if (options.inheritOutput && options.output) throw new Error("Child output must be captured or inherited, not both");
  if (options.inheritProcessGroup && (options.owner || options.shutdown !== "drain" || options.stopDescendantsOnExit))
    throw new Error("Only a draining child without a separate owner can inherit its process group");
  if (
    options.inheritWindowsJob &&
    (!(options.inheritWindowsJob instanceof InheritedWindowsJob) ||
      process.platform !== "win32" ||
      options.owner ||
      options.stopDescendantsOnExit ||
      options.windowsAdmission ||
      options.shareWindowsJob)
  )
    throw new Error("An inherited Windows job owns descendant processes and admission");
  const inherited = options.inheritWindowsJob !== undefined || options.inheritProcessGroup === true;
  if (process.platform === "win32" && !options.inheritWindowsJob) {
    const input = typeof options.input === "string" ? undefined : options.input;
    // The supervisor starts asynchronously. The caller may destroy the stream before it connects.
    const waitForConnection = () => undefined;
    input?.on("error", waitForConnection);
    try {
      const first = await runWindowsOwnedChild(command, args, options);
      if (!(first.error instanceof WindowsSupervisorStartupLost) || options.signal.aborted) return first;
      // The supervisor closed before the target was admitted. Its scratch and ownership have been released.
      const retry = await runWindowsOwnedChild(command, args, options);
      return retry.error
        ? { ...retry, error: combineFailures(first.error, retry.error, "Windows supervisor retry failed") }
        : retry;
    } finally {
      input?.off("error", waitForConnection);
    }
  }
  options.owner?.beforeSpawn();
  const cancelling = options.shutdown !== "drain";
  let child: OwnedChild;
  try {
    const settings = {
      cwd: options.cwd,
      env: options.env,
      detached: !inherited,
      // CREATE_NO_WINDOW would detach compiler workers from their private UTF-8 console.
      windowsHide: options.env.WORKBENCH_NATIVE_UTF8_CONSOLE !== "1",
      windowsVerbatimArguments: options.windowsVerbatimArguments ?? false,
    };
    const output = options.inheritOutput ? "inherit" : "pipe";
    child =
      options.input !== undefined
        ? spawn(command, args, { ...settings, stdio: ["pipe", output, output] })
        : spawn(command, args, { ...settings, stdio: [options.inheritInput ? "inherit" : "ignore", output, output] });
  } catch (error) {
    options.owner?.spawned(undefined, false);
    throw error;
  }
  let failure: Error | undefined;
  let descendantsActive = false;
  const stop = (signal: NodeJS.Signals) => {
    if (child.pid === undefined) return;
    try {
      process.kill(inherited ? child.pid : -child.pid, signal);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH")
        failure ??= error instanceof Error ? error : new Error("Child termination failed", { cause: error });
    }
  };
  const timers: ReturnType<typeof setTimeout>[] = [];
  if (options.stopDescendantsOnExit)
    child.once("exit", () => {
      stop("SIGTERM");
      timers.push(
        setTimeout(() => {
          stop("SIGKILL");
        }, 2000),
      );
    });
  let cancelEscalation: (() => void) | undefined;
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
  const closed = new Promise<ChildOutcome>((resolve) => {
    child.once("close", (status, signal) => {
      resolve({ pid: child.pid ?? 0, status, signal });
    });
  });
  let completed: (() => void) | undefined;
  let releaseInput: (() => Promise<void>) | undefined;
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
      if (child.pid !== undefined) options.onSpawn?.(child.pid);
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
      },
    );
    const outcome = await closed;
    await releaseInput?.();
    releaseInput = undefined;
    if (cancelling && options.signal.aborted) stop("SIGKILL");
    if (child.pid !== undefined && !inherited) {
      const deadline = Date.now() + 5000;
      for (;;) {
        try {
          process.kill(-child.pid, 0);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ESRCH") break;
          // Darwin can report EPERM while a terminated process group is being reaped.
          // Keep ownership until absence is confirmed, including on cancellation.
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
      failure = failure
        ? new AggregateError([failure, ownership], "Child execution and ownership update failed", { cause: failure })
        : ownership;
    }
    return {
      ...outcome,
      ...(failure ? { error: failure } : {}),
      ...(descendantsActive ? { descendantsActive: true } : {}),
    };
  } finally {
    await releaseInput?.();
    options.signal.removeEventListener("abort", abort);
    cancelEscalation?.();
    for (const timer of timers) clearTimeout(timer);
  }
}

/** Capture only small protocol/query output. Effectful verbose commands should retain streamed logs instead. */
export async function captureOwnedChild(
  command: string,
  args: string[],
  options: Omit<OwnedChildOptions, "output" | "inheritOutput">,
  limit = 1024 * 1024,
  forwardStderr?: Writable,
) {
  const stdout: Buffer[] = [],
    stderr: Buffer[] = [];
  let bytes = 0;
  let overflow: Error | undefined;
  const cancellation = new AbortController();
  const outcome = await runOwnedChild(command, args, {
    ...options,
    signal: AbortSignal.any([options.signal, cancellation.signal]),
    output: (out, err) => {
      if (forwardStderr) err.pipe(forwardStderr, { end: false });
      for (const [stream, chunks] of [
        [out, stdout],
        [err, stderr],
      ] as const)
        stream.on("data", (chunk: Buffer) => {
          if (overflow || (forwardStderr && stream === err)) return;
          bytes += chunk.length;
          if (bytes <= limit) chunks.push(chunk);
          else {
            overflow = new Error(`${command}: captured output exceeds ${String(limit)} bytes`);
            cancellation.abort(overflow);
          }
        });
    },
  });
  return {
    ...outcome,
    ...(overflow
      ? { error: outcome.error ? combineFailures(overflow, outcome.error, overflow.message) : overflow }
      : {}),
    stdout: Buffer.concat(stdout).toString("utf8"),
    stderr: Buffer.concat(stderr).toString("utf8"),
  };
}
