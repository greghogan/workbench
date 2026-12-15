import { lstatSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { userDirectory } from "../storage/storage.js";
import { checkoutRegistrationPath, readCheckoutIdentity } from "./checkout-identity.js";
import { projectRegistrySnapshot, type RegisteredProject } from "./project-registry.js";

const ciRetirementReceipt = (id: string) => join(userDirectory("state"), "ci-retired-checkouts", id + ".json");
const retirementContent = ({ path, id, updated }: RegisteredProject) =>
  JSON.stringify({ version: 1, path, id, updated, owner: "local-ci" }) + "\n";

/** Capture the existing registration while a verified CI recovery still owns the checkout. */
export function ciCheckoutRetirement(path: string): (() => void) | undefined {
  const entry = projectRegistrySnapshot().registeredAtPath(path);
  if (entry?.path !== path || !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return;
  const metadata = checkoutRegistrationPath(path);
  if (!metadata || readCheckoutIdentity(metadata) !== entry.id) return;
  const marker = ciRetirementReceipt(entry.id);
  const content = retirementContent(entry);
  return () => {
    if (!lstatSync(path, { throwIfNoEntry: false })) writeAtomic(marker, content, 0o600);
  };
}

export function recoveredCICheckout(entry: RegisteredProject): boolean {
  if (lstatSync(entry.path, { throwIfNoEntry: false })) return false;
  try {
    const receipt = readBoundedFile(ciRetirementReceipt(entry.id), 32768, "retired CI checkout").toString("utf8");
    return receipt === retirementContent(entry);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
