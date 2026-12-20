export function mavenArtifactPath(value: string): string {
  if (
    !/^[A-Za-z0-9_+.-]+(?:\/[A-Za-z0-9_+.-]+){3,}\.(?:pom|jar|klib|aar|module)$/.test(value) ||
    value.split("/").some((part) => part === "." || part === "..")
  )
    throw new Error(`Invalid Maven artifact path: ${value}`);
  return value;
}

export function mavenChecksums(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.trim().split(/\r?\n/).filter(Boolean)) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(line);
    if (!match?.[1] || !match[2]) throw new Error("Invalid Maven checksum entry");
    const path = mavenArtifactPath(match[2]);
    if (entries.has(path)) throw new Error(`Duplicate Maven checksum: ${path}`);
    entries.set(path, match[1]);
  }
  return entries;
}

/** Late inputs declared by a build tool must be present before an offline lifecycle starts. */
export function assertMavenAdditionalArtifacts(paths: readonly string[], checksums: ReadonlyMap<string, string>): void {
  for (const path of paths) {
    if (!checksums.has(path)) throw new Error(`Missing reviewed checksum for late Maven artifact: ${path}`);
  }
}
