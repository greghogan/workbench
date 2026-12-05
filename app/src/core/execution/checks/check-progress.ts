import { CheckEvent } from "../../diagnostics/diagnostic-contract.mjs";
import { StringDecoder } from "node:string_decoder";
import { plainOutput } from "../../diagnostics/presentation.js";
import { safeOutput } from "../../diagnostics/terminal-output.js";
import { fitTerminalText as fit } from "../../diagnostics/terminal-text.js";

export const checkEventPrefix = "WORKBENCH_CHECK_EVENT\t";

/** Bound line buffering while preserving split UTF-8 and progress records. Full bytes remain in the run log. */
export class CheckLines {
  private readonly decoder = new StringDecoder("utf8");
  private pending = "";
  private skipping = false;
  constructor(
    private readonly line: (text: string) => void,
    private readonly longLine?: (text: string) => void,
  ) {}
  push(bytes: Buffer): void {
    this.accept(this.decoder.write(bytes));
  }
  end(): void {
    this.accept(this.decoder.end());
    if (this.pending && !this.skipping) this.line(this.pending);
    this.pending = "";
  }
  private accept(text: string): void {
    for (const part of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
      const complete = part.endsWith("\n");
      if (!this.skipping) {
        if (this.pending.length + part.length > 65536) {
          this.longLine?.(this.pending + part);
          this.pending = "";
          this.skipping = true;
        } else this.pending += part;
      } else this.longLine?.(part);
      if (complete) {
        if (!this.skipping) this.line(this.pending.replace(/\r?\n$/, ""));
        this.pending = "";
        this.skipping = false;
      }
    }
  }
}

interface ProgressStream {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write: (text: string) => unknown;
}

interface ActiveCheckGroup {
  label: string;
  started: number;
  tasks: Map<number, { number: number; label: string; started: number }>;
}

interface ProgressEvent {
  step: number;
  number: number;
  label: string;
  event: CheckEvent;
}

function runtime(milliseconds: number): string {
  const seconds = Math.max(0, milliseconds) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes)}m ${String(Math.floor(seconds % 60)).padStart(2, "0")}s`;
}

/** Completed checks stay in scrollback; only the bounded active pane is redrawn. */
export class CheckProgress {
  private height = 0;
  private paused = false;
  private closed = false;
  private deferred: string[] = [];
  private omittedMessages = 0;
  private readonly active = new Map<string, ActiveCheckGroup>();
  private readonly finished = new Set<number>();
  private failures = 0;
  private stopping = false;
  private readonly interactive: boolean;
  private readonly started: number;
  private refresh: ReturnType<typeof setInterval> | undefined;
  constructor(
    readonly total: number,
    private readonly output: ProgressStream = process.stdout,
    private readonly now: () => number = () => performance.now(),
  ) {
    this.started = now();
    this.interactive = output.isTTY === true && process.env.TERM !== "dumb" && !plainOutput();
  }
  get completed(): number {
    return this.finished.size;
  }
  startGroup(id: string, label: string): void {
    if (this.closed || this.stopping) return;
    this.active.set(id, { label, started: this.now(), tasks: new Map() });
    if (!this.interactive) this.message(`Starting ${label}`);
    this.updateRefresh();
    this.draw();
  }
  event(id: string, label: string, { step, number, label: task, event }: ProgressEvent): void {
    if (this.closed || this.stopping || this.finished.has(number)) return;
    const now = this.now();
    const group: ActiveCheckGroup = this.active.get(id) ?? { label, started: now, tasks: new Map() };
    this.active.set(id, group);
    if (event === CheckEvent.Start) {
      group.tasks.set(step, { number, label: task, started: now });
      if (!this.interactive) this.message(`${this.prefix(number)} Running ${label}: ${task}`);
    } else {
      const elapsed = now - (group.tasks.get(step)?.started ?? now);
      this.finished.add(number);
      if (event === CheckEvent.Fail) this.failures++;
      group.tasks.delete(step);
      this.message(
        `${this.prefix(number)} ${event === CheckEvent.Pass ? "Passed" : "Failed"} ${label}: ${task} (${runtime(elapsed)})`,
      );
    }
    this.updateRefresh();
    this.draw();
  }
  activity(id: string, writes: [number, number][]): void {
    const group = this.active.get(id);
    if (this.interactive || this.closed || this.stopping || !group) return;
    const byStep = new Map(writes);
    for (const [step, task] of group.tasks) {
      const elapsed = this.now() - task.started;
      if (elapsed < 60_000) continue;
      const last = byStep.get(step);
      this.message(
        `${this.prefix(task.number)} Still running ${group.label}: ${task.label} (${runtime(elapsed)}; ${last === undefined ? "no captured output" : `last output ${new Date(last).toISOString()}`})`,
      );
    }
  }
  finishGroup(id: string, label: string, failed: boolean | "cancelled"): void {
    if (this.closed) return;
    const group = this.active.get(id);
    this.active.delete(id);
    const duration = runtime(this.now() - (group?.started ?? this.now()));
    const task = group?.tasks.values().next().value;
    if (failed === "cancelled" || (failed && task)) {
      this.message(
        `${task ? this.prefix(task.number) + " " : ""}${failed === "cancelled" ? "Cancelled" : "Failed"} ${label}${task ? `: ${task.label}` : ""} (${duration})`,
      );
    } else if (!this.interactive) this.message(`${failed ? "Failed" : "Completed"} ${label} (${duration})`);
    this.updateRefresh();
    this.draw();
  }
  stop(): void {
    if (this.closed || this.stopping) return;
    this.stopping = true;
    this.updateRefresh();
    this.message("Cancelling; waiting for cleanup.");
  }
  message(text: string): void {
    if (this.paused) {
      if (this.deferred.length < 1000) this.deferred.push(safeOutput(text));
      else this.omittedMessages++;
      return;
    }
    this.clear();
    this.output.write(`${safeOutput(text)}\n`);
    this.draw();
  }
  diagnostic(text: string, write: (text: string) => void): void {
    this.clear();
    write(text);
    if (!this.paused) this.draw();
  }
  suspend(): void {
    this.clear();
    this.paused = true;
    this.updateRefresh();
  }
  resume(): void {
    this.paused = false;
    for (const line of this.deferred.splice(0)) this.output.write(`${line}\n`);
    if (this.omittedMessages) {
      this.output.write(
        `[${String(this.omittedMessages)} progress messages omitted while display was paused; retained check logs are available.]\n`,
      );
      this.omittedMessages = 0;
    }
    this.updateRefresh();
    this.draw();
  }
  close(success: boolean): void {
    if (this.closed) return;
    this.closed = true;
    this.updateRefresh();
    this.clear();
    this.output.write(
      `${success ? "Passed" : "Stopped"} ${String(this.completed)}/${String(this.total)} checks${this.failures ? ` (${String(this.failures)} failed)` : ""} in ${runtime(this.now() - this.started)}.\n`,
    );
  }
  private prefix(number: number): string {
    return `[${String(number)}/${String(this.total)}]`;
  }
  private updateRefresh(): void {
    const running = this.interactive && !this.closed && !this.paused && !this.stopping;
    if (running && !this.refresh) {
      this.refresh = setInterval(() => {
        this.draw();
      }, 250);
      this.refresh.unref();
    } else if (!running && this.refresh) {
      clearInterval(this.refresh);
      this.refresh = undefined;
    }
  }
  private clear(): void {
    if (this.height) {
      this.output.write(`\u001b[${String(this.height)}A\r\u001b[0J`);
      this.height = 0;
    }
  }
  private draw(): void {
    if (!this.interactive || this.paused || this.closed || this.stopping) return;
    this.clear();
    const columns = this.output.columns ?? 80;
    const rows = this.output.rows ?? 24;
    const width = Math.max(1, (columns > 0 ? columns : 80) - 1);
    const height = Math.max(0, (rows > 0 ? rows : 24) - 1);
    if (!height) return;
    const now = this.now();
    const tasks = [...this.active.values()].flatMap((group) => {
      if (!group.tasks.size)
        return [{ label: `${group.label}: preparing / finishing session`, started: group.started }];
      return Array.from(group.tasks.values(), (task) => ({
        label: `${this.prefix(task.number)} ${group.label}: ${task.label}`,
        started: task.started,
      }));
    });
    const slots = Math.max(0, height - 1 - (tasks.length >= height && height > 1 ? 1 : 0));
    const timed = (text: string, duration: number) => {
      const suffix = ` [${runtime(duration)}]`;
      return `${fit(text, Math.max(0, width - suffix.length))}${fit(suffix, width)}`;
    };
    const lines = [
      ...tasks.slice(0, slots).map((task) => timed(task.label, now - task.started)),
      ...(tasks.length > slots && height > 1 ? [fit(`  +${String(tasks.length - slots)} more`, width)] : []),
      timed("Elapsed", now - this.started),
    ];
    this.output.write(`${lines.join("\n")}\n`);
    this.height = lines.length;
  }
}
