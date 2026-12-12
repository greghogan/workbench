import { PublicationBlocker } from "./publication-blocker.js";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { parse as parseToml } from "smol-toml";
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateTemporaryBranchPrefixes } from "./branch-prefixes.js";
import { repositoryIdentity } from "./repository-identity.js";
import type { Config } from "../projects/project-model.js";
import { projectPaths } from "../projects/project-paths.js";
import { BoundedState } from "../storage/bounded-state.js";
import { withCacheLockSync } from "../storage/cache-lock.js";
import { repositoryStatePath } from "./repository-state.js";
import { record, strings } from "../runtime/values.mjs";
import { gitBytes, readGitObjects } from "./git-snapshot.js";
import { zeroRevision } from "./push-updates.js";

type Prefixes = NonNullable<NonNullable<Config["git"]>["temporary_branch_prefixes"]>;
const heads = "refs/heads/";

export function isTemporaryBranch(prefixes: Prefixes, remote: string, branch: string): boolean {
  return Object.hasOwn(prefixes, remote) && (prefixes[remote]?.some((prefix) => branch.startsWith(prefix)) ?? false);
}

/** The checked-out commit grants the exception. The outgoing tree cannot grant it to itself. */
export function temporaryPushDestinations(root: string, remote: string, refs: readonly string[]): Set<string> {
  const candidates = refs.filter((ref) => ref.startsWith(heads) && ref.slice(heads.length).includes("/"));
  if (!remote || !candidates.length) return new Set();
  const prefixes = committedTemporaryBranchPrefixes(readGitObjects(root, [`HEAD:${projectPaths.config}`]));
  return new Set(candidates.filter((ref) => isTemporaryBranch(prefixes, remote, ref.slice(heads.length))));
}

function endpointIdentity(root: string, url: string): string {
  if (url.includes("://") && !url.startsWith("file://")) return url;
  try {
    return realpathSync.native(url.startsWith("file://") ? fileURLToPath(url) : resolve(root, url));
  } catch {
    // Git already applies insteadOf and pushInsteadOf. Preserve the resolved transport and repository path.
    return url;
  }
}

function publicationIdentity(root: string, url: string): string {
  try {
    const project = repositoryIdentity(url);
    if (url.startsWith("ssh://")) {
      const { port } = new URL(url);
      if (port && port !== "22") return `${project}#ssh:${port}`;
    }
    return project;
  } catch {
    return endpointIdentity(root, url);
  }
}

interface ReceiverRef {
  ref: string;
  object: string;
}

interface Transfer {
  tips: string[];
  observed: number;
}
function temporaryTransfers(root: string, endpoint: string) {
  const receiver = createHash("sha256").update(publicationIdentity(root, endpoint)).digest("hex");
  const path = repositoryStatePath(root, "temporary-branches", receiver + ".json");
  const state = new BoundedState<Record<string, Transfer>>(
    () => path,
    4 * 1024 * 1024,
    (value) =>
      Object.fromEntries(
        Object.entries(record(value, "Invalid temporary branch observations")).map(([ref, raw]) => {
          if (Array.isArray(raw)) return [ref, { tips: strings(raw, "Invalid temporary branch tips"), observed: 0 }];
          const data = record(raw, "Invalid temporary branch observation");
          if (typeof data.observed !== "number" || !Number.isSafeInteger(data.observed) || data.observed < 0)
            throw new Error("Invalid temporary branch observation time");
          return [ref, { tips: strings(data.tips, "Invalid temporary branch tips"), observed: data.observed }];
        }),
      ),
    () => ({}),
  );
  return { path, state };
}

export function recordTemporaryTransfers(
  root: string,
  endpoint: string,
  updates: readonly (ReceiverRef & { previous: string })[],
): void {
  if (!updates.length) return;
  const { path, state } = temporaryTransfers(root, endpoint);
  withCacheLockSync(path, () => {
    const pending = state.read();
    for (const { ref, object, previous } of updates) {
      const existing = pending[ref]?.tips ?? [];
      const protect = existing.includes(previous) ? [previous] : [];
      pending[ref] = { tips: [...new Set([...protect, object, ...existing])].slice(0, 32), observed: Date.now() };
    }
    state.write(pending);
  });
}

export function observedTemporaryRefs(root: string, endpoint: string, refs: readonly ReceiverRef[]): Set<string> {
  if (!refs.some(({ ref }) => ref.startsWith(heads))) return new Set();
  const { state } = temporaryTransfers(root, endpoint);
  const pending = state.read();
  return new Set(refs.filter(({ ref, object }) => pending[ref]?.tips.includes(object)).map(({ ref }) => ref));
}

export function reconcileTemporaryTransfers(root: string, endpoint: string, refs: readonly ReceiverRef[]): void {
  const { path, state } = temporaryTransfers(root, endpoint);
  if (!existsSync(path)) return;
  // A recent entry can belong to a push which has yet to reach the receiver.
  const before = Date.now() - 24 * 60 * 60 * 1000;
  const advertised = new Set(refs.map(({ ref }) => ref));
  withCacheLockSync(path, () => {
    const known = state.read();
    const retained = Object.entries(known).filter(([ref, { observed }]) => advertised.has(ref) || observed >= before);
    if (retained.length !== Object.keys(known).length) state.write(Object.fromEntries(retained));
  });
}

function remoteURLs(root: string, name: string, push: boolean): string[] {
  return gitBytes(root, ["remote", "get-url", ...(push ? ["--push"] : []), "--all", "--", name])
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean);
}

function refspecMatch(pattern: string, ref: string): string | undefined {
  const wildcard = pattern.indexOf("*");
  if (wildcard === -1) return pattern === ref ? "" : undefined;
  const prefix = pattern.slice(0, wildcard);
  const suffix = pattern.slice(wildcard + 1);
  if (ref.length >= prefix.length + suffix.length && ref.startsWith(prefix) && ref.endsWith(suffix))
    return ref.slice(prefix.length, ref.length - suffix.length);
  return undefined;
}

/** Classify observations by their receiver without granting a push exception to aliases. */
export function receiverBranchPolicy(
  root: string,
  prefixes: Prefixes,
  remotes: readonly string[],
  observeTracking = true,
) {
  const byReceiver = new Map<string, string[]>();
  const byProject = new Map<string, string[]>();
  const urlsByRemote = new Map<string, { fetch: string[]; push: string[] }>();
  for (const name of remotes) {
    const fetch = remoteURLs(root, name, false);
    const push = remoteURLs(root, name, true);
    urlsByRemote.set(name, { fetch, push });
    for (const url of fetch) {
      const receiver = endpointIdentity(root, url);
      if (!byReceiver.has(receiver)) byReceiver.set(receiver, []);
      const project = publicationIdentity(root, url);
      if (!byProject.has(project)) byProject.set(project, []);
    }
    for (const url of push) {
      const receiver = endpointIdentity(root, url);
      byReceiver.set(receiver, [...(byReceiver.get(receiver) ?? []), ...(prefixes[name] ?? [])]);
      const project = publicationIdentity(root, url);
      byProject.set(project, [...(byProject.get(project) ?? []), ...(prefixes[name] ?? [])]);
    }
  }
  const configured = Object.values(prefixes).flat();
  const missingRemotePrefixes = Object.entries(prefixes)
    .filter(([remote]) => !urlsByRemote.has(remote))
    .flatMap(([, entries]) => entries);
  const temporaryBranchesAt = (receiver: string, use: "rewrite" | "publication") => {
    const entries =
      use === "publication"
        ? [...(byProject.get(publicationIdentity(root, receiver)) ?? configured), ...missingRemotePrefixes]
        : (byReceiver.get(endpointIdentity(root, receiver)) ?? []);
    return (branch: string) => entries.some((prefix) => branch.startsWith(prefix));
  };
  const trackingSources = new Map<string, { receiver: string; branch: string; object: string }[]>();
  const recorded = new Map<string, Record<string, Transfer>>();
  const temporaryTracking = (ref: string) => {
    const sources = trackingSources.get(ref);
    const source = sources?.[0];
    if (!source || sources.length !== 1) return false;
    const { receiver, branch, object } = source;
    if (temporaryBranchesAt(receiver, "rewrite")(branch)) return true;
    let notes = recorded.get(receiver);
    if (!notes) {
      notes = temporaryTransfers(root, receiver).state.read();
      recorded.set(receiver, notes);
    }
    return notes[heads + branch]?.tips.includes(object) ?? false;
  };
  const tracked = new Map<string, ReceiverRef>();
  if (observeTracking) {
    const specs = spawnSync("git", ["-C", root, "config", "--null", "--get-regexp", "^remote[.].*[.]fetch$"], {
      encoding: "utf8",
    });
    if (specs.error || ![0, 1].includes(specs.status ?? -1))
      throw new Error("Cannot inspect Git fetch refspecs", { cause: specs.error });
    const byRemote = new Map<string, string[]>();
    for (const entry of specs.stdout.split("\0").filter(Boolean)) {
      const index = entry.indexOf("\n");
      const remote = entry.slice("remote.".length, index - ".fetch".length);
      const values = byRemote.get(remote) ?? [];
      values.push(entry.slice(index + 1).replace(/^\+/, ""));
      byRemote.set(remote, values);
    }
    const destinations = new Set(["refs/remotes"]);
    for (const values of byRemote.values())
      for (const spec of values) {
        const destination = spec.split(":")[1];
        if (!destination?.startsWith("refs/")) continue;
        const wildcard = destination.indexOf("*");
        destinations.add(wildcard < 0 ? destination : destination.slice(0, destination.lastIndexOf("/", wildcard)));
      }
    const refs = gitBytes(root, ["for-each-ref", "--format=%(refname) %(objectname)", ...destinations])
      .toString()
      .trim()
      .split("\n")
      .flatMap((row) => {
        const [ref, object] = row.split(" ");
        return ref && object ? [{ ref, object }] : [];
      });
    for (const entry of refs) if (entry.ref.startsWith("refs/remotes/")) tracked.set(entry.ref, entry);
    for (const [remote, specs] of byRemote) {
      const receiver = urlsByRemote.get(remote)?.fetch[0];
      if (!receiver) continue;
      const ignored = specs.filter((spec) => spec.startsWith("^")).map((spec) => spec.slice(1));
      for (const spec of specs.filter((value) => !value.startsWith("^"))) {
        const [source, destination] = spec.split(":");
        if (!source?.startsWith(heads) || !destination) continue;
        for (const { ref, object } of refs) {
          const match = refspecMatch(destination, ref);
          if (match === undefined) continue;
          const branchRef = source.replaceAll("*", () => match);
          if (ignored.some((excluded) => refspecMatch(excluded, branchRef) !== undefined)) continue;
          tracked.set(ref, { ref, object });
          const sources = trackingSources.get(ref) ?? [];
          sources.push({ receiver, branch: branchRef.slice(heads.length), object });
          trackingSources.set(ref, sources);
        }
      }
    }
  }
  function observedBranches(endpoint: string) {
    const refs = new Map<string, string>();
    for (const sources of trackingSources.values()) {
      const [source] = sources;
      if (sources.length === 1 && source?.receiver === endpoint && source.branch !== "HEAD")
        refs.set(heads + source.branch, source.object);
    }
    return refs;
  }
  return { temporaryBranchesAt, temporaryTracking, urlsByRemote, observedBranches, tracked: [...tracked.values()] };
}

export function trackingBranchPolicy(root: string) {
  const prefixes = committedTemporaryBranchPrefixes(readGitObjects(root, [`HEAD:${projectPaths.config}`]));
  const remotes = gitBytes(root, ["remote"]).toString().trim().split("\n").filter(Boolean);
  return { prefixes, ...receiverBranchPolicy(root, prefixes, remotes) };
}

/** Read only the relevant setting from committed configurations, including older schemas. */
export function committedTemporaryBranchPrefixes(policies: ReadonlyMap<string, Buffer | undefined>): Prefixes {
  const merged = new Map<string, Set<string>>();
  for (const [path, content] of policies) {
    if (!content) continue;
    const data = record(parseToml(content.toString()).git ?? {}, "Invalid Git policy").temporary_branch_prefixes;
    if (data === undefined) continue;
    validateTemporaryBranchPrefixes(data, `${path}: git.temporary_branch_prefixes`);
    for (const [remote, prefixes] of Object.entries(data as Prefixes)) {
      const names = merged.get(remote) ?? new Set<string>();
      for (const prefix of prefixes) names.add(prefix);
      merged.set(remote, names);
    }
  }
  return Object.fromEntries([...merged].map(([remote, names]) => [remote, [...names]]));
}

/** A namespace once used for temporary pushes cannot establish publication through a ref in that namespace. */
export function temporaryPublicationRefs(
  root: string,
  endpoint: string,
  tips: readonly string[],
  refs: readonly string[],
  observed: readonly { object: string; ref: string }[] = [],
) {
  const candidates = refs.filter((ref) => ref.startsWith(heads) && ref.slice(heads.length).includes("/"));
  if (!candidates.length) return new Set<string>();
  const found = observedTemporaryRefs(root, endpoint, observed);
  const candidateRefs = new Set(candidates);
  const revisions = new Set([
    "HEAD",
    ...tips,
    ...observed.filter(({ ref }) => candidateRefs.has(ref)).map(({ object }) => object),
  ]);
  const history = gitBytes(
    root,
    ["cat-file", "--batch-check=%(objectname) %(objecttype)"],
    [...revisions].map((id) => `${id}^{commit}\n`).join(""),
  )
    .toString()
    .split("\n")
    .flatMap((line) => {
      const [object, type] = line.split(" ");
      return object && type === "commit" ? [object] : [];
    });
  if (!history.length) return found;
  const paths = gitBytes(
    root,
    ["log", "--full-history", "--format=%H", "--stdin", "--", projectPaths.config],
    history.join("\n") + "\n",
  )
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((revision) => `${revision}:${projectPaths.config}`);
  const merged = new Map<string, Set<string>>();
  for (let index = 0; index < paths.length; index += 24) {
    const observed = committedTemporaryBranchPrefixes(readGitObjects(root, paths.slice(index, index + 24)));
    for (const [remote, names] of Object.entries(observed)) {
      const existing = merged.get(remote) ?? new Set<string>();
      for (const name of names) existing.add(name);
      merged.set(remote, existing);
    }
  }
  if (!merged.size) return found;
  const prefixes = Object.fromEntries([...merged].map(([remote, names]) => [remote, [...names]]));
  const remotes = gitBytes(root, ["remote"]).toString().trim().split("\n").filter(Boolean);
  const policy = receiverBranchPolicy(root, prefixes, remotes, false);
  const receiver = policy.urlsByRemote.get(endpoint)?.push[0] ?? endpoint;
  const temporary = policy.temporaryBranchesAt(receiver, "publication");
  for (const ref of candidates) if (temporary(ref.slice(heads.length))) found.add(ref);
  return found;
}

export function trustedPreviousRef(root: string, endpoint: string, ref: string, tip: string, previous: string): string {
  return !zeroRevision(previous) &&
    temporaryPublicationRefs(root, endpoint, [tip, previous], [ref], [{ ref, object: previous }]).has(ref)
    ? "0".repeat(previous.length)
    : previous;
}

/** A publication that retires an active prefix must account for the receiver's live temporary refs. */
export function confirmTemporaryRetirement(
  root: string,
  endpoint: string,
  updates: readonly { previous: string; commit: string; remoteRef: string }[],
  touched: readonly string[],
  receiver: () => readonly ReceiverRef[],
): void {
  const check = temporaryRetirementCheck(root, endpoint, updates, touched);
  if (check) check(receiver());
}

export function temporaryRetirementCheck(
  root: string,
  endpoint: string,
  updates: readonly { previous: string; commit: string; remoteRef: string }[],
  touched: readonly string[],
): ((receiver: readonly ReceiverRef[]) => void) | undefined {
  const branches = updates.filter(({ previous, remoteRef }) => remoteRef.startsWith(heads) && !zeroRevision(previous));
  if (!branches.length) return;
  const paths = [
    ...new Set(
      branches.flatMap(({ previous, commit }) =>
        [previous, commit].map((revision) => `${revision}:${projectPaths.config}`),
      ),
    ),
  ];
  const configs = new Map<string, Buffer | undefined>();
  for (let offset = 0; offset < paths.length; offset += 24)
    for (const [path, contents] of readGitObjects(root, paths.slice(offset, offset + 24))) configs.set(path, contents);
  let remotes: string[] | undefined;
  const policies: { wasTemporary: (branch: string) => boolean; stillTemporary: (branch: string) => boolean }[] = [];
  for (const { previous, commit } of branches) {
    const before = configs.get(`${previous}:${projectPaths.config}`);
    const after = configs.get(`${commit}:${projectPaths.config}`);
    if (!before || (after && before.equals(after))) continue;
    const prefixes = (config: Buffer | undefined) =>
      committedTemporaryBranchPrefixes(new Map([[projectPaths.config, config]]));
    const old = prefixes(before);
    const current = prefixes(after);
    if (!Object.entries(old).some(([remote, names]) => names.some((name) => !current[remote]?.includes(name))))
      continue;
    remotes ??= gitBytes(root, ["remote"]).toString().trim().split("\n").filter(Boolean);
    const wasTemporary = receiverBranchPolicy(root, old, remotes, false).temporaryBranchesAt(endpoint, "publication");
    const stillTemporary = receiverBranchPolicy(root, current, remotes, false).temporaryBranchesAt(
      endpoint,
      "publication",
    );
    policies.push({ wasTemporary, stillTemporary });
  }
  if (!policies.length) return;
  const changing = new Set(touched);
  return (receiver) => {
    const leftover = receiver.find(
      ({ ref }) =>
        ref.startsWith(heads) &&
        !changing.has(ref) &&
        policies.some(
          ({ wasTemporary, stillTemporary }) =>
            wasTemporary(ref.slice(heads.length)) && !stillTemporary(ref.slice(heads.length)),
        ),
    );
    if (leftover)
      throw new PublicationBlocker({
        kind: "destination",
        message: `Delete or publish ${leftover.ref} before retiring its temporary branch prefix.`,
      });
  };
}
