import { userConfigValues } from "../../configuration/user-config.js";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { createHash } from "node:crypto";
import { lstatSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { buildCheckout, interruptedBuildLock } from "../../artifacts/builds.js";
import { userDirectory } from "../../storage/storage.js";
import { withToolCacheAdmissionAsync } from "../../toolchains/tool-cache-lock.js";
import { acquireProcessLock, inspectProcessLock, processGone, type ProcessLock } from "../../storage/process-lock.js";
import { releaseAfterFailure } from "../../storage/cache-lock.js";
import type { CheckCancellation } from "./check-cancellation.js";
import { projectRegistration, Registration } from "../../projects/project-registry.js";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { safeOutput } from "../../diagnostics/terminal-output.js";

export function checkCoordinationDirectory(checkout: string): string {
  return join(userDirectory("cache"), "check-gates", createHash("sha256").update(checkout).digest("hex"));
}

const activityPath = (directory: string) => `${directory}.activity`;

function checkOwnerStamp(directory: string, pid: number): string {
  const { dev, ino, birthtimeMs } = lstatSync(directory);
  return JSON.stringify([pid, dev, ino, birthtimeMs]);
}

export function recordCheckActivity(checkout: string, label: string, logs: string): void {
  const directory = checkCoordinationDirectory(checkout);
  try {
    writeAtomic(
      activityPath(directory),
      JSON.stringify({ owner: checkOwnerStamp(directory, process.pid), label, logs }),
    );
  } catch {
    // A diagnostic hint cannot change the outcome of a running check.
  }
}

function checkOwner(checkout: string, lock: string) {
  const owner = inspectProcessLock(lock);
  if (owner.pid === undefined || owner.abandoned || processGone(owner.pid)) return;
  const gate = checkCoordinationDirectory(checkout);
  const current = lock === gate ? owner : inspectProcessLock(gate);
  let detail = "";
  try {
    const activity: unknown = JSON.parse(readBoundedFile(activityPath(gate), 8192, "check activity").toString("utf8"));
    if (
      current.pid !== undefined &&
      typeof activity === "object" &&
      activity &&
      "owner" in activity &&
      activity.owner === checkOwnerStamp(gate, current.pid) &&
      "label" in activity &&
      typeof activity.label === "string" &&
      "logs" in activity &&
      typeof activity.logs === "string"
    )
      detail = `\n  ${safeOutput(activity.label)}\n  Logs: ${safeOutput(activity.logs)}`;
  } catch {
    // Owner information is available before the first check starts.
  }
  return { pid: owner.pid, detail };
}

export function checkWaitReason(checkout: string, lock = checkCoordinationDirectory(checkout)): string {
  const active = checkOwner(checkout, lock);
  return active
    ? `Waiting for an active check or build (PID ${String(active.pid)}).${active.detail}`
    : `Check or build ownership needs inspection: ${lock}`;
}

export function gateTimeout(checkout: string, lock: string, elapsed: number, attempts: number): string {
  const active = checkOwner(checkout, lock);
  const waited = `Waited ${String(elapsed)} ms (${String(attempts)} attempts).`;
  if (active)
    return `Check gate wait expired. ${waited} A check or build still owns the gate (PID ${String(active.pid)}).${active.detail}\nRetry after it finishes.`;
  return `Check gate wait expired. ${waited} Could not verify an active owner. Inspect ownership before recovery: ${lock}`;
}

/** A working tree and its staged snapshots share admission; inputs and results are read only after admission. */
export async function withCheckCoordination<T>(
  root: string,
  cancellation: CheckCancellation,
  action: (owner: ProcessLock) => Promise<T>,
): Promise<T> {
  const checkout = process.env.WORKBENCH_LOCAL_CONFIG_ROOT
    ? realpathSync(process.env.WORKBENCH_LOCAL_CONFIG_ROOT)
    : buildCheckout(realpathSync(root));
  const directory = checkCoordinationDirectory(checkout);
  const started = Date.now();
  const waitSeconds = Number(userConfigValues()["execution.gate_wait_seconds"]);
  const limit = waitSeconds % 60 === 0 ? String(waitSeconds / 60) + " min" : String(waitSeconds) + " s";
  const deadline = started + waitSeconds * 1000;
  let attempts = 0;
  let waiting = false;
  let recovering: ReturnType<typeof interruptedBuildLock>;
  for (;;) {
    attempts++;
    cancellation.checkpoint();
    const owner = await withToolCacheAdmissionAsync(() => {
      recovering = inspectProcessLock(directory).abandoned ? interruptedBuildLock(checkout) : undefined;
      return recovering ? undefined : acquireProcessLock(directory, true);
    }, cancellation.signal);
    if (owner) {
      const release = () => {
        try {
          rmSync(activityPath(directory), { force: true });
        } catch {
          // The next owner has a different token.
        }
        owner.release();
      };
      let result: T;
      try {
        cancellation.checkpoint();
        if (projectRegistration(checkout) === Registration.Declined)
          throw new Error(
            `Project registration was removed while waiting. To register: workbench project add ${JSON.stringify(checkout)}`,
          );
        result = await action(owner);
        cancellation.checkpoint();
      } catch (failure) {
        releaseAfterFailure(release, failure, "Check gate and ownership release both failed");
      }
      release();
      return result;
    }
    if (recovering?.requiresRecovery)
      throw new Error(
        `An interrupted build could not confirm child termination; ownership needs recovery: ${recovering.path}`,
      );
    if (!waiting) {
      writeDiagnosticText(
        `Waiting for another check gate in this checkout.\n${checkWaitReason(checkout, recovering?.path)}\nInputs will be checked again after the wait.\nWaiting up to ${limit}. Deadline: ${new Date(deadline).toISOString()}.\nCtrl-C cancels this wait.`,
      );
      waiting = true;
    }
    if (Date.now() >= deadline)
      throw new Error(gateTimeout(checkout, recovering?.path ?? directory, Date.now() - started, attempts));
    await delay(100, undefined, { signal: cancellation.signal });
  }
}
