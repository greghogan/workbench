import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { imageAcceptanceReceipt } from "../../artifacts/image-contract.js";
import { offlineReceiptPath, qualificationPolicy, readPreparedReceipt } from "../../artifacts/offline-inputs.js";
import { offlineProfile } from "../../artifacts/offline-profiles.js";
import { findDockerImage } from "../../artifacts/image-transfer-archive.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { digest, workerRoot } from "./worker-store.js";

interface Selection {
  profile: string;
  architecture: string;
  inputs: string;
}
type Receipt = ReturnType<typeof readPreparedReceipt>;

// A recipe survives disposable checkout paths. Qualification belongs to this
// engine and verifier, never to the shared block store or the sending host.
function proof({ profile, architecture, inputs }: Selection) {
  return join(workerRoot(), "qualified", digest(JSON.stringify([profile, architecture, inputs])) + ".json");
}
export function saveQualification(selection: Selection, receipt: Receipt) {
  const path = proof(selection);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeAtomic(path, JSON.stringify(receipt) + "\n", 0o600);
}
export async function qualifiedImage(anchor: string, selection: Selection, workspace?: string, expected?: string) {
  const { profile, architecture, inputs } = selection;
  const path = offlineReceiptPath(anchor, profile, architecture);
  if (existsSync(imageAcceptanceReceipt(path))) return;
  for (const candidate of [path, proof(selection)]) {
    if (!existsSync(candidate)) continue;
    let receipt;
    try {
      receipt = readPreparedReceipt(candidate, profile, inputs, architecture);
    } catch {
      continue;
    }
    if (expected && receipt.image !== expected) continue;
    if (workspace && receipt.qualification !== qualificationPolicy(workspace, offlineProfile(workspace, profile)))
      continue;
    if (await findDockerImage([receipt.image], new AbortController().signal)) return receipt;
  }
  return;
}
