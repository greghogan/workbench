import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { checkProvisionalPush } from "./commit-history.js";
import { checkAgentPublication } from "../review/agent-review.js";
import { parseReceiverCommitRefs, pushSignatureCheck, receiverPublicationCommits } from "./push-signatures.js";
import { observeReceiverOwned, type ReceiverObservation } from "./receiver-observation.js";
import { gitRevision } from "./refs.js";
import { type PushUpdate, zeroRevision } from "./push-updates.js";
import { withRepositoryReads } from "./repository-reads.js";
import {
  temporaryRetirementCheck,
  reconcileTemporaryTransfers,
  temporaryPublicationRefs,
} from "./temporary-branches.js";

/** Apply publication policy before running any captured project hook. */
export async function checkPushPublication(
  root: string,
  updates: readonly PushUpdate[],
  endpoint: string,
  markersChecked = false,
): Promise<void> {
  await withRepositoryReads(async () => {
    const outgoing = updates.flatMap((update) => {
      if (zeroRevision(update.tip)) return [];
      const commit = gitRevision(root, `${update.tip}^{commit}`);
      return commit ? [{ ...update, commit }] : [];
    });
    if (!outgoing.length) return;
    let refs: ReturnType<typeof parseReceiverCommitRefs> | undefined;
    let observation: ReceiverObservation | undefined;
    let known: string[] | undefined;
    let historical: Set<string> | undefined;
    const observedRefs = async () => {
      if (refs) return refs;
      observation = await observeReceiverOwned(root, endpoint);
      refs = observation.state === "available" ? parseReceiverCommitRefs(observation.refs) : [];
      return refs;
    };
    const revisions = outgoing.flatMap(({ commit, previous }) =>
      [commit, previous].filter((oid) => !zeroRevision(oid)),
    );
    const historicalRefs = async () => {
      if (historical) return historical;
      const observed = await observedRefs();
      historical = temporaryPublicationRefs(
        root,
        endpoint,
        revisions,
        [...outgoing.map(({ remoteRef }) => remoteRef), ...observed.map(({ ref }) => ref)],
        [
          ...observed,
          ...outgoing
            .filter(({ previous }) => !zeroRevision(previous))
            .map(({ previous, remoteRef }) => ({ ref: remoteRef, object: previous })),
        ],
      );
      return historical;
    };
    const receiver = async () => {
      if (known) return known;
      const observed = await observedRefs();
      if (observation?.state === "unavailable")
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.GitPush,
          DiagnosticOutcome.Unavailable,
          { reason: observation.reason },
          undefined,
          "Could not read other refs from the push receiver. Checking against available history.",
        );
      known = receiverPublicationCommits(root, observed, await historicalRefs());
      return known;
    };
    const checked = new Set<string>();
    for (const { commit, previous, remoteRef } of outgoing) {
      const trusted =
        remoteRef.startsWith("refs/heads/") &&
        remoteRef.slice("refs/heads/".length).includes("/") &&
        !zeroRevision(previous) &&
        (await historicalRefs()).has(remoteRef)
          ? "0".repeat(previous.length)
          : previous;
      const range = `${commit}:${previous}:${trusted}`;
      if (checked.has(range)) continue;
      if (!markersChecked || trusted !== previous) checkProvisionalPush(root, commit, trusted);
      const published = zeroRevision(trusted) ? await receiver() : [];
      checkAgentPublication(root, commit, trusted, undefined, () => published);
      const signatures = pushSignatureCheck(root, commit, previous, trusted === previous);
      if (signatures) signatures(await receiver());
      checked.add(range);
    }
    const retirement = temporaryRetirementCheck(
      root,
      endpoint,
      outgoing,
      updates.map(({ remoteRef }) => remoteRef),
    );
    if (retirement) {
      const observed = await observedRefs();
      if (observation?.state === "unavailable")
        throw new Error(`Cannot verify that temporary branches are retired (${observation.reason}).`);
      retirement(observed);
    }
    if (observation?.state === "available" && refs) reconcileTemporaryTransfers(root, endpoint, refs);
  });
}
