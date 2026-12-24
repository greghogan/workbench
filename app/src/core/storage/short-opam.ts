import { existsSync, mkdirSync, readdirSync, lstatSync } from "node:fs";
import { ownedPath } from "../runtime/paths.js";
import { compactDigest } from "../runtime/compact-digest.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";

const registration = "package-managers/ocaml";

export function shortPrefix(storage: string, directory: string) {
  return ownedPath(storage, "opam/" + compactDigest(directory));
}

/** opam embeds physical prefixes. Never derive a cleanup target from a path supplied by a receipt. */
export function registerShortSwitch(storage: string, dependencies: string, identity: string) {
  const directory = ownedPath(dependencies, registration);
  const path = ownedPath(directory, identity);
  const target = shortPrefix(storage, path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Reuse the immutable registration on cache hits. An invalid marker must never authorize removal.
  if (!existsSync(path)) writeAtomic(path, identity + "\n", 0o600);
  else if (readBoundedFile(path, 128, "opam registration").toString() !== identity + "\n")
    throw new Error("Refusing to replace a different opam registration: " + path);
  return target;
}

export function registeredSwitches(storage: string, dependencies: string, platform = process.platform) {
  if (platform !== "win32") return [];
  if (!lstatSync(ownedPath(dependencies, ".workbench-dependencies.json"), { throwIfNoEntry: false })?.isFile())
    return [];

  const directory = ownedPath(dependencies, registration);
  if (!existsSync(directory)) return [];
  return readdirSync(directory).flatMap((identity) => {
    if (!/^[a-f0-9]{64}$/.test(identity)) return [];
    const marker = ownedPath(directory, identity);
    const prefix = shortPrefix(storage, marker);
    if (!existsSync(prefix)) return [];
    if (
      [marker, ownedPath(prefix, "owner")].some(
        (path) => readBoundedFile(path, 128, "opam ownership").toString() !== identity + "\n",
      )
    )
      throw new Error("Refusing to remove an unowned opam switch: " + prefix);
    return [prefix];
  });
}
