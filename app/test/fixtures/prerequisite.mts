import type { TestOptions } from "vitest";
declare module "vitest" {
  interface TaskMeta {
    prerequisite?: string;
  }
}

/** Report the same requirement that decides whether the case can run. */
export function requires(prerequisite: string, available: boolean): TestOptions {
  return { skip: !available, meta: { prerequisite } };
}
export const onWindows = requires("Windows", process.platform === "win32");
export const onMacOS = requires("macOS", process.platform === "darwin");
export const onLinux = requires("Linux", process.platform === "linux");
export const onUnix = requires("Linux or macOS", process.platform !== "win32");
