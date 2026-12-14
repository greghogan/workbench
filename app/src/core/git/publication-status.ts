import { pendingCommitReviews } from "../review/review-units.js";
import { hookStatus, managedHookWarnings } from "../projects/projects.js";
import { spawnSync } from "node:child_process";
import { InvalidInput } from "../runtime/input-errors.js";
import { gitRevision } from "./refs.js";
import { trackingBranchPolicy } from "./temporary-branches.js";
import { classifyPushUpdates } from "./push-preflight.js";
import { inspectPushPublication } from "./push-publication.js";
import { observeReceiverOwned } from "./receiver-observation.js";
import { parseReceiverCommitRefs } from "./push-signatures.js";
import type { PublicationIssue } from "./publication-blocker.js";

export interface PublicationSelection {
  remote?: string;
  ref?: string;
  to?: string;
  online?: boolean;
}
function optional(root: string, args: string[]) {
  const result = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" });
  if (result.status === 1) return undefined;
  if (result.error || result.status !== 0) throw new InvalidInput("Cannot determine the configured push destination.");
  return result.stdout.trim() || undefined;
}
function namedRef(root: string, name: string) {
  const ref = name.startsWith("refs/") ? name : "refs/heads/" + name;
  if (
    !/^refs\/(heads|tags)\//.test(ref) ||
    /[\0\r\n]/.test(ref) ||
    spawnSync("git", ["-C", root, "check-ref-format", ref]).status !== 0
  )
    throw new InvalidInput("Select a branch or a fully qualified tag reference.");
  return ref;
}

/** Limit the query to push policy. Never retain arbitrary Git configuration or credentials. */
function pushSettings(root: string) {
  const data = optional(root, [
    "config",
    "--null",
    "--get-regexp",
    "^(branch\\..*\\.(pushremote|remote|merge)|remote\\.pushdefault|remote\\..*\\.push|push\\.(default|autosetupremote))$",
  ]);
  const values = new Map<string, string>();
  const multiple = new Set<string>();
  for (const row of data?.split("\0") ?? []) {
    if (!row) continue;
    const newline = row.indexOf("\n");
    const key = newline < 0 ? row : row.slice(0, newline);
    if (values.has(key)) multiple.add(key);
    values.set(key, newline < 0 ? "true" : row.slice(newline + 1));
  }
  return { values, multiple };
}

/** Resolve a single default ref, never silently narrow a multi-ref push. */
function pushTarget(
  root: string,
  localRef: string,
  selection: PublicationSelection,
  remotes: ReadonlyMap<string, { push: string[] }>,
) {
  const branch = localRef.startsWith("refs/heads/") ? localRef.slice("refs/heads/".length) : undefined;
  const { values, multiple } = pushSettings(root);
  const branchKey = "branch." + (branch ?? "") + ".";
  const fallback = remotes.size === 1 ? remotes.keys().next().value : "origin";
  const upstream = (branch && values.get(branchKey + "remote")) ?? fallback;
  const remote =
    selection.remote ??
    (branch && values.get(branchKey + "pushremote")) ??
    values.get("remote.pushdefault") ??
    upstream;
  if (!remote || !remotes.has(remote))
    throw new InvalidInput("Select a configured push destination with --remote NAME.");
  const endpoints = remotes.get(remote)?.push ?? [];
  const [endpoint] = endpoints;
  if (!endpoint || endpoints.length !== 1) throw new InvalidInput("Select a remote with exactly one push URL.");
  if (selection.to) return { remote, endpoint, remoteRef: namedRef(root, selection.to) };
  if (values.has("remote." + remote + ".push"))
    throw new InvalidInput("This remote has a custom push refspec. Specify one destination with --to.");
  const mode = (values.get("push.default") ?? "simple").toLowerCase();
  const sameRemote = remote === upstream;
  const useUpstream = mode === "upstream" || mode === "tracking";
  if (!branch || mode === "current" || (mode === "simple" && !sameRemote))
    return { remote, endpoint, remoteRef: localRef };
  const mergeKey = branchKey + "merge";
  const merge = values.get(mergeKey);
  if (
    !sameRemote ||
    (!useUpstream && mode !== "simple") ||
    multiple.has(mergeKey) ||
    (!useUpstream && merge && merge !== localRef)
  )
    throw new InvalidInput("Select one unambiguous destination with --to BRANCH.");
  if (!merge && !/^(?:true|yes|on|1)$/i.test(values.get("push.autosetupremote") ?? ""))
    throw new InvalidInput(
      "No upstream branch configured. Set an upstream or specify the intended destination with --to BRANCH.",
    );
  return { remote, endpoint, remoteRef: merge ? namedRef(root, merge) : localRef };
}

/** Inspect one explicit ref pair. Git supplies the complete, authoritative update set to the hook. */
export async function publicationStatus(root: string, selection: PublicationSelection = {}) {
  const localRef = selection.ref ? namedRef(root, selection.ref) : optional(root, ["symbolic-ref", "--quiet", "HEAD"]);
  if (!localRef) throw new InvalidInput("Detached HEAD. Select a local branch or tag with --ref.");
  const tip = gitRevision(root, localRef);
  if (!tip) throw new InvalidInput(`No local commit or tag at ${localRef}.`);
  const policy = trackingBranchPolicy(root);
  const { remote, endpoint, remoteRef } = pushTarget(root, localRef, selection, policy.urlsByRemote);
  const unknown: string[] = [];
  const observed = selection.online ? await observeReceiverOwned(root, endpoint) : undefined;
  const verified = observed?.state === "available";
  const refs = verified
    ? new Map(parseReceiverCommitRefs(observed.refs).map(({ ref, object }) => [ref, object]))
    : policy.observedBranches(endpoint);
  if (!verified)
    unknown.push(
      observed?.state === "unavailable"
        ? `Receiver unavailable (${observed.reason}). Using local tracking refs.`
        : "Remote refs may differ from local tracking refs. Use --online to check.",
    );
  const previous = refs.get(remoteRef);
  if (!previous && !verified) unknown.push("No tracking ref for this destination. Assessing it as a new ref.");
  const update = { localRef, remoteRef, tip, previous: previous ?? "0".repeat(tip.length) };
  let mode: "ordinary" | "managed" | "temporary" | "unchanged" | "unknown" = "unknown";
  let issues: PublicationIssue[] = [];
  if (previous === tip) mode = "unchanged";
  else if (previous && !gitRevision(root, previous + "^{object}"))
    unknown.push("Fetch the destination revision to compare its history.");
  else {
    try {
      const { projectUpdates, temporaryUpdates } = classifyPushUpdates(root, [update], remote, endpoint, false, refs);
      mode = temporaryUpdates.length ? "temporary" : projectUpdates.length ? "ordinary" : "managed";
      if (mode === "ordinary") {
        issues = await inspectPushPublication(
          root,
          projectUpdates,
          endpoint,
          Array.from(refs, ([ref, object]) => ({ ref, object })),
        );
        unknown.push("The push hook checks the actual updates, required checks and configured images.");
      }
    } catch (error) {
      if (!(error instanceof InvalidInput)) throw error;
      issues.push({ kind: "destination", message: error.message });
    }
  }
  for (const issue of issues) {
    if (issue.kind !== "finalization" || !issue.commits?.length) continue;
    const commits = new Set(issue.commits);
    issue.pendingFiles = pendingCommitReviews(root, tip, (revision, error) => {
      unknown.push(`Unable to inspect protected files at ${revision}: ${String(error)}`);
    })
      .filter((unit) => commits.has(unit.revision))
      .flatMap((unit) => unit.pendingFiles.map((file) => ({ revision: unit.revision, ...file })));
    for (const file of issue.pendingFiles)
      issue.message += `\n  ${file.revision.slice(0, 12)}  ${file.path}  ${file.action}`;
  }
  const order = ["destination", "task-history", "review", "finalization", "signatures"];
  issues.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return {
    remote,
    localRef,
    remoteRef,
    tip,
    previous: previous ?? null,
    source: verified ? "receiver" : "tracking",
    mode,
    issues,
    unknown,
    warnings: managedHookWarnings(hookStatus(root)),
  };
}
