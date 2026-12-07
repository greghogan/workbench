import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { userDirectory } from "../storage/storage.js";
import type { RegistryManagement } from "./registry-management.js";

export const imageHash = (value: string) => createHash("sha256").update(value).digest("hex");
export const imageDigest = /^sha256:[a-f0-9]{64}$/;
export { imageOperationLabel } from "../execution/environments/managed/managed-contract.mjs";
export const imageTagLockDirectory = () => join(userDirectory("cache"), "prepared-images", "tag-locks");
/** Checkout/profile locks protect receipts. A Docker tag can also be shared by unrelated checkouts. */
export function imageTagLock(reference: string): string {
  return join(imageTagLockDirectory(), imageHash(reference));
}
export enum ImageExecution {
  Native = "native",
  Binfmt = "binfmt",
}
export const RegistryAvailability = {
  Available: "available",
  Missing: "missing",
  Unavailable: "unavailable",
  NotConfigured: "not configured",
} as const;
export type RegistryAvailability = (typeof RegistryAvailability)[keyof typeof RegistryAvailability];
export const ImagePreparation = {
  Prepared: "prepared",
  Assembled: "assembled; unverified",
  Missing: "not prepared",
} as const;
export type ImagePreparation = (typeof ImagePreparation)[keyof typeof ImagePreparation];
export interface OfflineImageState {
  profile: string;
  publication?: { codec: "zstd" | "gzip"; level: number };
  reference: string;
  local: ImagePreparation;
  registry: RegistryAvailability;
  detail?: string;
  local_issues?: string[];
  verificationHost?: string;
  verificationMethod?: ImageExecution;
}
export function imageProfileMaintenanceLock(root: string, profile: string): string {
  return join(userDirectory("cache"), "offline-profiles", imageHash(root), `${profile}.json`);
}
export function imageProfileLock(root: string, profile: string, architecture: string = process.arch): string {
  if (!["x64", "arm64"].includes(architecture)) throw new Error("Image architecture must be x64 or arm64");
  return join(dirname(imageProfileMaintenanceLock(root, profile)), `${profile}.${architecture}.operation`);
}
/** Receipt locations remain independent of operation locks and maintenance coordination. */
export function imageProfileReceipt(root: string, profile: string, architecture: string = process.arch): string {
  if (!["x64", "arm64"].includes(architecture)) throw new Error("Image architecture must be x64 or arm64");
  const lock = imageProfileMaintenanceLock(root, profile);
  return architecture === process.arch ? lock : join(dirname(lock), `${profile}.${architecture}.json`);
}
export const imageAcceptanceReceipt = (receipt: string): string => `${receipt}.accepting`;
export function parsePreparedTag(tag: string) {
  const match = /^linux-(x64|arm64)-([a-f0-9]{64})$/.exec(tag);
  return match ? { architecture: match[1] ?? "", inputs: match[2] ?? "" } : undefined;
}
export function preparedImageTag(architecture: string, inputs: string): string {
  const tag = `linux-${architecture}-${inputs}`;
  if (!parsePreparedTag(tag)) throw new Error("Invalid prepared image identity");
  return tag;
}
export function imageDisplayTag(reference: string): string {
  const tag = reference.slice(reference.lastIndexOf(":") + 1);
  const parsed = parsePreparedTag(tag);
  return parsed ? `linux-${parsed.architecture}-${parsed.inputs.slice(0, 12)}` : tag;
}
export function localPreparedReference(reference: string): boolean {
  const separator = reference.indexOf(":");
  return (
    /^workbench-(prepared|candidate)-[a-f0-9]{24}$/.test(reference.slice(0, separator)) &&
    parsePreparedTag(reference.slice(separator + 1)) !== undefined
  );
}
const protectionMessages = {
  changed: "image no longer matches its verification receipt",
  attached: "referenced by a Docker container",
  shared: "also owned by another checkout; select the tag across all owning checkouts",
  locked: "active or recovery-required preparation lock",
  unrelatedTags: "version also has tags outside Workbench's prepared-image namespace",
  retained: "explicitly retained",
} as const;
export type ImageProtection = keyof typeof protectionMessages;
export function imageProtection(reason?: ImageProtection) {
  return reason ? { blockedReason: reason, blockedBy: protectionMessages[reason] } : {};
}
interface ImageEntry {
  key: string;
  checkout: string;
  profile: string;
  reference: string;
  image: string;
  bytes: number;
  lock: string;
  identity: string;
  blockedReason?: ImageProtection;
  blockedBy?: string;
}
export interface LocalImageEntry extends ImageEntry {
  owners?: { checkout: string; profile: string; retained?: true }[];
  otherTags?: string[];
  catalog: string;
  receipt: string;
  verificationHost?: string;
  verificationMethod?: ImageExecution;
  verified?: string;
  assembled?: string;
  platform?: string;
  inputs?: string;
}
export interface RegistryImageEntry extends ImageEntry {
  profiles: string[];
  management: RegistryManagement;
  endpoint: string;
  tags: string[];
  created: string;
}
export interface LocalImageReport {
  location: "local";
  entries: LocalImageEntry[];
  issues: string[];
}
export interface RegistryImageReport {
  location: "registry";
  entries: RegistryImageEntry[];
  issues: string[];
}
export type PreparedImageEntry = LocalImageEntry | RegistryImageEntry;
export type PreparedImageReport = LocalImageReport | RegistryImageReport;
/** Count a single image once across its aliases. Different images can still share layers. */
export function logicalImageBytes(entries: readonly PreparedImageEntry[]): number {
  return [...new Map(entries.map((entry) => [entry.image, entry.bytes])).values()].reduce(
    (sum, bytes) => sum + bytes,
    0,
  );
}
export function imageCheckoutHolders(entry: LocalImageEntry): string[] {
  return (entry.owners ?? [{ checkout: entry.checkout, profile: entry.profile }]).map(
    (owner) => `${owner.checkout} (${owner.profile})${"retained" in owner ? " · explicitly retained" : ""}`,
  );
}
export function imageHolders(entry: LocalImageEntry): string[] {
  return [...imageCheckoutHolders(entry), ...(entry.otherTags ?? [])];
}
/** Several checkouts can own receipts for the same local Docker tag. */
export function imageRemovalCount(report: PreparedImageReport | undefined): number {
  if (!report) return 0;
  return report.location === "local"
    ? new Set(report.entries.map((entry) => entry.reference)).size
    : report.entries.length;
}
export function filterPreparedImages<T extends PreparedImageReport>(
  report: T,
  predicate: (entry: PreparedImageEntry) => boolean,
): T {
  return { ...report, entries: report.entries.filter(predicate) };
}
