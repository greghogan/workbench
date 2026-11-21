import { readFile } from "node:fs/promises";
import { availableParallelism, cpus, freemem, loadavg } from "node:os";
import type { HostActivity } from "./machine-admission.js";

interface CpuTimes {
  idle: number;
  total: number;
}

// Idle-priority work may keep every CPU busy while yielding immediately to a
// new job. Only defer admission when runnable work is actually contending.
export function cpuContended(utilization: number, contention: boolean): boolean {
  return utilization >= busyWithContention && contention;
}

export function availableForProcess(host: number | undefined, limit = process.availableMemory()) {
  return Math.min(host ?? Infinity, limit);
}

export function memoryLanes(bytes: number, concurrency: number) {
  // This estimate budgets extra lanes. Host reserves and OS pressure
  // remain independent hard admission rules.
  return Math.max(concurrency, Math.floor(bytes / (3 * 1024 ** 3)));
}
const busyWithContention = 0.8;
const sustainedCpuStallPercent = 25;
const sustainedMemoryStallPercent = 1;

function runnableWorkContends(): boolean {
  return process.platform !== "win32" && (loadavg()[0] ?? 0) > availableParallelism();
}

async function kernelText(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return "";
  }
}

function linuxTimes(stat: string): CpuTimes | undefined {
  const line = /^cpu +([0-9 ]+)$/m.exec(stat)?.[1];
  if (!line) return undefined;
  // Guest counters are already included in user and nice time.
  const ticks = line.trim().split(/ +/).slice(0, 8).map(Number);
  if (ticks.length < 4 || !ticks.every(Number.isSafeInteger)) return undefined;
  return {
    idle: (ticks[3] ?? 0) + (ticks[4] ?? 0),
    total: ticks.reduce((total, next) => total + next, 0),
  };
}

export function stallPercent(content: string, scope: "some" | "full"): number | undefined {
  const value = new RegExp(`^${scope} avg10=([0-9.]+) `, "m").exec(content)?.[1];
  const n = Number(value);
  return n >= 0 && n <= 100 ? n : undefined;
}

export async function sampleMemoryActivity(): Promise<Pick<HostActivity, "availableMemory" | "memoryPressure">> {
  if (process.platform !== "linux") return { availableMemory: freemem() };
  const [memory, pressure] = await Promise.all([kernelText("/proc/meminfo"), kernelText("/proc/pressure/memory")]);
  return memoryActivity(memory, pressure);
}

function memoryActivity(memory: string, pressure: string) {
  const available = /^MemAvailable:\s*(\d+) kB$/m.exec(memory)?.[1];
  return {
    ...(available === undefined ? {} : { availableMemory: Number(available) * 1024 }),
    memoryPressure: (stallPercent(pressure, "full") ?? 0) >= sustainedMemoryStallPercent,
  };
}

export class HostActivitySampler {
  private previous: CpuTimes | undefined;

  private utilization(current: CpuTimes | undefined): number | undefined {
    const previous = this.previous;
    this.previous = current;
    if (!current || !previous) return undefined;
    const total = current.total - previous.total;
    const idle = current.idle - previous.idle;
    return total > 0 && idle >= 0 && idle <= total ? (total - idle) / total : undefined;
  }

  async sample(): Promise<HostActivity> {
    if (process.platform === "win32") return { availableMemory: freemem() };
    if (process.platform !== "linux") {
      const processors = cpus();
      const current = processors.reduce(
        ({ idle, total }, { times }) => ({
          idle: idle + times.idle,
          total: total + times.user + times.nice + times.sys + times.idle + times.irq,
        }),
        { idle: 0, total: 0 },
      );
      const busy = this.utilization(processors.length ? current : undefined);
      return {
        availableMemory: freemem(),
        ...(busy === undefined ? {} : { cpuSaturated: cpuContended(busy, runnableWorkContends()) }),
      };
    }
    const [stat, memory, cpuPressure, memoryPressure] = await Promise.all([
      kernelText("/proc/stat"),
      kernelText("/proc/meminfo"),
      kernelText("/proc/pressure/cpu"),
      kernelText("/proc/pressure/memory"),
    ]);
    return this.sampleLinux(stat, memory, cpuPressure, memoryPressure);
  }

  sampleLinux(stat: string, memory: string, cpuPressure: string, memoryPressure: string): HostActivity {
    const busy = this.utilization(linuxTimes(stat));
    return {
      ...memoryActivity(memory, memoryPressure),
      ...(busy === undefined
        ? {}
        : {
            cpuSaturated: cpuContended(busy, cpuPressureContends(cpuPressure)),
          }),
    };
  }
}

function cpuPressureContends(content: string) {
  const stalled = stallPercent(content, "some");
  return stalled === undefined ? runnableWorkContends() : stalled >= sustainedCpuStallPercent;
}
