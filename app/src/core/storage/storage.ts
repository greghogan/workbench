import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { mkdirSync } from "node:fs";

export function macStateDirectory(home: string): string {
  return join(home, "Library", "Application Support", "workbench", "state");
}

/** Large temporary downloads and image staging follow the shared Workbench cache. */
export function cacheScratchRoot(): string {
  const directory = join(userDirectory("cache"), "scratch");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

/** User records are durable data; reproducible toolchains, downloads, and build products are cache. */
export function userDirectory(kind: "config" | "data" | "cache" | "state"): string {
  const explicit = process.env[`WORKBENCH_${kind.toUpperCase()}_HOME`];
  if (explicit) {
    if (!isAbsolute(explicit)) throw new Error(`WORKBENCH_${kind.toUpperCase()}_HOME must be absolute`);
    return explicit;
  }
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (!local || !isAbsolute(local)) throw new Error("LOCALAPPDATA must identify the user's local data folder");
    return kind === "config" ? join(local, "workbench") : join(local, "workbench", kind);
  }
  if (process.platform === "darwin")
    return kind === "state"
      ? macStateDirectory(homedir())
      : join(homedir(), "Library", kind === "cache" ? "Caches" : "Application Support", "workbench");
  const xdg = process.env[`XDG_${kind.toUpperCase()}_HOME`];
  return join(
    xdg && isAbsolute(xdg)
      ? xdg
      : join(homedir(), { config: ".config", cache: ".cache", data: ".local/share", state: ".local/state" }[kind]),
    "workbench",
  );
}

/** Persistent service diagnostics use native log/state locations, separate from disposable check caches. */
export function diagnosticLogDirectory(): string {
  return process.platform === "darwin" && !process.env.WORKBENCH_STATE_HOME
    ? join(homedir(), "Library", "Logs", "workbench")
    : join(userDirectory("state"), "logs");
}
