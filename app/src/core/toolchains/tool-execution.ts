import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { environmentValue } from "../execution/environments/host-environment.js";
import { required } from "../runtime/invariants.js";
import { processFailure } from "../runtime/process-outcome.mjs";
import {
  captureOwnedChild,
  ChildDrainUnconfirmed,
  runOwnedChild,
  type OwnedChildOptions,
} from "../runtime/owned-child.mjs";
import type { ProcessLock } from "../storage/process-lock.js";

/** Resolve the same executable or script used by tool invocation. */
export function findTool(command: string, env = process.env, cwd = process.cwd()): string | undefined {
  const windows = process.platform === "win32";
  const search = (environmentValue(env, "PATH") ?? "").split(delimiter);
  const directories = isAbsolute(command) || /[/\\]/.test(command) ? [cwd] : windows ? [cwd, ...search] : search;
  const extensions =
    windows && !/\.(?:exe|com)$/i.test(command)
      ? ["", ...(environmentValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";")]
      : [""];
  for (const directory of directories) {
    for (const suffix of extensions) {
      const path = resolve(cwd, directory, command + suffix.toLowerCase());
      try {
        if (!statSync(path).isFile()) continue;
        if (!windows) accessSync(path, constants.X_OK);
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
        throw error;
      }
      return path;
    }
  }
  return undefined;
}

/** A selected environment can use an absolute executable or an absolute PATH entry. */
export function findSelectedTool(command: string, env: NodeJS.ProcessEnv): string | undefined {
  if (isAbsolute(command)) return findTool(command, env);
  if (/[\\/]/.test(command)) return undefined;
  for (const directory of (environmentValue(env, "PATH") ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const executable = findTool(join(directory, command), env);
    if (executable) return executable;
  }
  return undefined;
}

/** CreateProcessW counts UTF-16 units including the NUL. Use the escaped argv representation,
 * never the joined display form. Tools with smaller launcher limits use their own stdin protocol. */
export function checkWindowsCommand(argv: readonly string[]) {
  let size = 0;
  for (const arg of argv) {
    const quoted = !arg || /[ \t"]/.test(arg);
    let escapes = 0;
    for (const char of arg) {
      if (char === '"') size += escapes + 1;
      escapes = char === "\\" ? escapes + 1 : 0;
    }
    size += arg.length + 1 + (quoted ? 2 + escapes : 0);
    if (size > 32767)
      throw new Error(
        "Windows command line exceeds 32767 UTF-16 units. Use the tool's response file or standard input.",
      );
  }
}
function checkedInvocation(command: string, args: string[], env = process.env, cwd = process.cwd()) {
  const argv = commandInvocation(command, args, env, cwd);
  if (process.platform === "win32") checkWindowsCommand(argv);
  return argv;
}

export function commandInvocation(command: string, args: string[], env = process.env, cwd = process.cwd()): string[] {
  if (process.platform !== "win32" || /\.(?:exe|com)$/i.test(command)) return [command, ...args];
  const path = findTool(command, env, cwd) ?? command;
  // Launch native programs directly so an MSYS intermediary cannot detach the private UTF-8 console.
  return /\.(?:exe|com)$/i.test(path)
    ? [path, ...args]
    : ["sh", "-eu", "-c", 'exec "$@"', "workbench-command", path.replaceAll("\\", "/"), ...args];
}

export function execute(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    capture?: boolean;
    stdoutToStderr?: boolean;
    stdin?: number;
    maxBuffer?: number;
    timeout?: number;
  } = {},
): string {
  const { capture, stdoutToStderr, stdin, ...rest } = options;
  const invocation = checkedInvocation(command, args, rest.env, rest.cwd);
  const result = spawnSync(required(invocation[0], "tool execution needs a command"), invocation.slice(1), {
    stdio: capture
      ? [stdin ?? "ignore", "pipe", "pipe"]
      : [stdin ?? "inherit", stdoutToStderr ? 2 : "inherit", "inherit"],
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    ...rest,
  });
  const failure = processFailure(
    command,
    result,
    capture ? { stdout: result.stdout, stderr: result.stderr } : undefined,
    { cwd: rest.cwd ?? process.cwd(), env: rest.env ?? process.env },
  );
  if (failure) throw failure;
  return capture ? result.stdout : "";
}

export async function executeOwnedTool(
  command: string,
  args: string[],
  {
    cwd = process.cwd(),
    env = process.env,
    signal,
    captureLimit,
    output,
    inheritInput = false,
    owner,
    input,
  }: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal: AbortSignal;
    captureLimit?: number;
    output?: OwnedChildOptions["output"];
    inheritInput?: boolean;
    owner?: ProcessLock;
    input?: string;
  },
): Promise<string> {
  const [executable, ...arguments_] = checkedInvocation(command, args, env, cwd);
  const file = required(executable, "tool execution needs a command");
  const options = {
    cwd,
    env,
    signal,
    inheritInput,
    stopDescendantsOnExit: true,
    ...(owner ? { owner } : {}),
    ...(output ? { output } : {}),
    ...(input === undefined ? {} : { input }),
  };
  if (output && captureLimit !== undefined) throw new Error("Choose a streamed or captured tool result");
  const outcome =
    captureLimit === undefined
      ? await runOwnedChild(file, arguments_, options)
      : await captureOwnedChild(file, arguments_, options, captureLimit);
  const captured = "stdout" in outcome ? (outcome as typeof outcome & { stdout: string; stderr: string }) : undefined;
  const failure = processFailure(command, outcome, captured, options);
  if (outcome.descendantsActive) throw new ChildDrainUnconfirmed(command, failure);
  signal.throwIfAborted();
  if (failure) throw failure;
  return captured?.stdout ?? "";
}
