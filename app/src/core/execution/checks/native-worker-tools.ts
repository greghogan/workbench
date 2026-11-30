import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { basename, join } from "node:path";
import type { ConfiguredCheck } from "./check-configuration.js";
import { systemRuntimeDirectory } from "../../distribution/unix-system-authority.js";
import { cpuBudget } from "./cpu-budget.mjs";
import { maximumJobserverWorkers, unixWorkerFifoSupported } from "./unix-jobserver-protocol.js";

const captureVersion = promisify(execFile);

export type WorkerTool = "cargo" | "make" | "gmake" | "ninja" | "cmake-ninja";

const parallelOption = /^(?:-j|--jobs|--parallel)(?:$|[=0-9])/;
const existingJobserver = /(?:^|\s)(?:-j(?:[0-9]+)?|--jobs(?:=\S+)?|--jobserver-(?:auth|fds)=\S+)(?:\s|$)/;
// Only include GNU Make options that take no argument before a grouped -j.
const groupedMakeJobs = /^-[bBdehikLmnpqrRsStvw]+j[0-9]*$/;

function explicitWorkerCount(command: string[], make: boolean): boolean {
  const separator = command.indexOf("--");
  const args = command.slice(1, separator === -1 ? command.length : separator);
  return args.some((arg) => parallelOption.test(arg) || (make && groupedMakeJobs.test(arg)));
}

/** Add the worker flag for direct tools which do not read the shared worker environment. */
export function boundedWorkerCommand(
  check: ConfiguredCheck,
  command: string[],
  ceiling: number,
  env: NodeJS.ProcessEnv,
): string[] {
  const [executable = "", ...args] = command;
  const tool = basename(executable.replaceAll("\\", "/")).replace(/\.exe$/i, "");
  const make = tool === "make" || tool === "gmake";
  const ninja = tool === "ninja";
  if (
    (make || ninja || tool === "cargo" || tool === "cmake" || tool === "ctest") &&
    explicitWorkerCount(check.command, make)
  )
    throw new Error(`check '${check.name}' sets max_workers and passes a parallelism flag. Use one worker setting.`);
  if ((make || ninja) && inheritedParallelism(env, make)) return command;
  return make || ninja ? [executable, "-j", String(ceiling), ...args] : command;
}

export function workerTool(check: ConfiguredCheck): WorkerTool | undefined {
  const [command, subcommand, action, runner] = check.command;
  const make = command === "make" || command === "gmake";
  if (explicitWorkerCount(check.command, make)) return undefined;
  if (make) return command;
  if (command === "ninja") return command;
  if (command === "cargo" && ["build", "check", "clippy", "doc", "test"].includes(subcommand ?? "")) return command;
  if (
    command === "node" &&
    subcommand === "scripts/check.mjs" &&
    action !== "format" &&
    action !== "format-write" &&
    runner === "{workbench}" &&
    ["c", "cpp"].some((language) => check.source?.endsWith(join("languages", language, "automation.toml")))
  )
    return "cmake-ninja";
  return undefined;
}

function inheritedParallelism(env: NodeJS.ProcessEnv, make: boolean): boolean {
  return [env.MAKEFLAGS, env.CARGO_MAKEFLAGS, make && env.GNUMAKEFLAGS].some(
    (flags) => flags && existingJobserver.test(flags),
  );
}

const verifiedVersions = {
  make: { pattern: /^GNU Make (\d+)\.(\d+)/, major: 4, minor: 4 },
  ninja: { pattern: /^(\d+)\.(\d+)/, major: 1, minor: 13 },
  cargo: { pattern: /^cargo (\d+)\.(\d+)/, major: 1, minor: 100 },
} as const;

export async function nativeWorkerLimit(
  tool: WorkerTool,
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal?: AbortSignal,
): Promise<number | undefined> {
  if (process.platform === "win32") {
    if (tool !== "ninja" && tool !== "cmake-ninja") return undefined;
  } else if (!unixWorkerFifoSupported || /\s/.test(systemRuntimeDirectory())) return undefined;
  if (inheritedParallelism(env, tool === "make" || tool === "gmake")) return undefined;
  const executable = tool === "cmake-ninja" ? "ninja" : tool;
  const { pattern, major, minor } = verifiedVersions[executable === "gmake" ? "make" : executable];
  const version = await captureVersion(executable, ["--version"], {
    cwd,
    env,
    encoding: "utf8",
    timeout: 5000,
    maxBuffer: 4096,
    ...(signal ? { signal } : {}),
  }).catch(() => {
    signal?.throwIfAborted();
    return undefined;
  });
  const parts = version && pattern.exec(version.stdout.trim());
  if (!parts || Number(parts[1]) < major || (Number(parts[1]) === major && Number(parts[2]) < minor)) return undefined;
  const requestedCargoJobs = tool === "cargo" ? env.CARGO_BUILD_JOBS : undefined;
  if (requestedCargoJobs && !/^[1-9][0-9]*$/.test(requestedCargoJobs)) return undefined;
  return Math.min(cpuBudget(env), requestedCargoJobs ? Number(requestedCargoJobs) : Infinity, maximumJobserverWorkers);
}

export function workerEnvironment(tool: WorkerTool | undefined, endpoint: string | undefined, env: NodeJS.ProcessEnv) {
  const result = { ...env };
  delete result.WORKBENCH_JOBSERVER_FIFO;
  delete result.WORKBENCH_JOBSERVER_AUTH;
  delete result.WORKBENCH_SYSTEM_RUNTIME_DIRECTORY;
  if (!tool || !endpoint) return result;
  const auth = process.platform === "win32" ? endpoint : `fifo:${endpoint}`;
  if (unixWorkerFifoSupported) result.WORKBENCH_JOBSERVER_FIFO = endpoint;
  if (tool === "cmake-ninja") {
    result.WORKBENCH_JOBSERVER_AUTH = auth;
    return result;
  }
  const flags = `${env.MAKEFLAGS ?? ""} -j --jobserver-auth=${auth}`.trim();
  result.MAKEFLAGS = flags;
  if (tool === "cargo") {
    delete result.CARGO_BUILD_JOBS;
    result.CARGO_MAKEFLAGS = flags;
  }
  return result;
}
