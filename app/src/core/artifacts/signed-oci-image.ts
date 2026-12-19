import { checkTransferSpace } from "./transfer-space.js";
import { withTransferProgress } from "./artifact-transfer-progress.js";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { artifactSourceRevision } from "./artifact-files.js";
import { captureOwnedChild, withProcessCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { componentIndexName, readSignedComponentIndex, type ComponentIdentity } from "./component-manifests.js";
import { imageTagLock, parsePreparedTag } from "./image-contract.js";
import {
  inspectOciLayout,
  appendOciMetadataLayer,
  stageOciLayout,
  streamDockerArchive,
  writeOciArchive,
  type StagedOciLayout,
} from "./oci-archive-layout.js";
import { importOciComponents, signOciComponents } from "./oci-image-components.js";
import { stageOciCache } from "./oci-host-inputs.js";
import {
  offlineInputs,
  offlineProfile,
  preparedOfflineProfile,
  qualifyOfflineProfileImage,
  verifyOfflineProfile,
} from "./offline-profiles.js";
import { findDockerImage } from "./image-transfer-archive.js";
import { imageReference } from "./container-references.js";
import { checkPublisherKeys, publisherSigningPolicy, verifyPublisherFiles } from "./publisher-signatures.mts";

import { registryImageDigest } from "./registry-images.js";
import {
  imageEnvelope,
  imageSignatureLimit,
  ImageSignatureError,
  imageProofName as proof,
  imageProofArtifactType as artifactType,
  withRegistryImageProof,
  verifyImageProof,
} from "./oci-signatures.js";
const compressions = new Map([
  ["none", "image.oci.tar"],
  ["gzip", "image.oci.tar.gz"],
  ["bzip2", "image.oci.tar.bz2"],
  ["zstd", "image.oci.tar.zst"],
]);

/** All operations own a private layout and a single signal through verification and publication. */
async function withImageScratch<T>(
  parent: string,
  prefix: string,
  run: (scratch: ReturnType<typeof createOwnedScratch>, signal: AbortSignal) => Promise<T>,
) {
  return withProcessCancellation(async (signal) => {
    const scratch = createOwnedScratch(parent, prefix);
    try {
      return await run(scratch, signal);
    } finally {
      scratch.release();
    }
  });
}

export function isSignedOciImage(source: string) {
  return existsSync(join(source, proof));
}

function selection(root: string, name: string, architecture: string) {
  const profile = offlineProfile(root, name);
  if (process.platform !== "linux" || !["x64", "arm64"].includes(architecture))
    throw new InvalidInput("Signed OCI images require a supported Linux target");
  const identity: ComponentIdentity = {
    kind: profile.offline.kind ?? "development",
    profile: name,
    inputs: offlineInputs(root, profile, architecture),
    target: `linux-${architecture}`,
  };
  return { identity, profile };
}

async function verifiedExport(
  root: string,
  directory: string,
  identity: ComponentIdentity,
  scratch: string,
  signal: AbortSignal,
) {
  const { bytes, policy } = await verifyImageProof(root, directory, scratch, signal);
  const archives = (await readdir(directory)).filter((name) => [...compressions.values()].includes(name));
  if (archives.length !== 1 || !archives[0]) throw new InvalidInput("Expected one signed OCI TAR");
  const archive = join(directory, archives[0]);
  const layout = await withTransferProgress("verify signed image", undefined, () =>
    stageOciLayout(archive, join(scratch, "image-layout"), signal),
  );
  if (!bytes.equals(Buffer.from(imageEnvelope(identity, layout.digest))))
    throw new InvalidInput("OCI archive differs from the signed image identity");
  return { layout, policy };
}

async function writeSignedExports(
  root: string,
  identity: ComponentIdentity,
  layout: StagedOciLayout,
  signed: Buffer,
  signature: Buffer,
  destination: string,
  names: readonly string[],
  scratch: string,
  signal: AbortSignal,
) {
  const deliveries = [];
  for (const name of names) {
    const key = createHash("sha256").update(signed).update(name).digest("hex");
    const directory = join(destination, `signed-image-${key}`);
    await withCacheLock(directory, async () => {
      if (existsSync(directory)) {
        const retry = join(scratch, "retry");
        await mkdir(retry, { mode: 0o700 });
        try {
          const verified = await verifiedExport(root, directory, identity, retry, signal);
          if (verified.layout.digest !== layout.digest || !existsSync(join(directory, name)))
            throw new InvalidInput("The existing signed image export differs");
        } finally {
          await rm(retry, { recursive: true, force: true });
        }
        return;
      }
      const deliver = join(scratch, "delivery");
      await mkdir(deliver, { mode: 0o700 });
      if (name.endsWith(".tar"))
        checkTransferSpace(
          deliver,
          [...layout.blobs.values()].reduce((sum, bytes) => sum + bytes, 0),
          "Writing the signed OCI archive",
        );
      await withTransferProgress("write signed image", undefined, () =>
        writeOciArchive(layout, join(deliver, name), join(scratch, "encoded"), signal),
      );
      await writeFile(join(deliver, proof), signed, { flag: "wx", mode: 0o600 });
      await writeFile(join(deliver, proof + ".sig"), signature, { flag: "wx", mode: 0o600 });
      await rename(deliver, directory);
    });
    deliveries.push({ directory, archive: name, imageDigest: layout.digest });
  }
  return deliveries;
}

export async function exportPublishedOciImage(
  root: string,
  name: string,
  architecture: string,
  reference: string,
  directory: string,
  formats: readonly string[],
) {
  const { identity } = selection(root, name, architecture);
  const destination = resolve(directory);
  const names = archiveNames(formats);
  await mkdir(destination, { recursive: true });
  return withImageScratch(destination, ".workbench-signed-oci", async (scratch, signal) => {
    const published = await registryImageDigest(reference, signal);
    if (!published) throw new InvalidInput("The OCI image is not published");
    const { contents, signature } = await withRegistryImageProof(root, signal, async (prove, oras) => {
      const signed = await prove(published, identity);
      await oras.command(scratch.directory, ["cp", "--no-tty", "--to-oci-layout", published, "image-layout:image"]);
      return signed;
    });
    const layout = await inspectOciLayout(join(scratch.directory, "image-layout"), signal);
    if (!contents.equals(Buffer.from(imageEnvelope(identity, layout.digest))))
      throw new InvalidInput("Registry returned a different OCI platform image");
    return await writeSignedExports(
      root,
      identity,
      layout,
      contents,
      signature,
      destination,
      names,
      scratch.directory,
      signal,
    );
  });
}

function archiveNames(formats: readonly string[]) {
  return [...new Set(formats)].map((format) => {
    const archive = compressions.get(format);
    if (!archive) throw new InvalidInput("Unsupported signed OCI export compression");
    return archive;
  });
}

export async function exportSignedOciImage(
  root: string,
  name: string,
  architecture: string,
  directory: string,
  formats: readonly string[],
) {
  const names = archiveNames(formats);
  const destination = resolve(directory);
  await mkdir(destination, { recursive: true });
  return withImageScratch(destination, ".workbench-signed-oci", async (scratch, signal) => {
    const { identity, layout, signed, signature } = await prepareSignedImage(root, name, architecture, scratch, signal);
    return await writeSignedExports(
      root,
      identity,
      layout,
      signed,
      signature,
      destination,
      names,
      scratch.directory,
      signal,
    );
  });
}

/** Embed the signed inventory and qualify the final image before signing its immutable platform digest. */
async function prepareSignedImage(
  root: string,
  name: string,
  architecture: string,
  scratch: ReturnType<typeof createOwnedScratch>,
  signal: AbortSignal,
) {
  const { identity, profile } = selection(root, name, architecture);
  const policy = publisherSigningPolicy(root);
  const original = preparedOfflineProfile(root, profile, architecture);
  const revision = artifactSourceRevision(root);
  if (!revision) throw new InvalidInput("Sign a prepared image from a clean source revision");
  const signer = await checkPublisherKeys(
    policy,
    profile.builder === "native" ? ["release", "toolchain"] : ["release"],
    signal,
  );
  const originalLayout = join(scratch.directory, "image-layout");
  const pristine = await withTransferProgress("save image for signing", undefined, () =>
    stageDockerImage(original.image, originalLayout, scratch, signal),
  );
  if (!ociDockerIdentities(pristine).includes(original.image))
    throw new InvalidInput("Prepared image changed during export");
  let image = original.image;
  let layout = pristine;
  if (profile.builder === "native") {
    const payload = join(scratch.directory, "original-payload");
    const metadata = join(scratch.directory, "metadata");
    const parents = await signOciComponents(
      root,
      profile,
      identity,
      revision,
      pristine,
      payload,
      metadata,
      signer,
      signal,
    );
    await rm(payload, { recursive: true });
    layout = await appendOciMetadataLayer(pristine, originalLayout, metadata, parents, signal);
    await rm(metadata, { recursive: true });
    image = await loadVerifiedLayout(layout, scratch, signal);
  }
  await qualifyOfflineProfileImage(root, name, architecture, image, identity.inputs);
  if (
    !ociDockerIdentities(layout).includes(image) ||
    offlineInputs(root, profile, architecture) !== identity.inputs ||
    artifactSourceRevision(root) !== revision
  )
    throw new InvalidInput("Signed image or profile changed during qualification");
  const file = join(scratch.directory, proof);
  const signed = imageEnvelope(identity, layout.digest);
  await writeFile(file, signed, { flag: "wx", mode: 0o600 });
  await signer.sign("release", file, file + ".sig", signal);
  await verifyPublisherFiles(policy, "release", [{ file, signature: file + ".sig" }], signal);
  const signature = readBoundedFile(file + ".sig", imageSignatureLimit, "image digest signature");
  return { identity, layout, signed: Buffer.from(signed), signature };
}

function ociDockerIdentities(layout: StagedOciLayout): string[] {
  return [layout.digest, layout.configDigest];
}

async function loadVerifiedLayout(
  layout: StagedOciLayout,
  scratch: ReturnType<typeof createOwnedScratch>,
  signal: AbortSignal,
) {
  const outcome = await withTransferProgress("load signed image", undefined, () =>
    captureOwnedChild("docker", ["image", "load"], {
      cwd: scratch.directory,
      env: process.env,
      owner: scratch.owner,
      signal,
      input: streamDockerArchive(layout, signal),
    }),
  );
  const failure = processFailure("Load verified OCI image", outcome, outcome);
  if (failure) throw failure;
  const loaded = await findDockerImage(ociDockerIdentities(layout), signal);
  if (!loaded) throw new InvalidInput("Docker did not load the authenticated OCI image");
  return loaded;
}

/** Retain only the verified blobs from Docker's uncompressed stream. */
async function stageDockerImage(
  image: string,
  directory: string,
  scratch: ReturnType<typeof createOwnedScratch>,
  signal: AbortSignal,
) {
  const parser = new AbortController();
  const active = AbortSignal.any([signal, parser.signal]);
  let parsed: Promise<StagedOciLayout> | undefined;
  const outcome = await runOwnedChild("docker", ["image", "save", image], {
    env: process.env,
    cwd: process.cwd(),
    signal: active,
    owner: scratch.owner,
    output(stdout, stderr) {
      parsed = stageOciLayout(stdout, directory, active);
      void parsed.catch((error: unknown) => {
        parser.abort(error);
      });
      stderr.pipe(process.stderr, { end: false });
    },
  });
  signal.throwIfAborted();
  const failure = processFailure("Save OCI image", outcome);
  if (failure && !parser.signal.aborted) {
    await parsed?.catch(() => undefined);
    throw failure;
  }
  if (!parsed) throw new InvalidInput("Docker did not produce an OCI image");
  return parsed;
}

export async function installSignedOciImage(
  root: string,
  name: string,
  architecture: string,
  directory: string,
  selected?: readonly string[],
  list = false,
) {
  const { identity, profile } = selection(root, name, architecture);
  if (profile.builder !== "native" || process.arch !== architecture)
    throw new InvalidInput("OCI host import needs a native image and a compatible Linux host");
  return withImageScratch(userDirectory("cache"), ".workbench-install-oci", async (scratch, signal) => {
    const { layout, policy } = await verifiedExport(root, directory, identity, scratch.directory, signal);
    if (layout.config.os !== "linux" || layout.config.architecture !== (architecture === "x64" ? "amd64" : "arm64"))
      throw new InvalidInput("Signed OCI image targets a different platform");
    if (list) {
      const metadata = join(scratch.directory, "signed-components");
      await stageOciCache(layout, metadata, [componentIndexName, componentIndexName + ".sig"], signal);
      return [...(await readSignedComponentIndex(metadata, identity, policy, signal)).keys()];
    }
    return await importOciComponents(root, profile, identity, layout, scratch.directory, policy, signal, selected);
  });
}

export async function loadSignedOciImage(root: string, name: string, architecture: string, directory: string) {
  const { identity, profile } = selection(root, name, architecture);
  return withImageScratch(userDirectory("cache"), ".workbench-load-oci", async (scratch, signal) => {
    const { layout } = await verifiedExport(root, directory, identity, scratch.directory, signal);
    if (layout.config.os !== "linux" || layout.config.architecture !== (architecture === "x64" ? "amd64" : "arm64"))
      throw new InvalidInput("Signed OCI image targets a different platform");
    await verifyOfflineProfile(root, name, layout.configDigest, architecture, {
      inputs: identity.inputs,
      load: () => loadVerifiedLayout(layout, scratch, signal),
    });
    return preparedOfflineProfile(root, profile, architecture);
  });
}

export async function publishSignedOciImage(
  root: string,
  name: string,
  architecture: string,
  directory: string,
  reference: string,
  existingDigest?: string,
) {
  const { identity } = selection(root, name, architecture);
  return withImageScratch(userDirectory("cache"), ".workbench-publish-oci", async (scratch, signal) => {
    if (existingDigest !== undefined) {
      const { bytes } = await verifyImageProof(root, directory, scratch.directory, signal);
      if (!bytes.equals(Buffer.from(imageEnvelope(identity, existingDigest))))
        throw new InvalidInput("The signature does not match the selected image digest");
      return await publishImageProof(root, reference, identity, existingDigest, scratch.directory, signal);
    }
    const { layout } = await verifiedExport(root, directory, identity, scratch.directory, signal);
    return await publishImageProof(root, reference, identity, layout.digest, scratch.directory, signal, layout);
  });
}

export async function confirmImageAttachment(
  signal: AbortSignal,
  attach: () => Promise<unknown>,
  verify: () => Promise<unknown>,
) {
  signal.throwIfAborted();
  try {
    await attach();
  } catch (error) {
    signal.throwIfAborted();
    try {
      await verify();
    } catch (cause) {
      signal.throwIfAborted();
      throw new AggregateError(
        [error, cause],
        "Could not confirm the OCI proof after attachment. Inspect the registry before retrying.",
        { cause },
      );
    }
    return;
  }
  signal.throwIfAborted();
  await verify();
}

export async function confirmRegistryWrite(
  signal: AbortSignal,
  write: () => Promise<unknown>,
  reference: string,
  digest: string,
  inspect = registryImageDigest,
) {
  try {
    signal.throwIfAborted();
    await write();
  } catch (error) {
    signal.throwIfAborted();
    try {
      if ((await inspect(reference, signal)) === digest) return;
    } catch (cause) {
      signal.throwIfAborted();
      throw new AggregateError([error, cause], "Could not confirm image publication", { cause });
    }
    throw error;
  }
}
async function publishImageProof(
  root: string,
  reference: string,
  identity: ComponentIdentity,
  manifestDigest: string,
  scratch: string,
  signal: AbortSignal,
  layout?: StagedOciLayout,
) {
  if (!imageReference(reference)) throw new InvalidInput("Publication requires an explicit registry image tag");
  const separator = reference.lastIndexOf(":");
  const digest = reference.slice(0, separator) + "@" + manifestDigest;

  return withCacheLock(
    imageTagLock(reference),
    () =>
      withRegistryImageProof(root, signal, async (prove, oras) => {
        const previous = await registryImageDigest(reference, signal);
        if (previous !== digest) {
          if (previous && parsePreparedTag(reference.slice(separator + 1)))
            throw new InvalidInput(
              "Prepared image tag already points at another digest; publish a proof for the existing image or explicitly remove the old tag",
            );
          if (!layout) throw new InvalidInput("The registry tag does not point at the signed image digest");
          await confirmRegistryWrite(
            signal,
            () =>
              oras.command(scratch, ["cp", "--no-tty", "--from-oci-layout", "image-layout@" + manifestDigest, digest]),
            digest,
            digest,
          );
        }

        try {
          await prove(digest, identity);
        } catch (error) {
          if (!(error instanceof ImageSignatureError && error.repairable)) throw error;
          if ((await registryImageDigest(reference, signal)) !== previous)
            throw new InvalidInput("Registry tag changed before attaching the proof");
          // ORAS may have completed the write even when the response was lost.
          // Read back the immutable subject, never retry the attachment blindly.
          await confirmImageAttachment(
            signal,
            () =>
              oras.command(scratch, [
                "attach",
                "--no-tty",
                "--artifact-type",
                artifactType,
                digest,
                proof + ":application/json",
                proof + ".sig:application/pgp-signature",
              ]),
            () => prove(digest, identity),
          );
        }

        if ((await registryImageDigest(reference, signal)) !== previous)
          throw new InvalidInput("Registry tag changed during publication");
        if (previous !== digest) {
          await confirmRegistryWrite(
            signal,
            () => oras.command(scratch, ["tag", digest, reference.slice(separator + 1)]),
            reference,
            digest,
          );
          if ((await registryImageDigest(reference, signal)) !== digest)
            throw new InvalidInput("Published OCI reference differs from the signed digest");
        }
        return digest;
      }),
    undefined,
    signal,
  );
}

/** Keep the verified layout in staging for direct registry publication. */
export async function signAndPublishOciImage(root: string, name: string, architecture: string, reference: string) {
  return withImageScratch(userDirectory("cache"), ".workbench-signed-publication", async (scratch, signal) => {
    if (!imageReference(reference)) throw new InvalidInput("Publication requires an explicit registry image tag");
    if (parsePreparedTag(reference.slice(reference.lastIndexOf(":") + 1))) {
      const { identity } = selection(root, name, architecture);
      const existing = await registryImageDigest(reference, signal);
      if (existing) {
        try {
          await withRegistryImageProof(root, signal, (prove) => prove(existing, identity));
          if ((await registryImageDigest(reference, signal)) !== existing)
            throw new InvalidInput("Registry tag changed during publication");
          return existing;
        } catch (error) {
          if (!(error instanceof ImageSignatureError && error.repairable)) throw error;
          // If local preparation reproduces these exact bytes, publication can repair their proof.
        }
      }
    }
    const { identity, layout } = await prepareSignedImage(root, name, architecture, scratch, signal);
    return await publishImageProof(root, reference, identity, layout.digest, scratch.directory, signal, layout);
  });
}
