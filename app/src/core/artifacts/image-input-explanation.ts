import { readBoundedFile } from "../runtime/file-reads.js";
import { isRecord, isStringArray } from "../runtime/values.mjs";
import { imageDigest, imageHash } from "./image-contract.js";
import type { offlineInputManifest } from "./offline-profiles.js";

type InputManifest = ReturnType<typeof offlineInputManifest>;
type InputFile = InputManifest["files"][number];

export function inputManifestDigest(manifest: object): string {
  return imageHash(JSON.stringify(manifest));
}

/** The active receipt keeps at most one recipe per target, with paths and digests rather than file contents. */
export function retainedInputManifest(manifest: InputManifest): InputManifest | null {
  return Buffer.byteLength(JSON.stringify(manifest)) <= 256 * 1024 ? manifest : null;
}

type SettingValue = string | number | boolean | null | string[];
interface InputChange {
  kind: "file" | "setting";
  name: string;
  change: "added" | "removed" | "changed" | "reordered";
  detail?: "executable mode" | "contents and executable mode";
  before?: SettingValue;
  after?: SettingValue;
}

function inputFiles(value: unknown): value is InputFile[] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry: unknown) =>
        Array.isArray(entry) &&
        entry.length === 3 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        /^[a-f0-9]{64}$/.test(entry[1]) &&
        typeof entry[2] === "number",
    )
  );
}

function simpleValue(value: unknown): value is SettingValue {
  return (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    isStringArray(value)
  );
}

function namedEntries(name: string, value: unknown): Map<string, unknown> | undefined {
  const entries = new Map<string, unknown>();
  if (value === undefined) return entries;
  if (!Array.isArray(value)) return undefined;
  for (const entry of value as unknown[]) {
    if (!isRecord(entry)) return undefined;
    const key =
      name === "native.toolchains"
        ? entry.name
        : typeof entry.language === "string" && typeof entry.path === "string"
          ? `${entry.language}@${entry.path}`
          : undefined;
    if (typeof key !== "string" || entries.has(key)) return undefined;
    entries.set(key, entry);
  }
  return entries;
}

function changedSettings(before: unknown, after: unknown, name: string, changes: InputChange[]): void {
  if (name === "native.toolchains" || name === "native.roots") {
    const previous = namedEntries(name, before),
      current = namedEntries(name, after);
    if (previous && current) {
      for (const key of new Set([...previous.keys(), ...current.keys()]))
        changedSettings(previous.get(key), current.get(key), `${name}[${key}]`, changes);
      const oldOrder = [...previous.keys()].filter((key) => current.has(key));
      const newOrder = [...current.keys()].filter((key) => previous.has(key));
      if (oldOrder.some((key, index) => key !== newOrder[index]))
        changes.push({ kind: "setting", name, change: "reordered", before: oldOrder, after: newOrder });
      return;
    }
  }
  if (isRecord(before) && isRecord(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
      changedSettings(before[key], after[key], name ? `${name}.${key}` : key, changes);
  } else if (JSON.stringify(before) !== JSON.stringify(after)) {
    changes.push({
      kind: "setting",
      name,
      change: before === undefined ? "added" : after === undefined ? "removed" : "changed",
      ...(simpleValue(before) ? { before } : {}),
      ...(simpleValue(after) ? { after } : {}),
    });
  }
}

function compareFiles(before: InputFile[], after: InputFile[]): InputChange[] {
  const previous = new Map(before.map((entry) => [entry[0], entry]));
  const changes: InputChange[] = [];
  for (const [name, digest, mode] of after) {
    const prior = previous.get(name);
    previous.delete(name);
    if (!prior) changes.push({ kind: "file", name, change: "added" });
    else if (prior[1] !== digest || prior[2] !== mode)
      changes.push({
        kind: "file",
        name,
        change: "changed",
        ...(prior[2] !== mode
          ? { detail: prior[1] === digest ? "executable mode" : "contents and executable mode" }
          : {}),
      });
  }
  for (const name of previous.keys()) changes.push({ kind: "file", name, change: "removed" });
  return changes;
}

export interface ImageInputExplanation {
  profile: string;
  platform: string;
  currentInputs: string;
  reference: string;
  status: "unavailable" | "unchanged" | "changed";
  baseline?: { inputs: string; image: string; verified: string };
  reason?: string;
  changes?: InputChange[];
}

/** Inspect the last successful verification even when the current recipe no longer matches its digest. */
export function explainImageInputs(
  path: string,
  profile: string,
  manifest: InputManifest,
  currentInputs: string,
  reference: string,
): ImageInputExplanation {
  const identity = { profile, platform: manifest.platform, currentInputs, reference };
  let receipt: unknown;
  try {
    receipt = JSON.parse(readBoundedFile(path, 4 * 1024 * 1024, "image verification receipt").toString("utf8"));
  } catch (error) {
    const missing = isRecord(error) && error.code === "ENOENT";
    return {
      ...identity,
      status: "unavailable",
      reason: missing
        ? "No local verification receipt for this target."
        : "Cannot read the local verification receipt.",
    };
  }
  if (
    !isRecord(receipt) ||
    receipt.version !== 1 ||
    receipt.profile !== profile ||
    receipt.platform !== manifest.platform ||
    typeof receipt.inputs !== "string" ||
    !/^[a-f0-9]{64}$/.test(receipt.inputs) ||
    typeof receipt.image !== "string" ||
    !imageDigest.test(receipt.image) ||
    typeof receipt.verified !== "string" ||
    !Number.isFinite(Date.parse(receipt.verified))
  )
    return {
      ...identity,
      status: "unavailable",
      reason: "The local receipt does not identify a verified image for this target.",
    };
  const baseline = { inputs: receipt.inputs, image: receipt.image, verified: receipt.verified };
  if (currentInputs === baseline.inputs) return { ...identity, baseline, status: "unchanged", changes: [] };
  const changed = { ...identity, baseline, status: "changed" as const };
  if (receipt.inputManifest === undefined)
    return { ...changed, reason: "The previous verification recorded only the recipe digest." };
  if (receipt.inputManifest === null)
    return { ...changed, reason: "The previous recipe exceeded the input-detail storage limit." };
  if (
    !isRecord(receipt.inputManifest) ||
    !inputFiles(receipt.inputManifest.files) ||
    inputManifestDigest(receipt.inputManifest) !== baseline.inputs
  )
    return { ...changed, reason: "The saved input details cannot be verified against the previous recipe digest." };
  const { files: previous, ...before } = receipt.inputManifest;
  const { files: current, ...after } = manifest;
  const changes = compareFiles(previous, current);
  changedSettings(before, after, "", changes);
  return changes.length
    ? { ...changed, changes }
    : { ...changed, reason: "The recipe encoding changed without changing its recorded fields." };
}
