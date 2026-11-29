import { join } from "node:path";
import { describeError } from "../../core/diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { userDirectory } from "../../core/storage/storage.js";
import { InputWatch } from "../workspace/input-watch.js";
import type { CacheTasks } from "./cache-worker.js";
import {
  emptyProjectCacheOverview,
  type ProjectCacheOverview,
  type ProjectCacheUpdate,
} from "./project-cache-overview.js";

export class OverviewService {
  private value = emptyProjectCacheOverview();
  private problem = "";
  private expires = 0;
  private scan?: AbortController | undefined;
  private closed = false;
  private readonly watch = new InputWatch(() => {
    this.invalidate();
  });

  constructor(
    private readonly tasks: CacheTasks,
    private readonly publish: (size?: ProjectCacheUpdate) => void,
  ) {
    this.watch.update([join(userDirectory("state"), "projects.json")]);
  }

  get watcherCount(): number {
    return this.watch.watcherCount;
  }
  get refreshing(): boolean {
    return this.scan !== undefined;
  }

  invalidate(): void {
    this.expires = 0;
    this.problem = "";
    this.scan?.abort();
    this.publish();
  }

  private update(value: ProjectCacheOverview): void {
    if (this.value.projects.length && value.issues.some(({ component }) => component === "registry")) {
      this.value = { ...this.value, issues: value.issues };
    } else {
      this.value = value;
    }
  }

  read(fresh = false) {
    if (fresh) this.invalidate();
    if (!this.closed && !this.scan && Date.now() >= this.expires) {
      this.watch.reconcile();
      const scan = new AbortController();
      this.scan = scan;
      void this.tasks
        .run(
          { kind: "overview" },
          (event) => {
            if (scan.signal.aborted) return;
            if (event.kind === "overview") {
              this.update(event.value);
              this.publish();
            } else if (event.kind === "project-size") {
              const { cell, text, title } = event.size;
              const end = cell.lastIndexOf("-");
              const row = this.value.totals[cell.slice(0, end)];
              const name = cell.slice(end + 1);
              if (!row || !Object.hasOwn(row.quantities, name)) return;
              const total = row.quantities[name as keyof typeof row.quantities];
              Object.assign(total, { text, title, pending: false });
              this.publish(event.size);
            }
          },
          scan.signal,
        )
        .then((value) => {
          if (scan.signal.aborted) return;
          this.update(value);
          this.problem = "";
          this.expires = Date.now() + 15 * 60 * 1000;
        })
        .catch((error: unknown) => {
          if (scan.signal.aborted) return;
          this.problem = describeError(error);
          this.expires = Date.now() + 15_000;
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WebRequest,
            DiagnosticOutcome.Failed,
            { operation: "cache overview" },
            error,
          );
        })
        .finally(() => {
          if (this.scan !== scan) return;
          this.scan = undefined;
          this.publish();
        });
    }
    return { ...this.value, problem: this.problem, refreshing: this.refreshing };
  }

  close(): void {
    this.closed = true;
    this.scan?.abort();
    this.scan = undefined;
    this.watch.close();
  }
}
