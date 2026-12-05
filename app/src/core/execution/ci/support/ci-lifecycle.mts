import { AsyncLocalStorage } from "node:async_hooks";
import type { ProcessLock } from "../../../storage/process-lock.js";
import { captureOwnedChild, runOwnedChild } from "../../../runtime/owned-child.mjs";
import { processFailure } from "../../../runtime/process-outcome.mjs";
import { createOwnedScratch } from "../../../runtime/owned-scratch.mjs";
import { settleCleanup } from "../../../diagnostics/diagnostic-errors.mjs";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { required } from "../../../runtime/values.mjs";

const owners = new AsyncLocalStorage<ProcessLock>();
export const ciProcessOwner = (): ProcessLock | undefined => owners.getStore();
export const withCIProcessOwner = <T,>(owner: ProcessLock, action: () => T): T => owners.run(owner, action);

/** Retained child receipts protect scratch and the caller's operation independently. */
export async function withCIScratch<T>(
  parent: string,
  kind: string,
  action: (directory: string) => Promise<T>,
): Promise<T> {
  const scratch = createOwnedScratch(parent, kind);
  const outer = ciProcessOwner();
  const local = scratch.owner;
  const owner: ProcessLock = outer
    ? {
        ...local,
        ...(outer.resourceToken ? { resourceToken: outer.resourceToken } : {}),
        beforeSpawn() {
          outer.beforeSpawn();
          local.beforeSpawn();
        },
        spawned(pid, group, confirmation) {
          const finishOuter = outer.spawned(pid, group, confirmation);
          const finishLocal = local.spawned(pid, group, confirmation);
          return () => {
            try {
              finishLocal();
            } finally {
              finishOuter();
            }
          };
        },
        markUncertain() {
          try {
            local.markUncertain();
          } finally {
            outer.markUncertain();
          }
        },
      }
    : local;
  let failure: unknown;
  try {
    return await withCIProcessOwner(owner, () => action(scratch.directory));
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([scratch.release], failure);
  }
}

const capturedOutputLimit = 16 * 1024 * 1024;

export function ciCompletion<T = void>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: ((value: T) => void) | undefined;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve: required(resolve, "CI completion gate failed to initialize") };
}

interface SignalSource {
  on(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
  removeListener(event: "SIGINT" | "SIGTERM", listener: () => void): unknown;
}

export class CIInterrupted extends Error {
  constructor() {
    super("Stopped admitting work; active mutations were allowed to finish");
  }
}

/** One signal scope spans preparation, job admission, draining, and cleanup. */
export class CILifecycle {
  private readonly cancellation = new AbortController();
  readonly signal = this.cancellation.signal;
  get interrupted(): boolean {
    return this.signal.aborted;
  }
  readonly interrupt = () => {
    this.cancellation.abort(new CIInterrupted());
  };

  constructor(private readonly signals: SignalSource = process) {
    signals.on("SIGINT", this.interrupt);
    signals.on("SIGTERM", this.interrupt);
  }

  async ready(): Promise<boolean> {
    await yieldTurn();
    return !this.interrupted;
  }

  async checkpoint(): Promise<void> {
    if (!(await this.ready())) throw new CIInterrupted();
  }

  close(): void {
    this.signals.removeListener("SIGINT", this.interrupt);
    this.signals.removeListener("SIGTERM", this.interrupt);
  }
}

/** Keep the event loop responsive and drain admitted commands, including during shutdown. */
export async function executeCI(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    capture?: boolean;
    stderr?: boolean;
    input?: string;
    outputLimit?: number;
  } = {},
): Promise<string> {
  const owner = owners.getStore();
  const settings = {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    signal: new AbortController().signal,
    shutdown: "drain" as const,
    ...(owner ? { owner } : {}),
    inheritProcessGroup:
      !owner && process.platform !== "win32" && process.env.WORKBENCH_LOCAL_CI_WORKSPACE !== undefined,
    inheritInput: !options.capture && options.input === undefined,
    ...(options.input === undefined ? {} : { input: options.input }),
  };
  if (options.capture) {
    const outcome = await captureOwnedChild(command, args, settings, options.outputLimit ?? capturedOutputLimit);
    const problem = processFailure(command, outcome, outcome);
    if (problem) throw problem;
    return outcome.stdout;
  }
  const outcome = await runOwnedChild(
    command,
    args,
    options.stderr
      ? {
          ...settings,
          output(stdout, stderr) {
            stdout.pipe(process.stderr, { end: false });
            stderr.pipe(process.stderr, { end: false });
          },
        }
      : settings,
  );
  const problem = processFailure(command, outcome);
  if (problem) throw problem;
  return "";
}
