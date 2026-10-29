import { createHash } from "node:crypto";

/** Encode 96 digest bits in a fixed-width, case-independent filesystem component. */
export function compactDigest(value: string): string {
  const hex = createHash("sha256").update(value).digest("hex").slice(0, 24);
  return BigInt(`0x${hex}`).toString(36).padStart(19, "0");
}
