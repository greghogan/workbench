import { checkArchivePublication } from "../records/archive-publication.js";
import { checkProvisionalPush } from "./commit-history.js";
import { gitRevision } from "./refs.js";
import { checkPlanningPublication } from "../tasks/planning/planning-publication.js";
import { type PushUpdate, zeroRevision } from "./push-updates.js";
import { withRepositoryReads } from "./repository-reads.js";
import { recordTemporaryTransfers, temporaryPushDestinations } from "./temporary-branches.js";

/** Classify the whole update batch before handing ordinary refs to project gates. */
export function classifyPushUpdates(
  root: string,
  updates: readonly PushUpdate[],
  remote: string,
  endpoint: string,
  managedChecked = false,
  preview?: ReadonlyMap<string, string>,
) {
  return withRepositoryReads(() => {
    const managed = new Set(
      managedChecked
        ? []
        : [
            ...checkArchivePublication(root, updates, endpoint, preview),
            ...checkPlanningPublication(root, updates, remote, endpoint),
          ],
    );
    const hookUpdates = updates.filter(({ remoteRef }) => !managed.has(remoteRef));
    const temporary = temporaryPushDestinations(
      root,
      remote,
      hookUpdates.map((update) => update.remoteRef),
    );
    const temporaryUpdates = hookUpdates.filter(({ tip, remoteRef }) => !zeroRevision(tip) && temporary.has(remoteRef));
    if (!preview)
      for (const { remoteRef } of temporaryUpdates)
        console.log(`Temporary branch ${remoteRef} on ${remote}. Skipping publication checks.`);
    const projectUpdates = hookUpdates.filter(({ tip, remoteRef }) => zeroRevision(tip) || !temporary.has(remoteRef));
    return { projectUpdates, hookUpdates, temporaryUpdates };
  });
}

/** The bootstrap guard also protects provisional history where a project check hook is absent. */
export function checkProvisionalUpdates(root: string, updates: readonly PushUpdate[]): void {
  const checked = new Set<string>();
  for (const { tip, previous } of updates) {
    const range = `${tip}:${previous}`;
    if (zeroRevision(tip) || checked.has(range)) continue;
    const commit = gitRevision(root, `${tip}^{commit}`);
    if (commit) checkProvisionalPush(root, commit, previous);
    checked.add(range);
  }
}

export function retainTemporaryPushObservations(root: string, endpoint: string, updates: readonly PushUpdate[]): void {
  recordTemporaryTransfers(
    root,
    endpoint,
    updates.map(({ remoteRef, tip, previous }) => ({ ref: remoteRef, object: tip, previous })),
  );
}
