// Imported into the measured process, including the actual CLI startup process.
import { readFileSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { isMainThread } from "node:worker_threads";

// Linux process counters include cached, remote and pipe traffic as well as physical reads.
function ioCounts() {
  if (process.platform !== "linux") return;
  try {
    const source = readFileSync("/proc/self/io", "utf8");
    const count = (key: string) => Number(new RegExp("^" + key + ": (\\d+)", "m").exec(source)?.[1]);
    const result = {
      readBytes: count("rchar"),
      readCalls: count("syscr"),
      writeBytes: count("wchar"),
      writeCalls: count("syscw"),
    };
    if (Object.values(result).every(Number.isSafeInteger)) return result;
  } catch {
    /* procfs may be absent in the check sandbox. */
  }
  return undefined;
}

// Node inherits --import in workers and forked children; only the selected main process publishes counters.
if (
  isMainThread &&
  (process.env.WORKBENCH_PROFILE_PID === undefined || process.env.WORKBENCH_PROFILE_PID === String(process.pid))
) {
  process.env.WORKBENCH_PROFILE_PID = String(process.pid);
  const initial = ioCounts();
  const before = process.resourceUsage(),
    start = performance.now(),
    path = process.env.WORKBENCH_PROFILE_MEASUREMENT;
  if (!path) throw new Error("The profiling measurement destination is required");
  process.once("exit", () => {
    const after = process.resourceUsage();
    const current = ioCounts();
    const processIO =
      current && initial
        ? {
            readBytes: current.readBytes - initial.readBytes,
            writeBytes: current.writeBytes - initial.writeBytes,
            readCalls: current.readCalls - initial.readCalls,
            writeCalls: current.writeCalls - initial.writeCalls,
          }
        : undefined;
    writeFileSync(
      path,
      JSON.stringify({
        processIO,
        wallMs: performance.now() - start,
        cpuUserMs: (after.userCPUTime - before.userCPUTime) / 1000,
        cpuSystemMs: (after.systemCPUTime - before.systemCPUTime) / 1000,
        blockInputOps: after.fsRead - before.fsRead,
        blockOutputOps: after.fsWrite - before.fsWrite,
        maximumRssKiB: after.maxRSS,
      }),
      { flag: "wx", mode: 0o600 },
    );
  });
}
