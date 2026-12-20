import { SaxesParser } from "saxes";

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

/** Gradle can accept several hashes per artifact. The pinned Workbench input must be one of them. */
export function assertGradleChecksums(text: string, checksums: ReadonlyMap<string, string>): void {
  const xml = new SaxesParser({ xmlns: true });
  const names: string[] = [];
  let component = "";
  let artifact: { path: string; hashes: string[] } | undefined;
  xml.on("doctype", () => {
    throw new Error("Gradle verification metadata does not accept document types");
  });
  xml.on("opentag", (tag) => {
    const attribute = (name: string) => tag.attributes[name]?.value;
    names.push(tag.local);
    switch (names.join("/")) {
      case "verification-metadata/components/component": {
        const group = attribute("group");
        const name = attribute("name");
        const version = attribute("version");
        if (!group || !name || !version) throw new Error("Gradle verification metadata requires a complete component");
        component = [group.replaceAll(".", "/"), name, version].join("/");
        break;
      }
      case "verification-metadata/components/component/artifact": {
        const name = attribute("name");
        if (!name) throw new Error("Gradle verification metadata requires an artifact name");
        artifact = { path: mavenArtifactPath(`${component}/${name}`), hashes: [] };
        break;
      }
      case "verification-metadata/components/component/artifact/sha256": {
        const value = attribute("value");
        if (!value || !/^[a-f0-9]{64}$/i.test(value) || !artifact)
          throw new Error("Invalid SHA-256 in Gradle verification metadata");
        artifact.hashes.push(value.toLowerCase());
        break;
      }
    }
  });
  xml.on("closetag", () => {
    if (names.join("/") === "verification-metadata/components/component/artifact" && artifact) {
      if (artifact.hashes.length && !artifact.hashes.includes(checksums.get(artifact.path) ?? ""))
        throw new Error(`Gradle verification metadata disagrees with the reviewed Maven checksum for ${artifact.path}`);
      artifact = undefined;
    }
    names.pop();
  });
  xml.write(text).close();
}

/** Late inputs declared by a build tool must be present before an offline lifecycle starts. */
export function assertMavenAdditionalArtifacts(paths: readonly string[], checksums: ReadonlyMap<string, string>): void {
  for (const path of paths) {
    if (!checksums.has(path)) throw new Error(`Missing reviewed checksum for late Maven artifact: ${path}`);
  }
}
