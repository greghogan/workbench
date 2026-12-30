import { existsSync, statfsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { withCIScratch } from "./support/ci-lifecycle.mjs";
import { readPreparedReceipt } from "../../artifacts/offline-inputs.js";
import { cacheScratchRoot } from "../../storage/storage.js";
import { record, string } from "../../runtime/values.mjs";
import { content, contentID, digest, WorkerStore, type Content, workerRoot, blockBytes } from "./worker-store.js";
import { packSnapshot, parseSnapshot, restoreSnapshot, type WorkerSnapshot } from "./worker-snapshot.js";
import { offlineInputs, offlineProfile, preparedOfflineProfile } from "../../artifacts/offline-profiles.js";
import { findDockerImage } from "../../artifacts/image-transfer-archive.js";
import { exportPreparedImage, importPreparedImage } from "../../artifacts/image-transfer.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { withCacheLockSync } from "../../storage/cache-lock.js";

export interface SourcePack {
  pack: Content;
  head?: Content;
}
export interface WorkerSource {
  snapshot: WorkerSnapshot;
  repositories: SourcePack[];
}
export function readSource(value: unknown): WorkerSource {
  const data = record(value, "Invalid source transfer");
  const snapshot = parseSnapshot(data.snapshot);
  if (!Array.isArray(data.repositories) || data.repositories.length !== snapshot.trees.length)
    throw new Error("Missing worker repositories");
  const repositories = data.repositories.map((item: unknown, i: number) => {
    const entry = record(item, "Invalid source pack");
    return { pack: content(entry.pack), ...(snapshot.trees[i]?.base ? { head: content(entry.head) } : {}) };
  });
  return { snapshot, repositories };
}
export function sourceFiles(source: WorkerSource) {
  return source.repositories.flatMap((r) => (r.head ? [r.head, r.pack] : [r.pack]));
}
export function checkSpace(directory: string, bytes: number) {
  const { bavail, bsize } = statfsSync(directory);
  const available = bavail * bsize;
  if (available < bytes)
    throw new Error("Insufficient worker storage: need " + String(bytes) + " bytes, have " + String(available));
}
export async function storeSource(root: string, snapshot: WorkerSnapshot, store: WorkerStore) {
  const repositories: SourcePack[] = [];
  for (const entry of snapshot.trees) {
    await withCIScratch(cacheScratchRoot(), "worker-pack", async (dir) => {
      await packSnapshot(root, entry, dir);
      repositories.push({
        pack: await store.capture(join(dir, "source.pack")),
        ...(entry.base ? { head: await store.capture(join(dir, "head")) } : {}),
      });
    });
  }
  return { snapshot, repositories };
}
export async function restoreSource(destination: string, source: WorkerSource, store: WorkerStore) {
  checkSpace(
    cacheScratchRoot(),
    sourceFiles(source).reduce((bytes, f) => bytes + f.bytes, 0),
  );
  for (const [i, entry] of source.snapshot.trees.entries()) {
    const repo = source.repositories[i];
    if (!repo) throw new Error("Missing captured repository");
    await withCIScratch(cacheScratchRoot(), "worker-git", async (dir) => {
      await store.restore(repo.pack, join(dir, "source.pack"));
      if (repo.head) await store.restore(repo.head, join(dir, "head"));
      await restoreSnapshot(destination, entry, dir);
    });
  }
}
export interface SavedImage {
  profile: string;
  architecture: string;
  inputs: string;
  manifest: string;
  metadata: Content;
  archive: Content;
}
export function readImage(value: unknown): SavedImage {
  const data = record(value, "Invalid worker image");
  if (data.architecture !== "x64" && data.architecture !== "arm64")
    throw new Error("Invalid worker image architecture");
  return {
    profile: string(data.profile, "Expected image profile"),
    architecture: data.architecture,
    inputs: contentID(data.inputs),
    manifest: contentID(data.manifest),
    metadata: content(data.metadata),
    archive: content(data.archive),
  };
}
const imageKey = (image: Pick<SavedImage, "profile" | "architecture" | "inputs">) =>
  digest(JSON.stringify([image.profile, image.architecture, image.inputs]));
export const imageFiles = (image: SavedImage) => [image.metadata, image.archive];
export function imageSelection(root: string, profile: string, architecture: string) {
  return { profile, architecture, inputs: offlineInputs(root, offlineProfile(root, profile), architecture) };
}
export function findImage(store: WorkerStore, selection: ReturnType<typeof imageSelection>) {
  const path = join(store.directory, imageKey(selection) + ".image");
  if (!existsSync(path)) return;
  const data = readImage(JSON.parse(readBoundedFile(path, 4 * 1024 * 1024, "retained image").toString()));
  if (imageKey(data) !== imageKey(selection) || store.missing(imageFiles(data)).length) return;
  return data;
}
// Validate the returned archive before replacing a usable local selection. The
// execution host separately verifies the OCI graph and qualifies the image.
export async function verifyTransfer(store: WorkerStore, image: SavedImage) {
  const { metadata, archive, manifest, profile, architecture, inputs } = image;
  if (metadata.bytes > 4096) throw new Error("Oversized transfer manifest");
  const body = Buffer.concat(metadata.blocks.map((key) => store.read(key)));
  if (body.length !== metadata.bytes || digest(body) !== manifest) throw new Error("Worker manifest digest mismatch");
  const fields = record(JSON.parse(body.toString()), "Malformed image manifest");
  if (
    fields.version !== 1 ||
    fields.inputs !== inputs ||
    fields.platform !== "linux-" + architecture ||
    fields.profile !== profile ||
    fields.verification !== "verified" ||
    fields.bytes !== archive.bytes ||
    typeof fields.image !== "string" ||
    !/^sha256:[0-9a-f]{64}$/.test(fields.image)
  )
    throw new Error("Mismatched verified image manifest");
  const hash = createHash("sha256");
  let remaining = archive.bytes;
  for (const block of archive.blocks) {
    const data = store.read(block);
    if (data.length !== Math.min(remaining, blockBytes)) throw new Error("Unexpected image block length");
    hash.update(data);
    remaining -= data.length;
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
  if (remaining || fields.sha256 !== hash.digest("hex")) throw new Error("Worker archive digest differs from manifest");
}
export function retainImage(store: WorkerStore, image: SavedImage) {
  if (store.missing(imageFiles(image)).length) throw new Error("Image transfer incomplete");
  const key = imageKey(image);
  withCacheLockSync(join(store.directory, key + ".image"), () => {
    writeAtomic(join(store.directory, key + ".image"), JSON.stringify(image) + "\n", 0o600);
  });
}
export async function captureImage(root: string, store: WorkerStore, profile: string, architecture: string) {
  return withCIScratch(cacheScratchRoot(), "worker-export", async (dir) => {
    const selection = imageSelection(root, profile, architecture);
    const saved = await exportPreparedImage(root, profile, architecture, dir);
    const metadata = await store.capture(join(saved.directory, "workbench-image.json"));
    const archive = await store.capture(join(saved.directory, "image.tar"));
    if (saved.verification !== "verified") throw new Error("Worker cannot return an unverified image");
    const image = { ...selection, metadata, archive, manifest: saved.manifestSha256 };
    retainImage(store, image);
    return image;
  });
}
export async function restoreImage(root: string, store: WorkerStore, image: SavedImage) {
  const { profile, architecture, inputs, metadata, archive, manifest } = image;
  if (imageSelection(root, profile, architecture).inputs !== inputs) throw new Error("Worker profile inputs changed");
  // A receipt for this recipe and the exact qualified engine ID avoids staging
  // another multi-gigabyte archive on an already qualified execution host.
  // A scratch checkout changes on every request. Keep qualification local to
  // the execution host, separate from byte inventories on shared storage.
  const directory = join(workerRoot(), "qualified");
  const proof = join(directory, manifest + ".json");
  let prior;
  try {
    prior = existsSync(proof)
      ? readPreparedReceipt(proof, profile, inputs, architecture)
      : preparedOfflineProfile(root, offlineProfile(root, profile), architecture);
  } catch {
    /* A new checkout must qualify the imported image locally. */
  }
  if (prior && metadata.bytes <= 4096) {
    const bytes = Buffer.concat(metadata.blocks.map((id) => store.read(id)));
    if (bytes.length !== metadata.bytes || digest(bytes) !== manifest) throw new Error("Invalid image manifest");
    const info = record(JSON.parse(bytes.toString()), "Invalid image metadata");
    if (
      info.image === prior.image &&
      info.inputs === inputs &&
      (await findDockerImage([prior.image], new AbortController().signal))
    )
      return prior;
  }
  return withCIScratch(cacheScratchRoot(), "worker-import", async (dir) => {
    checkSpace(dir, archive.bytes * 2 + metadata.bytes);
    await store.restore(metadata, join(dir, "workbench-image.json"));
    await store.restore(archive, join(dir, "image.tar"));
    // Always enter through the application's verified import, including shared mounts.
    const accepted = await importPreparedImage(root, profile, architecture, dir, manifest);
    retainImage(store, image);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeAtomic(proof, JSON.stringify(accepted.receipt) + "\n", 0o600);
    return accepted.receipt;
  });
}
