import { withCacheLock } from "../storage/cache-lock.js";
import { randomUUID } from "node:crypto";
import { projectPaths } from "../projects/project-paths.js";
import { userDirectory } from "../storage/storage.js";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parse, stringify } from "smol-toml";
import { gitEnvironment } from "../distribution/update-git.js";
import { compareRecordNumbers, normalizedNumber, relativeRecordPath } from "../records/record-identity.js";
import { readGitObjects } from "../git/git-snapshot.js";
import { required } from "../runtime/invariants.js";
import { relativePath } from "../runtime/paths.js";
import { publishSnapshot, derivedDigest } from "./collection-snapshots.js";
import {
  fileDigest,
  charterFiles,
  collectionByteLimit,
  collectionEntryLimit,
  collectionCharterPath,
  collectionFileLimit,
} from "./collection-files.js";
import { collectionName, validateCollectionSource, type CollectionPin } from "./collection-schema.js";
import {
  collectionInventory,
  manifestPath,
  inventoryDigest,
  inspectCollectionContents,
  type VerifiedCollection,
} from "./collections.js";

export const collectionCommit = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export interface GitCollectionOptions {
  signal?: AbortSignal;
  commit: string;
  /** Optional local acquisition source; the declared upstream and immutable commit still identify the collection. */
  fetchFrom?: string;
  id?: string;
  collection?: string;
  sha256?: string;
  revision?: string;
  visibility?: "public" | "private";
}
// One transport budget covers tree discovery, retries, verification and selected file reads.
function acquisition(repository: string, signal?: AbortSignal) {
  const started = performance.now();
  const remaining = (operation: string) => {
    signal?.throwIfAborted();
    const elapsed = Math.ceil(performance.now() - started);
    if (elapsed >= 120_000)
      throw new Error("collection git " + operation + " timed out after " + String(elapsed) + "ms");
    return 120_000 - elapsed;
  };
  const argsFor = (args: string[]) => [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    // A background maintenance process could outlive the temporary repository.
    "-c",
    "maintenance.auto=false",
    "-c",
    "gc.auto=0",
    "--literal-pathspecs",
    `--git-dir=${repository}`,
    ...args,
  ];
  const env = { ...gitEnvironment(), GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" };
  function read(args: string[], maximum = 1024 * 1024, input?: string): Buffer {
    const operation = required(args[0], "Missing Git operation");
    const result = spawnSync("git", argsFor(args), {
      env,
      timeout: Math.min(remaining(operation), 30_000),
      killSignal: "SIGKILL",
      maxBuffer: maximum,
      ...(input === undefined ? {} : { input }),
    });
    if (result.error || result.status !== 0) {
      const reason =
        result.error && "code" in result.error && result.error.code === "ETIMEDOUT"
          ? "timed out"
          : String(result.error ?? result.stderr).trim();
      throw new Error(`collection git ${operation} (${String(Math.ceil(performance.now() - started))} ms): ${reason}`, {
        cause: result.error,
      });
    }
    return result.stdout;
  }

  async function fetch(source: string, commit: string) {
    validateCollectionSource(source);
    if (!collectionCommit.test(commit)) throw new Error("supply a full immutable collection Git commit");
    read(["init", "--bare", "--quiet", `--object-format=${commit.length === 64 ? "sha256" : "sha1"}`]);
    read(["remote", "add", "origin", source]);
    // A promisor remote lets fsck distinguish filtered objects from missing required data.
    read(["config", "remote.origin.promisor", "true"]);
    read(["config", "remote.origin.partialclonefilter", "blob:none"]);
    await transfer([commit], true);
    read(["fsck", "--strict", "--no-reflogs", "--no-dangling", commit], 4 * 1024 * 1024);
    const header = read(["cat-file", "commit", commit]).toString("utf8").split("\n\n", 1)[0] ?? "";
    if (/^gpgsig(?:-sha256)? /m.test(header)) read(["verify-commit", commit]);
  }
  async function transfer(objects: string[], tree = false) {
    if (!objects.length) return;
    const operation = tree ? "fetch commit" : "fetch collection files";
    const args = argsFor([
      "-c",
      "protocol.allow=never",
      "-c",
      "protocol.https.allow=always",
      "-c",
      "protocol.ssh.allow=always",
      "-c",
      "protocol.file.allow=always",
      "-c",
      "fetch.fsckObjects=true",
      "fetch",
      "--no-tags",
      "--no-recurse-submodules",
      "--filter=blob:none",
      ...(tree ? ["--depth=1"] : []),
      "--stdin",
      "origin",
    ]);
    for (let attempt = 1; ; attempt++) {
      const timeout = remaining(operation);
      try {
        await new Promise<void>((resolve, reject) => {
          const child = execFile(
            "git",
            args,
            { env, timeout, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, ...(signal ? { signal } : {}) },
            (error, _, stderr) => {
              if (!error) {
                resolve();
                return;
              }
              reject(new Error(error.killed ? "timed out" : stderr.trim() || error.message, { cause: error }));
            },
          );
          child.stdin?.on("error", (error: NodeJS.ErrnoException) => {
            if (error.code !== "EPIPE") reject(error);
          });
          child.stdin?.end(objects.join("\n") + "\n");
        });
        return;
      } catch (error) {
        signal?.throwIfAborted();
        const reason = String(error);
        if (
          attempt === 1 &&
          /connection (?:reset|timed out)|temporary failure in name resolution|returned error: (?:408|429|502|503|504)\b/i.test(
            reason,
          )
        )
          continue;
        throw new Error(
          `collection git ${operation} (attempt ${String(attempt)}, ${String(Math.ceil(performance.now() - started))} ms): ${reason}`,
          { cause: error },
        );
      }
    }
  }
  return { read, fetch, transfer, repository };
}

/** Verify exported files, or derive a collection from the provider's root ADR scope at the exact commit. */
async function inspectGitCollection(
  session: ReturnType<typeof acquisition>,
  commit: string,
  collection = ".",
  visibility: "public" | "private" = "private",
): Promise<VerifiedCollection> {
  const { read: repositoryGit, repository, transfer } = session;
  if (!collectionCommit.test(commit)) throw new Error("supply a full immutable collection Git commit");
  relativePath(collection, "collection root", true);
  const prefix = collection === "." ? "" : `${collection}/`;
  const entries = repositoryGit(
    ["ls-tree", "-r", "-z", "--full-tree", commit, "--", `${prefix}workbench`],
    4 * 1024 * 1024,
  )
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const match = /^(\d+) (blob|commit) ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
      if (!match?.[1] || !match[3] || !match[4]) throw new Error("invalid collection Git tree entry");
      return [match[4].slice(prefix.length), { mode: match[1], oid: match[3] }] as const;
    });
  const names = new Map(entries);
  // Only fetch the selected inventory. Providers without filter support have already
  // delivered these blobs, so avoid another network round trip in that case.
  const objectFor = (path: string) => {
    relativePath(path, "collection Git path");
    const entry = names.get(path);
    if (!entry || !["100644", "100755"].includes(entry.mode))
      throw new Error(path + ": collection inputs must be regular Git blobs");
    return entry.oid;
  };
  const loaded = new Set<string>();
  const prefetch = async (paths: string[]) => {
    if (paths.length > collectionEntryLimit) throw new Error("collection exceeds acquisition bounds");
    const ids = new Set<string>();
    for (const path of paths) {
      const oid = objectFor(path);
      if (!loaded.has(oid)) ids.add(oid);
    }

    const oids = [...ids];
    if (!oids.length) return;
    const status = repositoryGit(["cat-file", "--batch-check=%(objectname)"], oids.length * 96, oids.join("\n") + "\n")
      .toString()
      .trimEnd()
      .split("\n");
    const missing = oids.filter((id, index) => status[index] === id + " missing");
    await transfer(missing);
    for (const id of ids) loaded.add(id);
  };
  const readFiles = (paths: string[]) => {
    const selected = paths.map((path) => [path, objectFor(path)] as const);
    const objects = readGitObjects(
      repository,
      selected.map(([, oid]) => oid),
      collectionFileLimit,
      {
        requirePresent: true,
        // Git counts unique objects. Installation counts every path, even identical blobs.
        selectBySize(sizes) {
          let bytes = 0;
          for (const [, oid] of selected) {
            bytes += required(sizes.get(oid), "Collection object missing");
            if (bytes > collectionByteLimit) throw new Error("collection exceeds acquisition bounds");
          }
          return new Set(sizes.keys());
        },
        retainedBytes: collectionByteLimit,
        readBatch: (args, input, limit) => repositoryGit(args, limit, input),
      },
    );
    const files = new Map(
      selected.map(([path, oid]) => [path, required(objects.get(oid), `${path}: collection blob is missing`)]),
    );

    return files;
  };
  const read = (path: string) => required(readFiles([path]).get(path), `${path}: collection file is missing`);
  if (names.has(manifestPath)) {
    await prefetch([manifestPath]);
    const bytes = read(manifestPath);
    const { entries } = collectionInventory(repository, bytes);
    await prefetch(entries.map(([path]) => path));
    return inspectCollectionContents(repository, () => bytes, undefined, readFiles);
  }
  await prefetch([projectPaths.projects]);
  const registry = parse(read(projectPaths.projects).toString("utf8")) as {
    project?: { id?: string; path?: string }[];
  };
  const owner = registry.project?.find((project) => project.path === ".")?.id;
  if (!owner || !collectionName.test(owner))
    throw new Error("source needs a collection export or an owning root project namespace");
  const selected: string[] = [];
  const numbers: string[] = [];
  for (const name of names.keys()) {
    if (
      ![collectionCharterPath, "workbench/decision-map.md"].includes(name) &&
      !name.startsWith(charterFiles) &&
      !name.startsWith("workbench/decisions/")
    )
      continue;
    const record = /^workbench\/decisions\/(?:[0-9A-Z]{2}\/)*ADR-([0-9A-Z]+)\.md$/.exec(name);
    const supporting =
      name.startsWith(charterFiles) || /^workbench\/decisions\/(?:[0-9A-Z]{2}\/)*ADR-[0-9A-Z]+\//.test(name);
    if (!record && !supporting && ![collectionCharterPath, "workbench/decision-map.md"].includes(name))
      throw new Error(`${name}: unexpected collection source file`);
    if (record?.[1]) {
      const number = normalizedNumber(record[1]);
      if (`workbench/${relativeRecordPath("ADR", number)}` !== name)
        throw new Error(`${name}: noncanonical record path`);
      numbers.push(number);
    }
    selected.push(name);
  }
  await prefetch(selected);
  const files = readFiles(selected);
  numbers.sort(compareRecordNumbers);
  const inventory = Object.fromEntries(
    [...files].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, bytes]) => [name, fileDigest(bytes)]),
  );
  const content = inventoryDigest(inventory);
  const manifest = {
    schema_version: 1,
    id: owner,
    revision: commit,
    visibility,
    content_sha256: content,
    decisions: numbers,
    files: inventory,
  };
  files.set("workbench/collection.toml", Buffer.from(stringify(manifest)));
  const verified = inspectCollectionContents(repository, (name) => {
    const bytes = files.get(name);
    if (!bytes) throw new Error(`${name}: collection file is missing`);
    return bytes;
  });
  // Bind raw source bytes and stable identity, independently of the current TOML writer's formatting.
  return {
    ...verified,
    pin: { ...verified.pin, sha256: derivedDigest(verified.manifest) },
  };
}

export async function acquireGitCollection(
  source: string,
  options: GitCollectionOptions,
): Promise<VerifiedCollection & { pin: CollectionPin }> {
  validateCollectionSource(source);
  const cache = userDirectory("cache");
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  // Git is only acquisition scratch. Retain neither unrelated provider objects nor repository configuration.
  options.signal?.throwIfAborted();
  const repository = join(cache, "collection-fetch-" + randomUUID());
  return withCacheLock(
    repository,
    async () => {
      mkdirSync(repository, { mode: 0o700 });
      try {
        const session = acquisition(repository, options.signal);
        await session.fetch(options.fetchFrom ?? source, options.commit);
        const verified = await inspectGitCollection(session, options.commit, options.collection, options.visibility);
        if (options.id !== undefined && verified.pin.id !== options.id)
          throw new Error("candidate collection identity does not match");
        if (options.sha256 !== undefined && verified.pin.sha256 !== options.sha256)
          throw new Error("candidate collection SHA-256 does not match");
        if (options.revision !== undefined && verified.pin.revision !== options.revision)
          throw new Error("candidate collection revision does not match");
        const pin = { ...verified.pin, source, commit: options.commit, collection: options.collection ?? "." };
        options.signal?.throwIfAborted();
        return { ...verified, directory: publishSnapshot(verified), pin };
      } finally {
        rmSync(repository, { recursive: true, force: true });
      }
    },
    undefined,
    options.signal,
  );
}

export async function fetchCollectionOriginals(pin: CollectionPin): Promise<void> {
  if (!pin.source || !pin.commit) throw new Error("project collection requires a source and full Git commit");
  await acquireGitCollection(pin.source, {
    commit: pin.commit,
    id: pin.id,
    collection: pin.collection ?? ".",
    sha256: pin.sha256,
    revision: pin.revision,
    visibility: pin.visibility,
  });
}
