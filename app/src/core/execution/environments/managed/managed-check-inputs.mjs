// Generated from managed-check-inputs.mts; edit the TypeScript source.
import { assertGradleChecksums, mavenChecksums } from "../../../toolchains/maven/maven-lock.mjs";
import { required, record, records, string, strings, stringRecord } from "../../../runtime/values.mjs";
import { sha256Integrity, dependencyInputHash } from "../../../toolchains/dependency-identity.mjs";
import { managedSource, managedDeclaration } from "./managed-source-contract.mjs";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseToml } from "../../../configuration/runtime-parsers.mjs";
import { pnpmPackages, pnpmIdentity } from "../../../toolchains/pnpm-lock.mjs";
import {
  rakuArchiveDestination,
  rakuArchiveIntegrity,
  rakuInputFiles,
  rakuLockFile,
  readRakuLock
} from "../../../toolchains/raku-lock.mjs";
import {
  racketArchiveDestination,
  racketInputs,
  racketLockFile,
  readRacketLock
} from "../../../toolchains/racket-lock.mjs";
import { cpanInputFiles, cpanLockFile, readCpanLock } from "../../../toolchains/cpan-lock.mjs";
import {
  luaArchiveDestination,
  luaInputFiles,
  luaLockFile,
  luaRockspecDestination,
  readLuaArchives
} from "../../../toolchains/lua-lock.mjs";
function packagePlatform(value) {
  return Object.fromEntries(
    ["os", "cpu", "libc"].flatMap(
      (key) => value[key] === void 0 ? [] : [[key, strings(value[key], "Invalid package platform")]]
    )
  );
}
function readNpmLock(value) {
  const document = record(value, "Invalid npm lock document");
  return {
    packages: Object.fromEntries(
      Object.entries(record(document.packages ?? {}, "Invalid npm lock packages")).map(([name, raw]) => {
        const entry = record(raw, "Invalid npm lock package");
        const resolution = entry.resolution === void 0 ? void 0 : record(entry.resolution, "Invalid package resolution");
        return [
          name,
          {
            ...packagePlatform(entry),
            ...resolution ? {
              resolution: {
                ...resolution.tarball === void 0 ? {} : { tarball: string(resolution.tarball, "Invalid package tarball") },
                ...resolution.integrity === void 0 ? {} : { integrity: string(resolution.integrity, "Invalid package integrity") }
              }
            } : {}
          }
        ];
      })
    )
  };
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const text = (root, name) => readFileSync(join(root, name), "utf8");
function artifact(url, hash, destination, platforms2) {
  return managedSource({ url, hash, destination, ...platforms2 ? { platforms: platforms2 } : {} });
}
function platforms(entry) {
  const accepts = (values, selected) => !values || !values.includes(`!${selected}`) && (!values.some((value) => !value.startsWith("!")) || values.includes(selected));
  return ["x64", "arm64"].filter((arch) => accepts(entry.os, "linux") && accepts(entry.cpu, arch) && accepts(entry.libc, "glibc")).map((arch) => `linux-${arch}`);
}
function npmCheckInputs(root) {
  const packages = readNpmLock({ packages: pnpmPackages(text(root, "pnpm-lock.yaml")) }).packages ?? {};
  return Object.entries(packages).flatMap(([key, entry]) => {
    const selected = platforms(entry);
    if (!selected.length) return [];
    const { name, version } = pnpmIdentity(key);
    if (!/^[A-Za-z0-9.+_-]+$/.test(version) || !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name))
      throw new Error(`Unsupported locked npm source: ${key}`);
    const url = entry.resolution?.tarball ?? `https://registry.npmjs.org/${name}/-/${String(name.split("/").at(-1))}-${version}.tgz`;
    return [artifact(url, entry.resolution?.integrity, `npm/${name.replaceAll("/", "-")}-${version}.tgz`, selected)];
  });
}
const gradleVerification = "gradle/verification-metadata.xml";
function mavenCheckInputs(root) {
  const checksums = mavenChecksums(text(root, ".mvn/checksums/checksums.sha256"));
  if (existsSync(join(root, gradleVerification))) assertGradleChecksums(text(root, gradleVerification), checksums);
  const originsFile = ".mvn/checksums/origins.json";
  const origins = existsSync(join(root, originsFile)) ? stringRecord(JSON.parse(text(root, originsFile)), "Invalid Maven artifact origins") : {};
  for (const [path, origin] of Object.entries(origins)) {
    if (!checksums.has(path) || !new URL(origin).pathname.endsWith("/" + path))
      throw new Error(`Maven origin does not match a locked artifact: ${path}`);
  }
  return Array.from(
    checksums,
    ([path, digest]) => artifact(
      origins[path] ?? `https://maven-central.storage-download.googleapis.com/maven2/${path}`,
      sha256Integrity(digest),
      `maven/${path}`
    )
  );
}
function rubyLockChecksums(root) {
  const lock = text(root, "Gemfile.lock").replaceAll("\r\n", "\n");
  const section = /(?:^|\n)CHECKSUMS\n([\s\S]*?)(?=\n[A-Z]|$)/.exec(lock)?.[1];
  if (section === void 0) throw new Error("Prepared gems require the lock's CHECKSUMS section");
  return [...section.matchAll(/^ {2}([A-Za-z0-9._-]+) \(([A-Za-z0-9._-]+)\) sha256=([a-f0-9]{64})$/gm)].map((match) => {
    const version = required(match[2], "Missing gem version");
    return {
      archive: `${String(match[1])}-${version}.gem`,
      version,
      checksum: required(match[3], "Missing gem checksum")
    };
  });
}
function lockedBundlerVersion(root) {
  return /(?:^|\r?\n)BUNDLED WITH\r?\n +([0-9]+(?:\.[0-9]+){2})\s*$/.exec(text(root, "Gemfile.lock"))?.[1];
}
function verifyBundlerChecksum(root, version, sha2562) {
  if (!/^CHECKSUMS\r?$/m.test(text(root, "Gemfile.lock"))) return;
  const selected = rubyLockChecksums(root).find(({ archive }) => archive === `bundler-${version}.gem`);
  if (selected && selected.checksum !== sha2562)
    throw new Error(`Gemfile.lock: Bundler ${version} checksum differs from the trusted bootstrap`);
}
const gemPublisherFile = "workbench/gem-publishers.json";
const gemAttestationUrl = (archive) => `https://rubygems.org/api/v1/attestations/${archive.slice(0, -4)}.json`;
function gemPublishers(root) {
  if (!existsSync(join(root, gemPublisherFile))) return /* @__PURE__ */ new Map();
  return new Map(
    Object.entries(record(JSON.parse(text(root, gemPublisherFile)), "Invalid gem publishers")).map(([name, value]) => {
      const entry = record(value, "Invalid gem publisher entry");
      const publisher = string(entry.publisher, "Missing gem publisher");
      const proof = string(entry.proof_sha256, "Missing RubyGems proof digest");
      if (!/^https:\/\/github\.com\/[^\s]+$/.test(publisher) || !/^[a-f0-9]{64}$/.test(proof))
        throw new Error(`Invalid publisher or proof digest for ${name}`);
      const bundle = entry.bundle === void 0 ? void 0 : JSON.stringify(record(entry.bundle, "Invalid RubyGems attestation bundle"));
      if (bundle !== void 0 && sha256(bundle) !== proof)
        throw new Error(`Retained RubyGems attestation does not match its digest for ${name}`);
      return [name, { publisher, proof_sha256: proof, ...bundle === void 0 ? {} : { bundle } }];
    })
  );
}
function publicGemArchives(root) {
  const found = /* @__PURE__ */ new Set();
  for (const section of text(root, "Gemfile.lock").replaceAll("\r\n", "\n").split(/^(?=[A-Z])/m)) {
    if (!section.startsWith("GEM\n")) continue;
    const remotes = [...section.matchAll(/^ {2}remote: (.+)$/gm)];
    if (remotes.length > 1 && remotes.some((m) => /^https:\/\/rubygems\.org\/?$/.test(m[1] ?? "")))
      throw new Error("The lock must distinguish RubyGems from other registries before verifying its publishers");
    if (remotes.length !== 1 || !/^https:\/\/rubygems\.org\/?$/.test(remotes[0]?.[1] ?? "")) continue;
    for (const match of section.matchAll(/^ {4}([A-Za-z0-9._-]+) \(([A-Za-z0-9._-]+)\)$/gm))
      found.add(`${String(match[1])}-${String(match[2])}.gem`);
  }
  return found;
}
function rubyManagedPlatforms(version) {
  const platform = version.replace(/^[0-9]+(?:\.[0-9]+)*(?:\.pre\.[0-9]+)?/, "");
  return !platform ? ["linux-x64", "linux-arm64"] : platform === "-x86_64-linux-gnu" ? ["linux-x64"] : platform === "-aarch64-linux-gnu" ? ["linux-arm64"] : [];
}
function rubyCheckInputs(root) {
  const publishers = gemPublishers(root);
  const publicArchives = publicGemArchives(root);
  const bootstrap = lockedBundlerVersion(root);
  if (bootstrap) publicArchives.add(`bundler-${bootstrap}.gem`);
  return rubyLockChecksums(root).flatMap(({ archive, version, checksum }) => {
    const selected = rubyManagedPlatforms(version);
    if (!selected.length) return [];
    if (!publicArchives.has(archive)) return [];
    const pin = publishers.get(archive);
    return [
      artifact(`https://rubygems.org/downloads/${archive}`, sha256Integrity(checksum), `gems/${archive}`, selected),
      ...pin?.bundle === void 0 ? [
        artifact(
          gemAttestationUrl(archive),
          sha256Integrity(pin?.proof_sha256 ?? sha256("[]")),
          `gem-proofs/${archive}.json`,
          selected
        )
      ] : []
    ];
  });
}
function cargoCheckInputs(root) {
  const lock = parseToml(text(root, "Cargo.lock"));
  return records(lock.package, "Invalid Cargo lock packages").filter((entry) => entry.source).map((entry) => {
    if (entry.source !== "registry+https://github.com/rust-lang/crates.io-index" || typeof entry.checksum !== "string" || !/^[a-f0-9]{64}$/.test(entry.checksum))
      throw new Error(`Unsupported locked Cargo source: ${String(entry.name)}`);
    const crate = string(entry.name, "Missing crate name"), version = string(entry.version, "Missing crate version");
    const name = `${crate}-${version}.crate`;
    return artifact(
      `https://static.crates.io/crates/${crate}/${name}`,
      sha256Integrity(entry.checksum),
      `cargo/${name}`
    );
  });
}
function pythonCheckInputs(root) {
  const lock = parseToml(text(root, "uv.lock"));
  return records(lock.package, "Invalid Python lock packages").flatMap(
    (entry) => [
      ...entry.sdist === void 0 ? [] : [record(entry.sdist, "Invalid source distribution")],
      ...records(entry.wheels ?? [], "Invalid locked wheels")
    ].flatMap((value) => {
      const file = {
        url: string(value.url, "Invalid Python artifact URL"),
        hash: string(value.hash, "Invalid Python artifact hash")
      };
      const name = basename(new URL(file.url).pathname);
      const selected = !name.endsWith(".whl") || name.endsWith("-any.whl") ? ["linux-x64", "linux-arm64"] : ["x64", "arm64"].filter((arch) => new RegExp(`manylinux[^/]*${arch === "x64" ? "x86_64" : "aarch64"}`).test(name)).map((arch) => `linux-${arch}`);
      if (!selected.length) return [];
      if (!/^sha256:[a-f0-9]{64}$/.test(file.hash)) throw new Error(`Invalid locked Python integrity: ${name}`);
      return [artifact(file.url, sha256Integrity(file.hash.slice(7)), `python/${name}`, selected)];
    })
  );
}
function composerCheckInputs(root) {
  return [".", "tools", "tools/compat"].flatMap((directory) => {
    const base = join(root, directory);
    if (!existsSync(join(base, "composer.lock"))) return [];
    const lock = record(JSON.parse(text(base, "composer.lock")), "Invalid Composer lock");
    const checksums = stringRecord(JSON.parse(text(base, ".composer/checksums.json")), "Invalid Composer checksums");
    return [
      ...records(lock.packages, "Invalid Composer packages"),
      ...records(lock["packages-dev"], "Invalid Composer dev packages")
    ].map((entry) => ({ entry, dist: record(entry.dist, "Missing Composer distribution") })).filter(({ dist }) => dist.type !== "path").map(({ entry, dist }) => ({
      name: string(entry.name, "Missing Composer package name"),
      version: string(entry.version, "Missing Composer package version"),
      dist
    })).map((entry) => {
      const reference = entry.dist.reference === void 0 || entry.dist.reference === null ? "" : string(entry.dist.reference, "Invalid distribution reference");
      const key = `${entry.name}@${entry.version}#${reference}`;
      const digest = checksums[key];
      if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Missing reviewed Composer integrity: ${key}`);
      return artifact(
        string(entry.dist.url, "Invalid Composer URL"),
        sha256Integrity(digest),
        `composer/${directory === "." ? "application" : directory}/${entry.name}/${digest}.zip`
      );
    });
  });
}
function managedCheckInputs(root, registryBytes, proposedExtra) {
  const inputs = [];
  const sourceHashes = {};
  for (const [file, generate, sources] of [
    [
      "pnpm-lock.yaml",
      npmCheckInputs,
      ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".npmrc"]
    ],
    [
      racketLockFile,
      (root2) => readRacketLock(root2).filter(({ platforms: platforms2 }) => !platforms2 || platforms2.some((platform) => platform.startsWith("linux-"))).map(
        (entry) => artifact(
          entry.url,
          sha256Integrity(entry.sha256),
          racketArchiveDestination(entry),
          entry.platforms?.filter((platform) => platform.startsWith("linux-"))
        )
      ),
      racketInputs
    ],
    ["Cargo.lock", cargoCheckInputs, ["Cargo.toml", "Cargo.lock"]],
    ["uv.lock", pythonCheckInputs, ["pyproject.toml", "uv.lock"]],
    ["Gemfile.lock", rubyCheckInputs, ["Gemfile", "Gemfile.lock", gemPublisherFile]],
    [
      cpanLockFile,
      (root2) => [...readCpanLock(root2).archives].map(
        ([path, entry]) => artifact(entry.url, sha256Integrity(entry.sha256), `cpan/${path}`)
      ),
      cpanInputFiles
    ],
    [
      rakuLockFile,
      (root2) => readRakuLock(root2).map(
        (entry) => artifact(entry.url, rakuArchiveIntegrity(entry), rakuArchiveDestination(entry))
      ),
      rakuInputFiles
    ],
    [
      luaLockFile,
      (root2) => readLuaArchives(root2).flatMap((archive) => [
        artifact(archive.url, sha256Integrity(archive.sha256), luaArchiveDestination(archive)),
        ...archive.rockspec ? [
          artifact(
            archive.rockspec.url,
            sha256Integrity(archive.rockspec.sha256),
            luaRockspecDestination(archive)
          )
        ] : [],
        ...archive.signature ? [
          artifact(
            archive.signature.url,
            sha256Integrity(archive.signature.sha256),
            luaArchiveDestination(archive) + ".sig"
          )
        ] : []
      ]),
      luaInputFiles
    ],
    [
      ".mvn/checksums/checksums.sha256",
      mavenCheckInputs,
      ["pom.xml", ".mvn/checksums/checksums.sha256", ".mvn/checksums/origins.json", gradleVerification]
    ],
    [
      "composer.lock",
      composerCheckInputs,
      [
        "composer.json",
        "composer.lock",
        ".composer/checksums.json",
        "tools/composer.json",
        "tools/composer.lock",
        "tools/.composer/checksums.json",
        "tools/compat/composer.json",
        "tools/compat/composer.lock",
        "tools/compat/.composer/checksums.json"
      ]
    ]
  ]) {
    if (!existsSync(join(root, file))) continue;
    inputs.push(...generate(root));
    for (const source of sources)
      if (existsSync(join(root, source)))
        sourceHashes[source] = dependencyInputHash(source, readFileSync(join(root, source)));
  }
  const extraFile = join(root, "managed-extra-inputs.json");
  const extraBytes = proposedExtra?.inventory ?? (existsSync(extraFile) ? readFileSync(extraFile) : void 0);
  if (extraBytes) {
    const extra = managedDeclaration(JSON.parse(extraBytes.toString("utf8")));
    sourceHashes["managed-extra-inputs.json"] = sha256(extraBytes);
    if (extra.schema_version !== 1) throw new Error("Unknown managed extra-input schema");
    for (const [file, expected] of Object.entries(extra.source_hashes)) {
      if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => !part || part === ".." || part === "."))
        throw new Error("Unsafe supplemental source path");
      const source = proposedExtra?.sourceBytes.get(file) ?? readFileSync(join(root, file));
      if (dependencyInputHash(file, source) !== expected) throw new Error(`${file}: refresh derived managed inputs`);
      sourceHashes[file] = expected;
    }
    inputs.push(...extra.inputs.map((entry) => artifact(entry.url, entry.hash, entry.destination, entry.platforms)));
  }
  const bootstrapFile = join(root, "managed-bootstrap.json");
  const registryFile = join(root, "managed-registry.json.br");
  const registry = registryBytes ?? (existsSync(registryFile) ? readFileSync(registryFile) : void 0);
  if (registry) sourceHashes["managed-registry.json.br"] = sha256(registry);
  const bootstrap = existsSync(bootstrapFile) ? record(JSON.parse(readFileSync(bootstrapFile, "utf8")), "Invalid managed bootstrap") : void 0;
  if (bootstrap) {
    if (bootstrap.schema_version !== 1) throw new Error("Unknown managed bootstrap schema");
    sourceHashes["managed-bootstrap.json"] = sha256(readFileSync(bootstrapFile));
    for (const [path, entry] of Object.entries(
      record(record(bootstrap.package_lock, "Invalid bootstrap lock").packages, "Invalid bootstrap packages")
    )) {
      if (!path) continue;
      const value = record(entry, "Invalid bootstrap package");
      const selected = platforms(packagePlatform(value));
      if (selected.length)
        inputs.push(
          artifact(
            string(value.resolved, "Invalid bootstrap URL"),
            value.integrity,
            `bootstrap/${path.replaceAll("/", "-")}.tgz`,
            selected
          )
        );
    }
  }
  const destinations = /* @__PURE__ */ new Map();
  for (const entry of inputs) {
    const previous = destinations.get(entry.destination);
    if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
      throw new Error(`Conflicting managed input: ${entry.destination}`);
    destinations.set(entry.destination, entry);
  }
  return managedDeclaration({
    schema_version: 1,
    source_hashes: Object.fromEntries(Object.entries(sourceHashes).sort()),
    ...bootstrap ? { bootstrap: true } : {},
    ...registry ? { registry: true } : {},
    inputs: [...destinations.values()].sort(
      (a, b) => a.destination < b.destination ? -1 : a.destination > b.destination ? 1 : 0
    )
  });
}
export {
  cargoCheckInputs,
  composerCheckInputs,
  gemAttestationUrl,
  gemPublisherFile,
  gemPublishers,
  lockedBundlerVersion,
  managedCheckInputs,
  mavenCheckInputs,
  npmCheckInputs,
  publicGemArchives,
  pythonCheckInputs,
  readNpmLock,
  rubyCheckInputs,
  rubyLockChecksums,
  rubyManagedPlatforms,
  verifyBundlerChecksum
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBhc3NlcnRHcmFkbGVDaGVja3N1bXMsIG1hdmVuQ2hlY2tzdW1zIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvbWF2ZW4vbWF2ZW4tbG9jay5tanNcIjtcbmltcG9ydCB7IHJlcXVpcmVkLCByZWNvcmQsIHJlY29yZHMsIHN0cmluZywgc3RyaW5ncywgc3RyaW5nUmVjb3JkIH0gZnJvbSBcIi4uLy4uLy4uL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgc2hhMjU2SW50ZWdyaXR5LCBkZXBlbmRlbmN5SW5wdXRIYXNoIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvZGVwZW5kZW5jeS1pZGVudGl0eS5tanNcIjtcbmltcG9ydCB7IHR5cGUgTWFuYWdlZFNvdXJjZSwgbWFuYWdlZFNvdXJjZSwgbWFuYWdlZERlY2xhcmF0aW9uIH0gZnJvbSBcIi4vbWFuYWdlZC1zb3VyY2UtY29udHJhY3QubWpzXCI7XG5leHBvcnQgaW50ZXJmYWNlIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIG9zPzogc3RyaW5nW107XG4gIGNwdT86IHN0cmluZ1tdO1xuICBsaWJjPzogc3RyaW5nW107XG59XG5leHBvcnQgaW50ZXJmYWNlIE5wbUxvY2tlZFBhY2thZ2UgZXh0ZW5kcyBQYWNrYWdlUGxhdGZvcm0ge1xuICByZXNvbHV0aW9uPzogeyB0YXJiYWxsPzogc3RyaW5nOyBpbnRlZ3JpdHk/OiBzdHJpbmcgfTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9jayB7XG4gIHBhY2thZ2VzPzogUmVjb3JkPHN0cmluZywgTnBtTG9ja2VkUGFja2FnZT47XG59XG5leHBvcnQgaW50ZXJmYWNlIEJvb3RzdHJhcFBhY2thZ2UgZXh0ZW5kcyBQYWNrYWdlUGxhdGZvcm0ge1xuICB2ZXJzaW9uOiBzdHJpbmc7XG4gIHJlc29sdmVkOiBzdHJpbmc7XG4gIGludGVncml0eTogc3RyaW5nO1xufVxuZXhwb3J0IGludGVyZmFjZSBNYW5hZ2VkQm9vdHN0cmFwIHtcbiAgc2NoZW1hX3ZlcnNpb246IG51bWJlcjtcbiAgcGFja2FnZV9qc29uOiB1bmtub3duO1xuICBwYWNrYWdlX2xvY2s6IHsgcGFja2FnZXM6IFJlY29yZDxzdHJpbmcsIEJvb3RzdHJhcFBhY2thZ2U+IH07XG4gIHByb29mczogdW5rbm93bltdO1xufVxuaW1wb3J0IHR5cGUgeyBCaW5hcnlMaWtlIH0gZnJvbSBcImNyeXB0b1wiO1xuXG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgYmFzZW5hbWUsIGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBwYXJzZVRvbWwgfSBmcm9tIFwiLi4vLi4vLi4vY29uZmlndXJhdGlvbi9ydW50aW1lLXBhcnNlcnMubWpzXCI7XG5pbXBvcnQgeyBwbnBtUGFja2FnZXMsIHBucG1JZGVudGl0eSB9IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3BucG0tbG9jay5tanNcIjtcbmltcG9ydCB7XG4gIHJha3VBcmNoaXZlRGVzdGluYXRpb24sXG4gIHJha3VBcmNoaXZlSW50ZWdyaXR5LFxuICByYWt1SW5wdXRGaWxlcyxcbiAgcmFrdUxvY2tGaWxlLFxuICByZWFkUmFrdUxvY2ssXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3Jha3UtbG9jay5tanNcIjtcbmltcG9ydCB7XG4gIHJhY2tldEFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFja2V0SW5wdXRzLFxuICByYWNrZXRMb2NrRmlsZSxcbiAgcmVhZFJhY2tldExvY2ssXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3JhY2tldC1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uLFxuICBsdWFJbnB1dEZpbGVzLFxuICBsdWFMb2NrRmlsZSxcbiAgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbixcbiAgcmVhZEx1YUFyY2hpdmVzLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9sdWEtbG9jay5tanNcIjtcblxuZnVuY3Rpb24gcGFja2FnZVBsYXRmb3JtKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgW1wib3NcIiwgXCJjcHVcIiwgXCJsaWJjXCJdLmZsYXRNYXAoKGtleSkgPT5cbiAgICAgIHZhbHVlW2tleV0gPT09IHVuZGVmaW5lZCA/IFtdIDogW1trZXksIHN0cmluZ3ModmFsdWVba2V5XSwgXCJJbnZhbGlkIHBhY2thZ2UgcGxhdGZvcm1cIildXSxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZE5wbUxvY2sodmFsdWU6IHVua25vd24pOiBOcG1Mb2NrIHtcbiAgY29uc3QgZG9jdW1lbnQgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBucG0gbG9jayBkb2N1bWVudFwiKTtcbiAgcmV0dXJuIHtcbiAgICBwYWNrYWdlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKGRvY3VtZW50LnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZXNcIikpLm1hcCgoW25hbWUsIHJhd10pID0+IHtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQocmF3LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZVwiKTtcbiAgICAgICAgY29uc3QgcmVzb2x1dGlvbiA9XG4gICAgICAgICAgZW50cnkucmVzb2x1dGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogcmVjb3JkKGVudHJ5LnJlc29sdXRpb24sIFwiSW52YWxpZCBwYWNrYWdlIHJlc29sdXRpb25cIik7XG4gICAgICAgIHJldHVybiBbXG4gICAgICAgICAgbmFtZSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICAuLi5wYWNrYWdlUGxhdGZvcm0oZW50cnkpLFxuICAgICAgICAgICAgLi4uKHJlc29sdXRpb25cbiAgICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgICByZXNvbHV0aW9uOiB7XG4gICAgICAgICAgICAgICAgICAgIC4uLihyZXNvbHV0aW9uLnRhcmJhbGwgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgdGFyYmFsbDogc3RyaW5nKHJlc29sdXRpb24udGFyYmFsbCwgXCJJbnZhbGlkIHBhY2thZ2UgdGFyYmFsbFwiKSB9KSxcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24uaW50ZWdyaXR5ID09PSB1bmRlZmluZWRcbiAgICAgICAgICAgICAgICAgICAgICA/IHt9XG4gICAgICAgICAgICAgICAgICAgICAgOiB7IGludGVncml0eTogc3RyaW5nKHJlc29sdXRpb24uaW50ZWdyaXR5LCBcIkludmFsaWQgcGFja2FnZSBpbnRlZ3JpdHlcIikgfSksXG4gICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgfSxcbiAgICAgICAgXTtcbiAgICAgIH0pLFxuICAgICksXG4gIH07XG59XG5cbmNvbnN0IHNoYTI1NiA9IChieXRlczogQmluYXJ5TGlrZSkgPT4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbmNvbnN0IHRleHQgPSAocm9vdDogc3RyaW5nLCBuYW1lOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIG5hbWUpLCBcInV0ZjhcIik7XG5cbmZ1bmN0aW9uIGFydGlmYWN0KHVybDogc3RyaW5nLCBoYXNoOiB1bmtub3duLCBkZXN0aW5hdGlvbjogc3RyaW5nLCBwbGF0Zm9ybXM/OiBzdHJpbmdbXSkge1xuICByZXR1cm4gbWFuYWdlZFNvdXJjZSh7IHVybCwgaGFzaCwgZGVzdGluYXRpb24sIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pIH0pO1xufVxuXG5mdW5jdGlvbiBwbGF0Zm9ybXMoZW50cnk6IFBhY2thZ2VQbGF0Zm9ybSkge1xuICBjb25zdCBhY2NlcHRzID0gKHZhbHVlczogc3RyaW5nW10gfCB1bmRlZmluZWQsIHNlbGVjdGVkOiBzdHJpbmcpID0+XG4gICAgIXZhbHVlcyB8fFxuICAgICghdmFsdWVzLmluY2x1ZGVzKGAhJHtzZWxlY3RlZH1gKSAmJlxuICAgICAgKCF2YWx1ZXMuc29tZSgodmFsdWU6IHN0cmluZykgPT4gIXZhbHVlLnN0YXJ0c1dpdGgoXCIhXCIpKSB8fCB2YWx1ZXMuaW5jbHVkZXMoc2VsZWN0ZWQpKSk7XG4gIHJldHVybiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgIC5maWx0ZXIoKGFyY2gpID0+IGFjY2VwdHMoZW50cnkub3MsIFwibGludXhcIikgJiYgYWNjZXB0cyhlbnRyeS5jcHUsIGFyY2gpICYmIGFjY2VwdHMoZW50cnkubGliYywgXCJnbGliY1wiKSlcbiAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbnBtQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHBhY2thZ2VzID0gcmVhZE5wbUxvY2soeyBwYWNrYWdlczogcG5wbVBhY2thZ2VzKHRleHQocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSkgfSkucGFja2FnZXMgPz8ge307XG4gIHJldHVybiBPYmplY3QuZW50cmllcyhwYWNrYWdlcykuZmxhdE1hcCgoW2tleSwgZW50cnldKSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMoZW50cnkpO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgY29uc3QgeyBuYW1lLCB2ZXJzaW9uIH0gPSBwbnBtSWRlbnRpdHkoa2V5KTtcbiAgICBpZiAoIS9eW0EtWmEtejAtOS4rXy1dKyQvLnRlc3QodmVyc2lvbikgfHwgIS9eKEBbYS16MC05Ll8tXStcXC8pP1thLXowLTkuXy1dKyQvLnRlc3QobmFtZSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBucG0gc291cmNlOiAke2tleX1gKTtcbiAgICBjb25zdCB1cmwgPVxuICAgICAgZW50cnkucmVzb2x1dGlvbj8udGFyYmFsbCA/P1xuICAgICAgYGh0dHBzOi8vcmVnaXN0cnkubnBtanMub3JnLyR7bmFtZX0vLS8ke1N0cmluZyhuYW1lLnNwbGl0KFwiL1wiKS5hdCgtMSkpfS0ke3ZlcnNpb259LnRnemA7XG4gICAgcmV0dXJuIFthcnRpZmFjdCh1cmwsIGVudHJ5LnJlc29sdXRpb24/LmludGVncml0eSwgYG5wbS8ke25hbWUucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS0ke3ZlcnNpb259LnRnemAsIHNlbGVjdGVkKV07XG4gIH0pO1xufVxuXG5jb25zdCBncmFkbGVWZXJpZmljYXRpb24gPSBcImdyYWRsZS92ZXJpZmljYXRpb24tbWV0YWRhdGEueG1sXCI7XG5cbmV4cG9ydCBmdW5jdGlvbiBtYXZlbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBjaGVja3N1bXMgPSBtYXZlbkNoZWNrc3Vtcyh0ZXh0KHJvb3QsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiKSk7XG4gIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgZ3JhZGxlVmVyaWZpY2F0aW9uKSkpIGFzc2VydEdyYWRsZUNoZWNrc3Vtcyh0ZXh0KHJvb3QsIGdyYWRsZVZlcmlmaWNhdGlvbiksIGNoZWNrc3Vtcyk7XG4gIGNvbnN0IG9yaWdpbnNGaWxlID0gXCIubXZuL2NoZWNrc3Vtcy9vcmlnaW5zLmpzb25cIjtcbiAgY29uc3Qgb3JpZ2lucyA9IGV4aXN0c1N5bmMoam9pbihyb290LCBvcmlnaW5zRmlsZSkpXG4gICAgPyBzdHJpbmdSZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KHJvb3QsIG9yaWdpbnNGaWxlKSksIFwiSW52YWxpZCBNYXZlbiBhcnRpZmFjdCBvcmlnaW5zXCIpXG4gICAgOiB7fTtcbiAgZm9yIChjb25zdCBbcGF0aCwgb3JpZ2luXSBvZiBPYmplY3QuZW50cmllcyhvcmlnaW5zKSkge1xuICAgIGlmICghY2hlY2tzdW1zLmhhcyhwYXRoKSB8fCAhbmV3IFVSTChvcmlnaW4pLnBhdGhuYW1lLmVuZHNXaXRoKFwiL1wiICsgcGF0aCkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYE1hdmVuIG9yaWdpbiBkb2VzIG5vdCBtYXRjaCBhIGxvY2tlZCBhcnRpZmFjdDogJHtwYXRofWApO1xuICB9XG4gIHJldHVybiBBcnJheS5mcm9tKGNoZWNrc3VtcywgKFtwYXRoLCBkaWdlc3RdKSA9PlxuICAgIGFydGlmYWN0KFxuICAgICAgb3JpZ2luc1twYXRoXSA/PyBgaHR0cHM6Ly9tYXZlbi1jZW50cmFsLnN0b3JhZ2UtZG93bmxvYWQuZ29vZ2xlYXBpcy5jb20vbWF2ZW4yLyR7cGF0aH1gLFxuICAgICAgc2hhMjU2SW50ZWdyaXR5KGRpZ2VzdCksXG4gICAgICBgbWF2ZW4vJHtwYXRofWAsXG4gICAgKSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKS5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpO1xuICBjb25zdCBzZWN0aW9uID0gLyg/Ol58XFxuKUNIRUNLU1VNU1xcbihbXFxzXFxTXSo/KSg/PVxcbltBLVpdfCQpLy5leGVjKGxvY2spPy5bMV07XG4gIGlmIChzZWN0aW9uID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGdlbXMgcmVxdWlyZSB0aGUgbG9jaydzIENIRUNLU1VNUyBzZWN0aW9uXCIpO1xuICByZXR1cm4gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkgc2hhMjU2PShbYS1mMC05XXs2NH0pJC9nbSldLm1hcCgobWF0Y2gpID0+IHtcbiAgICBjb25zdCB2ZXJzaW9uID0gcmVxdWlyZWQobWF0Y2hbMl0sIFwiTWlzc2luZyBnZW0gdmVyc2lvblwiKTtcbiAgICByZXR1cm4ge1xuICAgICAgYXJjaGl2ZTogYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHt2ZXJzaW9ufS5nZW1gLFxuICAgICAgdmVyc2lvbixcbiAgICAgIGNoZWNrc3VtOiByZXF1aXJlZChtYXRjaFszXSwgXCJNaXNzaW5nIGdlbSBjaGVja3N1bVwiKSxcbiAgICB9O1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3Q6IHN0cmluZyk6IHN0cmluZyB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAvKD86XnxcXHI/XFxuKUJVTkRMRUQgV0lUSFxccj9cXG4gKyhbMC05XSsoPzpcXC5bMC05XSspezJ9KVxccyokLy5leGVjKHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpPy5bMV07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlCdW5kbGVyQ2hlY2tzdW0ocm9vdDogc3RyaW5nLCB2ZXJzaW9uOiBzdHJpbmcsIHNoYTI1Njogc3RyaW5nKTogdm9pZCB7XG4gIGlmICghL15DSEVDS1NVTVNcXHI/JC9tLnRlc3QodGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSkpIHJldHVybjtcbiAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5maW5kKCh7IGFyY2hpdmUgfSkgPT4gYXJjaGl2ZSA9PT0gYGJ1bmRsZXItJHt2ZXJzaW9ufS5nZW1gKTtcbiAgaWYgKHNlbGVjdGVkICYmIHNlbGVjdGVkLmNoZWNrc3VtICE9PSBzaGEyNTYpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBHZW1maWxlLmxvY2s6IEJ1bmRsZXIgJHt2ZXJzaW9ufSBjaGVja3N1bSBkaWZmZXJzIGZyb20gdGhlIHRydXN0ZWQgYm9vdHN0cmFwYCk7XG59XG5cbmV4cG9ydCBjb25zdCBnZW1QdWJsaXNoZXJGaWxlID0gXCJ3b3JrYmVuY2gvZ2VtLXB1Ymxpc2hlcnMuanNvblwiO1xuZXhwb3J0IGNvbnN0IGdlbUF0dGVzdGF0aW9uVXJsID0gKGFyY2hpdmU6IHN0cmluZykgPT5cbiAgYGh0dHBzOi8vcnVieWdlbXMub3JnL2FwaS92MS9hdHRlc3RhdGlvbnMvJHthcmNoaXZlLnNsaWNlKDAsIC00KX0uanNvbmA7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZW1QdWJsaXNoZXJzKHJvb3Q6IHN0cmluZyk6IE1hcDxzdHJpbmcsIHsgcHVibGlzaGVyOiBzdHJpbmc7IHByb29mX3NoYTI1Njogc3RyaW5nOyBidW5kbGU/OiBzdHJpbmcgfT4ge1xuICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBnZW1QdWJsaXNoZXJGaWxlKSkpIHJldHVybiBuZXcgTWFwKCk7XG4gIHJldHVybiBuZXcgTWFwKFxuICAgIE9iamVjdC5lbnRyaWVzKHJlY29yZChKU09OLnBhcnNlKHRleHQocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlcnNcIikpLm1hcCgoW25hbWUsIHZhbHVlXSkgPT4ge1xuICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyIGVudHJ5XCIpO1xuICAgICAgY29uc3QgcHVibGlzaGVyID0gc3RyaW5nKGVudHJ5LnB1Ymxpc2hlciwgXCJNaXNzaW5nIGdlbSBwdWJsaXNoZXJcIik7XG4gICAgICBjb25zdCBwcm9vZiA9IHN0cmluZyhlbnRyeS5wcm9vZl9zaGEyNTYsIFwiTWlzc2luZyBSdWJ5R2VtcyBwcm9vZiBkaWdlc3RcIik7XG4gICAgICBpZiAoIS9eaHR0cHM6XFwvXFwvZ2l0aHViXFwuY29tXFwvW15cXHNdKyQvLnRlc3QocHVibGlzaGVyKSB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KHByb29mKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHB1Ymxpc2hlciBvciBwcm9vZiBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIGNvbnN0IGJ1bmRsZSA9XG4gICAgICAgIGVudHJ5LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgPyB1bmRlZmluZWRcbiAgICAgICAgICA6IEpTT04uc3RyaW5naWZ5KHJlY29yZChlbnRyeS5idW5kbGUsIFwiSW52YWxpZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBidW5kbGVcIikpO1xuICAgICAgaWYgKGJ1bmRsZSAhPT0gdW5kZWZpbmVkICYmIHNoYTI1NihidW5kbGUpICE9PSBwcm9vZilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBSZXRhaW5lZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBkb2VzIG5vdCBtYXRjaCBpdHMgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW25hbWUsIHsgcHVibGlzaGVyLCBwcm9vZl9zaGEyNTY6IHByb29mLCAuLi4oYnVuZGxlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgYnVuZGxlIH0pIH1dO1xuICAgIH0pLFxuICApO1xufVxuXG4vKiogUmVnaXN0cnkgcXVlcmllcyBtdXN0IG5ldmVyIHNlbmQgcHJpdmF0ZSwgR2l0IG9yIHBhdGggZGVwZW5kZW5jeSBuYW1lcyB0byBSdWJ5R2Vtcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwdWJsaWNHZW1BcmNoaXZlcyhyb290OiBzdHJpbmcpOiBTZXQ8c3RyaW5nPiB7XG4gIGNvbnN0IGZvdW5kID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGZvciAoY29uc3Qgc2VjdGlvbiBvZiB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpXG4gICAgLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIilcbiAgICAuc3BsaXQoL14oPz1bQS1aXSkvbSkpIHtcbiAgICBpZiAoIXNlY3Rpb24uc3RhcnRzV2l0aChcIkdFTVxcblwiKSkgY29udGludWU7XG4gICAgY29uc3QgcmVtb3RlcyA9IFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfXJlbW90ZTogKC4rKSQvZ20pXTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggPiAxICYmIHJlbW90ZXMuc29tZSgobSkgPT4gL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KG1bMV0gPz8gXCJcIikpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIGxvY2sgbXVzdCBkaXN0aW5ndWlzaCBSdWJ5R2VtcyBmcm9tIG90aGVyIHJlZ2lzdHJpZXMgYmVmb3JlIHZlcmlmeWluZyBpdHMgcHVibGlzaGVyc1wiKTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggIT09IDEgfHwgIS9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChyZW1vdGVzWzBdPy5bMV0gPz8gXCJcIikpIGNvbnRpbnVlO1xuICAgIGZvciAoY29uc3QgbWF0Y2ggb2Ygc2VjdGlvbi5tYXRjaEFsbCgvXiB7NH0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSQvZ20pKVxuICAgICAgZm91bmQuYWRkKGAke1N0cmluZyhtYXRjaFsxXSl9LSR7U3RyaW5nKG1hdGNoWzJdKX0uZ2VtYCk7XG4gIH1cbiAgcmV0dXJuIGZvdW5kO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbjogc3RyaW5nKSB7XG4gIGNvbnN0IHBsYXRmb3JtID0gdmVyc2lvbi5yZXBsYWNlKC9eWzAtOV0rKD86XFwuWzAtOV0rKSooPzpcXC5wcmVcXC5bMC05XSspPy8sIFwiXCIpO1xuICByZXR1cm4gIXBsYXRmb3JtXG4gICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgIDogcGxhdGZvcm0gPT09IFwiLXg4Nl82NC1saW51eC1nbnVcIlxuICAgICAgPyBbXCJsaW51eC14NjRcIl1cbiAgICAgIDogcGxhdGZvcm0gPT09IFwiLWFhcmNoNjQtbGludXgtZ251XCJcbiAgICAgICAgPyBbXCJsaW51eC1hcm02NFwiXVxuICAgICAgICA6IFtdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwdWJsaXNoZXJzID0gZ2VtUHVibGlzaGVycyhyb290KTtcbiAgY29uc3QgcHVibGljQXJjaGl2ZXMgPSBwdWJsaWNHZW1BcmNoaXZlcyhyb290KTtcbiAgLy8gQnVuZGxlciBpcyBpbiBDSEVDS1NVTVMgYW5kIEJVTkRMRUQgV0lUSCBldmVuIHdoZW4gaXQgaXMgYWJzZW50IGZyb20gdGhlIHByb2plY3QncyBHRU0gc3BlY3MuXG4gIGNvbnN0IGJvb3RzdHJhcCA9IGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3QpO1xuICBpZiAoYm9vdHN0cmFwKSBwdWJsaWNBcmNoaXZlcy5hZGQoYGJ1bmRsZXItJHtib290c3RyYXB9LmdlbWApO1xuICByZXR1cm4gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmxhdE1hcCgoeyBhcmNoaXZlLCB2ZXJzaW9uLCBjaGVja3N1bSB9KSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uKTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGlmICghcHVibGljQXJjaGl2ZXMuaGFzKGFyY2hpdmUpKSByZXR1cm4gW107XG4gICAgY29uc3QgcGluID0gcHVibGlzaGVycy5nZXQoYXJjaGl2ZSk7XG4gICAgcmV0dXJuIFtcbiAgICAgIGFydGlmYWN0KGBodHRwczovL3J1YnlnZW1zLm9yZy9kb3dubG9hZHMvJHthcmNoaXZlfWAsIHNoYTI1NkludGVncml0eShjaGVja3N1bSksIGBnZW1zLyR7YXJjaGl2ZX1gLCBzZWxlY3RlZCksXG4gICAgICAuLi4ocGluPy5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IFtcbiAgICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgICBnZW1BdHRlc3RhdGlvblVybChhcmNoaXZlKSxcbiAgICAgICAgICAgICAgc2hhMjU2SW50ZWdyaXR5KHBpbj8ucHJvb2Zfc2hhMjU2ID8/IHNoYTI1NihcIltdXCIpKSxcbiAgICAgICAgICAgICAgYGdlbS1wcm9vZnMvJHthcmNoaXZlfS5qc29uYCxcbiAgICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgICApLFxuICAgICAgICAgIF1cbiAgICAgICAgOiBbXSksXG4gICAgXTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjYXJnb0NoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJDYXJnby5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgQ2FyZ28gbG9jayBwYWNrYWdlc1wiKVxuICAgIC5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5zb3VyY2UpXG4gICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgIGlmIChcbiAgICAgICAgZW50cnkuc291cmNlICE9PSBcInJlZ2lzdHJ5K2h0dHBzOi8vZ2l0aHViLmNvbS9ydXN0LWxhbmcvY3JhdGVzLmlvLWluZGV4XCIgfHxcbiAgICAgICAgdHlwZW9mIGVudHJ5LmNoZWNrc3VtICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICEvXlthLWYwLTldezY0fSQvLnRlc3QoZW50cnkuY2hlY2tzdW0pXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIENhcmdvIHNvdXJjZTogJHtTdHJpbmcoZW50cnkubmFtZSl9YCk7XG4gICAgICBjb25zdCBjcmF0ZSA9IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgY3JhdGUgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbiA9IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgY3JhdGUgdmVyc2lvblwiKTtcbiAgICAgIGNvbnN0IG5hbWUgPSBgJHtjcmF0ZX0tJHt2ZXJzaW9ufS5jcmF0ZWA7XG4gICAgICByZXR1cm4gYXJ0aWZhY3QoXG4gICAgICAgIGBodHRwczovL3N0YXRpYy5jcmF0ZXMuaW8vY3JhdGVzLyR7Y3JhdGV9LyR7bmFtZX1gLFxuICAgICAgICBzaGEyNTZJbnRlZ3JpdHkoZW50cnkuY2hlY2tzdW0pLFxuICAgICAgICBgY2FyZ28vJHtuYW1lfWAsXG4gICAgICApO1xuICAgIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcHl0aG9uQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSBwYXJzZVRvbWwodGV4dChyb290LCBcInV2LmxvY2tcIikpO1xuICByZXR1cm4gcmVjb3Jkcyhsb2NrLnBhY2thZ2UsIFwiSW52YWxpZCBQeXRob24gbG9jayBwYWNrYWdlc1wiKS5mbGF0TWFwKChlbnRyeSkgPT5cbiAgICBbXG4gICAgICAuLi4oZW50cnkuc2Rpc3QgPT09IHVuZGVmaW5lZCA/IFtdIDogW3JlY29yZChlbnRyeS5zZGlzdCwgXCJJbnZhbGlkIHNvdXJjZSBkaXN0cmlidXRpb25cIildKSxcbiAgICAgIC4uLnJlY29yZHMoZW50cnkud2hlZWxzID8/IFtdLCBcIkludmFsaWQgbG9ja2VkIHdoZWVsc1wiKSxcbiAgICBdLmZsYXRNYXAoKHZhbHVlKSA9PiB7XG4gICAgICBjb25zdCBmaWxlID0ge1xuICAgICAgICB1cmw6IHN0cmluZyh2YWx1ZS51cmwsIFwiSW52YWxpZCBQeXRob24gYXJ0aWZhY3QgVVJMXCIpLFxuICAgICAgICBoYXNoOiBzdHJpbmcodmFsdWUuaGFzaCwgXCJJbnZhbGlkIFB5dGhvbiBhcnRpZmFjdCBoYXNoXCIpLFxuICAgICAgfTtcbiAgICAgIGNvbnN0IG5hbWUgPSBiYXNlbmFtZShuZXcgVVJMKGZpbGUudXJsKS5wYXRobmFtZSk7XG4gICAgICBjb25zdCBzZWxlY3RlZCA9XG4gICAgICAgICFuYW1lLmVuZHNXaXRoKFwiLndobFwiKSB8fCBuYW1lLmVuZHNXaXRoKFwiLWFueS53aGxcIilcbiAgICAgICAgICA/IFtcImxpbnV4LXg2NFwiLCBcImxpbnV4LWFybTY0XCJdXG4gICAgICAgICAgOiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgICAgICAgICAgICAuZmlsdGVyKChhcmNoKSA9PiBuZXcgUmVnRXhwKGBtYW55bGludXhbXi9dKiR7YXJjaCA9PT0gXCJ4NjRcIiA/IFwieDg2XzY0XCIgOiBcImFhcmNoNjRcIn1gKS50ZXN0KG5hbWUpKVxuICAgICAgICAgICAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xuICAgICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICAgIGlmICghL15zaGEyNTY6W2EtZjAtOV17NjR9JC8udGVzdChmaWxlLmhhc2gpKSB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgbG9ja2VkIFB5dGhvbiBpbnRlZ3JpdHk6ICR7bmFtZX1gKTtcbiAgICAgIHJldHVybiBbYXJ0aWZhY3QoZmlsZS51cmwsIHNoYTI1NkludGVncml0eShmaWxlLmhhc2guc2xpY2UoNykpLCBgcHl0aG9uLyR7bmFtZX1gLCBzZWxlY3RlZCldO1xuICAgIH0pLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29tcG9zZXJDaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgcmV0dXJuIFtcIi5cIiwgXCJ0b29sc1wiLCBcInRvb2xzL2NvbXBhdFwiXS5mbGF0TWFwKChkaXJlY3RvcnkpID0+IHtcbiAgICBjb25zdCBiYXNlID0gam9pbihyb290LCBkaXJlY3RvcnkpO1xuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGJhc2UsIFwiY29tcG9zZXIubG9ja1wiKSkpIHJldHVybiBbXTtcbiAgICBjb25zdCBsb2NrID0gcmVjb3JkKEpTT04ucGFyc2UodGV4dChiYXNlLCBcImNvbXBvc2VyLmxvY2tcIikpLCBcIkludmFsaWQgQ29tcG9zZXIgbG9ja1wiKTtcbiAgICBjb25zdCBjaGVja3N1bXMgPSBzdHJpbmdSZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KGJhc2UsIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIpKSwgXCJJbnZhbGlkIENvbXBvc2VyIGNoZWNrc3Vtc1wiKTtcbiAgICByZXR1cm4gW1xuICAgICAgLi4ucmVjb3Jkcyhsb2NrLnBhY2thZ2VzLCBcIkludmFsaWQgQ29tcG9zZXIgcGFja2FnZXNcIiksXG4gICAgICAuLi5yZWNvcmRzKGxvY2tbXCJwYWNrYWdlcy1kZXZcIl0sIFwiSW52YWxpZCBDb21wb3NlciBkZXYgcGFja2FnZXNcIiksXG4gICAgXVxuICAgICAgLm1hcCgoZW50cnkpID0+ICh7IGVudHJ5LCBkaXN0OiByZWNvcmQoZW50cnkuZGlzdCwgXCJNaXNzaW5nIENvbXBvc2VyIGRpc3RyaWJ1dGlvblwiKSB9KSlcbiAgICAgIC5maWx0ZXIoKHsgZGlzdCB9KSA9PiBkaXN0LnR5cGUgIT09IFwicGF0aFwiKVxuICAgICAgLm1hcCgoeyBlbnRyeSwgZGlzdCB9KSA9PiAoe1xuICAgICAgICBuYW1lOiBzdHJpbmcoZW50cnkubmFtZSwgXCJNaXNzaW5nIENvbXBvc2VyIHBhY2thZ2UgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbjogc3RyaW5nKGVudHJ5LnZlcnNpb24sIFwiTWlzc2luZyBDb21wb3NlciBwYWNrYWdlIHZlcnNpb25cIiksXG4gICAgICAgIGRpc3QsXG4gICAgICB9KSlcbiAgICAgIC5tYXAoKGVudHJ5KSA9PiB7XG4gICAgICAgIGNvbnN0IHJlZmVyZW5jZSA9XG4gICAgICAgICAgZW50cnkuZGlzdC5yZWZlcmVuY2UgPT09IHVuZGVmaW5lZCB8fCBlbnRyeS5kaXN0LnJlZmVyZW5jZSA9PT0gbnVsbFxuICAgICAgICAgICAgPyBcIlwiXG4gICAgICAgICAgICA6IHN0cmluZyhlbnRyeS5kaXN0LnJlZmVyZW5jZSwgXCJJbnZhbGlkIGRpc3RyaWJ1dGlvbiByZWZlcmVuY2VcIik7XG4gICAgICAgIGNvbnN0IGtleSA9IGAke2VudHJ5Lm5hbWV9QCR7ZW50cnkudmVyc2lvbn0jJHtyZWZlcmVuY2V9YDtcbiAgICAgICAgY29uc3QgZGlnZXN0ID0gY2hlY2tzdW1zW2tleV07XG4gICAgICAgIGlmICghZGlnZXN0IHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3QoZGlnZXN0KSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIHJldmlld2VkIENvbXBvc2VyIGludGVncml0eTogJHtrZXl9YCk7XG4gICAgICAgIHJldHVybiBhcnRpZmFjdChcbiAgICAgICAgICBzdHJpbmcoZW50cnkuZGlzdC51cmwsIFwiSW52YWxpZCBDb21wb3NlciBVUkxcIiksXG4gICAgICAgICAgc2hhMjU2SW50ZWdyaXR5KGRpZ2VzdCksXG4gICAgICAgICAgYGNvbXBvc2VyLyR7ZGlyZWN0b3J5ID09PSBcIi5cIiA/IFwiYXBwbGljYXRpb25cIiA6IGRpcmVjdG9yeX0vJHtlbnRyeS5uYW1lfS8ke2RpZ2VzdH0uemlwYCxcbiAgICAgICAgKTtcbiAgICAgIH0pO1xuICB9KTtcbn1cblxuaW50ZXJmYWNlIE1hbmFnZWRFeHRyYUlucHV0T3ZlcnJpZGUge1xuICBpbnZlbnRvcnk6IEJ1ZmZlcjtcbiAgc291cmNlQnl0ZXM6IFJlYWRvbmx5TWFwPHN0cmluZywgQnVmZmVyPjtcbn1cblxuLyoqIEEgYnVpbGRlciBjb25zdW1lcyB0aGVzZSBkZXBlbmRlbmN5IGlkZW50aXRpZXM7IGRlcGVuZGVuY3kgcmVzb2x1dGlvbiBzdGF5cyBpbiB0aGUgbGFuZ3VhZ2UncyBsb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG1hbmFnZWRDaGVja0lucHV0cyhyb290OiBzdHJpbmcsIHJlZ2lzdHJ5Qnl0ZXM/OiBCdWZmZXIsIHByb3Bvc2VkRXh0cmE/OiBNYW5hZ2VkRXh0cmFJbnB1dE92ZXJyaWRlKSB7XG4gIGNvbnN0IGlucHV0czogTWFuYWdlZFNvdXJjZVtdID0gW107XG4gIGNvbnN0IHNvdXJjZUhhc2hlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICBmb3IgKGNvbnN0IFtmaWxlLCBnZW5lcmF0ZSwgc291cmNlc10gb2YgW1xuICAgIFtcbiAgICAgIFwicG5wbS1sb2NrLnlhbWxcIixcbiAgICAgIG5wbUNoZWNrSW5wdXRzLFxuICAgICAgW1wicGFja2FnZS5qc29uXCIsIFwicG5wbS1sb2NrLnlhbWxcIiwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIsIFwiLnBucG1maWxlLmNqc1wiLCBcIi5ucG1yY1wiXSxcbiAgICBdLFxuICAgIFtcbiAgICAgIHJhY2tldExvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZFJhY2tldExvY2socm9vdClcbiAgICAgICAgICAuZmlsdGVyKCh7IHBsYXRmb3JtcyB9KSA9PiAhcGxhdGZvcm1zIHx8IHBsYXRmb3Jtcy5zb21lKChwbGF0Zm9ybSkgPT4gcGxhdGZvcm0uc3RhcnRzV2l0aChcImxpbnV4LVwiKSkpXG4gICAgICAgICAgLm1hcCgoZW50cnkpID0+XG4gICAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgICAgZW50cnkudXJsLFxuICAgICAgICAgICAgICBzaGEyNTZJbnRlZ3JpdHkoZW50cnkuc2hhMjU2KSxcbiAgICAgICAgICAgICAgcmFja2V0QXJjaGl2ZURlc3RpbmF0aW9uKGVudHJ5KSxcbiAgICAgICAgICAgICAgZW50cnkucGxhdGZvcm1zPy5maWx0ZXIoKHBsYXRmb3JtKSA9PiBwbGF0Zm9ybS5zdGFydHNXaXRoKFwibGludXgtXCIpKSxcbiAgICAgICAgICAgICksXG4gICAgICAgICAgKSxcbiAgICAgIHJhY2tldElucHV0cyxcbiAgICBdLFxuICAgIFtcIkNhcmdvLmxvY2tcIiwgY2FyZ29DaGVja0lucHV0cywgW1wiQ2FyZ28udG9tbFwiLCBcIkNhcmdvLmxvY2tcIl1dLFxuICAgIFtcInV2LmxvY2tcIiwgcHl0aG9uQ2hlY2tJbnB1dHMsIFtcInB5cHJvamVjdC50b21sXCIsIFwidXYubG9ja1wiXV0sXG4gICAgW1wiR2VtZmlsZS5sb2NrXCIsIHJ1YnlDaGVja0lucHV0cywgW1wiR2VtZmlsZVwiLCBcIkdlbWZpbGUubG9ja1wiLCBnZW1QdWJsaXNoZXJGaWxlXV0sXG4gICAgW1xuICAgICAgY3BhbkxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgWy4uLnJlYWRDcGFuTG9jayhyb290KS5hcmNoaXZlc10ubWFwKChbcGF0aCwgZW50cnldKSA9PlxuICAgICAgICAgIGFydGlmYWN0KGVudHJ5LnVybCwgc2hhMjU2SW50ZWdyaXR5KGVudHJ5LnNoYTI1NiksIGBjcGFuLyR7cGF0aH1gKSxcbiAgICAgICAgKSxcbiAgICAgIGNwYW5JbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgcmFrdUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZFJha3VMb2NrKHJvb3QpLm1hcCgoZW50cnkpID0+XG4gICAgICAgICAgYXJ0aWZhY3QoZW50cnkudXJsLCByYWt1QXJjaGl2ZUludGVncml0eShlbnRyeSksIHJha3VBcmNoaXZlRGVzdGluYXRpb24oZW50cnkpKSxcbiAgICAgICAgKSxcbiAgICAgIHJha3VJbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgbHVhTG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICByZWFkTHVhQXJjaGl2ZXMocm9vdCkuZmxhdE1hcCgoYXJjaGl2ZSkgPT4gW1xuICAgICAgICAgIGFydGlmYWN0KGFyY2hpdmUudXJsLCBzaGEyNTZJbnRlZ3JpdHkoYXJjaGl2ZS5zaGEyNTYpLCBsdWFBcmNoaXZlRGVzdGluYXRpb24oYXJjaGl2ZSkpLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnJvY2tzcGVjXG4gICAgICAgICAgICA/IFtcbiAgICAgICAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgICAgICAgIGFyY2hpdmUucm9ja3NwZWMudXJsLFxuICAgICAgICAgICAgICAgICAgc2hhMjU2SW50ZWdyaXR5KGFyY2hpdmUucm9ja3NwZWMuc2hhMjU2KSxcbiAgICAgICAgICAgICAgICAgIGx1YVJvY2tzcGVjRGVzdGluYXRpb24oYXJjaGl2ZSksXG4gICAgICAgICAgICAgICAgKSxcbiAgICAgICAgICAgICAgXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4uKGFyY2hpdmUuc2lnbmF0dXJlXG4gICAgICAgICAgICA/IFtcbiAgICAgICAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgICAgICAgIGFyY2hpdmUuc2lnbmF0dXJlLnVybCxcbiAgICAgICAgICAgICAgICAgIHNoYTI1NkludGVncml0eShhcmNoaXZlLnNpZ25hdHVyZS5zaGEyNTYpLFxuICAgICAgICAgICAgICAgICAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uKGFyY2hpdmUpICsgXCIuc2lnXCIsXG4gICAgICAgICAgICAgICAgKSxcbiAgICAgICAgICAgICAgXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgIF0pLFxuICAgICAgbHVhSW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLFxuICAgICAgbWF2ZW5DaGVja0lucHV0cyxcbiAgICAgIFtcInBvbS54bWxcIiwgXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCIsIFwiLm12bi9jaGVja3N1bXMvb3JpZ2lucy5qc29uXCIsIGdyYWRsZVZlcmlmaWNhdGlvbl0sXG4gICAgXSxcbiAgICBbXG4gICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgIGNvbXBvc2VyQ2hlY2tJbnB1dHMsXG4gICAgICBbXG4gICAgICAgIFwiY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIubG9ja1wiLFxuICAgICAgICBcInRvb2xzLy5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0L2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICBdLFxuICAgIF0sXG4gIF0gYXMgY29uc3QpIHtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBmaWxlKSkpIGNvbnRpbnVlO1xuICAgIGlucHV0cy5wdXNoKC4uLmdlbmVyYXRlKHJvb3QpKTtcbiAgICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKVxuICAgICAgaWYgKGV4aXN0c1N5bmMoam9pbihyb290LCBzb3VyY2UpKSlcbiAgICAgICAgc291cmNlSGFzaGVzW3NvdXJjZV0gPSBkZXBlbmRlbmN5SW5wdXRIYXNoKHNvdXJjZSwgcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpO1xuICB9XG4gIGNvbnN0IGV4dHJhRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCIpO1xuICBjb25zdCBleHRyYUJ5dGVzID0gcHJvcG9zZWRFeHRyYT8uaW52ZW50b3J5ID8/IChleGlzdHNTeW5jKGV4dHJhRmlsZSkgPyByZWFkRmlsZVN5bmMoZXh0cmFGaWxlKSA6IHVuZGVmaW5lZCk7XG4gIGlmIChleHRyYUJ5dGVzKSB7XG4gICAgY29uc3QgZXh0cmEgPSBtYW5hZ2VkRGVjbGFyYXRpb24oSlNPTi5wYXJzZShleHRyYUJ5dGVzLnRvU3RyaW5nKFwidXRmOFwiKSkpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtZXh0cmEtaW5wdXRzLmpzb25cIl0gPSBzaGEyNTYoZXh0cmFCeXRlcyk7XG4gICAgaWYgKGV4dHJhLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgZXh0cmEtaW5wdXQgc2NoZW1hXCIpO1xuICAgIGZvciAoY29uc3QgW2ZpbGUsIGV4cGVjdGVkXSBvZiBPYmplY3QuZW50cmllcyhleHRyYS5zb3VyY2VfaGFzaGVzKSkge1xuICAgICAgaWYgKFxuICAgICAgICAhZmlsZSB8fFxuICAgICAgICBmaWxlLnN0YXJ0c1dpdGgoXCIvXCIpIHx8XG4gICAgICAgIGZpbGUuaW5jbHVkZXMoXCJcXFxcXCIpIHx8XG4gICAgICAgIGZpbGUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLi5cIiB8fCBwYXJ0ID09PSBcIi5cIilcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVW5zYWZlIHN1cHBsZW1lbnRhbCBzb3VyY2UgcGF0aFwiKTtcbiAgICAgIGNvbnN0IHNvdXJjZSA9IHByb3Bvc2VkRXh0cmE/LnNvdXJjZUJ5dGVzLmdldChmaWxlKSA/PyByZWFkRmlsZVN5bmMoam9pbihyb290LCBmaWxlKSk7XG4gICAgICBpZiAoZGVwZW5kZW5jeUlucHV0SGFzaChmaWxlLCBzb3VyY2UpICE9PSBleHBlY3RlZCkgdGhyb3cgbmV3IEVycm9yKGAke2ZpbGV9OiByZWZyZXNoIGRlcml2ZWQgbWFuYWdlZCBpbnB1dHNgKTtcbiAgICAgIHNvdXJjZUhhc2hlc1tmaWxlXSA9IGV4cGVjdGVkO1xuICAgIH1cbiAgICBpbnB1dHMucHVzaCguLi5leHRyYS5pbnB1dHMubWFwKChlbnRyeSkgPT4gYXJ0aWZhY3QoZW50cnkudXJsLCBlbnRyeS5oYXNoLCBlbnRyeS5kZXN0aW5hdGlvbiwgZW50cnkucGxhdGZvcm1zKSkpO1xuICB9XG4gIGNvbnN0IGJvb3RzdHJhcEZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1ib290c3RyYXAuanNvblwiKTtcbiAgY29uc3QgcmVnaXN0cnlGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtcmVnaXN0cnkuanNvbi5iclwiKTtcbiAgY29uc3QgcmVnaXN0cnkgPSByZWdpc3RyeUJ5dGVzID8/IChleGlzdHNTeW5jKHJlZ2lzdHJ5RmlsZSkgPyByZWFkRmlsZVN5bmMocmVnaXN0cnlGaWxlKSA6IHVuZGVmaW5lZCk7XG4gIGlmIChyZWdpc3RyeSkgc291cmNlSGFzaGVzW1wibWFuYWdlZC1yZWdpc3RyeS5qc29uLmJyXCJdID0gc2hhMjU2KHJlZ2lzdHJ5KTtcbiAgY29uc3QgYm9vdHN0cmFwID0gZXhpc3RzU3luYyhib290c3RyYXBGaWxlKVxuICAgID8gcmVjb3JkKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGJvb3RzdHJhcEZpbGUsIFwidXRmOFwiKSksIFwiSW52YWxpZCBtYW5hZ2VkIGJvb3RzdHJhcFwiKVxuICAgIDogdW5kZWZpbmVkO1xuICBpZiAoYm9vdHN0cmFwKSB7XG4gICAgaWYgKGJvb3RzdHJhcC5zY2hlbWFfdmVyc2lvbiAhPT0gMSkgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBtYW5hZ2VkIGJvb3RzdHJhcCBzY2hlbWFcIik7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1ib290c3RyYXAuanNvblwiXSA9IHNoYTI1NihyZWFkRmlsZVN5bmMoYm9vdHN0cmFwRmlsZSkpO1xuICAgIGZvciAoY29uc3QgW3BhdGgsIGVudHJ5XSBvZiBPYmplY3QuZW50cmllcyhcbiAgICAgIHJlY29yZChyZWNvcmQoYm9vdHN0cmFwLnBhY2thZ2VfbG9jaywgXCJJbnZhbGlkIGJvb3RzdHJhcCBsb2NrXCIpLnBhY2thZ2VzLCBcIkludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2VzXCIpLFxuICAgICkpIHtcbiAgICAgIGlmICghcGF0aCkgY29udGludWU7XG4gICAgICBjb25zdCB2YWx1ZSA9IHJlY29yZChlbnRyeSwgXCJJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlXCIpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMocGFja2FnZVBsYXRmb3JtKHZhbHVlKSk7XG4gICAgICBpZiAoc2VsZWN0ZWQubGVuZ3RoKVxuICAgICAgICBpbnB1dHMucHVzaChcbiAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgIHN0cmluZyh2YWx1ZS5yZXNvbHZlZCwgXCJJbnZhbGlkIGJvb3RzdHJhcCBVUkxcIiksXG4gICAgICAgICAgICB2YWx1ZS5pbnRlZ3JpdHksXG4gICAgICAgICAgICBgYm9vdHN0cmFwLyR7cGF0aC5yZXBsYWNlQWxsKFwiL1wiLCBcIi1cIil9LnRnemAsXG4gICAgICAgICAgICBzZWxlY3RlZCxcbiAgICAgICAgICApLFxuICAgICAgICApO1xuICAgIH1cbiAgfVxuICBjb25zdCBkZXN0aW5hdGlvbnMgPSBuZXcgTWFwPHN0cmluZywgTWFuYWdlZFNvdXJjZT4oKTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiBpbnB1dHMpIHtcbiAgICBjb25zdCBwcmV2aW91cyA9IGRlc3RpbmF0aW9ucy5nZXQoZW50cnkuZGVzdGluYXRpb24pO1xuICAgIGlmIChwcmV2aW91cyAmJiBKU09OLnN0cmluZ2lmeShwcmV2aW91cykgIT09IEpTT04uc3RyaW5naWZ5KGVudHJ5KSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgQ29uZmxpY3RpbmcgbWFuYWdlZCBpbnB1dDogJHtlbnRyeS5kZXN0aW5hdGlvbn1gKTtcbiAgICBkZXN0aW5hdGlvbnMuc2V0KGVudHJ5LmRlc3RpbmF0aW9uLCBlbnRyeSk7XG4gIH1cbiAgcmV0dXJuIG1hbmFnZWREZWNsYXJhdGlvbih7XG4gICAgc2NoZW1hX3ZlcnNpb246IDEsXG4gICAgc291cmNlX2hhc2hlczogT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHNvdXJjZUhhc2hlcykuc29ydCgpKSxcbiAgICAuLi4oYm9vdHN0cmFwID8geyBib290c3RyYXA6IHRydWUgfSA6IHt9KSxcbiAgICAuLi4ocmVnaXN0cnkgPyB7IHJlZ2lzdHJ5OiB0cnVlIH0gOiB7fSksXG4gICAgaW5wdXRzOiBbLi4uZGVzdGluYXRpb25zLnZhbHVlcygpXS5zb3J0KChhLCBiKSA9PlxuICAgICAgYS5kZXN0aW5hdGlvbiA8IGIuZGVzdGluYXRpb24gPyAtMSA6IGEuZGVzdGluYXRpb24gPiBiLmRlc3RpbmF0aW9uID8gMSA6IDAsXG4gICAgKSxcbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLHVCQUF1QixzQkFBc0I7QUFDdEQsU0FBUyxVQUFVLFFBQVEsU0FBUyxRQUFRLFNBQVMsb0JBQW9CO0FBQ3pFLFNBQVMsaUJBQWlCLDJCQUEyQjtBQUNyRCxTQUE2QixlQUFlLDBCQUEwQjtBQXlCdEUsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxZQUFZLG9CQUFvQjtBQUN6QyxTQUFTLFVBQVUsWUFBWTtBQUMvQixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGNBQWMsb0JBQW9CO0FBQzNDO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1A7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUNQLFNBQVMsZ0JBQWdCLGNBQWMsb0JBQW9CO0FBQzNEO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBRVAsU0FBUyxnQkFBZ0IsT0FBaUQ7QUFDeEUsU0FBTyxPQUFPO0FBQUEsSUFDWixDQUFDLE1BQU0sT0FBTyxNQUFNLEVBQUU7QUFBQSxNQUFRLENBQUMsUUFDN0IsTUFBTSxHQUFHLE1BQU0sU0FBWSxDQUFDLElBQUksQ0FBQyxDQUFDLEtBQUssUUFBUSxNQUFNLEdBQUcsR0FBRywwQkFBMEIsQ0FBQyxDQUFDO0FBQUEsSUFDekY7QUFBQSxFQUNGO0FBQ0Y7QUFFTyxTQUFTLFlBQVksT0FBeUI7QUFDbkQsUUFBTSxXQUFXLE9BQU8sT0FBTywyQkFBMkI7QUFDMUQsU0FBTztBQUFBLElBQ0wsVUFBVSxPQUFPO0FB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QUFDRCxVQUFJLENBQUMsS0FBTTtBQUNYLFlBQU0sUUFBUSxPQUFPLE9BQU8sMkJBQTJCO0FBQ3ZELFlBQU0sV0FBVyxVQUFVLGdCQUFnQixLQUFLLENBQUM7QUFDakQsVUFBSSxTQUFTO0FBQ1gsZUFBTztBQUFBLFVBQ0w7QUFBQSxZQUNFLE9BQU8sTUFBTSxVQUFVLHVCQUF1QjtBQUFBLFlBQzlDLE1BQU07QUFBQSxZQUNOLGFBQWEsS0FBSyxXQUFXLEtBQUssR0FBRyxDQUFDO0FBQUEsWUFDdEM7QUFBQSxVQUNGO0FBQUEsUUFDRjtBQUFBLElBQ0o7QUFBQSxFQUNGO0FBQ0EsUUFBTSxlQUFlLG9CQUFJLElBQTJCO0FBQ3BELGFBQVcsU0FBUyxRQUFRO0FBQzFCLFVBQU0sV0FBVyxhQUFhLElBQUksTUFBTSxXQUFXO0FBQ25ELFFBQUksWUFBWSxLQUFLLFVBQVUsUUFBUSxNQUFNLEtBQUssVUFBVSxLQUFLO0FBQy9ELFlBQU0sSUFBSSxNQUFNLDhCQUE4QixNQUFNLFdBQVcsRUFBRTtBQUNuRSxpQkFBYSxJQUFJLE1BQU0sYUFBYSxLQUFLO0FBQUEsRUFDM0M7QUFDQSxTQUFPLG1CQUFtQjtBQUFBLElBQ3hCLGdCQUFnQjtBQUFBLElBQ2hCLGVBQWUsT0FBTyxZQUFZLE9BQU8sUUFBUSxZQUFZLEVBQUUsS0FBSyxDQUFDO0FBQUEsSUFDckUsR0FBSSxZQUFZLEVBQUUsV0FBVyxLQUFLLElBQUksQ0FBQztBQUFBLElBQ3ZDLEdBQUksV0FBVyxFQUFFLFVBQVUsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUNyQyxRQUFRLENBQUMsR0FBRyxhQUFhLE9BQU8sQ0FBQyxFQUFFO0FBQUEsTUFBSyxDQUFDLEdBQUcsTUFDMUMsRUFBRSxjQUFjLEVBQUUsY0FBYyxLQUFLLEVBQUUsY0FBYyxFQUFFLGNBQWMsSUFBSTtBQUFBLElBQzNFO0FBQUEsRUFDRixDQUFDO0FBQ0g7IiwibmFtZXMiOlsicGxhdGZvcm1zIiwic2hhMjU2Iiwicm9vdCJdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNoZWNrLWlucHV0cy5tanMifQ==
