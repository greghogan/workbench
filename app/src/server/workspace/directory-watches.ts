import { lstatSync, watch, type FSWatcher } from "node:fs";

function directoryIdentity(path: string): string {
  const stat = lstatSync(path);
  if (!stat.isDirectory()) throw new Error("Watch target is not a directory");
  return `${String(stat.dev)}:${String(stat.ino)}`;
}

/** Rebind watches when their directory is replaced. Callers reconcile when events are missed. */
export class DirectoryWatches {
  private readonly watchers = new Map<string, { watcher: FSWatcher; identity: string }>();
  private readonly failed = new Set<string>();

  constructor(
    private readonly changed: (directory: string, name: string | null) => void,
    private readonly onFailure: (directory: string, error: unknown) => void,
    private readonly onRecovery: (directory: string) => void,
  ) {}

  get size(): number {
    return this.watchers.size;
  }

  get degraded(): boolean {
    return this.failed.size > 0;
  }

  update(directories: Iterable<string>): void {
    const wanted = new Set(directories);
    for (const directory of this.failed) if (!wanted.has(directory)) this.failed.delete(directory);
    for (const directory of this.watchers.keys()) if (!wanted.has(directory)) this.remove(directory);
    for (const directory of wanted) {
      try {
        const identity = directoryIdentity(directory);
        if (this.watchers.get(directory)?.identity === identity) continue;
        this.remove(directory);
        const watcher = watch(directory, (_event, name) => {
          if (this.watchers.get(directory)?.watcher === watcher) this.changed(directory, name);
        });
        watcher.on("error", (error) => {
          if (this.watchers.get(directory)?.watcher !== watcher) return;
          this.remove(directory);
          this.failure(directory, error);
        });
        this.watchers.set(directory, { watcher, identity });
        if (this.failed.delete(directory)) this.onRecovery(directory);
      } catch (error) {
        this.remove(directory);
        this.failure(directory, error);
      }
    }
  }

  private remove(directory: string): void {
    this.watchers.get(directory)?.watcher.close();
    this.watchers.delete(directory);
  }

  private failure(directory: string, error: unknown): void {
    if (this.failed.has(directory)) return;
    this.failed.add(directory);
    this.onFailure(directory, error);
  }

  close(): void {
    for (const directory of this.watchers.keys()) this.remove(directory);
    this.failed.clear();
  }
}
