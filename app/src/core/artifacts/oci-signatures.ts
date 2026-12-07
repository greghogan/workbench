import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureOwnedChild, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { InvalidInput } from "../runtime/input-errors.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, records } from "../runtime/values.mjs";
import { canonicalJson, type ComponentIdentity } from "./component-manifests.js";
import { imageDigest } from "./image-contract.js";
import {
  hasPublisherSigningPolicy,
  publisherSigningPolicy,
  verifyPublisherFiles,
  withPublisherVerification,
  type SignedFile,
} from "./publisher-signatures.mts";
import { distributionRoot } from "../projects/project-context.js";
import { toolDirectory } from "../toolchains/native/native-assets.js";
import { installAsset, type ToolAsset } from "../toolchains/tool-downloads.js";
import { withToolCacheUseAsync } from "../toolchains/tool-cache-lock.js";
import { toolRequirement } from "../toolchains/tool-requirements.js";
import { ownedPath } from "../runtime/paths.js";
import { exactVersion } from "../toolchains/toolchains.js";

export const imageProofName = "image-digest.json";
export const imageProofArtifactType = "application/vnd.workbench.oci-digest.v1";
export const imageSignatureLimit = 64 * 1024;

export class ImageSignatureError extends InvalidInput {
  constructor(
    readonly kind: "missing" | "invalid",
    message: string,
    options?: ErrorOptions,
    readonly repairable = kind === "missing",
  ) {
    super(message, options);
  }
}

/** Authenticate registry content before handing its digest to Docker for verification and execution. */
export async function verifyPublishedImage(
  root: string,
  reference: string,
  identity: ComponentIdentity,
  signal: AbortSignal,
) {
  await withPublishedImageVerification(root, signal, (verify) => verify(reference, identity));
}

export function withPublishedImageVerification<T>(
  root: string,
  signal: AbortSignal,
  action: (verify: (reference: string, identity: ComponentIdentity) => Promise<void>) => Promise<T>,
): Promise<T> {
  if (!hasPublisherSigningPolicy(root)) return action(() => Promise.resolve());
  return withRegistryImageProof(root, signal, (prove) =>
    action(async (reference, identity) => {
      await prove(reference, identity);
    }),
  );
}

export function imageEnvelope(identity: ComponentIdentity, digest: string) {
  if (!imageDigest.test(digest)) throw new InvalidInput("Invalid OCI platform manifest digest");
  return canonicalJson({ schema_version: 1, ...identity, digest });
}

export function orasInstallation(distribution: string) {
  const source = "scripts/oras/assets.json";
  const pin = JSON.parse(readBoundedFile(join(distribution, source), 8192, "ORAS asset catalog").toString()) as {
    version: unknown;
    platforms: Partial<Record<string, ToolAsset>>;
  };
  const tool = { name: "oras", version: exactVersion(pin.version, source), source };
  const asset = pin.platforms[`${process.platform}-${process.arch}`];
  if (!asset?.signature)
    throw new InvalidInput(`No authenticated ORAS release for ${process.platform}-${process.arch}`);
  asset.signature.keys = readBoundedFile(
    ownedPath(distribution, asset.signature.keys),
    65_536,
    "ORAS release key",
  ).toString();
  return { tool, asset, directory: toolDirectory(tool, asset) };
}

interface RunOras {
  command(cwd: string, args: string[]): Promise<string>;
  blob(cwd: string, reference: string, maximum: number): Promise<Buffer>;
}

class RegistryProofTransportError extends Error {}

export function withOras<T>(root: string, signal: AbortSignal, action: (run: RunOras) => Promise<T>) {
  const { tool, asset, directory } = orasInstallation(distributionRoot(root));
  const executable = join(directory, process.platform === "win32" ? "oras.exe" : "oras");
  return withToolCacheUseAsync(async () => {
    await installAsset(directory, asset);
    return action({
      async command(cwd, args) {
        signal.throwIfAborted();
        const outcome = await captureOwnedChild(executable, args, { cwd, env: process.env, signal });
        const failure = processFailure("Transfer OCI artifact with ORAS", outcome, outcome);
        if (failure) throw new RegistryProofTransportError(failure.message, { cause: failure });
        return outcome.stdout.trim();
      },
      async blob(cwd, reference, maximum) {
        const limit = new AbortController();
        const chunks: Buffer[] = [];
        let size = 0;
        let diagnostic = "";
        const outcome = await runOwnedChild(executable, ["blob", "fetch", "--no-tty", "--output", "-", reference], {
          cwd,
          env: process.env,
          signal: AbortSignal.any([signal, limit.signal]),
          output(stdout, stderr) {
            stdout.on("data", (chunk: Buffer) => {
              size += chunk.length;
              if (size > maximum) limit.abort(new InvalidInput("OCI signature blob exceeds its declared size"));
              else chunks.push(chunk);
            });
            stderr.on("data", (chunk: Buffer) => {
              if (diagnostic.length < 4096) diagnostic = (diagnostic + chunk.toString()).slice(0, 4096);
            });
          },
        });
        signal.throwIfAborted();
        limit.signal.throwIfAborted();
        const failure = processFailure("Fetch OCI signature blob", outcome, { stderr: diagnostic });
        if (failure) throw new RegistryProofTransportError(failure.message, { cause: failure });
        return Buffer.concat(chunks);
      },
    });
  }, [toolRequirement(tool, directory)]);
}

type ProveRegistryImage = (
  reference: string,
  identity: ComponentIdentity,
) => Promise<{ contents: Buffer; signature: Buffer }>;

/** Share ORAS and the publisher certificate across all proofs in one registry operation. */
export async function withRegistryImageProof<T>(
  root: string,
  signal: AbortSignal,
  action: (prove: ProveRegistryImage, oras: RunOras) => Promise<T>,
) {
  const policy = publisherSigningPolicy(root);
  const scratch = await mkdtemp(join(tmpdir(), "workbench-oci-proof-"));
  try {
    const inspect = (oras: RunOras) =>
      withPublisherVerification(policy, signal, (verify) =>
        action(
          (reference, identity) =>
            discoverRegistryImageProof(reference, identity, scratch, signal, oras, (file) => verify("release", [file])),
          oras,
        ),
      );
    return await withOras(root, signal, inspect);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export function registryImageProof(root: string, reference: string, identity: ComponentIdentity, signal: AbortSignal) {
  return withRegistryImageProof(root, signal, (prove) => prove(reference, identity));
}

export async function discoverRegistryImageProof(
  reference: string,
  identity: ComponentIdentity,
  scratch: string,
  signal: AbortSignal,
  oras: RunOras,
  verify: (file: SignedFile) => Promise<void>,
) {
  const separator = reference.lastIndexOf("@");
  const repository = reference.slice(0, separator);
  const digest = reference.slice(separator + 1);
  if (separator < 1 || !imageDigest.test(digest)) throw new InvalidInput("A signed image needs a registry digest");
  const discovery = record(
    JSON.parse(
      await oras.command(scratch, [
        "discover",
        "--artifact-type",
        imageProofArtifactType,
        "--format",
        "json",
        "--depth",
        "1",
        reference,
      ]),
    ),
    "Invalid OCI signature discovery output",
  );
  const signatures = records(discovery.referrers, "Invalid OCI signature referrers");
  if (!signatures.length) throw new ImageSignatureError("missing", "Published OCI image requires a release signature");
  const limit = 32;
  if (signatures.length > limit) throw new ImageSignatureError("invalid", "Too many OCI release signatures");
  if (
    signatures.some((row) => typeof row.digest !== "string" || !imageDigest.test(row.digest)) ||
    new Set(signatures.map((row) => row.digest)).size !== signatures.length
  )
    throw new ImageSignatureError("invalid", "Invalid OCI signature inventory");
  const expected = Buffer.from(imageEnvelope(identity, digest));
  let rejection: unknown;
  let transportFailure: RegistryProofTransportError | undefined;
  for (const referrer of signatures) {
    const directory = await mkdtemp(join(scratch, "proof-"));
    try {
      const artifact = repository + "@" + String(referrer.digest);
      const manifest = record(
        JSON.parse(await oras.command(directory, ["manifest", "fetch", artifact])),
        "Invalid OCI signature manifest",
      );
      const subject = record(manifest.subject, "Missing OCI signature subject");
      const layers = records(manifest.layers, "Invalid OCI signature files");
      if (manifest.artifactType !== imageProofArtifactType || subject.digest !== digest || layers.length !== 2)
        throw new InvalidInput("OCI signature attachment does not describe the requested image");
      const file = join(directory, imageProofName);
      const signature = join(directory, imageProofName + ".sig");
      const fetch = async (mediaType: string, maximum: number, output: string) => {
        const layer = layers.find((candidate) => candidate.mediaType === mediaType);
        if (
          !layer ||
          typeof layer.digest !== "string" ||
          !imageDigest.test(layer.digest) ||
          typeof layer.size !== "number" ||
          !Number.isSafeInteger(layer.size) ||
          layer.size < 1 ||
          layer.size > maximum
        )
          throw new InvalidInput("OCI signature attachment has an invalid file descriptor");
        const bytes = await oras.blob(directory, repository + "@" + layer.digest, layer.size);
        if (
          bytes.length !== layer.size ||
          "sha256:" + createHash("sha256").update(bytes).digest("hex") !== layer.digest
        )
          throw new InvalidInput("OCI signature attachment differs from its descriptor");
        await writeFile(output, bytes, { flag: "wx", mode: 0o600 });
        return bytes;
      };
      const contents = await fetch("application/json", expected.length, file);
      const bytes = await fetch("application/pgp-signature", imageSignatureLimit, signature);
      if (!contents.equals(expected))
        throw new InvalidInput("Registry signature belongs to a different image or profile");
      await verify({ file, signature });
      return { contents: expected, signature: bytes };
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof RegistryProofTransportError) transportFailure = error;
      else rejection = error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
  if (transportFailure) throw transportFailure;
  if (signatures.length === limit)
    throw new ImageSignatureError(
      "invalid",
      "OCI signature inventory is full. Inspect existing proofs before publication.",
      { cause: rejection },
    );
  throw new ImageSignatureError(
    "invalid",
    "No valid publisher signature for the selected OCI image",
    {
      cause: rejection,
    },
    true,
  );
}

export async function verifyImageProof(root: string, directory: string, scratch: string, signal: AbortSignal) {
  const policy = publisherSigningPolicy(root);
  const file = join(scratch, imageProofName);
  const signature = file + ".sig";
  const bytes = readBoundedFile(join(directory, imageProofName), 8192, "signed image identity");
  await writeFile(file, bytes, { flag: "wx", mode: 0o600 });
  await writeFile(
    signature,
    readBoundedFile(join(directory, imageProofName + ".sig"), imageSignatureLimit, "image digest signature"),
    {
      flag: "wx",
      mode: 0o600,
    },
  );
  await verifyPublisherFiles(policy, "release", [{ file, signature }], signal);
  return { bytes, policy };
}
