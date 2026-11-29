import { existsSync } from "node:fs";
import { mkdir, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { userDirectory } from "../storage/storage.js";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record } from "../runtime/values.mjs";
import { gitRevision } from "../git/refs.js";
import { imageDigest, imageHash } from "./image-contract.js";
import { dockerQuery } from "./docker-query.js";
import { inspectOciLayout, stageOciLayout, writeOciArchive } from "./oci-archive-layout.js";
import { stageOciHostInputs } from "./oci-host-inputs.js";
import {
  offlineInputManifest,
  offlineInputs,
  offlineProfile,
  preparedOfflineProfile,
  withOfflineProfileLock,
} from "./offline-profiles.js";
import { publisherSigningPolicy, signPublisherFile, verifyPublisherFiles } from "./publisher-signatures.mts";
import { InvalidInput } from "../runtime/input-errors.js";
import { withCacheLock } from "../storage/cache-lock.js";

type NativeKind = "toolchain" | "development";
const manifestFile = "host-import.json";
const signatureFile = manifestFile + ".sig";
const sizeLimit = 64 * 1024 ** 2;
const payloadNames = {
  none: "image.oci.tar",
  gzip: "image.oci.tar.gz",
  bzip2: "image.oci.tar.bz2",
  zstd: "image.oci.tar.zst",
};

// RFC 8785 orders object properties by UTF-16 code units and preserves array order.
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const contents = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(contents)
        .sort()
        .filter((key) => contents[key] !== undefined)
        .map((key) => canonicalJson(key) + ":" + canonicalJson(contents[key]))
        .join(",") +
      "}"
    );
  }
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") {
    if (typeof value === "number" && !Number.isFinite(value))
      throw new InvalidInput("OCI host-import metadata contains a non-finite number");
    if (typeof value === "string" && /[\uD800-\uDFFF]/u.test(value))
      throw new InvalidInput("OCI host-import metadata contains invalid Unicode");
    return JSON.stringify(value);
  }
  throw new InvalidInput("OCI host-import metadata is not JSON-compatible");
}

function targetArchitecture(architecture: string) {
  return architecture === "x64" ? "amd64" : architecture;
}

function hostPlatform(config: Record<string, unknown>, architecture: string) {
  if (config.os !== "linux" || config.architecture !== targetArchitecture(architecture))
    throw new InvalidInput("OCI image does not match the host-import target");
}

export function isOciHostImport(source: string): boolean {
  return existsSync(join(source, manifestFile));
}

async function authenticatedManifest(root: string, directory: string, scratch: string, signal: AbortSignal) {
  const file = join(scratch, manifestFile);
  const signature = join(scratch, signatureFile);
  const bytes = readBoundedFile(join(directory, manifestFile), sizeLimit, "host-import manifest");
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  await writeFile(signature, readBoundedFile(join(directory, signatureFile), 64 * 1024, "host-import signature"), {
    flag: "wx",
    mode: 0o600,
  });
  await verifyPublisherFiles(publisherSigningPolicy(root), "toolchain", [{ file, signature }], signal);
  const manifest = record(JSON.parse(bytes.toString("utf8")) as unknown, "Invalid OCI host-import manifest");
  if (
    !bytes.equals(Buffer.from(canonicalJson(manifest))) ||
    manifest.version !== 1 ||
    typeof manifest.imageDigest !== "string" ||
    !imageDigest.test(manifest.imageDigest)
  )
    throw new InvalidInput("Invalid canonical OCI host-import manifest");
  return { manifest, imageDigest: manifest.imageDigest, bytes };
}

export async function exportOciHostImport(
  root: string,
  profileName: string,
  architecture: string,
  destination: string,
  compressions: readonly string[],
  registryReference?: string,
) {
  const profile = offlineProfile(root, profileName);
  if (profile.builder !== "native") throw new InvalidInput("Host import requires a native image profile");
  const policy = publisherSigningPolicy(root);
  const modes = compressions.map((compression) => {
    const name = Object.hasOwn(payloadNames, compression)
      ? payloadNames[compression as keyof typeof payloadNames]
      : undefined;
    if (!name) throw new InvalidInput("Unsupported OCI export compression");
    return name;
  });
  const cancellation = processCancellation();
  try {
    await mkdir(destination, { recursive: true });
    const parent = await realpath(destination);
    const scratch = createOwnedScratch(parent, ".workbench-oci-host-export");
    try {
      const signal = cancellation.signal;
      const source = join(scratch.directory, "docker.tar");
      const { receipt, kind, revision, provenance } = await withOfflineProfileLock(
        root,
        profileName,
        architecture,
        async () => {
          const receipt = preparedOfflineProfile(root, profile, architecture);
          const kind = profile.offline.kind ?? ("development" as const);
          const revision = gitRevision(root, "HEAD");
          const provenance = offlineInputManifest(root, profile, architecture);
          if (!revision || receipt.inputs !== imageHash(JSON.stringify(provenance)))
            throw new InvalidInput("OCI host import needs verified source and recipe inputs");
          if (!registryReference)
            await dockerQuery(["image", "save", "--output", source, receipt.image], signal, scratch.owner);
          return { receipt, kind, revision, provenance };
        },
      );
      const layoutPath = join(scratch.directory, "layout");
      const layout = registryReference
        ? await (async () => {
            const outcome = await captureOwnedChild(
              "oras",
              [
                "cp",
                "--no-tty",
                "--platform",
                `linux/${targetArchitecture(architecture)}`,
                "--to-oci-layout",
                registryReference,
                "layout:host-import",
              ],
              { cwd: scratch.directory, env: process.env, signal, owner: scratch.owner },
            );
            const failure = processFailure(
              "Copy the OCI manifest and blobs from the registry with ORAS",
              outcome,
              outcome,
            );
            if (failure) throw failure;
            return inspectOciLayout(layoutPath, signal);
          })()
        : await stageOciLayout(source, layoutPath, signal);
      if (!registryReference) await rm(source);
      if (layout.configDigest !== receipt.image) throw new InvalidInput("OCI archive differs from the verified image");
      hostPlatform(layout.config, architecture);
      const files = await stageOciHostInputs(layout, join(scratch.directory, "inputs"), kind, signal);
      const bytes = Buffer.from(
        canonicalJson({
          version: 1,
          imageDigest: layout.digest,
          target: `linux-${architecture}`,
          kind,
          revision,
          inputs: receipt.inputs,
          provenance,
          verified: receipt.verified,
          files,
        }),
      );
      if (bytes.length > sizeLimit) throw new InvalidInput("OCI host-import manifest exceeds its size limit");
      const manifest = join(scratch.directory, manifestFile);
      const signature = join(scratch.directory, signatureFile);
      const manifestDigest = imageHash(bytes.toString("utf8"));
      let proof: Buffer | undefined;
      const deliveries = [];
      for (const archive of modes) {
        const directory = join(parent, `host-import-${imageHash(JSON.stringify([manifestDigest, archive]))}`);
        await withCacheLock(directory, async () => {
          if (existsSync(directory)) {
            const retry = join(scratch.directory, "retry");
            await mkdir(retry, { mode: 0o700 });
            try {
              const { imageDigest, bytes: existing } = await authenticatedManifest(root, directory, retry, signal);
              if (!existing.equals(bytes)) throw new InvalidInput(`OCI host-import export differs at ${directory}`);
              const retained = await stageOciLayout(join(directory, archive), join(retry, "layout"), signal);
              if (retained.digest !== imageDigest)
                throw new InvalidInput(`OCI host-import export differs at ${directory}`);
            } finally {
              await rm(retry, { recursive: true, force: true });
            }
            return;
          }
          if (!proof) {
            await writeFile(manifest, bytes, { flag: "wx", mode: 0o600 });
            await signPublisherFile(policy, "toolchain", manifest, signature, signal);
            await verifyPublisherFiles(policy, "toolchain", [{ file: manifest, signature }], signal);
            proof = readBoundedFile(signature, 64 * 1024, "host-import signature");
          }
          const stage = join(scratch.directory, "payload");
          await mkdir(stage, { mode: 0o700 });
          await writeOciArchive(layout, join(stage, archive), join(scratch.directory, "encoded"), signal);
          await writeFile(join(stage, manifestFile), bytes, { flag: "wx", mode: 0o600 });
          await writeFile(join(stage, signatureFile), proof, { flag: "wx", mode: 0o600 });
          await rename(stage, directory);
        });
        deliveries.push({ directory, archive, imageDigest: layout.digest });
      }
      return deliveries;
    } finally {
      scratch.release();
    }
  } finally {
    cancellation.close();
  }
}

export async function withOciHostInputs<T>(
  root: string,
  source: string,
  profileName: string,
  architecture: string,
  kind: NativeKind,
  consume: (cache: string) => Promise<T>,
) {
  const profile = offlineProfile(root, profileName);
  if (profile.builder !== "native") throw new InvalidInput("Host import requires a native archive profile");
  const cancellation = processCancellation();
  const scratch = createOwnedScratch(userDirectory("cache"), ".workbench-oci-host-import");
  try {
    const signal = cancellation.signal;
    const directory = await realpath(resolve(source));
    const { manifest, imageDigest: expectedImage } = await authenticatedManifest(
      root,
      directory,
      scratch.directory,
      signal,
    );
    if (
      manifest.target !== `linux-${architecture}` ||
      manifest.kind !== kind ||
      manifest.inputs !== offlineInputs(root, profile, architecture)
    )
      throw new InvalidInput("Signed OCI host-import inputs do not match the selected native profile");
    const archives = (await readdir(directory)).filter((name) =>
      Object.values(payloadNames).some((value) => value === name),
    );
    if (archives.length !== 1 || !archives[0]) throw new InvalidInput("Expected one signed OCI payload");
    const layout = await stageOciLayout(join(directory, archives[0]), join(scratch.directory, "layout"), signal);
    if (layout.digest !== expectedImage) throw new InvalidInput("OCI archive differs from the signed image digest");
    hostPlatform(layout.config, architecture);
    const cache = join(scratch.directory, "inputs");
    const files = await stageOciHostInputs(layout, cache, kind, signal);
    if (canonicalJson(files) !== canonicalJson(manifest.files))
      throw new InvalidInput("OCI native toolchain inputs differ from the signed inventory");
    return await consume(cache);
  } finally {
    try {
      scratch.release();
    } finally {
      cancellation.close();
    }
  }
}

export async function publishOciHostImport(root: string, source: string, repository: string) {
  const cancellation = processCancellation();
  const scratch = createOwnedScratch(userDirectory("cache"), ".workbench-oci-host-referrer");
  try {
    const { imageDigest: subject } = await authenticatedManifest(
      root,
      resolve(source),
      scratch.directory,
      cancellation.signal,
    );
    const outcome = await captureOwnedChild(
      "oras",
      [
        "attach",
        "--artifact-type",
        "application/vnd.workbench.host-import.v1",
        `${repository}@${subject}`,
        `${manifestFile}:application/json`,
        `${signatureFile}:application/pgp-signature`,
      ],
      { cwd: scratch.directory, env: process.env, signal: cancellation.signal, owner: scratch.owner },
    );
    const failure = processFailure("Attach signed OCI host-import manifest with ORAS", outcome, outcome);
    if (failure) throw failure;
  } finally {
    try {
      scratch.release();
    } finally {
      cancellation.close();
    }
  }
}
