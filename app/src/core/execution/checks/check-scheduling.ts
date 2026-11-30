import { createHash } from "node:crypto";

import { ownedPath } from "../../runtime/paths.js";
import { BoundedState } from "../../storage/bounded-state.js";
import { withCacheLockSync } from "../../storage/cache-lock.js";
import { buildStorageRoots, prepareCheckResultDirectory, readBuildGeneration } from "../../artifacts/builds.js";
import { isRecord } from "../../runtime/values.mjs";
import { effectiveCheckWorkers } from "./check-resources.js";
import { checkBatches } from "./check-control.js";
import type { ConfiguredCheck } from "./check-configuration.js";
import { checkFollowers, type CheckDependency } from "./check-order.js";
import type { CheckPlan } from "./check-plan.js";
import type { CheckRunResult } from "./check-report.js";

type Session = CheckPlan["sessions"][number];
const maximumTimings = 1024;

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function checkTimings(storageRoot: string, checkout: string, plan: CheckPlan, budget: number) {
  const identity = {
    checkout,
    root: ".",
    environment: "native" as const,
    fingerprint: hash("check scheduling durations").slice(0, 24),
  };
  const directory = () =>
    ownedPath(buildStorageRoots(storageRoot, identity).checkRoots, `native-${identity.fingerprint}`);
  const store = new BoundedState<Record<string, number>>(
    () => ownedPath(directory(), "durations.json"),
    128 * 1024,
    (value) => {
      if (!isRecord(value) || Object.keys(value).length > maximumTimings)
        throw new Error("Invalid check timing history");
      const entries: [string, number][] = [];
      for (const [key, duration] of Object.entries(value)) {
        if (!/^[a-f0-9]{64}$/.test(key) || typeof duration !== "number" || !Number.isFinite(duration) || duration < 0)
          throw new Error("Invalid recorded check duration");
        entries.push([key, duration]);
      }
      return Object.fromEntries(entries);
    },
    () => ({}),
  );
  const read = () => {
    try {
      readBuildGeneration(storageRoot, directory(), "checks", identity);
      return store.read();
    } catch {
      return {};
    }
  };
  const keys = new Map(
    plan.sessions.flatMap((session) =>
      session.checks.map(
        (check) =>
          [
            check.name,
            hash([
              check.name,
              check.role,
              check.command,
              session.environment,
              budget,
              effectiveCheckWorkers(check, budget) ?? null,
            ]),
          ] as const,
      ),
    ),
  );
  const history = read();
  return {
    estimate: (check: ConfiguredCheck): number | undefined => {
      const key = keys.get(check.name);
      return key === undefined ? undefined : history[key];
    },
    record(run: CheckRunResult): void {
      if (run.status !== "passed") return;
      const updates = new Map<string, number>();
      for (const check of run.checks) {
        const key = keys.get(check.name);
        if (key !== undefined && check.status === "passed" && check.durationMs !== undefined)
          updates.set(key, Math.round(check.durationMs));
      }
      if (!updates.size) return;
      try {
        const destination = directory();
        withCacheLockSync(
          destination,
          () => {
            prepareCheckResultDirectory(storageRoot, destination, identity);
            const previous = Object.entries(read()).filter(([key]) => !updates.has(key));
            store.write(Object.fromEntries([...updates, ...previous].slice(0, maximumTimings)));
          },
          10,
        );
      } catch {
        // Ordering history is optional. An unavailable cache must not fail the gate.
      }
    },
  };
}

export function readySessionPriority<T>(
  sessions: readonly T[],
  dependencies: readonly CheckDependency[][],
  duration: (session: T, index: number) => { setup?: number; complete?: number },
) {
  const followers = checkFollowers(dependencies);
  const estimates = sessions.map(duration);
  const scores = new Map<number, number | undefined>();
  const score = (index: number): number | undefined => {
    if (scores.has(index)) return scores.get(index);
    const own = estimates[index];
    let result = own?.complete;
    for (const { session, phase } of followers[index] ?? []) {
      const tail = score(session);
      if (tail !== undefined) result = Math.max(result ?? 0, (own?.[phase] ?? 0) + tail);
    }
    scores.set(index, result);
    return result;
  };
  return sessions.map((_, index) => score(index));
}

/** Keep unknown work in configured order and rank the measured work in the positions it occupied. */
export function prioritizeMeasured<T>(ready: readonly T[], score: (item: T) => number | undefined): T[] {
  const measured = ready
    .flatMap((item) => {
      const duration = score(item);
      return duration === undefined ? [] : [{ item, duration }];
    })
    .sort((a, b) => b.duration - a.duration);
  let next = 0;
  return ready.map((item) => (score(item) === undefined ? item : (measured[next++]?.item ?? item)));
}

export function sessionDuration(
  session: Session,
  width: number,
  isolated: ReadonlySet<string> | undefined,
  estimate: (check: ConfiguredCheck) => number | undefined,
) {
  let duration = 0;
  let measured = false;
  let setup = 0;
  for (const batch of checkBatches(session.checks, width, isolated)) {
    const slots = Array<number>(Math.min(width, batch.length)).fill(0);
    for (const check of prioritizeMeasured(batch, estimate)) {
      const elapsed = estimate(check);
      if (elapsed === undefined) continue;
      measured = true;
      const first = Math.min(...slots);
      slots[slots.indexOf(first)] = first + elapsed;
    }
    duration += Math.max(...slots);
    if (batch.some((check) => check.role === "setup")) setup = duration;
  }
  return measured ? { setup, complete: duration } : {};
}

type Admission = NonNullable<import("./check-report.js").CheckRunResult["groups"][number]["admission"]>;

/** Track the last dependency to release each group separately from time spent ready without a slot. */
export class SessionTimeline {
  private readonly started: number;
  private readonly times = new Map<number, Partial<Record<"setup" | "complete", number>>>();
  private readonly limits = new Map<number, Admission["limit"]>();
  constructor(
    private readonly dependencies: readonly (readonly { session: number; phase: "setup" | "complete" }[])[],
    private readonly now = () => performance.now(),
  ) {
    this.started = now();
  }
  release(index: number, phase: "setup" | "complete") {
    const times = this.times.get(index) ?? {};
    times[phase] ??= this.now() - this.started;
    this.times.set(index, times);
  }
  wait(index: number, limit: NonNullable<Admission["limit"]>) {
    this.limits.set(index, limit);
  }
  admit(index: number, slots: number): Admission {
    let dependencyMs = 0;
    let predecessor: Admission["predecessor"];
    for (const { session, phase } of this.dependencies[index] ?? []) {
      const time = this.times.get(session);
      const released = time?.[phase] ?? time?.complete;
      if (released === undefined || released < dependencyMs) continue;
      dependencyMs = released;
      predecessor = { group: session, phase: time?.[phase] === undefined ? "complete" : phase };
    }
    const limit = this.limits.get(index);
    return {
      slots,
      dependencyMs,
      readyWaitMs: this.now() - this.started - dependencyMs,
      ...(predecessor ? { predecessor } : {}),
      ...(limit ? { limit } : {}),
    };
  }
}

/** Only the coordinator changes readiness and slot ownership. Setup and
 * completion can arrive in separate turns, or together when the worker exits. */
export class SessionQueue {
  private readonly ready = new Set<number>();
  private readonly remaining: number[];
  private readonly followers: CheckDependency[][];
  private readonly setup = new Set<number>();
  private readonly running = new Map<number, number>();
  private readonly timeline: SessionTimeline;
  private used = 0;
  private stopped = false;
  private admitted = 0;
  constructor(
    dependencies: CheckDependency[][],
    private readonly widths: readonly number[],
    private readonly concurrency: number,
    private readonly capacity: number,
    private readonly memoryBound: boolean,
    private readonly priority?: readonly (number | undefined)[],
  ) {
    this.timeline = new SessionTimeline(dependencies);
    this.remaining = dependencies.map((row) => row.length);
    this.followers = checkFollowers(dependencies);
    for (const [index, count] of this.remaining.entries()) if (!count) this.ready.add(index);
  }
  get pending() {
    return this.remaining.length - this.admitted;
  }
  stop() {
    this.stopped = true;
  }
  release(index: number, phase: "setup" | "complete") {
    if (!this.running.has(index)) return;
    const prepared = this.setup.has(index);
    if (phase === "setup") {
      if (prepared) return;
      this.setup.add(index);
    } else {
      this.used -= this.running.get(index) ?? 0;
      this.running.delete(index);
    }
    this.timeline.release(index, phase);
    for (const dependency of this.followers[index] ?? []) {
      if (dependency.phase !== phase && (phase === "setup" || prepared)) continue;
      const next = dependency.session;
      const left = (this.remaining[next] ?? 0) - 1;
      this.remaining[next] = left;
      if (!left) this.ready.add(next);
    }
  }
  grants() {
    const grants: { index: number; admission: Admission }[] = [];
    if (this.stopped) return grants;
    const ordered = [...this.ready].sort((a, b) => a - b);
    for (const index of this.priority ? prioritizeMeasured(ordered, (i) => this.priority?.[i]) : ordered) {
      const available = this.capacity - this.used;
      if (this.running.size >= this.concurrency || !available) {
        this.timeline.wait(
          index,
          this.running.size >= this.concurrency ? "jobs" : this.memoryBound ? "memory" : "workers",
        );
        continue;
      }
      this.ready.delete(index);
      this.admitted++;
      const width = this.widths[index] ?? 1;
      const reserve =
        available > 1 &&
        width >= available &&
        this.running.size + 1 < this.concurrency &&
        (this.ready.size > 0 ||
          this.followers[index]?.some((edge) => edge.phase === "setup" && this.remaining[edge.session] === 1));
      const slots = Math.min(width, available - Number(reserve === true));
      this.running.set(index, slots);
      this.used += slots;
      grants.push({ index, admission: this.timeline.admit(index, slots) });
    }
    return grants;
  }
}
