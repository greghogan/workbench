import { PublicationBlocker, type PublicationIssue } from "./publication-blocker.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { checkProvisionalPush } from "./commit-history.js";
import { checkAgentPublication, publicationSnapshot } from "../review/agent-review.js";
import { parseReceiverCommitRefs, pushSignatureCheck, receiverPublicationCommits } from "./push-signatures.js";
import { observeReceiverOwned } from "./receiver-observation.js";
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
  let observation: Awaited<ReturnType<typeof observeReceiverOwned>> | undefined;
  let refs: ReceiverRefs | undefined;
  const receiver = async () => {
    if (refs) return refs;
    observation = await observeReceiverOwned(root, endpoint);
    if (observation.state === "unavailable")
      diagnostic(
        LogLevel.Warn,
        DiagnosticOperation.GitPush,
        DiagnosticOutcome.Unavailable,
        { reason: observation.reason },
        undefined,
        "Could not read other refs from the push receiver. Checking against available history.",
      );
    refs = observation.state === "available" ? parseReceiverCommitRefs(observation.refs) : [];
    return refs;
  };
  await assessPublication(
    root,
    updates,
    endpoint,
    markersChecked,
    receiver,
    (check) => {
      check();
    },
    () => (observation?.state === "unavailable" ? observation.reason : undefined),
  );
  if (observation?.state === "available" && refs) reconcileTemporaryTransfers(root, endpoint, refs);
}

type ReceiverRefs = ReturnType<typeof parseReceiverCommitRefs>;

/** An inspection works exclusively with caller-supplied refs, including offline tracking observations. */
export async function inspectPushPublication(
  root: string,
  updates: readonly PushUpdate[],
  endpoint: string,
  refs: ReceiverRefs,
): Promise<PublicationIssue[]> {
  const issues: PublicationIssue[] = [];
  await assessPublication(
    root,
    updates,
    endpoint,
    false,
    () => Promise.resolve(refs),
    (check) => {
      try {
        check();
      } catch (error) {
        if (!(error instanceof PublicationBlocker)) throw error;
        issues.push(error.issue);
      }
    },
  );
  return issues;
}

async function assessPublication(
  root: string,
  updates: readonly PushUpdate[],
  endpoint: string,
  markersChecked: boolean,
  observedRefs: () => Promise<ReceiverRefs>,
  assess: (check: () => void) => void,
  unavailable?: () => string | undefined,
) {
  await withRepositoryReads(async () => {
    const outgoing = updates.flatMap((update) => {
      if (zeroRevision(update.tip)) return [];
      const commit = gitRevision(root, `${update.tip}^{commit}`);
      return commit ? [{ ...update, commit }] : [];
    });
    if (!outgoing.length) return;
    let known: string[] | undefined;
    let historical: Set<string> | undefined;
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
      known = receiverPublicationCommits(root, observed, await historicalRefs());
      return known;
    };
    const checked = new Set<string>();
    const snapshot = publicationSnapshot(root);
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
      if (!markersChecked || trusted !== previous)
        assess(() => {
          checkProvisionalPush(root, commit, trusted);
        });
      const published = zeroRevision(trusted) ? await receiver() : [];
      assess(() => {
        checkAgentPublication(root, commit, trusted, {
          receiverCommits: () => published,
          assessTaskHistory: assess,
          snapshot,
        });
      });
      const signatures = pushSignatureCheck(root, commit, previous, trusted === previous);
      if (signatures) {
        const commits = await receiver();
        assess(() => {
          signatures(commits);
        });
      }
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
      const reason = unavailable?.();
      if (reason) throw new Error(`Cannot verify that temporary branches are retired (${reason}).`);
      assess(() => {
        retirement(observed);
      });
    }
  });
}
