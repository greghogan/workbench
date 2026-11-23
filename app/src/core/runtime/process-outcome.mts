import type { ProcessTermination } from "../diagnostics/diagnostic-contract.mjs";
import { DiagnosticCapture, redact } from "../diagnostics/diagnostics.mjs";
import { windowsWorkingDirectoryBudget } from "./windows-arguments.mjs";

type ProcessOutcome = Omit<ProcessTermination, "pid"> & { pid: number; error?: Error };
const windowsStoragePaths = [
  "CARGO_TARGET_DIR",
  "PNPM_CONFIG_VIRTUAL_STORE_DIR",
  "UV_PROJECT_ENVIRONMENT",
  "WORKBENCH_BUILD_DIR",
  "WORKBENCH_DEPENDENCIES_DIR",
] as const;

/** Describe abnormal termination without logging command arguments or the child environment. */
export function processFailure(
  operation: string,
  outcome: ProcessOutcome,
  output?: { stdout?: string | Buffer | null; stderr?: string | Buffer | null; limit?: number },
  paths?: { cwd: string; env: NodeJS.ProcessEnv },
): Error | undefined {
  if (!outcome.error && outcome.status === 0 && outcome.signal === null) return;
  const error = outcome.error;
  const capture = new DiagnosticCapture(output?.limit ?? 65536);
  for (const [stream, text] of [
    ["stdout", output?.stdout],
    ["stderr", output?.stderr],
  ] as const)
    if (text?.length) capture.add(Buffer.from(`\n${stream}:\n${Buffer.isBuffer(text) ? text.toString("utf8") : text}`));
  const diagnostic = capture.bytes ? capture.text() : "";
  const hint = process.platform === "win32" && paths ? windowsPathHint(paths, error, diagnostic) : "";
  const failure = new Error(
    `${redact(operation)} failed (pid=${String(outcome.pid)}, status=${String(outcome.status)}, signal=${String(outcome.signal)})${diagnostic}${hint}`,
    error ? { cause: error } : undefined,
  );
  return Object.assign(failure, {
    processOutcome: {
      operation,
      pid: outcome.pid > 0 ? outcome.pid : null,
      status: outcome.status,
      signal: outcome.signal,
    },
  });
}

function windowsPathHint(
  { cwd, env }: { cwd: string; env: NodeJS.ProcessEnv },
  error: NodeJS.ErrnoException | undefined,
  output: string,
): string {
  const pathError =
    /too long|invalid filename|directory name is invalid|current directory is invalid|os error (?:206|267)|LNK1104|LNK1181|C1083/i;
  if (cwd.length > windowsWorkingDirectoryBudget && (error?.code === "ENOENT" || pathError.test(output)))
    return `\nWindows working directory (${String(cwd.length)} characters): ${redact(cwd)}. Use a shorter checkout path.`;
  if (error?.code !== "ENAMETOOLONG" && !pathError.test(output)) return "";
  const deep = windowsStoragePaths.flatMap((name) => {
    const path = env[name];
    return path && path.length > 180 ? [`${name} (${String(path.length)} characters): ${redact(path)}`] : [];
  });
  return deep.length
    ? `\nWindows build paths may exceed this tool's limit:\n${deep.join("\n")}\nChoose a shorter physical path using the selected storage setting (storage.root for Workbench-managed paths).`
    : "";
}
