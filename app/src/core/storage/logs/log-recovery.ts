import { DiagnosticIssues } from "../../diagnostics/diagnostic-issues.js";
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { marker, readRun, logFiles, walkLogSegments, publish } from "./log-run.js";
import { ownedPath } from "../../runtime/paths.js";
import { CacheLockState, inspectCacheMetadataLock, recoverCacheMetadataLock, withCacheLock } from "../cache-lock.js";
import { withCacheMeasurementLocks } from "../cache-size.js";
import { finishLogRun, logRetention, diagnosticRetention } from "./log-storage.js";
import {
  diagnostic,
  LogLevel,
  LogRunState,
  LogScope,
  DiagnosticOperation,
  DiagnosticOutcome,
} from "../../diagnostics/diagnostics.mjs";

/** Inspection never recovers or deletes. Unknown owners remain explicit, including older receipts. */
async function observeLogRun(path: string) {
  const directory = resolve(path);
  if (!lstatSync(directory).isDirectory()) throw new Error("log run must be an ordinary directory");
  const receipt = readRun(directory);
  let ownership: "alive" | "gone" | "unknown" = "unknown";
  if (receipt.owner?.host === hostname()) {
    try {
      process.kill(receipt.owner.pid, 0);
      ownership = "alive";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") ownership = "gone";
    }
  }
  const files = [...logFiles(directory)].sort();
  const hash = createHash("sha256");
  let bytes = 0;
  for (const name of files) {
    const file = ownedPath(directory, name),
      before = lstatSync(file);
    hash.update(JSON.stringify([name, before.size, before.mtimeMs, before.ino, before.dev]));
    // Active producers are observable without racing their complete output. Recovery always refuses them.
    if (ownership !== "alive") {
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      const after = lstatSync(file);
      if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ino !== before.ino)
        throw new Error("log run changed during inspection; inspect again");
    }
    bytes += before.size;
  }
  const locks = [inspectCacheMetadataLock(directory)];
  for (const name of readdirSync(directory).sort()) {
    if (/^session-\d+$/.test(name) && lstatSync(ownedPath(directory, name)).isDirectory())
      locks.push(inspectCacheMetadataLock(join(directory, name)));
  }
  const evidence = hash.digest("hex");
  const digest = createHash("sha256")
    .update(JSON.stringify([evidence, locks.map(({ state, digest }) => [state, digest])]))
    .digest("hex");
  return {
    evidence,
    inspection: {
      version: 1 as const,
      kind: "workbench-log-inspection" as const,
      directory,
      state: receipt.state,
      started: receipt.started,
      completed: receipt.completed ?? null,
      owner: receipt.owner ?? null,
      ownership,
      locked: locks.some(({ state }) => state !== CacheLockState.Unlocked),
      locks,
      files: files.length,
      bytes,
      digest,
    },
  };
}
export async function inspectLogRun(path: string) {
  return (await observeLogRun(path)).inspection;
}
async function reviewedRun(
  path: string,
  expected: string,
  action: (directory: string) => Promise<void>,
  recover = false,
): Promise<void> {
  const { evidence, inspection: inspected } = await observeLogRun(path);
  if (inspected.ownership === "alive") throw new Error("log owner is still alive; refusing recovery or removal");
  if (
    inspected.locks.some(
      ({ state }) =>
        state !== CacheLockState.Unlocked &&
        (!recover || inspected.ownership !== "gone" || state !== CacheLockState.Abandoned),
    )
  )
    throw new Error("log run is locked; preserving active or uncertain work");
  if (inspected.digest !== expected) throw new Error("log inspection changed; inspect and review again");
  const retire = (lock: (typeof inspected.locks)[number]) => {
    if (lock.state === CacheLockState.Abandoned && lock.digest)
      recoverCacheMetadataLock(lock.path.slice(0, -".lock".length), { expected: lock.digest });
  };
  const [outer, ...segments] = inspected.locks;
  if (outer) retire(outer);
  await withCacheLock(
    inspected.directory,
    async () => {
      const current = await observeLogRun(path);
      if (
        current.inspection.ownership === "alive" ||
        current.evidence !== evidence ||
        JSON.stringify(current.inspection.locks.slice(1)) !== JSON.stringify(segments)
      )
        throw new Error("log run changed before mutation; preserved");
      for (const segment of segments) retire(segment);
      await action(inspected.directory);
    },
    0,
  );
}
export async function recoverLogRun(path: string, expected: string, confirmed: boolean): Promise<void> {
  if (!confirmed)
    throw new Error(
      "recovery requires --confirm-abandoned after inspection; uncertain evidence is otherwise preserved",
    );
  await reviewedRun(
    path,
    expected,
    async (directory) => {
      const receipt = readRun(directory);
      if (receipt.state !== LogRunState.Active)
        throw new Error("only an interrupted active log receipt can be recovered");
      const policy =
        receipt.scope === LogScope.Server || receipt.scope === LogScope.Cli
          ? diagnosticRetention(receipt.scope)
          : logRetention();
      const issues = [new Error("Explicitly recovered interrupted diagnostic evidence; completeness is unknown")];
      const errors = new DiagnosticIssues();
      for (const issue of issues) errors.add(issue);
      let result;
      if (receipt.segmented) {
        for await (const { directory: segment, receipt: child } of walkLogSegments(directory)) {
          if (child.state !== LogRunState.Active) continue;
          if (child.owner?.pid !== receipt.owner?.pid || child.owner?.host !== receipt.owner?.host)
            throw new Error("Log segment owner differs from its session; preserving evidence");
          const recovered = await withCacheLock(segment, () => finishLogRun(segment, policy, issues, false), 0);
          if (!recovered.completed)
            throw new AggregateError(recovered.errors, "Segment recovery failed; source preserved");
          for (const error of recovered.errors) errors.add(error);
        }
        publish(join(directory, marker), {
          ...receipt,
          state: LogRunState.Completed,
          completed: new Date().toISOString(),
          files: [],
          errors: errors.snapshot(),
        });
        result = { completed: true, errors: errors.snapshot() };
      } else result = await finishLogRun(directory, policy, issues, false);
      if (!result.completed)
        throw new AggregateError(result.errors, "Log recovery could not publish completion; source evidence preserved");
      diagnostic(
        LogLevel.Info,
        DiagnosticOperation.LogRecovery,
        DiagnosticOutcome.Recovered,
        { directory, issues: result.errors.length },
        undefined,
        "evidence retained; no age-off performed",
      );
    },
    true,
  );
}
export async function removeLogRun(path: string, expected: string, confirmed: boolean): Promise<void> {
  if (!confirmed) throw new Error("removal requires --confirm-delete after inspecting the exact run");
  await reviewedRun(path, expected, async (directory) => {
    if (readRun(directory).state !== LogRunState.Completed)
      throw new Error("interrupted evidence must be inspected and recovered before removal");
    // Validate ownership immediately before the explicit whole-run deletion.
    ownedPath(directory, marker);
    await withCacheMeasurementLocks([directory], () => rm(directory, { recursive: true }));
    diagnostic(LogLevel.Info, DiagnosticOperation.LogRecovery, DiagnosticOutcome.Pruned, { directory });
  });
}
