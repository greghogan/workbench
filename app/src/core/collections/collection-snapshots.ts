import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { inputStamp } from "../runtime/file-identity.js";
import { join } from "node:path";
import { collectionBytes, fileDigest, writeCollectionFiles } from "./collection-files.js";
import { ownedPath } from "../runtime/paths.js";
import { withCacheLockSync } from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { collectionHash, type CollectionManifest, type CollectionPin } from "./collection-schema.js";
import {
  manifestPath,
  sortedInventory,
  collectionInventory,
  inspectCollection,
  matchCollectionIdentity,
  type VerifiedCollection,
} from "./collections.js";

export const snapshotRoot = () => ownedPath(userDirectory("cache"), "collections/snapshots");

export function collectionSnapshot(hash: string): string {
  if (!collectionHash.test(hash)) throw new Error("invalid collection SHA-256");
  return ownedPath(snapshotRoot(), hash);
}

// A provider root has no published manifest. Its original pin covers the sorted source
// inventory, independently of the formatting of the manifest generated during import.
export function derivedDigest(manifest: CollectionManifest) {
  const inventory = sortedInventory(manifest.files);
  return fileDigest(JSON.stringify([manifest.id, manifest.revision, manifest.visibility, inventory]));
}

export function verifySnapshot(directory: string, hash: string): VerifiedCollection {
  const original = inspectCollection(directory);
  checkSnapshotHash(original.pin.sha256, original.manifest, hash);
  return { ...original, pin: { ...original.pin, sha256: hash } };
}
function checkSnapshotHash(manifestHash: string, manifest: CollectionManifest, hash: string) {
  if (manifestHash === hash) return;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(manifest.revision) || derivedDigest(manifest) !== hash)
    throw new Error("collection snapshot digest does not match its pin");
}
export function snapshotSummary(directory: string, hash: string) {
  const { manifest, identity, entries } = collectionInventory(directory, collectionBytes(directory, manifestPath));
  checkSnapshotHash(identity.sha256, manifest, hash);
  return {
    id: identity.id,
    revision: identity.revision,
    names: ["workbench/collection.toml", ...entries.map(([path]) => path)],
  };
}

export function snapshotStamp(hash: string) {
  const directory = collectionSnapshot(hash);
  return inputStamp(directory) + inputStamp(join(directory, "workbench/collection.toml"));
}

export function collectionOriginals(pin: CollectionPin): VerifiedCollection {
  if (!pin.source || !pin.commit) throw new Error(`${pin.id}: project collections require a Git commit`);
  const directory = collectionSnapshot(pin.sha256);
  try {
    const original = verifySnapshot(directory, pin.sha256);
    matchCollectionIdentity(original.pin, pin);
    return { ...original, pin };
  } catch (error) {
    const reason = existsSync(directory) ? String(error) : "no original for the recorded identity";
    throw new Error(`${pin.id}: ${reason}. Run workbench collection fetch ${pin.id} to restore the pinned snapshot.`, {
      cause: error,
    });
  }
}

export const incomingSnapshot = (hash: string) => collectionSnapshot(hash) + ".incoming";

// Stage and verify on the destination filesystem. An interrupted replacement remains
// recoverable at the deterministic incoming path until a new original is in place.
export function withPublishedSnapshot<T>(candidate: VerifiedCollection, use: (path: string) => T) {
  const hash = candidate.pin.sha256;
  const target = collectionSnapshot(hash);
  mkdirSync(snapshotRoot(), { recursive: true, mode: 0o700 });
  return withCacheLockSync(target, () => {
    const ready = (path: string) => {
      if (!existsSync(path)) return false;
      try {
        matchCollectionIdentity(verifySnapshot(path, hash).pin, candidate.pin);
        return true;
      } catch {
        return false;
      }
    };
    const stage = incomingSnapshot(hash);
    if (!ready(target)) {
      if (!ready(stage)) {
        rmSync(stage, { recursive: true, force: true });
        mkdirSync(stage, { mode: 0o700 });
        try {
          writeCollectionFiles(stage, candidate.files);
          matchCollectionIdentity(verifySnapshot(stage, hash).pin, candidate.pin);
        } catch (error) {
          rmSync(stage, { recursive: true, force: true });
          throw error;
        }
      }
      if (existsSync(target)) rmSync(target, { recursive: true });
      renameSync(stage, target);
    }
    return use(target);
  });
}

export function publishSnapshot(candidate: VerifiedCollection) {
  return withPublishedSnapshot(candidate, (path) => path);
}
