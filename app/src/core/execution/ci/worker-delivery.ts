import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { dirname, join } from "node:path";
import { imageReference } from "../../artifacts/container-references.js";
import { imageDigest } from "../../artifacts/image-contract.js";
import { receivePreparedExport } from "../../artifacts/image-transfer.js";
import { publishOfflineProfile, verifyOfflineProfile } from "../../artifacts/offline-profiles.js";
import { hasPublisherSigningPolicy, publisherSigningPolicy } from "../../artifacts/publisher-signatures.mts";
import { signAndPublishOciImage } from "../../artifacts/signed-oci-image.js";
import { withCacheLock } from "../../storage/cache-lock.js";
import { withTransferSpace } from "../../artifacts/transfer-space.js";
import { record, string } from "../../runtime/values.mjs";
import { installContainerTools } from "../../toolchains/native/native-tools.js";
import { fields, type Worker } from "./ci-routing.js";
import { getContent, type Channel } from "./worker-channel.js";
import { findImage, imageFiles, imageSelection, readImage, restoreImage } from "./worker-inputs.js";
import type { WorkerTask } from "./worker-job.js";
import { contentID, digest, WorkerStore, workerRoot, workerStorePath } from "./worker-store.js";

export function parsePublication(value: unknown) {
  if (value === undefined) return;
  const data = fields(value, ["reference", "replace", "manifest"], "publication");
  const reference = string(data.reference, "Missing publication destination");
  if (!imageReference(reference)) throw new Error("Select an explicit registry/repository:tag");
  const replace = data.replace;
  if (replace !== undefined && (typeof replace !== "string" || !imageDigest.test(replace)))
    throw new Error("Invalid expected registry digest");
  return { reference, manifest: contentID(data.manifest), ...(replace !== undefined ? { replace } : {}) };
}

export function assertPublicationAllowed(
  publication: { reference: string } | undefined,
  registries: readonly string[],
) {
  if (
    !publication ||
    !imageReference(publication.reference) ||
    !registries.includes(publication.reference.slice(0, publication.reference.lastIndexOf(":")))
  )
    throw new Error("Worker publication requires an authorized registry repository");
}

export async function deliverImage(
  workspace: string,
  job: WorkerTask,
  images: WorkerStore,
  registries: readonly string[],
  anchor: string,
) {
  const profile = string(job.profile, "Missing worker image profile");
  const architecture = job.platform.slice(6);
  const selection = imageSelection(workspace, profile, architecture);
  if (job.inputs !== selection.inputs) throw new Error("Worker recipe differs from requested inputs");
  const image = findImage(images, selection);
  if (!image) throw new Error("Verified worker image missing; prepare the profile on this worker");
  if (job.operation === "export" && job.expectedManifest !== image.manifest)
    throw new Error("Worker image changed before export");
  const proof = job.publication;
  if (job.operation === "publish") {
    assertPublicationAllowed(proof, registries);
    if (proof?.manifest !== image.manifest) throw new Error("Worker image changed before publication");
  }
  const signed = hasPublisherSigningPolicy(workspace);
  if (proof) {
    if (
      signed !== hasPublisherSigningPolicy(anchor) ||
      (signed && !isDeepStrictEqual(publisherSigningPolicy(workspace), publisherSigningPolicy(anchor)))
    )
      throw new Error("Publisher trust differs from the authorized worker checkout");
    if (proof.replace && !signed) throw new Error("--replace requires a publisher signing policy");
  }
  await installContainerTools(workspace);
  const receipt = await restoreImage(workspace, images, image);
  const evidence = { ...image, verified: receipt.verified, imageID: receipt.image };
  if (job.operation === "export") return evidence;
  if (!proof || job.operation !== "publish") throw new Error("Missing publication selection");
  // A warm engine receipt may belong to a different scratch checkout. Qualify
  // the exact immutable ID against this snapshot before invoking the local publisher.
  await verifyOfflineProfile(workspace, profile, receipt.image, architecture);
  const published = signed
    ? await signAndPublishOciImage(workspace, profile, architecture, proof.reference, proof.replace)
    : await publishOfflineProfile(workspace, profile, proof.reference, architecture);
  return { ...evidence, published };
}

export function deliveryEvidence(task: WorkerTask, value: unknown) {
  const image = readImage(value);
  const result = record(value, "Missing worker verification");
  const verified = string(result.verified, "Missing verification time");
  const imageID = string(result.imageID, "Missing verified image ID");
  if (
    image.inputs !== task.inputs ||
    image.profile !== task.profile ||
    "linux-" + image.architecture !== task.platform ||
    !Number.isFinite(Date.parse(verified)) ||
    !imageDigest.test(imageID)
  )
    throw new Error("Stale worker delivery evidence");
  if (task.operation === "export") {
    if (task.expectedManifest !== image.manifest) throw new Error("Worker returned a different export");
    return { ...image, verified, imageID };
  }
  const publication = task.publication;
  const published = string(result.published, "Missing registry confirmation");
  const separator = published.lastIndexOf("@");
  if (
    !publication ||
    separator < 1 ||
    publication.manifest !== image.manifest ||
    published.slice(0, separator) !== publication.reference.slice(0, publication.reference.lastIndexOf(":")) ||
    !imageDigest.test(published.slice(separator + 1))
  )
    throw new Error("Worker publication differs from the requested destination or image");
  return { ...image, verified, imageID, published };
}

export async function receiveDelivery(
  root: string,
  host: Worker,
  link: Channel,
  task: WorkerTask,
  value: unknown,
  destination?: string,
) {
  const image = deliveryEvidence(task, value);
  if ("published" in image) {
    assertPublicationAllowed(task.publication, host.registries);
    writeDiagnosticText("Published and verified " + image.published);
    return image;
  }
  if (!destination || task.operation !== "export") throw new Error("Missing export destination");
  mkdirSync(destination, { recursive: true });
  const parent = realpathSync(destination);
  // Keep resumable blocks request-private and outside the prepared-image inventory.
  const stage = new WorkerStore(
    join(workerRoot(), "projects", digest(realpathSync(root)), "exports", contentID(task.id)),
  );
  mkdirSync(dirname(stage.directory), { recursive: true, mode: 0o700 });
  const delivery = await withCacheLock(stage.directory + ".transfer", async () => {
    const exported = await stage.use(async () => {
      if (image.metadata.bytes > 4096) throw new Error("Oversized worker manifest");
      const files = imageFiles(image);
      if (!host.sharedCache) await getContent(link, stage, files);
      const source = host.sharedCache ? new WorkerStore(workerStorePath("", host.sharedCache)) : stage;
      const metadata = Buffer.concat(image.metadata.blocks.map((id) => source.read(id)));
      if (metadata.length !== image.metadata.bytes || digest(metadata) !== image.manifest)
        throw new Error("Incomplete worker metadata");
      const fields = record(JSON.parse(metadata.toString()), "Missing worker image manifest");
      if (fields.bytes !== image.archive.bytes || fields.image !== image.imageID)
        throw new Error("Export differs from the qualified worker image");
      return withTransferSpace(parent, image.archive.bytes, "Exporting the verified worker image", () =>
        receivePreparedExport(
          image.profile,
          image.architecture,
          image.inputs,
          { metadata, archive: source.blocks(image.archive) },
          image.manifest,
          parent,
        ),
      );
    });
    rmSync(stage.directory, { recursive: true, force: true });
    return exported;
  });
  writeDiagnosticText("Export " + delivery.directory + "\nManifest SHA-256 " + delivery.manifestSha256);
  return { ...image, delivery };
}
