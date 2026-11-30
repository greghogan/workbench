import { createHash } from "node:crypto";

import { ownedPath } from "../../runtime/paths.js";
import { BoundedState } from "../../storage/bounded-state.js";
import { withCacheLockSync } from "../../storage/cache-lock.js";
import { buildStorageRoots, prepareCheckResultDirectory, readBuildGeneration } from "../../artifacts/builds.js";
import { isRecord } from "../../runtime/values.mjs";
import { effectiveCheckWorkers } from "./check-resources.js";
import { checkBatches } from "./check-control.js";
import type { ConfiguredCheck } from "./check-configuration.js";
import type { CheckDependency } from "./check-order.js";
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
  const followers = sessions.map((): CheckDependency[] => []);
  for (const [index, prerequisites] of dependencies.entries())
    for (const { session, phase } of prerequisites) followers[session]?.push({ session: index, phase });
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
