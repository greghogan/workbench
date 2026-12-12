import { workbenchCommand } from "../distribution/launcher-identity.js";
import { PublicationBlocker } from "../git/publication-blocker.js";
import { projectPaths } from "../projects/project-paths.js";
import { parse as parseToml } from "smol-toml";
import { InvalidInput } from "../runtime/input-errors.js";
import { record } from "../runtime/values.mjs";
import { gitBytes, readGitObjects } from "./git-snapshot.js";
import { zeroRevision } from "./push-updates.js";
import { gitRevision } from "./refs.js";
import { commitSignatureResults } from "./signatures.js";
import { defaultReviewPolicy } from "../configuration/config-schema.js";
import { temporaryPublicationRefs } from "./temporary-branches.js";
import { advertisedReceiverRefs } from "./receiver-observation.js";

const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function signingRequired(bytes: Buffer | undefined): boolean {
  if (!bytes) return defaultReviewPolicy.signed_commits;
  const config = parseToml(bytes.toString());
  const review = record(config.review ?? {}, "Invalid review policy");
  if (review.signed_commits !== undefined && typeof review.signed_commits !== "boolean")
    throw new InvalidInput("Invalid review policy: signed_commits must be a boolean");
  return review.signed_commits ?? defaultReviewPolicy.signed_commits;
}

export function receiverCommitRefs(root: string, destination: string) {
  return parseReceiverCommitRefs(advertisedReceiverRefs(root, destination));
}

export function parseReceiverCommitRefs(advertisement: string) {
  return advertisement.split("\n").flatMap((row) => {
    const [object, ref] = row.split("\t");
    return object && oid.test(object) && ref && (ref.startsWith("refs/heads/") || ref.startsWith("refs/tags/"))
      ? [{ object, ref }]
      : [];
  });
}

/** A fork's refs and stale tracking branches cannot exclude history from this push. */
export function publishedReceiverCommits(root: string, destination: string, tip: string, previous: string): string[] {
  const refs = receiverCommitRefs(root, destination);
  const temporary = temporaryPublicationRefs(
    root,
    destination,
    [tip, previous].filter((id) => !zeroRevision(id)),
    refs.map(({ ref }) => ref),
    refs,
  );
  return receiverPublicationCommits(root, refs, temporary);
}

export function receiverPublicationCommits(
  root: string,
  refs: ReturnType<typeof receiverCommitRefs>,
  temporary: ReadonlySet<string>,
): string[] {
  const tips = new Set(refs.filter(({ ref }) => !temporary.has(ref)).map(({ object }) => object));
  if (!tips.size) return [];
  const copied = gitBytes(
    root,
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    [...tips].map((tip) => `${tip}^{commit}\n`).join(""),
  );
  return copied
    .toString()
    .split("\n")
    .flatMap((line) => {
      const [commit, type] = line.split(" ");
      return commit && type === "commit" && oid.test(commit) ? [commit] : [];
    });
}

/** Apply committed policy to Git's actual pushed tip and receiver ref, including peeled tags and merge parents. */
export function checkPushSignatures(
  root: string,
  tip: string,
  previous: string,
  destination?: string,
  published = () => (destination ? publishedReceiverCommits(root, destination, tip, previous) : []),
  trustPrevious = true,
): void {
  const check = pushSignatureCheck(root, tip, previous, trustPrevious);
  if (check) check(published());
}

export function pushSignatureCheck(
  root: string,
  tip: string,
  previous: string,
  trustPrevious: boolean,
): ((published: readonly string[]) => void) | undefined {
  if (!oid.test(tip) || !oid.test(previous) || previous.length !== tip.length)
    throw new InvalidInput("Invalid outgoing signature range");
  if (zeroRevision(tip)) return;
  const head = gitRevision(root, `${tip}^{commit}`);
  if (!head) return;
  const base = zeroRevision(previous) ? undefined : gitRevision(root, `${previous}^{commit}`);
  const paths = [head, ...(base ? [base] : [])].map((revision) => `${revision}:${projectPaths.config}`);
  const policies = readGitObjects(root, paths);
  if (!paths.some((path) => signingRequired(policies.get(path)))) return;
  if (!base && !zeroRevision(previous) && !gitRevision(root, `${previous}^{object}`))
    throw new InvalidInput(
      "The push destination revision is unavailable locally. Fetch it before checking signatures.",
    );
  return (published) => {
    const known = new Set([...published, ...(base && trustPrevious ? [base] : [])]);
    const rows = commitSignatureResults(root, [head, "--stdin"], [...known].map((commit) => `^${commit}\n`).join(""));
    const unsigned: string[] = [];
    const invalid = new Map<string, string[]>();
    const reasons: Readonly<Record<string, string>> = {
      B: "Bad signature",
      U: "Signing key is untrusted",
      X: "Signature has expired",
      Y: "Signing key has expired",
      R: "Signing key was revoked",
      E: "Signature could not be checked",
    };
    for (const { revision, status } of rows) {
      if (status === "N") unsigned.push(revision);
      else if (status !== "G") {
        const reason = reasons[status] ?? "Unknown verification result";
        const commits = invalid.get(reason) ?? [];
        commits.push(revision);
        invalid.set(reason, commits);
      }
    }
    if (!unsigned.length && !invalid.size) return;
    const sample = (commits: string[]) => {
      const shown = commits
        .slice(0, 5)
        .map((commit) => commit.slice(0, 12))
        .join(", ");
      return commits.length <= 5 ? shown : `${shown}, and ${String(commits.length - 5)} more`;
    };
    const sign = workbenchCommand(root) + " sign";
    throw new PublicationBlocker({
      kind: "signatures",
      commits: [...unsigned, ...[...invalid.values()].flat()],
      commands: [...(unsigned.length ? [sign] : []), ...(invalid.size ? ["git log --show-signature"] : [])],
      message: [
        "Publication requires verified commit signatures.",
        ...(unsigned.length
          ? [
              `\nUnsigned: ${sample(unsigned)}\nRun '${sign}' on the branch or tag to sign your commits. Commits by other authors need their signatures.`,
            ]
          : []),
        ...(invalid.size
          ? [
              "\nInvalid or untrusted:",
              ...[...invalid].map(([reason, commits]) => `  ${reason}: ${sample(commits)}`),
              "Inspect Git's signatures and trust settings before pushing.",
            ]
          : []),
      ].join("\n"),
    });
  };
}
