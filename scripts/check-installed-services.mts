import { dirname } from "node:path";
import { captureOwnedChild, processCancellation, runOwnedChild } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { records, string } from "../app/src/core/runtime/values.mjs";
import { serviceCandidate } from "./service-check-inputs.mts";

const cancellation = processCancellation();
try {
  if (process.env.WORKBENCH_EXTENDED_DISPOSABLE_HOST !== "1")
    throw new Error("Use a disposable native host and set WORKBENCH_EXTENDED_DISPOSABLE_HOST=1");
  const environment = { ...process.env };
  delete environment.GH_TOKEN;
  delete environment.GITHUB_TOKEN;
  const candidate = await serviceCandidate(cancellation.signal);
  const artifacts = dirname(candidate.path);
  const linux = ["user", "system"].map((scope) => [scope, "bash", "scripts/check-linux-service.sh", scope, artifacts]);
  const macos = [
    ["user", "bash", "scripts/check-macos-service.sh", artifacts],
    ["system", "bash", "scripts/check-macos-system-service.sh", artifacts],
    ["workers", "bash", "scripts/check-macos-system-service.sh", artifacts, "workers"],
  ];
  let workerNinja: string | undefined;
  if (process.platform === "win32") {
    const result = await captureOwnedChild(
      process.execPath,
      ["bin/workbench.mjs", "tools", "--path", "examples/languages/c", "--json"],
      { cwd: process.cwd(), env: environment, signal: cancellation.signal },
      1024 * 1024,
    );
    const failure = processFailure("Locate pinned Ninja", result, result);
    if (failure) throw failure;
    const ninja = records(JSON.parse(result.stdout), "Invalid native tool inventory").find(
      ({ tool }) => tool === "ninja",
    );
    const executable =
      ninja?.state === "installed"
        ? records(ninja.executables, "Missing Ninja executables").find(({ name }) => name === "ninja.exe")
        : undefined;
    workerNinja = string(
      executable?.path,
      "Install pinned Ninja with workbench tools install --path examples/languages/c --tool ninja",
    );
  }
  const windows = [
    ...(workerNinja ? [["-WorkerNinja", workerNinja]] : []),
    ["-ResumeWorker", "-IdleWorkers", "-Handoff"],
    ["-PrivateService"],
    ["-Recovery"],
    ["-DesktopTask"],
  ].map((flags) => [
    flags.filter((flag) => flag.startsWith("-")).join(" "),
    "pwsh.exe",
    "-NoProfile",
    "-NonInteractive",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    "scripts/check-windows-service.ps1",
    "-Node",
    process.execPath,
    "-Archive",
    candidate.path,
    "-Digest",
    candidate.sha256,
    ...flags,
  ]);
  const commands = { linux, darwin: macos, win32: windows };
  const platform = process.platform;
  if (platform !== "linux" && platform !== "darwin" && platform !== "win32")
    throw new Error("Installed service checks are available for Linux, macOS, and Windows");
  for (const [scenario, executable, ...args] of commands[platform]) {
    if (!scenario || !executable) throw new Error("Missing service-check executable");
    cancellation.signal.throwIfAborted();
    const label = `Installed service check (${platform} ${scenario})`;
    console.log(`Starting ${label}.`);
    const result = await runOwnedChild(executable, args, {
      cwd: process.cwd(),
      env: environment,
      signal: cancellation.signal,
      stopDescendantsOnExit: true,
    });
    const failure = processFailure(label, result);
    if (failure) throw failure;
    console.log(`Passed ${label}.`);
  }
} finally {
  cancellation.close();
}
