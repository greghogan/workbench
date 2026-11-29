import { required } from "../runtime/values.mjs";
import { verifyManagedFile } from "../execution/environments/managed-inputs.js";
import { preparedRegistry } from "../execution/environments/managed-registry.js";
import { createHash } from "node:crypto";
import {
  chmodSync,
  constants,
  copyFileSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { managedDeclaration } from "../execution/environments/managed/managed-source-contract.mjs";
import { dependencyInputHash } from "../toolchains/dependency-identity.mjs";
import { artifactLimits, ByteLimit, withArtifactResponse } from "../toolchains/acquisition/artifact-streams.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { userDirectory } from "../storage/storage.js";
import { workQueue } from "../execution/checks/work-admission.mjs";
import { AcquisitionRejected } from "../toolchains/acquisition/network-retry.mts";
import {
  lockedBundlerVersion,
  verifyBundlerChecksum,
} from "../execution/environments/managed/managed-check-inputs.mjs";
import { distributionRoot } from "../projects/project-context.js";
import { assetFor } from "../toolchains/native/native-assets.js";

/** Restore declared language dependencies independently of any image or package-manager installation. */
export async function acquireManagedArtifactInputs(
  directory: string,
  platform: string,
  capacity: number,
  signal: AbortSignal,
): Promise<string | undefined> {
  const path = ownedPath(directory, "managed-check-inputs.json");
  if (!existsSync(path)) return undefined;
  const contents = readBoundedFile(path, 32 * 1024 * 1024, "managed dependency declaration");
  const declaration = managedDeclaration(JSON.parse(contents.toString("utf8")));
  if (Object.hasOwn(declaration.source_hashes, "Gemfile.lock")) {
    const version = lockedBundlerVersion(directory);
    if (version) {
      const asset = assetFor(
        distributionRoot(directory),
        { name: "bundler", version, source: "Gemfile.lock" },
        undefined,
        platform,
      );
      if (asset) verifyBundlerChecksum(directory, version, asset.sha256);
    }
  }
  for (const [file, expected] of Object.entries(declaration.source_hashes)) {
    const source = ownedPath(directory, file);
    if (dependencyInputHash(file, readBoundedFile(source, 64 * 1024 * 1024, "managed dependency input")) !== expected)
      throw new Error(`${file}: regenerate the stale managed dependency declaration before CI`);
  }
  const identity = createHash("sha256").update(platform).update("\0").update(contents).digest("hex");
  const destination = ownedPath(userDirectory("cache"), `managed-check-inputs/${identity}`);
  const entries = declaration.inputs.filter((input) => !input.platforms || input.platforms.includes(platform));
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  // Only the CI host has a writable preparation cache. Nix and Guix receive the same read-only
  // layout. The registry has a separate, architecture-independent key and is restored independently.
  const registry = declaration.registry
    ? await preparedRegistry(
        directory,
        required(declaration.source_hashes["managed-registry.sha256"], "Missing managed registry pin"),
        signal,
      )
    : undefined;
  const bootstrap = declaration.bootstrap ? ownedPath(directory, "managed-bootstrap.json") : undefined;
  await withCacheWriter(
    destination,
    async (publish) => {
      if (existsSync(destination)) {
        // GitHub's key locates a candidate. Authenticate all bytes before mounting the directory,
        // including archives whose consumers read the mounted path directly.
        if (
          !readBoundedFile(ownedPath(destination, "manifest.json"), 32 * 1024 ** 2, "cached managed manifest").equals(
            contents,
          )
        )
          throw new Error("The restored managed dependency manifest changed");
        if (bootstrap && hashFile(ownedPath(destination, "bootstrap.json")) !== hashFile(bootstrap))
          throw new Error("The restored managed bootstrap changed");
        const allowed = new Set(["manifest.json", ...entries.map((entry) => entry.destination)]);
        if (bootstrap) allowed.add("bootstrap.json");
        if (registry) allowed.add("registry.json");
        for (const item of readdirSync(destination, { recursive: true, withFileTypes: true })) {
          const file = join(item.parentPath, item.name);
          if (
            item.isSymbolicLink() ||
            (!item.isDirectory() && (!item.isFile() || !allowed.has(relative(destination, file).replaceAll("\\", "/"))))
          )
            throw new Error(`Unexpected restored managed input: ${item.name}`);
        }
        for (const entry of entries) {
          signal.throwIfAborted();
          const [algorithm, digest] = entry.hash.split("-", 2);
          if ((algorithm !== "sha256" && algorithm !== "sha512") || !digest)
            throw new Error("Invalid managed integrity declaration");
          verifyManagedFile(ownedPath(destination, entry.destination), algorithm, digest, entry.destination);
        }
        if (registry) {
          const local = ownedPath(destination, "registry.json");
          if (!existsSync(local)) copyFileSync(registry, local, constants.COPYFILE_EXCL);
          if (hashFile(local) !== hashFile(registry)) throw new Error("The restored managed registry changed");
        }
        return;
      }
      await publish(
        async (stage) => {
          writeFileSync(join(stage, "manifest.json"), contents, { flag: "wx", mode: 0o644 });
          if (bootstrap) copyFileSync(bootstrap, join(stage, "bootstrap.json"), constants.COPYFILE_EXCL);
          if (registry) copyFileSync(registry, join(stage, "registry.json"), constants.COPYFILE_EXCL);
          await workQueue(entries, { capacity, signal }, async (entry) => {
            const target = ownedPath(stage, entry.destination);
            mkdirSync(dirname(target), { recursive: true });
            const separator = entry.hash.indexOf("-");
            await withArtifactResponse(
              entry.url,
              async (source) => {
                const digest = createHash(entry.hash.slice(0, separator));
                try {
                  await pipeline(
                    source,
                    new ByteLimit(artifactLimits.compressed, "managed dependency"),
                    new Transform({
                      transform(chunk: Buffer, _encoding, done) {
                        digest.update(chunk);
                        done(null, chunk);
                      },
                    }),
                    createWriteStream(target, { flags: "wx", mode: 0o644 }),
                    { signal },
                  );
                  if (digest.digest("base64") !== entry.hash.slice(separator + 1))
                    throw new AcquisitionRejected(
                      `${entry.destination}: managed dependency failed integrity verification`,
                    );
                } catch (error) {
                  rmSync(target, { force: true });
                  throw error;
                }
              },
              signal,
            );
          });
          signal.throwIfAborted();
          chmodSync(stage, 0o755);
        },
        { mode: "create" },
      );
    },
    { signal },
  );
  return destination;
}
