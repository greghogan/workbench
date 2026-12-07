import { createHash } from "node:crypto";
import { regularTree } from "../runtime/tree-inventory.js";
import { hashFileAsync } from "../runtime/file-reads.js";

/** External distributions live outside the snapshot's Git tree; bind their actual frozen bytes too. */
export async function frozenDistributionTree(directory: string, signal?: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const { path, name, file } of regularTree(directory, signal)) {
    const key = "/" + name;
    hash.update(
      JSON.stringify(
        file ? [key, file.mode & 0o111, await hashFileAsync(path, signal, file.size)] : [key, "directory"],
      ),
    );
  }
  return hash.digest("hex");
}

/** Artifact identity is independent of the source-specific evidence that it can check this tree. */
export interface VerificationProof {
  version: 1;
  key: string;
}
export function verificationProof(input: {
  image: string;
  trees: { path: string; tree: string }[];
  verifier: string[];
  environment: Record<string, unknown>;
  container: Record<string, unknown>;
}): VerificationProof {
  return { version: 1, key: createHash("sha256").update(JSON.stringify(input)).digest("hex") };
}
export function sameVerification(
  saved: VerificationProof | undefined,
  current: VerificationProof | undefined,
): boolean {
  return current !== undefined && saved?.version === 1 && /^[a-f0-9]{64}$/.test(saved.key) && saved.key === current.key;
}
