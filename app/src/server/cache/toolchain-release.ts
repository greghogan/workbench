import type { PinUpstream } from "../../core/toolchains/pin-upstream.js";

export function toolchainRelease(
  tool: string,
  lookup: PinUpstream,
): { label: string; description: string; url?: string } {
  if ("release" in lookup) {
    const { version, checkedAt, url } = lookup.release;
    const stale = lookup.status === "stale";
    return {
      label: stale ? `${version} (cached)` : version,
      description: `Last successful lookup on ${checkedAt.slice(0, 10)}`,
      url,
    };
  }
  if (tool === "llvm-runtime" || tool === "llvm-xml-runtime")
    return {
      label: "Runtime dependency",
      description: "Workbench selects this Linux package for the pinned LLVM toolchain.",
    };
  if (lookup.status === "no-releases")
    return { label: "No releases", description: "This repository has no published releases." };
  if (lookup.status === "unsupported") return { label: "—", description: "No upstream release source is configured." };
  if ("rateLimited" in lookup)
    return {
      label: "Rate limited",
      description: "The upstream service has reached its request quota. Workbench will retry later.",
    };
  return { label: "Unavailable", description: "Workbench has no successful lookup for this release source." };
}
