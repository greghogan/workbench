import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { isRecord } from "../runtime/values.mjs";
import { userDirectory } from "../storage/storage.js";
import { withCacheLockSync } from "../storage/cache-lock.js";
import { publishManagedReceipt } from "../storage/managed-preparation.js";
import { imageReference } from "./container-references.js";
import { dockerQuery } from "./docker-query.js";
import { imageQuery as run } from "./image-process.js";
import { keptCacheAssets } from "../projects/project-registry.js";
import {
  managedProfileOwner,
  managedStorePin,
  type ManagedStorePin,
} from "../execution/environments/managed/managed-contract.mjs";
import {
  imageHash as hash,
  imageDigest,
  imageProfileLock,
  imageProfileMaintenanceLock,
  imageProfileReceipt,
  ImageExecution,
  imageProtection,
  localPreparedReference,
  type ImageProtection,
  type LocalImageReport,
} from "./image-contract.js";
interface DockerImage {
  Id: string;
  Size: number;
  RepoTags?: string[];
  Config: { Labels?: Record<string, string> };
}
interface ImageRecord {
  version: number;
  checkout: string;
  profile: string;
  reference: string;
  image: string;
  inputs: string;
  platform: string;
  verified?: string;
  assembled?: string;
  published?: string;
  verificationHost?: string;
  verificationMethod?: ImageExecution;
  storePin?: ManagedStorePin;
  priorStorePins?: StorePinEvidence[];
  claim?: "releasing" | "released";
}
interface StorePinEvidence {
  profile: string;
  platform: string;
  image: string;
  inputs: string;
  verified?: string;
  storePin: ManagedStorePin;
}
const profileName = /^[a-z][a-z0-9_-]*$/;
const profilePlatforms = ["linux-x64", "linux-arm64"];

/** GHCR uses this public repository annotation to associate images with their source repository. */
export function preparedImageSource(root: string): string | undefined {
  let remote: string;
  try {
    remote = run("git", ["-C", root, "remote", "get-url", "origin"]);
  } catch {
    return undefined;
  }
  const match = /^(?:git@github\.com:|https:\/\/github\.com\/)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
    remote,
  );
  return match ? `https://github.com/${match[1] ?? ""}/${match[2] ?? ""}` : undefined;
}
function catalogPath(value: Pick<ImageRecord, "checkout" | "reference">): string {
  return join(userDirectory("cache"), "prepared-images", hash(value.checkout), `${hash(value.reference)}.json`);
}

/** Adopt the tag for this checkout. Keep verification and manager roots independently of local tag ownership. */
export function recordPreparedImage(
  checkout: string,
  profile: string,
  reference: string,
  receipt: Pick<
    ImageRecord,
    | "image"
    | "inputs"
    | "platform"
    | "verified"
    | "published"
    | "assembled"
    | "verificationHost"
    | "verificationMethod"
    | "storePin"
  >,
): void {
  const record: ImageRecord = {
    version: 1,
    checkout,
    profile,
    reference,
    image: receipt.image,
    inputs: receipt.inputs,
    platform: receipt.platform,
    ...(receipt.assembled ? { assembled: receipt.assembled } : {}),
    ...(receipt.verified ? { verified: receipt.verified } : {}),
    ...(receipt.published ? { published: receipt.published } : {}),
    ...(receipt.verificationHost ? { verificationHost: receipt.verificationHost } : {}),
    ...(receipt.verificationMethod ? { verificationMethod: receipt.verificationMethod } : {}),
    ...(receipt.storePin ? { storePin: receipt.storePin } : {}),
  };
  const path = catalogPath(record);
  withCacheLockSync(path, () => {
    if (existsSync(path)) {
      const previous = readRecord(path);
      if (previous.profile === profile && previous.image === record.image && previous.inputs === record.inputs) {
        if (
          !record.verified &&
          previous.verified &&
          (!record.storePin || JSON.stringify(previous.storePin) === JSON.stringify(record.storePin))
        ) {
          if (previous.claim) {
            delete previous.claim;
            writeAtomic(path, JSON.stringify(previous, null, 2) + "\n", 0o600);
          }
          return;
        }
        if (!record.storePin && previous.storePin) record.storePin = previous.storePin;
      }
      const group = (pin: StorePinEvidence) =>
        `${pin.profile}/${pin.storePin.builder}/${pin.storePin.key}/${pin.inputs}`;
      const prior = new Map((previous.priorStorePins ?? []).map((pin) => [group(pin), pin]));
      if (previous.storePin) {
        const pin: StorePinEvidence = {
          profile: previous.profile,
          platform: previous.platform,
          image: previous.image,
          inputs: previous.inputs,
          storePin: previous.storePin,
          ...(previous.verified ? { verified: previous.verified } : {}),
        };
        prior.delete(group(pin));
        prior.set(group(pin), pin);
      }
      if (record.storePin) prior.delete(group({ ...record, storePin: record.storePin }));
      if (prior.size) record.priorStorePins = [...prior.values()];
    }
    const contents = JSON.stringify(record, null, 2) + "\n";
    if (record.storePin) publishManagedReceipt(path, contents);
    else writeAtomic(path, contents, 0o600);
  });
}
function readRecord(path: string): ImageRecord {
  const value = JSON.parse(readFileSync(path, "utf8")) as ImageRecord;
  if (
    value.version !== 1 ||
    (value.claim !== undefined && !["releasing", "released"].includes(value.claim)) ||
    typeof value.checkout !== "string" ||
    !isAbsolute(value.checkout) ||
    typeof value.profile !== "string" ||
    !profileName.test(value.profile) ||
    typeof value.reference !== "string" ||
    !(imageReference(value.reference) || localPreparedReference(value.reference)) ||
    !imageDigest.test(value.image) ||
    !/^[a-f0-9]{64}$/.test(value.inputs) ||
    !profilePlatforms.includes(value.platform) ||
    (value.verified !== undefined && typeof value.verified !== "string") ||
    (value.assembled !== undefined && typeof value.assembled !== "string") ||
    (value.verificationHost !== undefined && !profilePlatforms.includes(value.verificationHost)) ||
    (value.verificationMethod !== undefined && !Object.values(ImageExecution).includes(value.verificationMethod)) ||
    (value.verificationHost === undefined) !== (value.verificationMethod === undefined) ||
    (value.verificationMethod !== undefined &&
      (value.verificationMethod === ImageExecution.Native) !== (value.verificationHost === value.platform)) ||
    (!value.verified && !value.assembled) ||
    catalogPath(value) !== path
  )
    throw new Error(`${path}: invalid prepared image ownership`);
  if (value.storePin !== undefined) value.storePin = managedStorePin(value.storePin);
  if (value.priorStorePins !== undefined) {
    if (
      !Array.isArray(value.priorStorePins) ||
      value.priorStorePins.some(
        (pin: unknown) =>
          !isRecord(pin) ||
          typeof pin.profile !== "string" ||
          !profileName.test(pin.profile) ||
          typeof pin.platform !== "string" ||
          !profilePlatforms.includes(pin.platform) ||
          typeof pin.image !== "string" ||
          !imageDigest.test(pin.image) ||
          typeof pin.inputs !== "string" ||
          !/^[a-f0-9]{64}$/.test(pin.inputs) ||
          (pin.verified !== undefined &&
            (typeof pin.verified !== "string" || !Number.isFinite(Date.parse(pin.verified)))),
      )
    )
      throw new Error(`${path}: invalid prior store pin evidence`);
    value.priorStorePins = value.priorStorePins.map((pin) => ({ ...pin, storePin: managedStorePin(pin.storePin) }));
  }
  return value;
}

export function storePinForImage(
  checkout: string,
  profile: string,
  reference: string,
  image: string,
  inputs: string,
): ManagedStorePin | undefined {
  const path = catalogPath({ checkout, reference });
  if (!existsSync(path)) return undefined;
  const record = readRecord(path);
  if (record.profile === profile && record.image === image && record.inputs === inputs) return record.storePin;
  return record.priorStorePins
    ?.slice()
    .reverse()
    .find((pin) => pin.profile === profile && pin.image === image && pin.inputs === inputs)?.storePin;
}

export function preparedImageRecord(checkout: string, reference: string): ImageRecord | undefined {
  const path = catalogPath({ checkout, reference });
  if (existsSync(path)) return readRecord(path);
  return undefined;
}
/** Drop retired roots without discarding the image's verification or newer pin evidence. */
export function forgetPreparedStorePin(path: string, owner: string, inputs: string, pin: ManagedStorePin): void {
  withCacheLockSync(path, () => {
    if (!existsSync(path)) return;
    const record = readRecord(path);
    const identity = JSON.stringify(pin);
    const matches = (entry: Pick<ImageRecord, "profile" | "inputs" | "storePin">) =>
      managedProfileOwner(record.checkout, entry.profile) === owner &&
      entry.inputs === inputs &&
      JSON.stringify(entry.storePin) === identity;
    const current = matches(record);
    const previous = record.priorStorePins ?? [];
    const retained = previous.filter((entry) => !matches(entry));
    if (!current && retained.length === previous.length) return;
    if (current) delete record.storePin;
    if (retained.length) record.priorStorePins = retained;
    else delete record.priorStorePins;
    writeAtomic(path, JSON.stringify(record, null, 2) + "\n", 0o600);
  });
}

export function preparedImageEvidence(
  issues: string[],
  checkout?: string,
  reference?: string,
): { path: string; record: ImageRecord }[] {
  const base = join(userDirectory("cache"), "prepared-images");
  const result: { path: string; record: ImageRecord }[] = [];
  const children = (directory: string): string[] => {
    try {
      return readdirSync(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") issues.push(`${directory}: ${String(error)}`);
      return [];
    }
  };
  for (const owner of children(base).filter((name) => /^[a-f0-9]{64}$/.test(name))) {
    if (checkout && owner !== hash(checkout)) continue;
    try {
      const directory = ownedPath(base, owner);
      const files = reference
        ? [`${hash(reference)}.json`]
        : children(directory).filter((name) => /^[a-f0-9]{64}\.json$/.test(name));
      for (const file of files) {
        try {
          const path = ownedPath(directory, file);
          result.push({ path, record: readRecord(path) });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT")
            issues.push(`${join(directory, file)}: ${String(error)}`);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") issues.push(`${join(base, owner)}: ${String(error)}`);
    }
  }
  return result;
}

/** Called with the tag lock held, before Workbench changes the engine-wide tag. */
export function otherImageClaims(checkout: string, reference: string): ImageRecord[] {
  const issues: string[] = [];
  const evidence = preparedImageEvidence(issues, undefined, reference);
  if (issues.length) throw new Error(`Cannot verify image ownership: ${issues.join("; ")}`);
  const pending = evidence.filter(({ record }) => record.claim === "releasing");
  // Docker may have removed the tag before a crash prevented the ownership updates.
  if (pending.length && !run("docker", ["image", "ls", "--quiet", "--filter", `reference=${reference}`])) {
    for (const { path, record } of pending) {
      setImageClaim(path, "released");
      record.claim = "released";
    }
  }
  return evidence
    .map(({ record }) => record)
    .filter((record) => record.claim !== "released" && record.checkout !== checkout);
}

export function setImageClaim(path: string, claim: "releasing" | "released"): void {
  withCacheLockSync(path, () => {
    const record = readRecord(path);
    record.claim = claim;
    writeAtomic(path, JSON.stringify(record, null, 2) + "\n", 0o600);
  });
}

const listImageReferences = ["image", "ls", "--format", "{{.Repository}}:{{.Tag}}"];

function imageReferences(output: string): ReadonlySet<string> {
  return new Set(output.split("\n").filter(Boolean));
}

export function localImageReferences(): ReadonlySet<string> {
  return imageReferences(run("docker", listImageReferences));
}

/** Inspect recorded ownership. Docker protects all container references, including stopped containers. */
function* preparedImageInspection(
  checkout?: string,
  references?: ReadonlySet<string>,
  protections = true,
  inventory?: ReadonlySet<string>,
): Generator<string[], LocalImageReport, string> {
  const report: LocalImageReport = { location: "local", entries: [], issues: [] };
  const kept = protections ? keptCacheAssets() : new Set<string>();
  const evidence = preparedImageEvidence(report.issues, protections ? undefined : checkout).filter(
    ({ record }) => record.claim !== "released",
  );
  const ownersByTag = new Map<string, { checkout: string; profile: string; retained?: true }[]>();
  for (const { record, path } of evidence) {
    const owners = ownersByTag.get(record.reference) ?? [];
    owners.push({
      checkout: record.checkout,
      profile: record.profile,
      ...(kept.has(path) ? { retained: true as const } : {}),
    });
    ownersByTag.set(record.reference, owners);
  }
  const owned = evidence
    .filter(({ record }) => !checkout || record.checkout === checkout)
    .filter(({ record }) => !references || references.has(record.reference));
  if (!owned.length) return report;
  try {
    const listed = inventory ?? imageReferences(yield listImageReferences);
    const selected = owned.filter(({ record }) => listed.has(record.reference));
    const tags = [...new Set(selected.map(({ record }) => record.reference))];
    const images = new Map<string, DockerImage>();
    for (let offset = 0; offset < tags.length; offset += 100) {
      const batch = tags.slice(offset, offset + 100);
      const inspected = JSON.parse(yield ["image", "inspect", ...batch]) as DockerImage[];
      if (inspected.length !== batch.length) throw new Error("Docker returned an incomplete image inventory");
      batch.forEach((tag, index) => {
        const image = inspected[index];
        if (!image || !Number.isSafeInteger(image.Size) || image.Size < 0)
          throw new Error(`Docker returned an incomplete image or size for ${tag}`);
        images.set(tag, image);
      });
    }
    const attached = new Map<string, boolean>();
    for (const { path, record } of selected) {
      const image = images.get(record.reference);
      if (!image) throw new Error(`Docker returned no image for ${record.reference}`);
      const lock = imageProfileLock(record.checkout, record.profile, record.platform.slice("linux-".length));
      const owners = ownersByTag.get(record.reference) ?? [];
      const otherTags = (image.RepoTags ?? [])
        .filter((tag) => tag !== record.reference && tag !== "<none>:<none>")
        .sort();
      let reason: ImageProtection | undefined;
      if (image.Id !== record.image || image.Config.Labels?.["org.workbench.inputs"] !== record.inputs)
        reason = "changed";
      else if (kept.has(path)) reason = "retained";
      else if (checkout && owners.length > 1) reason = "shared";
      else if (protections) {
        if (!attached.has(record.image))
          attached.set(record.image, Boolean(yield ["ps", "--all", "--quiet", "--filter", `ancestor=${record.image}`]));
        reason = attached.get(record.image)
          ? "attached"
          : existsSync(`${lock}.lock`) ||
              existsSync(`${imageProfileMaintenanceLock(record.checkout, record.profile)}.lock`)
            ? "locked"
            : undefined;
      }
      report.entries.push({
        key: hash(path),
        checkout: record.checkout,
        profile: record.profile,
        reference: record.reference,
        image: record.image,
        bytes: image.Size,
        lock,
        identity: hash(JSON.stringify(record)),
        catalog: path,
        ...(owners.length > 1 ? { owners } : {}),
        ...(otherTags.length ? { otherTags } : {}),
        receipt: imageProfileReceipt(record.checkout, record.profile, record.platform.slice("linux-".length)),
        platform: record.platform,
        inputs: record.inputs,
        ...(record.assembled ? { assembled: record.assembled } : {}),
        ...(record.verified ? { verified: record.verified } : {}),
        ...(record.verificationHost ? { verificationHost: record.verificationHost } : {}),
        ...(record.verificationMethod ? { verificationMethod: record.verificationMethod } : {}),
        ...imageProtection(reason),
      });
    }
    const protectedTags = new Map(
      report.entries.filter((entry) => entry.blockedReason).map((entry) => [entry.reference, entry.blockedReason]),
    );
    for (const entry of report.entries) {
      if (!entry.blockedReason) Object.assign(entry, imageProtection(protectedTags.get(entry.reference)));
    }
  } catch (error) {
    report.issues.push(error instanceof Error ? error.message : String(error));
  }
  return report;
}

export function inspectPreparedImages(...args: Parameters<typeof preparedImageInspection>): LocalImageReport {
  const inspection = preparedImageInspection(...args);
  for (let step = inspection.next(); ;) {
    if (step.done) return step.value;
    try {
      step = inspection.next(run("docker", step.value));
    } catch (error) {
      step = inspection.throw(error);
    }
  }
}

export async function inspectPreparedImagesAsync(
  signal: AbortSignal,
  ...args: Parameters<typeof preparedImageInspection>
): Promise<LocalImageReport> {
  signal.throwIfAborted();
  const inspection = preparedImageInspection(...args);
  for (let step = inspection.next(); ;) {
    if (step.done) return step.value;
    try {
      step = inspection.next(await dockerQuery(step.value, signal));
    } catch (error) {
      signal.throwIfAborted();
      step = inspection.throw(error);
    }
  }
}
