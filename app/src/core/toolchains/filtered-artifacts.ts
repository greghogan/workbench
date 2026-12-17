import { AcquisitionRejected, settleNetworkCleanup } from "./acquisition/network-retry.mts";
import { readBoundedFile } from "../runtime/file-reads.js";
import { createHash } from "node:crypto";
import {
  createWriteStream,
  mkdtempSync,
  renameSync,
  rmSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readlinkSync,
  readdirSync,
  createReadStream,
  realpathSync,
  symlinkSync,
  linkSync,
  chmodSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar from "tar-stream";
import { archiveDecoder } from "./acquisition/artifact-decoders.js";
import {
  artifactLimits,
  withArtifactResponse,
  ByteLimit,
  DigestStream,
  TarGuard,
  type ArtifactLimits,
} from "./acquisition/artifact-streams.js";
import { authenticateChecksums, signatureVerifier } from "./acquisition/artifact-signatures.js";
import { authenticateAttestation } from "./acquisition/artifact-attestations.js";
import { archivePath, unsafeArchiveText } from "./acquisition/archive-paths.js";
import type { ToolAsset } from "./tool-downloads.js";
import {
  acquisitionIdentity,
  acquisitionProvenance,
  filterIdentity,
  type ArchiveFilter,
} from "./acquisition/artifact-policy.js";
import { cacheGenerationMarker, cacheSizeMarker } from "../storage/cache-generation.mjs";

const installationMetadata = new Set([".workbench-artifact", ".workbench-manifest.json", ".workbench-manifest.sha256"]);
// These mutable, optional records belong to the inventory, rather than the acquired archive payload.
const cacheBookkeeping = [
  [cacheGenerationMarker, 64],
  [cacheSizeMarker, 4096],
] as const;
function cacheBookkeepingLimit(name: string): number | undefined {
  for (const [marker, limit] of cacheBookkeeping) {
    if (name === marker) return limit;
    const prefix = `.${marker}.`;
    if (
      name.startsWith(prefix) &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/.test(name.slice(prefix.length))
    )
      return limit;
  }
  return undefined;
}

interface ManifestEntry {
  path: string;
  mode: number;
  bytes: number;
  sha256?: string;
  link?: string;
  type: string;
}
function validateFilter(filter: ArchiveFilter): RegExp[] {
  if (
    !Number.isSafeInteger(filter.revision) ||
    filter.revision < 1 ||
    !filter.include.length ||
    !filter.required.length
  )
    throw new Error("archive filter requires a revision, inclusion rules, and required components");
  filter.required.forEach(archivePath);
  return filter.include.map((pattern) => {
    if (pattern.length > 512 || !pattern.startsWith("^"))
      throw new Error("archive filter requires bounded, anchored expressions");
    return new RegExp(pattern);
  });
}

/** Each replay extracts privately; only complete verified contents become visible to the installer. */
export async function extractFilteredArtifact(
  asset: ToolAsset & { filter: ArchiveFilter },
  destination: string,
  limits: ArtifactLimits = artifactLimits,
): Promise<string> {
  validateFilter(asset.filter);
  const target = join(destination, "content");
  if (existsSync(target)) throw new AcquisitionRejected("Filtered acquisition requires a fresh destination");
  const signal = AbortSignal.timeout(limits.milliseconds);
  return withArtifactResponse(
    asset.url,
    async (source) => {
      const attempt = mkdtempSync(join(destination, ".filtered-attempt-"));
      let failure: unknown;
      try {
        const content = await extractTar(
          { name: new URL(asset.url).pathname, sha256: asset.sha256, strip: asset.strip },
          attempt,
          limits,
          () => source,
          signal,
          asset.filter.required,
          asset,
        );
        signal.throwIfAborted();
        renameSync(content, target);
      } catch (error) {
        failure = error;
      }
      await settleNetworkCleanup(
        [
          () => {
            rmSync(attempt, { recursive: true, force: true });
          },
        ],
        failure,
      );
      return target;
    },
    signal,
    asset.backupUrls,
  );
}

/** Extract acquired tar bytes into private staging with the reader used by filtered downloads. */
export async function extractVerifiedTar(
  archive: string,
  destination: string,
  input: { sha256: string; strip: number },
  required: readonly string[],
  parent?: AbortSignal,
  limits = artifactLimits,
): Promise<string> {
  const deadline = AbortSignal.timeout(limits.milliseconds);
  const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
  return extractTar(
    { ...input, name: archive },
    destination,
    limits,
    () => createReadStream(archive),
    signal,
    required,
  );
}

async function extractTar(
  input: { name: string; sha256: string; strip: number },
  destination: string,
  limits: ArtifactLimits,
  source: () => Readable,
  requestSignal: AbortSignal,
  requiredPaths: readonly string[],
  asset?: ToolAsset & { filter: ArchiveFilter },
): Promise<string> {
  const filter = asset?.filter;
  const patterns = filter && validateFilter(filter);
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, requestSignal]);
  const signature = asset?.signature ? await signatureVerifier(asset.signature, signal) : undefined;
  const incoming = new DigestStream(limits.compressed, "tool download");
  const parser = tar.extract();
  const content = join(destination, "content");
  const entries: ManifestEntry[] = [];
  const directories: { path: string; mode: number; mtime?: Date }[] = [];
  const names = new Set<string>();
  const links: { path: string; target: string; type: string; original: string }[] = [];
  let retained = 0;
  let top: string | undefined;
  let decoder: Readable | undefined;
  let compressedTask: Promise<void> | undefined;
  let decoderDone: Promise<void> | undefined;
  try {
    let allowedMode = 0;
    if (!filter) {
      // Let the filesystem apply the process's creation mask inside the private staging directory.
      mkdirSync(content, { mode: 0o777 });
      allowedMode = lstatSync(content).mode & 0o777;
      chmodSync(content, 0o700);
    }
    if (asset?.attestation) await authenticateAttestation(asset.attestation, input.sha256, signal);
    if (asset?.checksums) await authenticateChecksums(asset.checksums, input.sha256, signal);
    const decompressor = archiveDecoder(input.name, signal, limits.windowLog);
    decoder = decompressor.output;
    decoderDone = decompressor.completed;
    compressedTask = signature
      ? pipeline(source(), incoming, signature.relay, decompressor.input, { signal: signal })
      : pipeline(source(), incoming, decompressor.input, { signal: signal });
    // Attach rejection handlers immediately while the asynchronous entry consumer drains the parser.
    const extraction = pipeline(decoder, new TarGuard(limits), parser, { signal: signal });
    const transferTasks = [compressedTask, extraction, decoderDone];
    const transfers = Promise.all(transferTasks);
    void transfers.catch(() => {
      // Observe early rejection while entries are consumed; await transfers below propagates the failure.
    });
    try {
      for await (const entry of parser) {
        // Archive fields can be absent despite the parser's complete Header declaration.
        const header: Partial<tar.Header> & Pick<tar.Header, "name"> = entry.header;
        const size = header.size ?? 0;
        const full = archivePath(header.name);
        const components = full.split("/");
        if (input.strip === 1) {
          top ??= components[0];
          if (components[0] !== top) throw new AcquisitionRejected("tool archive has an unexpected directory layout");
        }
        const name = components.slice(input.strip).join("/");
        if (!name) {
          if (header.type !== "directory") throw new AcquisitionRejected("invalid archive root");
          entry.resume();
          continue;
        }
        const key = process.platform === "win32" ? name.toLowerCase() : name;
        if (names.has(key)) throw new AcquisitionRejected("tool archive contains duplicate paths");
        names.add(key);
        if (!["file", "directory", "symlink", "link"].includes(header.type ?? ""))
          throw new AcquisitionRejected("tool archive contains a special file");
        if (!Number.isSafeInteger(size) || size < 0 || size > limits.file)
          throw new AcquisitionRejected("archive entry exceeds its size limit");
        let target: string | undefined;
        if (header.type === "symlink" || header.type === "link") {
          const raw = header.linkname ?? "";
          if (!raw || unsafeArchiveText(raw) || raw.startsWith("/"))
            throw new AcquisitionRejected("unsafe tool archive link target");
          const resolved = header.type === "symlink" ? posix.normalize(posix.join(posix.dirname(full), raw)) : raw;
          archivePath(resolved);
          if (input.strip === 1 && resolved.split("/")[0] !== top)
            throw new AcquisitionRejected("tool archive link escapes its top directory");
          target = resolved.split("/").slice(input.strip).join("/");
          if (!target) throw new AcquisitionRejected("tool archive link resolves to its root");
        }
        if (patterns && !patterns.some((pattern) => pattern.test(name))) {
          entry.resume();
          continue;
        }
        const rootName = name.split("/")[0] ?? "";
        if (installationMetadata.has(rootName) || cacheBookkeepingLimit(rootName) !== undefined)
          throw new AcquisitionRejected("tool archive conflicts with installation metadata");
        const output = join(content, name);
        const mode = (header.mode ?? (header.type === "directory" ? 0o755 : 0o644)) & (filter ? 0o755 : 0o777);
        if (header.type === "directory") {
          if (!filter) {
            mkdirSync(output, { recursive: true, mode: 0o700 });
            directories.push({ path: name, mode, ...(header.mtime && { mtime: header.mtime }) });
          }
          entry.resume();
          continue;
        }
        if (target !== undefined) {
          links.push({ path: name, target, type: header.type ?? "", original: header.linkname ?? "" });
          if (asset) entries.push({ path: name, mode, bytes: 0, type: header.type ?? "", link: target });
          entry.resume();
          continue;
        }
        mkdirSync(dirname(output), { recursive: true, mode: 0o700 });
        retained += size;
        if (retained > limits.retained) throw new AcquisitionRejected("archive exceeds its retained byte limit");
        const file = asset ? new DigestStream(size, "retained archive entry") : new ByteLimit(size, "archive entry");
        await pipeline(entry, file, createWriteStream(output, { flags: "wx", mode }));
        if (file.bytes !== size) throw new AcquisitionRejected("truncated archive entry");
        if (!filter && header.mtime) utimesSync(output, header.mtime, header.mtime);
        if (file instanceof DigestStream)
          entries.push({
            path: name,
            mode: lstatSync(output).mode & 0o777,
            bytes: file.bytes,
            sha256: file.hash.digest("hex"),
            type: "file",
          });
      }
      await transfers;
    } catch (error) {
      controller.abort();
      parser.destroy(error as Error);
      // Drain canceled transfers while preserving the entry consumer's original error.
      await Promise.allSettled(transferTasks);
      throw error;
    }
    if (incoming.hash.digest("hex") !== input.sha256) throw new AcquisitionRejected("tool artifact checksum mismatch");
    await signature?.finish();
    const linkNames = new Set(
      links.map((link) => (process.platform === "win32" ? link.path.toLowerCase() : link.path)),
    );
    for (const path of filter ? entries.map((entry) => entry.path) : names) {
      let parent = posix.dirname(path);
      while (parent !== ".") {
        if (linkNames.has(process.platform === "win32" ? parent.toLowerCase() : parent))
          throw new AcquisitionRejected("tool archive link has a link as its parent");
        parent = posix.dirname(parent);
      }
    }
    for (const link of links) {
      const path = join(content, link.path);
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      if (link.type === "symlink") symlinkSync(link.original, path, "file");
      else {
        const target = join(content, link.target);
        if (!existsSync(target) || !lstatSync(target).isFile() || lstatSync(target).isSymbolicLink())
          throw new AcquisitionRejected("archive hard link requires a retained regular file");
        linkSync(target, path);
      }
    }
    const canonicalContent = links.length ? realpathSync(content) : content;
    for (const link of links) {
      const within = relative(canonicalContent, realpathSync(join(content, link.path)));
      if (isAbsolute(within) || within === ".." || within.startsWith(`..${sep}`))
        throw new AcquisitionRejected("tool archive link escapes installation");
    }
    for (const required of requiredPaths)
      if (!existsSync(join(content, archivePath(required))))
        throw new AcquisitionRejected(`tool archive is missing required component: ${required}`);
    if (!asset) {
      // Apply directory metadata after writing descendants, including for empty directories.
      directories.sort((left, right) => right.path.length - left.path.length);
      for (const directory of directories) {
        const path = join(content, directory.path);
        if (directory.mtime) utimesSync(path, directory.mtime, directory.mtime);
        chmodSync(path, directory.mode & allowedMode);
      }
      return content;
    }
    const manifest = JSON.stringify({
      source: asset.sha256,
      filter: filterIdentity(asset.filter),
      policy: acquisitionIdentity(asset),
      provenance: acquisitionProvenance(asset),
      entries: entries.sort((a, b) => a.path.localeCompare(b.path)),
    });
    writeFileSync(join(content, ".workbench-manifest.json"), manifest);
    writeFileSync(join(content, ".workbench-manifest.sha256"), createHash("sha256").update(manifest).digest("hex"));
    return content;
  } finally {
    controller.abort();
    // Transfers are checked before success; on failure these settle cancellation without replacing its cause.
    await Promise.allSettled([compressedTask, decoderDone]);
    await signature?.cancel();
  }
}

export async function verifyFilteredInstallation(
  directory: string,
  asset: ToolAsset & { filter: ArchiveFilter },
): Promise<void> {
  validateFilter(asset.filter);
  const manifestPath = join(directory, ".workbench-manifest.json");
  const manifest = readBoundedFile(manifestPath, 32 * 1024 ** 2, "filtered cache manifest").toString("utf8");
  const checksumPath = join(directory, ".workbench-manifest.sha256");
  const checksum = readBoundedFile(checksumPath, 64, "filtered cache checksum").toString("utf8");
  if (checksum.length !== 64 || createHash("sha256").update(manifest).digest("hex") !== checksum)
    throw new Error("filtered cache manifest checksum mismatch");
  const parsed = JSON.parse(manifest) as {
    source: string;
    filter: string;
    policy: string;
    provenance: unknown;
    entries: ManifestEntry[];
  };
  if (
    parsed.source !== asset.sha256 ||
    parsed.filter !== filterIdentity(asset.filter) ||
    parsed.policy !== acquisitionIdentity(asset) ||
    JSON.stringify(parsed.provenance) !== JSON.stringify(acquisitionProvenance(asset))
  )
    throw new Error("filtered cache identity mismatch");
  if (!Array.isArray(parsed.entries) || parsed.entries.length > artifactLimits.entries)
    throw new Error("filtered cache exceeds its entry limit");
  const expected = new Set(parsed.entries.map((entry) => archivePath(entry.path)));
  if (expected.size !== parsed.entries.length) throw new Error("filtered cache has duplicate entries");
  let count = 0;
  const inspect = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      if (++count > artifactLimits.entries) throw new Error("filtered cache exceeds its entry limit");
      const path = join(folder, entry.name);
      const name = relative(directory, path).split(sep).join("/");
      const bookkeepingLimit = cacheBookkeepingLimit(name);
      if (bookkeepingLimit !== undefined) {
        try {
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > bookkeepingLimit)
            throw new Error(`filtered cache bookkeeping has an invalid type or size: ${JSON.stringify(path)}`);
        } catch (error) {
          // Inventory writers publish these optional records atomically while payload verification may be reading.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        continue;
      }
      if (entry.isDirectory() && !entry.isSymbolicLink()) inspect(path);
      else if (!expected.has(name) && !installationMetadata.has(name))
        throw new Error(`filtered cache contains an unexpected file: ${JSON.stringify(path)}`);
    }
  };
  inspect(directory);
  let retained = 0;
  for (const entry of parsed.entries) {
    const path = join(directory, archivePath(entry.path));
    let parent = dirname(path);
    while (parent !== directory) {
      if (lstatSync(parent).isSymbolicLink()) throw new Error("filtered cache has a redirected parent directory");
      parent = dirname(parent);
    }
    if (entry.type === "file") {
      if (
        !Number.isSafeInteger(entry.bytes) ||
        entry.bytes < 0 ||
        entry.bytes > artifactLimits.file ||
        lstatSync(path).size !== entry.bytes ||
        (retained += entry.bytes) > artifactLimits.retained
      )
        throw new Error("filtered cache file exceeds its size limit or differs from its receipt");
      if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink())
        throw new Error("filtered cache file type mismatch");
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of createReadStream(path)) {
        bytes += (chunk as Buffer).length;
        hash.update(chunk as Buffer);
      }
      if (hash.digest("hex") !== entry.sha256 || bytes !== entry.bytes)
        throw new Error("filtered cache file checksum mismatch");
      if (process.platform !== "win32" && (lstatSync(path).mode & 0o777) !== entry.mode)
        throw new Error("filtered cache file permission mismatch");
    } else {
      if (entry.type === "symlink") {
        if (
          !lstatSync(path).isSymbolicLink() ||
          posix.normalize(posix.join(posix.dirname(entry.path), readlinkSync(path))) !== entry.link
        )
          throw new Error("filtered cache link target mismatch");
      } else if (entry.type === "link" && entry.link) {
        const source = lstatSync(join(directory, archivePath(entry.link)));
        const link = lstatSync(path);
        if (!source.isFile() || !link.isFile() || source.ino !== link.ino || source.dev !== link.dev)
          throw new Error("filtered cache hard link mismatch");
      } else throw new Error("filtered cache has an invalid entry type");
      const target = relative(realpathSync(directory), realpathSync(path));
      if (isAbsolute(target) || target === ".." || target.startsWith(`..${sep}`))
        throw new Error("filtered cache link escapes installation");
    }
  }
  for (const path of asset.filter.required)
    if (!existsSync(join(directory, path))) throw new Error(`filtered cache is missing required component: ${path}`);
}
