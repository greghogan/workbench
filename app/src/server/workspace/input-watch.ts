import { DirectoryWatches } from "./directory-watches.js";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { inputStamp } from "../../core/runtime/file-identity.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";

/** Share parent discovery among sibling inputs for a single observation. */
export function existingParentResolver(): (path: string) => string {
  const parents = new Map<string, string>();
  return (path) => {
    const parent = dirname(path);
    const known = parents.get(parent);
    if (known !== undefined) return known;
    let directory = parent;
    while (!existsSync(directory) && dirname(directory) !== directory) directory = dirname(directory);
    parents.set(parent, directory);
    return directory;
  };
}

/** Parent watches survive atomic file replacement; reconciliation also covers missed network-filesystem events. */
export class InputWatch {
  private readonly watchers = new DirectoryWatches(
    (directory, name) => {
      const paths = this.members.get(directory);
      if (!paths) return;
      const changed = name ? join(directory, name) : undefined;
      this.check(changed ? [...paths].filter((path) => path === changed || dirname(path) !== directory) : paths);
    },
    (directory, error) => {
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.WorkspaceWatch,
        DiagnosticOutcome.Degraded,
        { directory },
        error,
        "periodic input reconciliation fallback",
      );
    },
    (directory) => {
      diagnostic(LogLevel.Info, DiagnosticOperation.WorkspaceWatch, DiagnosticOutcome.Recovered, { directory });
    },
  );
  private readonly stamps = new Map<string, string>();
  private readonly members = new Map<string, Set<string>>();
  private closed = false;
  constructor(private readonly changed: (paths: string[]) => void) {}
  update(paths: Iterable<string>): void {
    if (this.closed) return;
    const selected = new Set(paths);
    for (const path of this.stamps.keys()) if (!selected.has(path)) this.stamps.delete(path);
    this.members.clear();
    const existingParent = existingParentResolver();
    for (const path of selected) {
      if (!this.stamps.has(path)) {
        try {
          this.stamps.set(path, inputStamp(path));
        } catch {
          this.stamps.set(path, "unavailable");
        }
      }
      const directory = existingParent(path);
      const members = this.members.get(directory) ?? new Set<string>();
      members.add(path);
      this.members.set(directory, members);
    }
    this.watchers.update(this.members.keys());
  }
  get watcherCount(): number {
    return this.watchers.size;
  }
  private check(paths: Iterable<string>): void {
    const changed: string[] = [];
    for (const path of paths) {
      let stamp: string;
      try {
        stamp = inputStamp(path);
      } catch {
        continue;
      }
      if (this.stamps.get(path) !== stamp) {
        this.stamps.set(path, stamp);
        changed.push(path);
      }
    }
    if (changed.length) this.changed(changed);
  }
  reconcile(): void {
    this.check(this.stamps.keys());
    this.update(this.stamps.keys());
  }
  close(): void {
    this.closed = true;
    this.watchers.close();
    this.stamps.clear();
    this.members.clear();
  }
}
