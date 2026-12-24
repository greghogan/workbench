import { existsSync, createReadStream, createWriteStream, lstatSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { type PackageSource, type SourceDigest, type readOpamProject } from "./ocaml-opam-metadata.js";
import { createHash } from "node:crypto";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { copyFileDigest } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { artifactLimits, ByteLimit, withArtifactResponse } from "./acquisition/artifact-streams.js";
import { AcquisitionRejected } from "./acquisition/network-retry.mts";
import { withDownloadStaging } from "./acquisition/download-staging.mjs";
import { download, extractArchive, toolDownloadPath } from "./tool-downloads.js";
export function sourceCachePath(root: string, checksum: SourceDigest) {
  return ownedPath(root, `${checksum.algorithm}/${checksum.value.slice(0, 2)}/${checksum.value}`);
}

async function verifySource(
  source: import("node:stream").Readable,
  checksum: SourceDigest,
  destination: string | undefined,
  signal: AbortSignal,
) {
  const hash = createHash(checksum.algorithm);
  const output = destination
    ? createWriteStream(destination, { flags: "wx", mode: 0o600 })
    : new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      });
  const limit = new ByteLimit(artifactLimits.compressed, "opam source archive");
  limit.on("data", (chunk: Buffer) => {
    hash.update(chunk);
  });
  await pipeline(source, limit, output, { signal });
  if (hash.digest("hex") !== checksum.value) throw new AcquisitionRejected("opam source archive digest mismatch");
}

export async function acquireSource(
  directory: string,
  { url, mirrors, checksum }: PackageSource,
  offline: boolean,
  signal: AbortSignal,
) {
  const target = sourceCachePath(directory, checksum);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error(`Invalid cached opam source: ${target}`);
    await verifySource(createReadStream(target), checksum, undefined, signal);
  } else {
    if (offline) throw new Error(`Missing verified opam archive for offline preparation: ${new URL(url).pathname}`);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    await withArtifactResponse(
      url,
      (source) =>
        withDownloadStaging(target, async (temporary) => {
          await verifySource(source, checksum, temporary, signal);
          renameSync(temporary, target);
        }),
      signal,
      mirrors,
    );
  }
  return target;
}

type OpamRepository = ReturnType<typeof readOpamProject>["repository"];

export async function unpackOpamRepository(
  selected: OpamRepository,
  workspace: string,
  repository: string,
  offline: boolean,
  signal: AbortSignal,
  include: (prefix: string, path: string) => boolean,
) {
  const cached = offline ? toolDownloadPath(selected) : await download(selected, { signal });
  if (!existsSync(cached)) throw new Error("The pinned opam repository archive is unavailable offline");
  const snapshot = ownedPath(workspace, "repository.tar.gz");
  rmSync(snapshot, { force: true });
  mkdirSync(repository, { mode: 0o700 });
  const prefix = `opam-repository-${selected.commit}/`;
  try {
    const verified = await copyFileDigest(cached, snapshot, 128 * 1024 ** 2, signal);
    if (verified.digest !== selected.sha256) throw new Error("The pinned opam repository archive digest differs");
    return await extractArchive(
      snapshot,
      repository,
      { ...selected, format: "tar", strip: 1, bin: "", archiveLimits: { entries: 250_000 } },
      (path) => include(prefix, path),
      signal,
    );
  } finally {
    rmSync(snapshot, { force: true });
  }
}
