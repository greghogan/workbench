import { withTransferSpace } from "./transfer-space.js";
import { withTransferProgress } from "./artifact-transfer-progress.js";
import { constants, existsSync, lstatSync, mkdirSync, realpathSync, renameSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import { ownedPath } from "../runtime/paths.js";
import { record } from "../runtime/values.mjs";
import { withCacheLock } from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { dockerQuery } from "./docker-query.js";
import { imageDigest, imageHash, imageProfileLock } from "./image-contract.js";
import { checkImageTransferArchive, findDockerImage } from "./image-transfer-archive.js";
import { preparedImageRecord } from "./local-images.js";
import {
  offlineCandidateReference,
  offlineImageReference,
  offlineInputs,
  offlineProfile,
  preparedOfflineProfile,
  verifyOfflineProfile,
  withOfflineProfileLock,
} from "./offline-profiles.js";

const archiveName = "image.tar";
const manifestName = "workbench-image.json";
const sha256 = /^[a-f0-9]{64}$/;

interface ImageTransferManifest {
  version: 1;
  profile: string;
  inputs: string;
  platform: string;
  image: string;
  bytes: number;
  sha256: string;
  verification: "verified" | "unverified";
}

function readManifest(source: string, expected: string, name: string, architecture: string): ImageTransferManifest {
  return parseManifest(
    readBoundedFile(ownedPath(source, manifestName), 4096, "image transfer manifest"),
    expected,
    name,
    architecture,
  );
}
function parseManifest(contents: Buffer, expected: string, name: string, architecture: string): ImageTransferManifest {
  if (contents.length > 4096 || !sha256.test(expected)) throw new InvalidInput("Supply the trusted manifest SHA-256");
  if (createHash("sha256").update(contents).digest("hex") !== expected)
    throw new StateConflict("Image transfer manifest does not match the supplied SHA-256");
  const value = record(JSON.parse(contents.toString("utf8")) as unknown, "Invalid image transfer manifest");
  if (
    value.version !== 1 ||
    value.profile !== name ||
    value.platform !== `linux-${architecture}` ||
    typeof value.inputs !== "string" ||
    !sha256.test(value.inputs) ||
    typeof value.image !== "string" ||
    !imageDigest.test(value.image) ||
    typeof value.bytes !== "number" ||
    !Number.isSafeInteger(value.bytes) ||
    value.bytes <= 0 ||
    typeof value.sha256 !== "string" ||
    !sha256.test(value.sha256) ||
    (value.verification !== "verified" && value.verification !== "unverified")
  )
    throw new InvalidInput("Image transfer manifest does not match the selected profile and target");
  return {
    version: 1,
    profile: name,
    platform: value.platform,
    inputs: value.inputs,
    image: value.image,
    bytes: value.bytes,
    sha256: value.sha256,
    verification: value.verification,
  };
}

async function selectedImage(
  root: string,
  name: string,
  architecture: string,
  allowUnverified: boolean,
  signal: AbortSignal,
) {
  const profile = offlineProfile(root, name);
  const inputs = offlineInputs(root, profile, architecture);
  if (allowUnverified) {
    const reference = offlineCandidateReference(root, name, inputs, architecture);
    const candidate = preparedImageRecord(root, reference);
    if (candidate?.assembled && candidate.profile === name && candidate.inputs === inputs) {
      const listed = await dockerQuery(
        ["image", "ls", "--no-trunc", "--quiet", "--filter", `reference=${reference}`],
        signal,
      );
      if (listed === candidate.image) return { image: candidate.image, inputs, verification: "unverified" as const };
    }
  }
  const receipt = preparedOfflineProfile(root, profile, architecture);
  return { image: receipt.image, inputs: receipt.inputs, verification: "verified" as const };
}

function retainedImageExport(receipt: string, key: string): string | undefined {
  try {
    const { selection, manifest } = record(
      JSON.parse(readBoundedFile(receipt, 4096, "image export receipt").toString("utf8")) as unknown,
      "Invalid image export receipt",
    );
    if (selection === key && typeof manifest === "string" && sha256.test(manifest)) return manifest;
  } catch (error) {
    // Missing receipts are normal on the first export. Other failures explain why we must export again.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      diagnostic(
        LogLevel.Debug,
        DiagnosticOperation.ArtifactConnection,
        DiagnosticOutcome.Failed,
        { action: "read image export receipt" },
        error,
      );
  }
  return undefined;
}

async function verifyImageExport(
  directory: string,
  manifest: ImageTransferManifest,
  signal: AbortSignal,
): Promise<void> {
  const observed = await checkImageTransferArchive(
    ownedPath(directory, archiveName),
    manifest.image,
    manifest.bytes,
    signal,
  );
  if (observed.bytes !== manifest.bytes || observed.sha256 !== manifest.sha256)
    throw new StateConflict(`Image export differs from its manifest: ${directory}`);
}

/** Accept a worker export without adding it to the engine or prepared-image inventory. */
export async function receivePreparedExport(
  name: string,
  architecture: string,
  inputs: string,
  source: ImageBlocks,
  expected: string,
  parent: string,
) {
  const manifest = parseManifest(source.metadata, expected, name, architecture);
  if (manifest.inputs !== inputs || manifest.verification !== "verified")
    throw new StateConflict("Export differs from the verified worker selection");
  const directory = ownedPath(parent, "image-" + expected);
  return withProcessCancellation(async (signal) =>
    withCacheLock(
      directory,
      async () => {
        if (existsSync(directory)) {
          const existing = readManifest(directory, expected, name, architecture);
          await verifyImageExport(directory, existing, signal);
        } else {
          const scratch = createOwnedScratch(parent, ".workbench-image-export");
          try {
            const stage = join(scratch.directory, "payload");
            mkdirSync(stage, { mode: 0o700 });
            const blocks = stageArchive(join(stage, archiveName), source.archive, manifest.bytes, signal);
            const observed = await checkImageTransferArchive(blocks, manifest.image, manifest.bytes, signal);
            if (observed.bytes !== manifest.bytes || observed.sha256 !== manifest.sha256)
              throw new StateConflict("Worker archive differs from the verified manifest");
            writeAtomic(join(stage, manifestName), source.metadata, 0o600);
            signal.throwIfAborted();
            renameSync(stage, directory);
          } finally {
            scratch.release();
          }
        }
        return { directory, manifestSha256: expected, verification: manifest.verification };
      },
      undefined,
      signal,
      { mutable: false },
    ),
  );
}

/** Save an immutable image without registry tags, preserving the accepted profile during transfer. */
export async function exportPreparedImage(
  root: string,
  name: string,
  architecture: string,
  destination: string,
  allowUnverified = false,
) {
  return withProcessCancellation(async (signal) => {
    return await withOfflineProfileLock(root, name, architecture, async () => {
      const selected = await selectedImage(root, name, architecture, allowUnverified, signal);
      mkdirSync(destination, { recursive: true });
      const parent = realpathSync(destination);
      const key = imageHash(JSON.stringify([parent, selected.image, selected.inputs, selected.verification]));
      const receipt = `${imageProfileLock(root, name, architecture)}.export.json`;
      const retained = retainedImageExport(receipt, key);
      if (retained) {
        const directory = ownedPath(parent, `image-${retained}`);
        if (existsSync(directory))
          return await withCacheLock(
            directory,
            async () => {
              const manifest = readManifest(directory, retained, name, architecture);
              await verifyImageExport(directory, manifest, signal);
              return { directory, manifestSha256: retained, verification: manifest.verification };
            },
            undefined,
            signal,
            { mutable: false },
          );
      }
      const scratch = createOwnedScratch(parent, ".workbench-image-export");
      const stage = join(scratch.directory, "payload");
      try {
        mkdirSync(stage, { mode: 0o700 });
        const archive = join(stage, archiveName);
        await withTransferProgress("save image", undefined, () =>
          dockerQuery(["image", "save", "--output", archive, selected.image], signal, scratch.owner),
        );
        const size = lstatSync(archive);
        if (!size.isFile()) throw new InvalidInput("Docker did not save a regular image archive");
        const { bytes, sha256 } = await checkImageTransferArchive(archive, selected.image, size.size, signal);
        if (bytes !== size.size) throw new StateConflict("Saved image archive changed during export");
        const manifest: ImageTransferManifest = {
          version: 1,
          profile: name,
          platform: `linux-${architecture}`,
          ...selected,
          bytes,
          sha256,
        };
        const contents = JSON.stringify(manifest, null, 2) + "\n";
        const manifestSha256 = imageHash(contents);
        const directory = ownedPath(parent, `image-${manifestSha256}`);
        return await withCacheLock(
          directory,
          async () => {
            if (existsSync(directory)) {
              const saved = readBoundedFile(ownedPath(directory, manifestName), 4096, "image transfer manifest");
              if (saved.toString("utf8") !== contents)
                throw new StateConflict(`Image export has a different manifest: ${directory}`);
              await verifyImageExport(directory, manifest, signal);
            } else {
              writeAtomic(join(stage, manifestName), contents, 0o600);
              renameSync(stage, directory);
            }
            writeAtomic(receipt, JSON.stringify({ selection: key, manifest: manifestSha256 }) + "\n", 0o600);
            return { directory, manifestSha256, verification: selected.verification };
          },
          undefined,
          signal,
          { mutable: false },
        );
      } finally {
        scratch.release();
      }
    });
  });
}

// Both sources write into importer-owned scratch. Only this private file reaches the
// engine, even if the caller modifies a supplied directory during verification.
interface ImageBlocks {
  metadata: Buffer;
  archive: AsyncIterable<Buffer>;
}
async function* fileBlocks(path: string, bytes: number, signal: AbortSignal) {
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await source.stat();
    if (!info.isFile() || info.size !== bytes)
      throw new StateConflict("Image archive does not match the authenticated manifest size");
    yield* source.createReadStream({ signal, end: bytes - 1 }) as AsyncIterable<Buffer>;
  } finally {
    await source.close();
  }
}
async function* stageArchive(path: string, blocks: AsyncIterable<Buffer>, maximum: number, signal: AbortSignal) {
  const file = await open(path, "wx", 0o600);
  try {
    let remaining = maximum;
    for await (const block of blocks) {
      signal.throwIfAborted();
      remaining -= block.length;
      if (remaining < 0) throw new StateConflict("Image archive exceeds the authenticated manifest size");
      await file.writeFile(block);
      yield block;
    }
  } finally {
    await file.close();
  }
}

/** The trusted digest authenticates the archive; only local qualification activates it. */
export async function importPreparedImage(
  root: string,
  name: string,
  architecture: string,
  source: string | ImageBlocks,
  expected: string,
) {
  const input = typeof source === "string" ? realpathSync(source) : source;
  const manifest =
    typeof input === "string"
      ? readManifest(input, expected, name, architecture)
      : parseManifest(input.metadata, expected, name, architecture);
  if (offlineInputs(root, offlineProfile(root, name), architecture) !== manifest.inputs)
    throw new StateConflict("Image transfer inputs differ from the current profile; transfer a matching image");
  const directory = ownedPath(userDirectory("cache"), "image-transfers");
  const scratch = createOwnedScratch(directory, "import");
  return withProcessCancellation(async (signal) => {
    let temporaryTag: string | undefined;
    let loadedImage: string | undefined;
    let failure: unknown;
    try {
      const archive = join(scratch.directory, archiveName);
      const blocks =
        typeof input === "string" ? fileBlocks(ownedPath(input, archiveName), manifest.bytes, signal) : input.archive;
      const staged = stageArchive(archive, blocks, manifest.bytes, signal);
      const digest = await withTransferSpace(scratch.directory, manifest.bytes, "Staging the image archive", () =>
        checkImageTransferArchive(staged, manifest.image, manifest.bytes, signal),
      );
      if (digest.bytes !== manifest.bytes || digest.sha256 !== manifest.sha256)
        throw new StateConflict("Image archive does not match the authenticated manifest digest");
      await verifyOfflineProfile(root, name, manifest.image, architecture, {
        inputs: manifest.inputs,
        load: async () => {
          const present = await findDockerImage(digest.identities, signal);
          if (present) return present;
          await withTransferProgress("load image", manifest.bytes, () =>
            dockerQuery(["image", "load", "--input", archive], signal, scratch.owner),
          );
          loadedImage = await findDockerImage(digest.identities, signal);
          if (!loadedImage) throw new StateConflict("Docker did not load the authenticated image");
          temporaryTag = `workbench-offline:transfer-${randomUUID()}`;
          await dockerQuery(["image", "tag", loadedImage, temporaryTag], signal, scratch.owner);
          return loadedImage;
        },
      });
      return {
        receipt: preparedOfflineProfile(root, offlineProfile(root, name), architecture),
        reference: offlineImageReference(root, name, architecture),
      };
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      await settleCleanup(
        [
          async () => {
            if (!temporaryTag) return;
            const listed = await dockerQuery([
              "image",
              "ls",
              "--no-trunc",
              "--quiet",
              "--filter",
              `reference=${temporaryTag}`,
            ]);
            if (listed === loadedImage) await dockerQuery(["image", "rm", temporaryTag]);
          },
          scratch.release,
        ],
        failure,
      );
    }
  });
}
