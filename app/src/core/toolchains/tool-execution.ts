import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { delimiter, isAbsolute, resolve } from "node:path";
import { environmentValue } from "../execution/environments/host-environment.js";
import { required } from "../runtime/invariants.js";
import { processFailure } from "../runtime/process-outcome.mjs";
import { captureOwnedChild, ChildDrainUnconfirmed, runOwnedChild } from "../runtime/owned-child.mjs";

export function commandInvocation(command: string, args: string[], env = process.env, cwd = process.cwd()): string[] {
  if (process.platform !== "win32" || /\.(?:exe|com)$/i.test(command)) return [command, ...args];
  const directories =
    isAbsolute(command) || /[/\\]/.test(command)
      ? [cwd]
      : [cwd, ...(environmentValue(env, "PATH") ?? "").split(delimiter)];
  // Launch native programs directly: an MSYS intermediary can detach a private UTF-8 console.
  // Search each directory in order so a script earlier on PATH retains its authority.
  for (const directory of directories) {
    for (const suffix of ["", ...(environmentValue(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD").split(";")]) {
      const path = resolve(directory, command + suffix);
      try {
        if (!statSync(path).isFile()) continue;
      } catch (error) {
        if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
        throw error;
      }
      return /\.(?:exe|com)$/i.test(path)
        ? [path, ...args]
        : ["sh", "-eu", "-c", 'exec "$@"', "workbench-command", path.replaceAll("\\", "/"), ...args];
    }
  }
  return ["sh", "-eu", "-c", 'exec "$@"', "workbench-command", command.replaceAll("\\", "/"), ...args];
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
  const invocation = commandInvocation(command, args, rest.env, rest.cwd);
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
  }: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    signal: AbortSignal;
    captureLimit?: number;
  },
): Promise<string> {
  const [executable, ...arguments_] = commandInvocation(command, args, env, cwd);
  const file = required(executable, "tool execution needs a command");
  const options = { cwd, env, signal, stopDescendantsOnExit: true };
  const outcome =
    captureLimit === undefined
      ? await runOwnedChild(file, arguments_, options)
      : await captureOwnedChild(file, arguments_, options, captureLimit);
  const output = "stdout" in outcome ? (outcome as typeof outcome & { stdout: string; stderr: string }) : undefined;
  const failure = processFailure(command, outcome, output, options);
  if (outcome.descendantsActive) throw new ChildDrainUnconfirmed(command, failure);
  signal.throwIfAborted();
  if (failure) throw failure;
  return output?.stdout ?? "";
}
