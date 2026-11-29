import { createReadStream, createWriteStream, lstatSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar from "tar-stream";
import { archiveDecoder, archiveEncoder, transferArchive } from "../toolchains/acquisition/artifact-decoders.js";
import { archivePath } from "../toolchains/acquisition/archive-paths.js";
import { artifactLimits, ByteLimit, DigestStream, TarGuard } from "../toolchains/acquisition/artifact-streams.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, records } from "../runtime/values.mjs";

const digestPattern = /^sha256:[a-f0-9]{64}$/;
const blobName = /^blobs\/sha256\/([a-f0-9]{64})$/;
const layoutMetadata = new Set(["index.json", "oci-layout"]);
const exportMetadata = new Set(["manifest.json", "repositories"]);
const imageManifests = new Set([
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.v2+json",
]);
const layerMediaTypes: Record<string, string> = {
  "application/vnd.oci.image.layer.v1.tar": ".tar",
  "application/vnd.oci.image.layer.v1.tar+gzip": ".tar.gz",
  "application/vnd.oci.image.layer.v1.tar+zstd": ".tar.zst",
  "application/vnd.docker.image.rootfs.diff.tar": ".tar",
  "application/vnd.docker.image.rootfs.diff.tar.gzip": ".tar.gz",
};
const imageLimits = {
  ...artifactLimits,
  compressed: 32 * 1024 ** 3,
  decompressed: 48 * 1024 ** 3,
  retained: 48 * 1024 ** 3,
  file: 16 * 1024 ** 3,
};

interface Descriptor {
  digest: string;
  mediaType: string;
  size: number;
}

function descriptor(input: unknown): Descriptor {
  const value = record(input, "Invalid OCI content descriptor");
  if (
    typeof value.digest !== "string" ||
    !digestPattern.test(value.digest) ||
    typeof value.mediaType !== "string" ||
    typeof value.size !== "number" ||
    !Number.isSafeInteger(value.size) ||
    value.size < 0 ||
    value.size > imageLimits.file ||
    value.urls !== undefined
  )
    throw new InvalidInput("Invalid or external OCI content descriptor");
  return { digest: value.digest, mediaType: value.mediaType, size: value.size };
}

/** Retain verified content-addressed blobs without treating the archive as a filesystem image. */
export async function stageOciLayout(archive: string, directory: string, signal: AbortSignal) {
  const source = lstatSync(archive);
  if (!source.isFile() || source.size > imageLimits.compressed)
    throw new InvalidInput("Expected one regular OCI archive within the byte limit");
  const parser = tar.extract();
  const namespace = join(directory, "blobs", "sha256");
  await mkdir(namespace, { recursive: true, mode: 0o700 });
  const compressed = new ByteLimit(imageLimits.compressed, "OCI archive");
  const transfer = transferArchive(
    createReadStream(archive),
    parser,
    (operation) => archiveDecoder(archive, operation, imageLimits.windowLog),
    signal,
    [compressed],
    [new TarGuard(imageLimits)],
  );
  void transfer.catch(() => undefined);
  const blobs = new Map<string, number>();
  const seen = new Set<string>();
  try {
    for await (const entry of parser) {
      const name = archivePath(entry.header.name);
      if (seen.has(name) || seen.size >= imageLimits.entries)
        throw new InvalidInput("OCI archive contains duplicate or excessive entries");
      seen.add(name);
      if (entry.header.type === "directory" && ["blobs", "blobs/sha256"].includes(name)) {
        entry.resume();
        continue;
      }
      if (entry.header.type !== "file") throw new InvalidInput("OCI archive contains a special entry");
      const size = entry.header.size;
      if (!Number.isSafeInteger(size) || size < 0 || size > imageLimits.file)
        throw new InvalidInput("OCI entry exceeds its file size limit");
      const expected = blobName.exec(name)?.[1];
      if (expected) {
        const output = join(namespace, expected);
        const hash = new DigestStream(size, "OCI blob");
        await pipeline(entry, hash, createWriteStream(output, { flags: "wx", mode: 0o600 }), { signal });
        if (hash.bytes !== size || hash.hash.digest("hex") !== expected)
          throw new InvalidInput("OCI blob does not match its digest");
        blobs.set(`sha256:${expected}`, size);
      } else if (layoutMetadata.has(name)) {
        await pipeline(
          entry,
          new ByteLimit(2 * 1024 ** 2, "OCI layout metadata"),
          createWriteStream(join(directory, name), { flags: "wx", mode: 0o600 }),
          { signal },
        );
      } else if (exportMetadata.has(name)) entry.resume();
      else throw new InvalidInput(`Unexpected OCI archive member '${name}'`);
    }
    await transfer;
  } catch (error) {
    parser.destroy(error as Error);
    await transfer.catch(() => undefined);
    throw error;
  }
  return inspectOciLayout(directory, signal, blobs);
}

/** Validate the descriptors against blobs already staged from TAR or fetched by ORAS. */
export async function inspectOciLayout(
  directory: string,
  signal: AbortSignal,
  verifiedBlobs?: ReadonlyMap<string, number>,
) {
  const namespace = join(directory, "blobs", "sha256");
  const json = (file: string) =>
    JSON.parse(readBoundedFile(file, 2 * 1024 ** 2, "OCI metadata").toString("utf8")) as unknown;
  if (record(json(join(directory, "oci-layout")), "Invalid OCI image layout").imageLayoutVersion !== "1.0.0")
    throw new InvalidInput("Expected OCI layout version 1.0.0");
  const index = record(json(join(directory, "index.json")), "Invalid OCI index");
  const manifests = records(index.manifests, "Invalid OCI image descriptors");
  if (index.schemaVersion !== 2 || manifests.length !== 1)
    throw new InvalidInput("Expected one platform image in the OCI archive");
  const image = descriptor(manifests[0]);
  if (!imageManifests.has(image.mediaType)) throw new InvalidInput("Expected a platform OCI manifest");
  const blob = async (entry: Descriptor) => {
    signal.throwIfAborted();
    const hash = entry.digest.slice("sha256:".length);
    const path = join(namespace, hash);
    if (verifiedBlobs?.get(entry.digest) === entry.size) return path;
    const metadata = lstatSync(path, { throwIfNoEntry: false });
    if (verifiedBlobs || !metadata?.isFile() || metadata.size !== entry.size)
      throw new InvalidInput(`OCI layout lacks verified ${entry.digest}`);
    const digest = new DigestStream(entry.size, "OCI blob");
    const discard = new Writable({
      write(_data, _encoding, done) {
        done();
      },
    });
    await pipeline(createReadStream(path), digest, discard, { signal });
    if (digest.bytes !== entry.size || digest.hash.digest("hex") !== hash)
      throw new InvalidInput(`OCI layout blob does not match ${entry.digest}`);
    return path;
  };
  const imagePath = await blob(image);
  const manifest = record(json(imagePath), "Invalid OCI image manifest");
  if (manifest.schemaVersion !== 2 || manifest.artifactType !== undefined || manifest.subject !== undefined)
    throw new InvalidInput("Expected a runnable OCI platform manifest");
  const configuration = descriptor(manifest.config);
  const configPath = await blob(configuration);
  const config = record(json(configPath), "Invalid OCI platform configuration");
  const rootfs = record(config.rootfs, "Invalid OCI filesystem configuration");
  const diffIDs: unknown = rootfs.diff_ids;
  const descriptors = records(manifest.layers, "Invalid OCI image layers");
  if (rootfs.type !== "layers" || !Array.isArray(diffIDs) || diffIDs.length !== descriptors.length)
    throw new InvalidInput("OCI layer descriptors do not match the image filesystem");
  const layers = [];
  let retained = 0;
  for (const [position, input] of descriptors.entries()) {
    const content = descriptor(input);
    const suffix = Object.hasOwn(layerMediaTypes, content.mediaType) ? layerMediaTypes[content.mediaType] : undefined;
    if (!suffix) throw new InvalidInput(`Unsupported OCI layer type '${content.mediaType}'`);
    const diffID: unknown = diffIDs[position];
    if (typeof diffID !== "string" || !digestPattern.test(diffID))
      throw new InvalidInput("Invalid OCI filesystem layer digest");
    retained += content.size;
    if (retained > imageLimits.retained)
      throw new InvalidInput("OCI layer descriptors exceed their retained byte limit");
    layers.push({ path: await blob(content), suffix, diffID });
  }
  const files = [
    ["index.json", join(directory, "index.json")],
    ["oci-layout", join(directory, "oci-layout")],
    [`blobs/sha256/${image.digest.slice(7)}`, imagePath],
    [`blobs/sha256/${configuration.digest.slice(7)}`, configPath],
    ...layers.map(({ path }) => [`blobs/sha256/${path.slice(-64)}`, path] as const),
  ] as const;
  return { digest: image.digest, configDigest: configuration.digest, config, layers, files: new Map(files) };
}

export type StagedOciLayout = Awaited<ReturnType<typeof stageOciLayout>>;

export async function writeOciArchive(
  layout: StagedOciLayout,
  destination: string,
  scratch: string,
  signal: AbortSignal,
) {
  const pack = tar.pack();
  const transfer = transferArchive(
    Readable.from(pack),
    createWriteStream(scratch, { flags: "wx", mode: 0o600 }),
    (operation) => archiveEncoder(destination, operation),
    signal,
    [new ByteLimit(imageLimits.decompressed, "OCI TAR")],
    [new ByteLimit(imageLimits.compressed, "OCI export")],
  );
  void transfer.catch(() => undefined);
  try {
    for (const [name, file] of layout.files) {
      const size = lstatSync(file).size;
      await pipeline(createReadStream(file), pack.entry({ name, size, mtime: new Date(0), mode: 0o644 }), { signal });
    }
    pack.finalize();
    await transfer;
    await rename(scratch, destination);
  } catch (error) {
    pack.destroy(error as Error);
    await transfer.catch(() => undefined);
    throw error;
  }
}
