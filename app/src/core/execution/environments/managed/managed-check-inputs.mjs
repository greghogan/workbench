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
  const registryFile = join(root, "managed-registry.sha256");
  const registry = registryBytes ?? (existsSync(registryFile) ? readFileSync(registryFile) : void 0);
  if (registry) {
    if (!/^[a-f0-9]{64}\n$/.test(registry.toString("utf8"))) throw new Error("Invalid managed npm registry pin");
    sourceHashes["managed-registry.sha256"] = sha256(registry);
  }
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBhc3NlcnRHcmFkbGVDaGVja3N1bXMsIG1hdmVuQ2hlY2tzdW1zIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvbWF2ZW4vbWF2ZW4tbG9jay5tanNcIjtcbmltcG9ydCB7IHJlcXVpcmVkLCByZWNvcmQsIHJlY29yZHMsIHN0cmluZywgc3RyaW5ncywgc3RyaW5nUmVjb3JkIH0gZnJvbSBcIi4uLy4uLy4uL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgc2hhMjU2SW50ZWdyaXR5LCBkZXBlbmRlbmN5SW5wdXRIYXNoIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvZGVwZW5kZW5jeS1pZGVudGl0eS5tanNcIjtcbmltcG9ydCB7IHR5cGUgTWFuYWdlZFNvdXJjZSwgbWFuYWdlZFNvdXJjZSwgbWFuYWdlZERlY2xhcmF0aW9uIH0gZnJvbSBcIi4vbWFuYWdlZC1zb3VyY2UtY29udHJhY3QubWpzXCI7XG5leHBvcnQgaW50ZXJmYWNlIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIG9zPzogc3RyaW5nW107XG4gIGNwdT86IHN0cmluZ1tdO1xuICBsaWJjPzogc3RyaW5nW107XG59XG5leHBvcnQgaW50ZXJmYWNlIE5wbUxvY2tlZFBhY2thZ2UgZXh0ZW5kcyBQYWNrYWdlUGxhdGZvcm0ge1xuICByZXNvbHV0aW9uPzogeyB0YXJiYWxsPzogc3RyaW5nOyBpbnRlZ3JpdHk/OiBzdHJpbmcgfTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9jayB7XG4gIHBhY2thZ2VzPzogUmVjb3JkPHN0cmluZywgTnBtTG9ja2VkUGFja2FnZT47XG59XG5leHBvcnQgaW50ZXJmYWNlIEJvb3RzdHJhcFBhY2thZ2UgZXh0ZW5kcyBQYWNrYWdlUGxhdGZvcm0ge1xuICB2ZXJzaW9uOiBzdHJpbmc7XG4gIHJlc29sdmVkOiBzdHJpbmc7XG4gIGludGVncml0eTogc3RyaW5nO1xufVxuZXhwb3J0IGludGVyZmFjZSBNYW5hZ2VkQm9vdHN0cmFwIHtcbiAgc2NoZW1hX3ZlcnNpb246IG51bWJlcjtcbiAgcGFja2FnZV9qc29uOiB1bmtub3duO1xuICBwYWNrYWdlX2xvY2s6IHsgcGFja2FnZXM6IFJlY29yZDxzdHJpbmcsIEJvb3RzdHJhcFBhY2thZ2U+IH07XG4gIHByb29mczogdW5rbm93bltdO1xufVxuaW1wb3J0IHR5cGUgeyBCaW5hcnlMaWtlIH0gZnJvbSBcImNyeXB0b1wiO1xuXG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgYmFzZW5hbWUsIGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBwYXJzZVRvbWwgfSBmcm9tIFwiLi4vLi4vLi4vY29uZmlndXJhdGlvbi9ydW50aW1lLXBhcnNlcnMubWpzXCI7XG5pbXBvcnQgeyBwbnBtUGFja2FnZXMsIHBucG1JZGVudGl0eSB9IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3BucG0tbG9jay5tanNcIjtcbmltcG9ydCB7XG4gIHJha3VBcmNoaXZlRGVzdGluYXRpb24sXG4gIHJha3VBcmNoaXZlSW50ZWdyaXR5LFxuICByYWt1SW5wdXRGaWxlcyxcbiAgcmFrdUxvY2tGaWxlLFxuICByZWFkUmFrdUxvY2ssXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3Jha3UtbG9jay5tanNcIjtcbmltcG9ydCB7XG4gIHJhY2tldEFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFja2V0SW5wdXRzLFxuICByYWNrZXRMb2NrRmlsZSxcbiAgcmVhZFJhY2tldExvY2ssXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL3JhY2tldC1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uLFxuICBsdWFJbnB1dEZpbGVzLFxuICBsdWFMb2NrRmlsZSxcbiAgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbixcbiAgcmVhZEx1YUFyY2hpdmVzLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9sdWEtbG9jay5tanNcIjtcblxuZnVuY3Rpb24gcGFja2FnZVBsYXRmb3JtKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgW1wib3NcIiwgXCJjcHVcIiwgXCJsaWJjXCJdLmZsYXRNYXAoKGtleSkgPT5cbiAgICAgIHZhbHVlW2tleV0gPT09IHVuZGVmaW5lZCA/IFtdIDogW1trZXksIHN0cmluZ3ModmFsdWVba2V5XSwgXCJJbnZhbGlkIHBhY2thZ2UgcGxhdGZvcm1cIildXSxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZE5wbUxvY2sodmFsdWU6IHVua25vd24pOiBOcG1Mb2NrIHtcbiAgY29uc3QgZG9jdW1lbnQgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBucG0gbG9jayBkb2N1bWVudFwiKTtcbiAgcmV0dXJuIHtcbiAgICBwYWNrYWdlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKGRvY3VtZW50LnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZXNcIikpLm1hcCgoW25hbWUsIHJhd10pID0+IHtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQocmF3LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZVwiKTtcbiAgICAgICAgY29uc3QgcmVzb2x1dGlvbiA9XG4gICAgICAgICAgZW50cnkucmVzb2x1dGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogcmVjb3JkKGVudHJ5LnJlc29sdXRpb24sIFwiSW52YWxpZCBwYWNrYWdlIHJlc29sdXRpb25cIik7XG4gICAgICAgIHJldHVybiBbXG4gICAgICAgICAgbmFtZSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICAuLi5wYWNrYWdlUGxhdGZvcm0oZW50cnkpLFxuICAgICAgICAgICAgLi4uKHJlc29sdXRpb25cbiAgICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgICByZXNvbHV0aW9uOiB7XG4gICAgICAgICAgICAgICAgICAgIC4uLihyZXNvbHV0aW9uLnRhcmJhbGwgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgdGFyYmFsbDogc3RyaW5nKHJlc29sdXRpb24udGFyYmFsbCwgXCJJbnZhbGlkIHBhY2thZ2UgdGFyYmFsbFwiKSB9KSxcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24uaW50ZWdyaXR5ID09PSB1bmRlZmluZWRcbiAgICAgICAgICAgICAgICAgICAgICA/IHt9XG4gICAgICAgICAgICAgICAgICAgICAgOiB7IGludGVncml0eTogc3RyaW5nKHJlc29sdXRpb24uaW50ZWdyaXR5LCBcIkludmFsaWQgcGFja2FnZSBpbnRlZ3JpdHlcIikgfSksXG4gICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgfSxcbiAgICAgICAgXTtcbiAgICAgIH0pLFxuICAgICksXG4gIH07XG59XG5cbmNvbnN0IHNoYTI1NiA9IChieXRlczogQmluYXJ5TGlrZSkgPT4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbmNvbnN0IHRleHQgPSAocm9vdDogc3RyaW5nLCBuYW1lOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIG5hbWUpLCBcInV0ZjhcIik7XG5cbmZ1bmN0aW9uIGFydGlmYWN0KHVybDogc3RyaW5nLCBoYXNoOiB1bmtub3duLCBkZXN0aW5hdGlvbjogc3RyaW5nLCBwbGF0Zm9ybXM/OiBzdHJpbmdbXSkge1xuICByZXR1cm4gbWFuYWdlZFNvdXJjZSh7IHVybCwgaGFzaCwgZGVzdGluYXRpb24sIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pIH0pO1xufVxuXG5mdW5jdGlvbiBwbGF0Zm9ybXMoZW50cnk6IFBhY2thZ2VQbGF0Zm9ybSkge1xuICBjb25zdCBhY2NlcHRzID0gKHZhbHVlczogc3RyaW5nW10gfCB1bmRlZmluZWQsIHNlbGVjdGVkOiBzdHJpbmcpID0+XG4gICAgIXZhbHVlcyB8fFxuICAgICghdmFsdWVzLmluY2x1ZGVzKGAhJHtzZWxlY3RlZH1gKSAmJlxuICAgICAgKCF2YWx1ZXMuc29tZSgodmFsdWUpID0+ICF2YWx1ZS5zdGFydHNXaXRoKFwiIVwiKSkgfHwgdmFsdWVzLmluY2x1ZGVzKHNlbGVjdGVkKSkpO1xuICByZXR1cm4gW1wieDY0XCIsIFwiYXJtNjRcIl1cbiAgICAuZmlsdGVyKChhcmNoKSA9PiBhY2NlcHRzKGVudHJ5Lm9zLCBcImxpbnV4XCIpICYmIGFjY2VwdHMoZW50cnkuY3B1LCBhcmNoKSAmJiBhY2NlcHRzKGVudHJ5LmxpYmMsIFwiZ2xpYmNcIikpXG4gICAgLm1hcCgoYXJjaCkgPT4gYGxpbnV4LSR7YXJjaH1gKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG5wbUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwYWNrYWdlcyA9IHJlYWROcG1Mb2NrKHsgcGFja2FnZXM6IHBucG1QYWNrYWdlcyh0ZXh0KHJvb3QsIFwicG5wbS1sb2NrLnlhbWxcIikpIH0pLnBhY2thZ2VzID8/IHt9O1xuICByZXR1cm4gT2JqZWN0LmVudHJpZXMocGFja2FnZXMpLmZsYXRNYXAoKFtrZXksIGVudHJ5XSkgPT4ge1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcGxhdGZvcm1zKGVudHJ5KTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IHsgbmFtZSwgdmVyc2lvbiB9ID0gcG5wbUlkZW50aXR5KGtleSk7XG4gICAgaWYgKCEvXltBLVphLXowLTkuK18tXSskLy50ZXN0KHZlcnNpb24pIHx8ICEvXihAW2EtejAtOS5fLV0rXFwvKT9bYS16MC05Ll8tXSskLy50ZXN0KG5hbWUpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBVbnN1cHBvcnRlZCBsb2NrZWQgbnBtIHNvdXJjZTogJHtrZXl9YCk7XG4gICAgY29uc3QgdXJsID1cbiAgICAgIGVudHJ5LnJlc29sdXRpb24/LnRhcmJhbGwgPz9cbiAgICAgIGBodHRwczovL3JlZ2lzdHJ5Lm5wbWpzLm9yZy8ke25hbWV9Ly0vJHtTdHJpbmcobmFtZS5zcGxpdChcIi9cIikuYXQoLTEpKX0tJHt2ZXJzaW9ufS50Z3pgO1xuICAgIHJldHVybiBbYXJ0aWZhY3QodXJsLCBlbnRyeS5yZXNvbHV0aW9uPy5pbnRlZ3JpdHksIGBucG0vJHtuYW1lLnJlcGxhY2VBbGwoXCIvXCIsIFwiLVwiKX0tJHt2ZXJzaW9ufS50Z3pgLCBzZWxlY3RlZCldO1xuICB9KTtcbn1cblxuY29uc3QgZ3JhZGxlVmVyaWZpY2F0aW9uID0gXCJncmFkbGUvdmVyaWZpY2F0aW9uLW1ldGFkYXRhLnhtbFwiO1xuXG5leHBvcnQgZnVuY3Rpb24gbWF2ZW5DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgY2hlY2tzdW1zID0gbWF2ZW5DaGVja3N1bXModGV4dChyb290LCBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIikpO1xuICBpZiAoZXhpc3RzU3luYyhqb2luKHJvb3QsIGdyYWRsZVZlcmlmaWNhdGlvbikpKSBhc3NlcnRHcmFkbGVDaGVja3N1bXModGV4dChyb290LCBncmFkbGVWZXJpZmljYXRpb24pLCBjaGVja3N1bXMpO1xuICBjb25zdCBvcmlnaW5zRmlsZSA9IFwiLm12bi9jaGVja3N1bXMvb3JpZ2lucy5qc29uXCI7XG4gIGNvbnN0IG9yaWdpbnMgPSBleGlzdHNTeW5jKGpvaW4ocm9vdCwgb3JpZ2luc0ZpbGUpKVxuICAgID8gc3RyaW5nUmVjb3JkKEpTT04ucGFyc2UodGV4dChyb290LCBvcmlnaW5zRmlsZSkpLCBcIkludmFsaWQgTWF2ZW4gYXJ0aWZhY3Qgb3JpZ2luc1wiKVxuICAgIDoge307XG4gIGZvciAoY29uc3QgW3BhdGgsIG9yaWdpbl0gb2YgT2JqZWN0LmVudHJpZXMob3JpZ2lucykpIHtcbiAgICBpZiAoIWNoZWNrc3Vtcy5oYXMocGF0aCkgfHwgIW5ldyBVUkwob3JpZ2luKS5wYXRobmFtZS5lbmRzV2l0aChcIi9cIiArIHBhdGgpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBNYXZlbiBvcmlnaW4gZG9lcyBub3QgbWF0Y2ggYSBsb2NrZWQgYXJ0aWZhY3Q6ICR7cGF0aH1gKTtcbiAgfVxuICByZXR1cm4gQXJyYXkuZnJvbShjaGVja3N1bXMsIChbcGF0aCwgZGlnZXN0XSkgPT5cbiAgICBhcnRpZmFjdChcbiAgICAgIG9yaWdpbnNbcGF0aF0gPz8gYGh0dHBzOi8vbWF2ZW4tY2VudHJhbC5zdG9yYWdlLWRvd25sb2FkLmdvb2dsZWFwaXMuY29tL21hdmVuMi8ke3BhdGh9YCxcbiAgICAgIHNoYTI1NkludGVncml0eShkaWdlc3QpLFxuICAgICAgYG1hdmVuLyR7cGF0aH1gLFxuICAgICksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5TG9ja0NoZWNrc3Vtcyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKTtcbiAgY29uc3Qgc2VjdGlvbiA9IC8oPzpefFxcbilDSEVDS1NVTVNcXG4oW1xcc1xcU10qPykoPz1cXG5bQS1aXXwkKS8uZXhlYyhsb2NrKT8uWzFdO1xuICBpZiAoc2VjdGlvbiA9PT0gdW5kZWZpbmVkKSB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBnZW1zIHJlcXVpcmUgdGhlIGxvY2sncyBDSEVDS1NVTVMgc2VjdGlvblwiKTtcbiAgcmV0dXJuIFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfShbQS1aYS16MC05Ll8tXSspIFxcKChbQS1aYS16MC05Ll8tXSspXFwpIHNoYTI1Nj0oW2EtZjAtOV17NjR9KSQvZ20pXS5tYXAoKG1hdGNoKSA9PiB7XG4gICAgY29uc3QgdmVyc2lvbiA9IHJlcXVpcmVkKG1hdGNoWzJdLCBcIk1pc3NpbmcgZ2VtIHZlcnNpb25cIik7XG4gICAgcmV0dXJuIHtcbiAgICAgIGFyY2hpdmU6IGAke1N0cmluZyhtYXRjaFsxXSl9LSR7dmVyc2lvbn0uZ2VtYCxcbiAgICAgIHZlcnNpb24sXG4gICAgICBjaGVja3N1bTogcmVxdWlyZWQobWF0Y2hbM10sIFwiTWlzc2luZyBnZW0gY2hlY2tzdW1cIiksXG4gICAgfTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBsb2NrZWRCdW5kbGVyVmVyc2lvbihyb290OiBzdHJpbmcpOiBzdHJpbmcgfCB1bmRlZmluZWQge1xuICByZXR1cm4gLyg/Ol58XFxyP1xcbilCVU5ETEVEIFdJVEhcXHI/XFxuICsoWzAtOV0rKD86XFwuWzAtOV0rKXsyfSlcXHMqJC8uZXhlYyh0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpKT8uWzFdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gdmVyaWZ5QnVuZGxlckNoZWNrc3VtKHJvb3Q6IHN0cmluZywgdmVyc2lvbjogc3RyaW5nLCBzaGEyNTY6IHN0cmluZyk6IHZvaWQge1xuICBpZiAoIS9eQ0hFQ0tTVU1TXFxyPyQvbS50ZXN0KHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpKSByZXR1cm47XG4gIGNvbnN0IHNlbGVjdGVkID0gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmluZCgoeyBhcmNoaXZlIH0pID0+IGFyY2hpdmUgPT09IGBidW5kbGVyLSR7dmVyc2lvbn0uZ2VtYCk7XG4gIGlmIChzZWxlY3RlZCAmJiBzZWxlY3RlZC5jaGVja3N1bSAhPT0gc2hhMjU2KVxuICAgIHRocm93IG5ldyBFcnJvcihgR2VtZmlsZS5sb2NrOiBCdW5kbGVyICR7dmVyc2lvbn0gY2hlY2tzdW0gZGlmZmVycyBmcm9tIHRoZSB0cnVzdGVkIGJvb3RzdHJhcGApO1xufVxuXG5leHBvcnQgY29uc3QgZ2VtUHVibGlzaGVyRmlsZSA9IFwid29ya2JlbmNoL2dlbS1wdWJsaXNoZXJzLmpzb25cIjtcbmV4cG9ydCBjb25zdCBnZW1BdHRlc3RhdGlvblVybCA9IChhcmNoaXZlOiBzdHJpbmcpID0+XG4gIGBodHRwczovL3J1YnlnZW1zLm9yZy9hcGkvdjEvYXR0ZXN0YXRpb25zLyR7YXJjaGl2ZS5zbGljZSgwLCAtNCl9Lmpzb25gO1xuXG5leHBvcnQgZnVuY3Rpb24gZ2VtUHVibGlzaGVycyhyb290OiBzdHJpbmcpOiBNYXA8c3RyaW5nLCB7IHB1Ymxpc2hlcjogc3RyaW5nOyBwcm9vZl9zaGEyNTY6IHN0cmluZzsgYnVuZGxlPzogc3RyaW5nIH0+IHtcbiAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpKSByZXR1cm4gbmV3IE1hcCgpO1xuICByZXR1cm4gbmV3IE1hcChcbiAgICBPYmplY3QuZW50cmllcyhyZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KHJvb3QsIGdlbVB1Ymxpc2hlckZpbGUpKSwgXCJJbnZhbGlkIGdlbSBwdWJsaXNoZXJzXCIpKS5tYXAoKFtuYW1lLCB2YWx1ZV0pID0+IHtcbiAgICAgIGNvbnN0IGVudHJ5ID0gcmVjb3JkKHZhbHVlLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlciBlbnRyeVwiKTtcbiAgICAgIGNvbnN0IHB1Ymxpc2hlciA9IHN0cmluZyhlbnRyeS5wdWJsaXNoZXIsIFwiTWlzc2luZyBnZW0gcHVibGlzaGVyXCIpO1xuICAgICAgY29uc3QgcHJvb2YgPSBzdHJpbmcoZW50cnkucHJvb2Zfc2hhMjU2LCBcIk1pc3NpbmcgUnVieUdlbXMgcHJvb2YgZGlnZXN0XCIpO1xuICAgICAgaWYgKCEvXmh0dHBzOlxcL1xcL2dpdGh1YlxcLmNvbVxcL1teXFxzXSskLy50ZXN0KHB1Ymxpc2hlcikgfHwgIS9eW2EtZjAtOV17NjR9JC8udGVzdChwcm9vZikpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBwdWJsaXNoZXIgb3IgcHJvb2YgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICBjb25zdCBidW5kbGUgPVxuICAgICAgICBlbnRyeS5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICAgID8gdW5kZWZpbmVkXG4gICAgICAgICAgOiBKU09OLnN0cmluZ2lmeShyZWNvcmQoZW50cnkuYnVuZGxlLCBcIkludmFsaWQgUnVieUdlbXMgYXR0ZXN0YXRpb24gYnVuZGxlXCIpKTtcbiAgICAgIGlmIChidW5kbGUgIT09IHVuZGVmaW5lZCAmJiBzaGEyNTYoYnVuZGxlKSAhPT0gcHJvb2YpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgUmV0YWluZWQgUnVieUdlbXMgYXR0ZXN0YXRpb24gZG9lcyBub3QgbWF0Y2ggaXRzIGRpZ2VzdCBmb3IgJHtuYW1lfWApO1xuICAgICAgcmV0dXJuIFtuYW1lLCB7IHB1Ymxpc2hlciwgcHJvb2Zfc2hhMjU2OiBwcm9vZiwgLi4uKGJ1bmRsZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IGJ1bmRsZSB9KSB9XTtcbiAgICB9KSxcbiAgKTtcbn1cblxuLyoqIFJlZ2lzdHJ5IHF1ZXJpZXMgbXVzdCBuZXZlciBzZW5kIHByaXZhdGUsIEdpdCBvciBwYXRoIGRlcGVuZGVuY3kgbmFtZXMgdG8gUnVieUdlbXMuICovXG5leHBvcnQgZnVuY3Rpb24gcHVibGljR2VtQXJjaGl2ZXMocm9vdDogc3RyaW5nKTogU2V0PHN0cmluZz4ge1xuICBjb25zdCBmb3VuZCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IHNlY3Rpb24gb2YgdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKVxuICAgIC5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpXG4gICAgLnNwbGl0KC9eKD89W0EtWl0pL20pKSB7XG4gICAgaWYgKCFzZWN0aW9uLnN0YXJ0c1dpdGgoXCJHRU1cXG5cIikpIGNvbnRpbnVlO1xuICAgIGNvbnN0IHJlbW90ZXMgPSBbLi4uc2VjdGlvbi5tYXRjaEFsbCgvXiB7Mn1yZW1vdGU6ICguKykkL2dtKV07XG4gICAgaWYgKHJlbW90ZXMubGVuZ3RoID4gMSAmJiByZW1vdGVzLnNvbWUoKG0pID0+IC9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChtWzFdID8/IFwiXCIpKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlRoZSBsb2NrIG11c3QgZGlzdGluZ3Vpc2ggUnVieUdlbXMgZnJvbSBvdGhlciByZWdpc3RyaWVzIGJlZm9yZSB2ZXJpZnlpbmcgaXRzIHB1Ymxpc2hlcnNcIik7XG4gICAgaWYgKHJlbW90ZXMubGVuZ3RoICE9PSAxIHx8ICEvXmh0dHBzOlxcL1xcL3J1YnlnZW1zXFwub3JnXFwvPyQvLnRlc3QocmVtb3Rlc1swXT8uWzFdID8/IFwiXCIpKSBjb250aW51ZTtcbiAgICBmb3IgKGNvbnN0IG1hdGNoIG9mIHNlY3Rpb24ubWF0Y2hBbGwoL14gezR9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkkL2dtKSlcbiAgICAgIGZvdW5kLmFkZChgJHtTdHJpbmcobWF0Y2hbMV0pfS0ke1N0cmluZyhtYXRjaFsyXSl9LmdlbWApO1xuICB9XG4gIHJldHVybiBmb3VuZDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlNYW5hZ2VkUGxhdGZvcm1zKHZlcnNpb246IHN0cmluZykge1xuICBjb25zdCBwbGF0Zm9ybSA9IHZlcnNpb24ucmVwbGFjZSgvXlswLTldKyg/OlxcLlswLTldKykqKD86XFwucHJlXFwuWzAtOV0rKT8vLCBcIlwiKTtcbiAgcmV0dXJuICFwbGF0Zm9ybVxuICAgID8gW1wibGludXgteDY0XCIsIFwibGludXgtYXJtNjRcIl1cbiAgICA6IHBsYXRmb3JtID09PSBcIi14ODZfNjQtbGludXgtZ251XCJcbiAgICAgID8gW1wibGludXgteDY0XCJdXG4gICAgICA6IHBsYXRmb3JtID09PSBcIi1hYXJjaDY0LWxpbnV4LWdudVwiXG4gICAgICAgID8gW1wibGludXgtYXJtNjRcIl1cbiAgICAgICAgOiBbXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlDaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgcHVibGlzaGVycyA9IGdlbVB1Ymxpc2hlcnMocm9vdCk7XG4gIGNvbnN0IHB1YmxpY0FyY2hpdmVzID0gcHVibGljR2VtQXJjaGl2ZXMocm9vdCk7XG4gIC8vIEJ1bmRsZXIgaXMgaW4gQ0hFQ0tTVU1TIGFuZCBCVU5ETEVEIFdJVEggZXZlbiB3aGVuIGl0IGlzIGFic2VudCBmcm9tIHRoZSBwcm9qZWN0J3MgR0VNIHNwZWNzLlxuICBjb25zdCBib290c3RyYXAgPSBsb2NrZWRCdW5kbGVyVmVyc2lvbihyb290KTtcbiAgaWYgKGJvb3RzdHJhcCkgcHVibGljQXJjaGl2ZXMuYWRkKGBidW5kbGVyLSR7Ym9vdHN0cmFwfS5nZW1gKTtcbiAgcmV0dXJuIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3QpLmZsYXRNYXAoKHsgYXJjaGl2ZSwgdmVyc2lvbiwgY2hlY2tzdW0gfSkgPT4ge1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbik7XG4gICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICBpZiAoIXB1YmxpY0FyY2hpdmVzLmhhcyhhcmNoaXZlKSkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IHBpbiA9IHB1Ymxpc2hlcnMuZ2V0KGFyY2hpdmUpO1xuICAgIHJldHVybiBbXG4gICAgICBhcnRpZmFjdChgaHR0cHM6Ly9ydWJ5Z2Vtcy5vcmcvZG93bmxvYWRzLyR7YXJjaGl2ZX1gLCBzaGEyNTZJbnRlZ3JpdHkoY2hlY2tzdW0pLCBgZ2Vtcy8ke2FyY2hpdmV9YCwgc2VsZWN0ZWQpLFxuICAgICAgLi4uKHBpbj8uYnVuZGxlID09PSB1bmRlZmluZWRcbiAgICAgICAgPyBbXG4gICAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgICAgZ2VtQXR0ZXN0YXRpb25VcmwoYXJjaGl2ZSksXG4gICAgICAgICAgICAgIHNoYTI1NkludGVncml0eShwaW4/LnByb29mX3NoYTI1NiA/PyBzaGEyNTYoXCJbXVwiKSksXG4gICAgICAgICAgICAgIGBnZW0tcHJvb2ZzLyR7YXJjaGl2ZX0uanNvbmAsXG4gICAgICAgICAgICAgIHNlbGVjdGVkLFxuICAgICAgICAgICAgKSxcbiAgICAgICAgICBdXG4gICAgICAgIDogW10pLFxuICAgIF07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY2FyZ29DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbCh0ZXh0KHJvb3QsIFwiQ2FyZ28ubG9ja1wiKSk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZSwgXCJJbnZhbGlkIENhcmdvIGxvY2sgcGFja2FnZXNcIilcbiAgICAuZmlsdGVyKChlbnRyeSkgPT4gZW50cnkuc291cmNlKVxuICAgIC5tYXAoKGVudHJ5KSA9PiB7XG4gICAgICBpZiAoXG4gICAgICAgIGVudHJ5LnNvdXJjZSAhPT0gXCJyZWdpc3RyeStodHRwczovL2dpdGh1Yi5jb20vcnVzdC1sYW5nL2NyYXRlcy5pby1pbmRleFwiIHx8XG4gICAgICAgIHR5cGVvZiBlbnRyeS5jaGVja3N1bSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgICAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGVudHJ5LmNoZWNrc3VtKVxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBDYXJnbyBzb3VyY2U6ICR7U3RyaW5nKGVudHJ5Lm5hbWUpfWApO1xuICAgICAgY29uc3QgY3JhdGUgPSBzdHJpbmcoZW50cnkubmFtZSwgXCJNaXNzaW5nIGNyYXRlIG5hbWVcIiksXG4gICAgICAgIHZlcnNpb24gPSBzdHJpbmcoZW50cnkudmVyc2lvbiwgXCJNaXNzaW5nIGNyYXRlIHZlcnNpb25cIik7XG4gICAgICBjb25zdCBuYW1lID0gYCR7Y3JhdGV9LSR7dmVyc2lvbn0uY3JhdGVgO1xuICAgICAgcmV0dXJuIGFydGlmYWN0KFxuICAgICAgICBgaHR0cHM6Ly9zdGF0aWMuY3JhdGVzLmlvL2NyYXRlcy8ke2NyYXRlfS8ke25hbWV9YCxcbiAgICAgICAgc2hhMjU2SW50ZWdyaXR5KGVudHJ5LmNoZWNrc3VtKSxcbiAgICAgICAgYGNhcmdvLyR7bmFtZX1gLFxuICAgICAgKTtcbiAgICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHB5dGhvbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJ1di5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgUHl0aG9uIGxvY2sgcGFja2FnZXNcIikuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgW1xuICAgICAgLi4uKGVudHJ5LnNkaXN0ID09PSB1bmRlZmluZWQgPyBbXSA6IFtyZWNvcmQoZW50cnkuc2Rpc3QsIFwiSW52YWxpZCBzb3VyY2UgZGlzdHJpYnV0aW9uXCIpXSksXG4gICAgICAuLi5yZWNvcmRzKGVudHJ5LndoZWVscyA/PyBbXSwgXCJJbnZhbGlkIGxvY2tlZCB3aGVlbHNcIiksXG4gICAgXS5mbGF0TWFwKCh2YWx1ZSkgPT4ge1xuICAgICAgY29uc3QgZmlsZSA9IHtcbiAgICAgICAgdXJsOiBzdHJpbmcodmFsdWUudXJsLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IFVSTFwiKSxcbiAgICAgICAgaGFzaDogc3RyaW5nKHZhbHVlLmhhc2gsIFwiSW52YWxpZCBQeXRob24gYXJ0aWZhY3QgaGFzaFwiKSxcbiAgICAgIH07XG4gICAgICBjb25zdCBuYW1lID0gYmFzZW5hbWUobmV3IFVSTChmaWxlLnVybCkucGF0aG5hbWUpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPVxuICAgICAgICAhbmFtZS5lbmRzV2l0aChcIi53aGxcIikgfHwgbmFtZS5lbmRzV2l0aChcIi1hbnkud2hsXCIpXG4gICAgICAgICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgICAgICAgIDogW1wieDY0XCIsIFwiYXJtNjRcIl1cbiAgICAgICAgICAgICAgLmZpbHRlcigoYXJjaCkgPT4gbmV3IFJlZ0V4cChgbWFueWxpbnV4W14vXSoke2FyY2ggPT09IFwieDY0XCIgPyBcIng4Nl82NFwiIDogXCJhYXJjaDY0XCJ9YCkudGVzdChuYW1lKSlcbiAgICAgICAgICAgICAgLm1hcCgoYXJjaCkgPT4gYGxpbnV4LSR7YXJjaH1gKTtcbiAgICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgICBpZiAoIS9ec2hhMjU2OlthLWYwLTldezY0fSQvLnRlc3QoZmlsZS5oYXNoKSkgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIGxvY2tlZCBQeXRob24gaW50ZWdyaXR5OiAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW2FydGlmYWN0KGZpbGUudXJsLCBzaGEyNTZJbnRlZ3JpdHkoZmlsZS5oYXNoLnNsaWNlKDcpKSwgYHB5dGhvbi8ke25hbWV9YCwgc2VsZWN0ZWQpXTtcbiAgICB9KSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXBvc2VyQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIHJldHVybiBbXCIuXCIsIFwidG9vbHNcIiwgXCJ0b29scy9jb21wYXRcIl0uZmxhdE1hcCgoZGlyZWN0b3J5KSA9PiB7XG4gICAgY29uc3QgYmFzZSA9IGpvaW4ocm9vdCwgZGlyZWN0b3J5KTtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihiYXNlLCBcImNvbXBvc2VyLmxvY2tcIikpKSByZXR1cm4gW107XG4gICAgY29uc3QgbG9jayA9IHJlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSwgXCJJbnZhbGlkIENvbXBvc2VyIGxvY2tcIik7XG4gICAgY29uc3QgY2hlY2tzdW1zID0gc3RyaW5nUmVjb3JkKEpTT04ucGFyc2UodGV4dChiYXNlLCBcIi5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiKSksIFwiSW52YWxpZCBDb21wb3NlciBjaGVja3N1bXNcIik7XG4gICAgcmV0dXJuIFtcbiAgICAgIC4uLnJlY29yZHMobG9jay5wYWNrYWdlcywgXCJJbnZhbGlkIENvbXBvc2VyIHBhY2thZ2VzXCIpLFxuICAgICAgLi4ucmVjb3Jkcyhsb2NrW1wicGFja2FnZXMtZGV2XCJdLCBcIkludmFsaWQgQ29tcG9zZXIgZGV2IHBhY2thZ2VzXCIpLFxuICAgIF1cbiAgICAgIC5tYXAoKGVudHJ5KSA9PiAoeyBlbnRyeSwgZGlzdDogcmVjb3JkKGVudHJ5LmRpc3QsIFwiTWlzc2luZyBDb21wb3NlciBkaXN0cmlidXRpb25cIikgfSkpXG4gICAgICAuZmlsdGVyKCh7IGRpc3QgfSkgPT4gZGlzdC50eXBlICE9PSBcInBhdGhcIilcbiAgICAgIC5tYXAoKHsgZW50cnksIGRpc3QgfSkgPT4gKHtcbiAgICAgICAgbmFtZTogc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBDb21wb3NlciBwYWNrYWdlIG5hbWVcIiksXG4gICAgICAgIHZlcnNpb246IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSB2ZXJzaW9uXCIpLFxuICAgICAgICBkaXN0LFxuICAgICAgfSkpXG4gICAgICAubWFwKChlbnRyeSkgPT4ge1xuICAgICAgICBjb25zdCByZWZlcmVuY2UgPVxuICAgICAgICAgIGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSB1bmRlZmluZWQgfHwgZW50cnkuZGlzdC5yZWZlcmVuY2UgPT09IG51bGxcbiAgICAgICAgICAgID8gXCJcIlxuICAgICAgICAgICAgOiBzdHJpbmcoZW50cnkuZGlzdC5yZWZlcmVuY2UsIFwiSW52YWxpZCBkaXN0cmlidXRpb24gcmVmZXJlbmNlXCIpO1xuICAgICAgICBjb25zdCBrZXkgPSBgJHtlbnRyeS5uYW1lfUAke2VudHJ5LnZlcnNpb259IyR7cmVmZXJlbmNlfWA7XG4gICAgICAgIGNvbnN0IGRpZ2VzdCA9IGNoZWNrc3Vtc1trZXldO1xuICAgICAgICBpZiAoIWRpZ2VzdCB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGRpZ2VzdCkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyByZXZpZXdlZCBDb21wb3NlciBpbnRlZ3JpdHk6ICR7a2V5fWApO1xuICAgICAgICByZXR1cm4gYXJ0aWZhY3QoXG4gICAgICAgICAgc3RyaW5nKGVudHJ5LmRpc3QudXJsLCBcIkludmFsaWQgQ29tcG9zZXIgVVJMXCIpLFxuICAgICAgICAgIHNoYTI1NkludGVncml0eShkaWdlc3QpLFxuICAgICAgICAgIGBjb21wb3Nlci8ke2RpcmVjdG9yeSA9PT0gXCIuXCIgPyBcImFwcGxpY2F0aW9uXCIgOiBkaXJlY3Rvcnl9LyR7ZW50cnkubmFtZX0vJHtkaWdlc3R9LnppcGAsXG4gICAgICAgICk7XG4gICAgICB9KTtcbiAgfSk7XG59XG5cbmludGVyZmFjZSBNYW5hZ2VkRXh0cmFJbnB1dE92ZXJyaWRlIHtcbiAgaW52ZW50b3J5OiBCdWZmZXI7XG4gIHNvdXJjZUJ5dGVzOiBSZWFkb25seU1hcDxzdHJpbmcsIEJ1ZmZlcj47XG59XG5cbi8qKiBBIGJ1aWxkZXIgY29uc3VtZXMgdGhlc2UgZGVwZW5kZW5jeSBpZGVudGl0aWVzOyBkZXBlbmRlbmN5IHJlc29sdXRpb24gc3RheXMgaW4gdGhlIGxhbmd1YWdlJ3MgbG9jay4gKi9cbmV4cG9ydCBmdW5jdGlvbiBtYW5hZ2VkQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nLCByZWdpc3RyeUJ5dGVzPzogQnVmZmVyLCBwcm9wb3NlZEV4dHJhPzogTWFuYWdlZEV4dHJhSW5wdXRPdmVycmlkZSkge1xuICBjb25zdCBpbnB1dHM6IE1hbmFnZWRTb3VyY2VbXSA9IFtdO1xuICBjb25zdCBzb3VyY2VIYXNoZXM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fTtcbiAgZm9yIChjb25zdCBbZmlsZSwgZ2VuZXJhdGUsIHNvdXJjZXNdIG9mIFtcbiAgICBbXG4gICAgICBcInBucG0tbG9jay55YW1sXCIsXG4gICAgICBucG1DaGVja0lucHV0cyxcbiAgICAgIFtcInBhY2thZ2UuanNvblwiLCBcInBucG0tbG9jay55YW1sXCIsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiLCBcIi5wbnBtZmlsZS5janNcIiwgXCIubnBtcmNcIl0sXG4gICAgXSxcbiAgICBbXG4gICAgICByYWNrZXRMb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIHJlYWRSYWNrZXRMb2NrKHJvb3QpXG4gICAgICAgICAgLmZpbHRlcigoeyBwbGF0Zm9ybXMgfSkgPT4gIXBsYXRmb3JtcyB8fCBwbGF0Zm9ybXMuc29tZSgocGxhdGZvcm0pID0+IHBsYXRmb3JtLnN0YXJ0c1dpdGgoXCJsaW51eC1cIikpKVxuICAgICAgICAgIC5tYXAoKGVudHJ5KSA9PlxuICAgICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICAgIGVudHJ5LnVybCxcbiAgICAgICAgICAgICAgc2hhMjU2SW50ZWdyaXR5KGVudHJ5LnNoYTI1NiksXG4gICAgICAgICAgICAgIHJhY2tldEFyY2hpdmVEZXN0aW5hdGlvbihlbnRyeSksXG4gICAgICAgICAgICAgIGVudHJ5LnBsYXRmb3Jtcz8uZmlsdGVyKChwbGF0Zm9ybSkgPT4gcGxhdGZvcm0uc3RhcnRzV2l0aChcImxpbnV4LVwiKSksXG4gICAgICAgICAgICApLFxuICAgICAgICAgICksXG4gICAgICByYWNrZXRJbnB1dHMsXG4gICAgXSxcbiAgICBbXCJDYXJnby5sb2NrXCIsIGNhcmdvQ2hlY2tJbnB1dHMsIFtcIkNhcmdvLnRvbWxcIiwgXCJDYXJnby5sb2NrXCJdXSxcbiAgICBbXCJ1di5sb2NrXCIsIHB5dGhvbkNoZWNrSW5wdXRzLCBbXCJweXByb2plY3QudG9tbFwiLCBcInV2LmxvY2tcIl1dLFxuICAgIFtcIkdlbWZpbGUubG9ja1wiLCBydWJ5Q2hlY2tJbnB1dHMsIFtcIkdlbWZpbGVcIiwgXCJHZW1maWxlLmxvY2tcIiwgZ2VtUHVibGlzaGVyRmlsZV1dLFxuICAgIFtcbiAgICAgIGNwYW5Mb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIFsuLi5yZWFkQ3BhbkxvY2socm9vdCkuYXJjaGl2ZXNdLm1hcCgoW3BhdGgsIGVudHJ5XSkgPT5cbiAgICAgICAgICBhcnRpZmFjdChlbnRyeS51cmwsIHNoYTI1NkludGVncml0eShlbnRyeS5zaGEyNTYpLCBgY3Bhbi8ke3BhdGh9YCksXG4gICAgICAgICksXG4gICAgICBjcGFuSW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIHJha3VMb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIHJlYWRSYWt1TG9jayhyb290KS5tYXAoKGVudHJ5KSA9PlxuICAgICAgICAgIGFydGlmYWN0KGVudHJ5LnVybCwgcmFrdUFyY2hpdmVJbnRlZ3JpdHkoZW50cnkpLCByYWt1QXJjaGl2ZURlc3RpbmF0aW9uKGVudHJ5KSksXG4gICAgICAgICksXG4gICAgICByYWt1SW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIGx1YUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZEx1YUFyY2hpdmVzKHJvb3QpLmZsYXRNYXAoKGFyY2hpdmUpID0+IFtcbiAgICAgICAgICBhcnRpZmFjdChhcmNoaXZlLnVybCwgc2hhMjU2SW50ZWdyaXR5KGFyY2hpdmUuc2hhMjU2KSwgbHVhQXJjaGl2ZURlc3RpbmF0aW9uKGFyY2hpdmUpKSxcbiAgICAgICAgICAuLi4oYXJjaGl2ZS5yb2Nrc3BlY1xuICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICAgICAgICBhcmNoaXZlLnJvY2tzcGVjLnVybCxcbiAgICAgICAgICAgICAgICAgIHNoYTI1NkludGVncml0eShhcmNoaXZlLnJvY2tzcGVjLnNoYTI1NiksXG4gICAgICAgICAgICAgICAgICBsdWFSb2Nrc3BlY0Rlc3RpbmF0aW9uKGFyY2hpdmUpLFxuICAgICAgICAgICAgICAgICksXG4gICAgICAgICAgICAgIF1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnNpZ25hdHVyZVxuICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICAgICAgICBhcmNoaXZlLnNpZ25hdHVyZS51cmwsXG4gICAgICAgICAgICAgICAgICBzaGEyNTZJbnRlZ3JpdHkoYXJjaGl2ZS5zaWduYXR1cmUuc2hhMjU2KSxcbiAgICAgICAgICAgICAgICAgIGx1YUFyY2hpdmVEZXN0aW5hdGlvbihhcmNoaXZlKSArIFwiLnNpZ1wiLFxuICAgICAgICAgICAgICAgICksXG4gICAgICAgICAgICAgIF1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICBdKSxcbiAgICAgIGx1YUlucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIixcbiAgICAgIG1hdmVuQ2hlY2tJbnB1dHMsXG4gICAgICBbXCJwb20ueG1sXCIsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLCBcIi5tdm4vY2hlY2tzdW1zL29yaWdpbnMuanNvblwiLCBncmFkbGVWZXJpZmljYXRpb25dLFxuICAgIF0sXG4gICAgW1xuICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICBjb21wb3NlckNoZWNrSW5wdXRzLFxuICAgICAgW1xuICAgICAgICBcImNvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy8uY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0Ly5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgXSxcbiAgICBdLFxuICBdIGFzIGNvbnN0KSB7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSBjb250aW51ZTtcbiAgICBpbnB1dHMucHVzaCguLi5nZW5lcmF0ZShyb290KSk7XG4gICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcylcbiAgICAgIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpXG4gICAgICAgIHNvdXJjZUhhc2hlc1tzb3VyY2VdID0gZGVwZW5kZW5jeUlucHV0SGFzaChzb3VyY2UsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIHNvdXJjZSkpKTtcbiAgfVxuICBjb25zdCBleHRyYUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiKTtcbiAgY29uc3QgZXh0cmFCeXRlcyA9IHByb3Bvc2VkRXh0cmE/LmludmVudG9yeSA/PyAoZXhpc3RzU3luYyhleHRyYUZpbGUpID8gcmVhZEZpbGVTeW5jKGV4dHJhRmlsZSkgOiB1bmRlZmluZWQpO1xuICBpZiAoZXh0cmFCeXRlcykge1xuICAgIGNvbnN0IGV4dHJhID0gbWFuYWdlZERlY2xhcmF0aW9uKEpTT04ucGFyc2UoZXh0cmFCeXRlcy50b1N0cmluZyhcInV0ZjhcIikpKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCJdID0gc2hhMjU2KGV4dHJhQnl0ZXMpO1xuICAgIGlmIChleHRyYS5zY2hlbWFfdmVyc2lvbiAhPT0gMSkgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBtYW5hZ2VkIGV4dHJhLWlucHV0IHNjaGVtYVwiKTtcbiAgICBmb3IgKGNvbnN0IFtmaWxlLCBleHBlY3RlZF0gb2YgT2JqZWN0LmVudHJpZXMoZXh0cmEuc291cmNlX2hhc2hlcykpIHtcbiAgICAgIGlmIChcbiAgICAgICAgIWZpbGUgfHxcbiAgICAgICAgZmlsZS5zdGFydHNXaXRoKFwiL1wiKSB8fFxuICAgICAgICBmaWxlLmluY2x1ZGVzKFwiXFxcXFwiKSB8fFxuICAgICAgICBmaWxlLnNwbGl0KFwiL1wiKS5zb21lKChwYXJ0KSA9PiAhcGFydCB8fCBwYXJ0ID09PSBcIi4uXCIgfHwgcGFydCA9PT0gXCIuXCIpXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcIlVuc2FmZSBzdXBwbGVtZW50YWwgc291cmNlIHBhdGhcIik7XG4gICAgICBjb25zdCBzb3VyY2UgPSBwcm9wb3NlZEV4dHJhPy5zb3VyY2VCeXRlcy5nZXQoZmlsZSkgPz8gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgZmlsZSkpO1xuICAgICAgaWYgKGRlcGVuZGVuY3lJbnB1dEhhc2goZmlsZSwgc291cmNlKSAhPT0gZXhwZWN0ZWQpIHRocm93IG5ldyBFcnJvcihgJHtmaWxlfTogcmVmcmVzaCBkZXJpdmVkIG1hbmFnZWQgaW5wdXRzYCk7XG4gICAgICBzb3VyY2VIYXNoZXNbZmlsZV0gPSBleHBlY3RlZDtcbiAgICB9XG4gICAgaW5wdXRzLnB1c2goLi4uZXh0cmEuaW5wdXRzLm1hcCgoZW50cnkpID0+IGFydGlmYWN0KGVudHJ5LnVybCwgZW50cnkuaGFzaCwgZW50cnkuZGVzdGluYXRpb24sIGVudHJ5LnBsYXRmb3JtcykpKTtcbiAgfVxuICBjb25zdCBib290c3RyYXBGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIik7XG4gIGNvbnN0IHJlZ2lzdHJ5RmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLXJlZ2lzdHJ5LnNoYTI1NlwiKTtcbiAgY29uc3QgcmVnaXN0cnkgPSByZWdpc3RyeUJ5dGVzID8/IChleGlzdHNTeW5jKHJlZ2lzdHJ5RmlsZSkgPyByZWFkRmlsZVN5bmMocmVnaXN0cnlGaWxlKSA6IHVuZGVmaW5lZCk7XG4gIGlmIChyZWdpc3RyeSkge1xuICAgIGlmICghL15bYS1mMC05XXs2NH1cXG4kLy50ZXN0KHJlZ2lzdHJ5LnRvU3RyaW5nKFwidXRmOFwiKSkpIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbWFuYWdlZCBucG0gcmVnaXN0cnkgcGluXCIpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtcmVnaXN0cnkuc2hhMjU2XCJdID0gc2hhMjU2KHJlZ2lzdHJ5KTtcbiAgfVxuICBjb25zdCBib290c3RyYXAgPSBleGlzdHNTeW5jKGJvb3RzdHJhcEZpbGUpXG4gICAgPyByZWNvcmQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoYm9vdHN0cmFwRmlsZSwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIG1hbmFnZWQgYm9vdHN0cmFwXCIpXG4gICAgOiB1bmRlZmluZWQ7XG4gIGlmIChib290c3RyYXApIHtcbiAgICBpZiAoYm9vdHN0cmFwLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgYm9vdHN0cmFwIHNjaGVtYVwiKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCJdID0gc2hhMjU2KHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlKSk7XG4gICAgZm9yIChjb25zdCBbcGF0aCwgZW50cnldIG9mIE9iamVjdC5lbnRyaWVzKFxuICAgICAgcmVjb3JkKHJlY29yZChib290c3RyYXAucGFja2FnZV9sb2NrLCBcIkludmFsaWQgYm9vdHN0cmFwIGxvY2tcIikucGFja2FnZXMsIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZXNcIiksXG4gICAgKSkge1xuICAgICAgaWYgKCFwYXRoKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHZhbHVlID0gcmVjb3JkKGVudHJ5LCBcIkludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2VcIik7XG4gICAgICBjb25zdCBzZWxlY3RlZCA9IHBsYXRmb3JtcyhwYWNrYWdlUGxhdGZvcm0odmFsdWUpKTtcbiAgICAgIGlmIChzZWxlY3RlZC5sZW5ndGgpXG4gICAgICAgIGlucHV0cy5wdXNoKFxuICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgc3RyaW5nKHZhbHVlLnJlc29sdmVkLCBcIkludmFsaWQgYm9vdHN0cmFwIFVSTFwiKSxcbiAgICAgICAgICAgIHZhbHVlLmludGVncml0eSxcbiAgICAgICAgICAgIGBib290c3RyYXAvJHtwYXRoLnJlcGxhY2VBbGwoXCIvXCIsIFwiLVwiKX0udGd6YCxcbiAgICAgICAgICAgIHNlbGVjdGVkLFxuICAgICAgICAgICksXG4gICAgICAgICk7XG4gICAgfVxuICB9XG4gIGNvbnN0IGRlc3RpbmF0aW9ucyA9IG5ldyBNYXA8c3RyaW5nLCBNYW5hZ2VkU291cmNlPigpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGlucHV0cykge1xuICAgIGNvbnN0IHByZXZpb3VzID0gZGVzdGluYXRpb25zLmdldChlbnRyeS5kZXN0aW5hdGlvbik7XG4gICAgaWYgKHByZXZpb3VzICYmIEpTT04uc3RyaW5naWZ5KHByZXZpb3VzKSAhPT0gSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBDb25mbGljdGluZyBtYW5hZ2VkIGlucHV0OiAke2VudHJ5LmRlc3RpbmF0aW9ufWApO1xuICAgIGRlc3RpbmF0aW9ucy5zZXQoZW50cnkuZGVzdGluYXRpb24sIGVudHJ5KTtcbiAgfVxuICByZXR1cm4gbWFuYWdlZERlY2xhcmF0aW9uKHtcbiAgICBzY2hlbWFfdmVyc2lvbjogMSxcbiAgICBzb3VyY2VfaGFzaGVzOiBPYmplY3QuZnJvbUVudHJpZXMoT2JqZWN0LmVudHJpZXMoc291cmNlSGFzaGVzKS5zb3J0KCkpLFxuICAgIC4uLihib290c3RyYXAgPyB7IGJvb3RzdHJhcDogdHJ1ZSB9IDoge30pLFxuICAgIC4uLihyZWdpc3RyeSA/IHsgcmVnaXN0cnk6IHRydWUgfSA6IHt9KSxcbiAgICBpbnB1dHM6IFsuLi5kZXN0aW5hdGlvbnMudmFsdWVzKCldLnNvcnQoKGEsIGIpID0+XG4gICAgICBhLmRlc3RpbmF0aW9uIDwgYi5kZXN0aW5hdGlvbiA/IC0xIDogYS5kZXN0aW5hdGlvbiA+IGIuZGVzdGluYXRpb24gPyAxIDogMCxcbiAgICApLFxuICB9KTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsdUJBQXVCLHNCQUFzQjtBQUN0RCxTQUFTLFVBQVUsUUFBUSxTQUFTLFFBQVEsU0FBUyxvQkFBb0I7QUFDekUsU0FBUyxpQkFBaUIsMkJBQTJCO0FBQ3JELFNBQTZCLGVBQWUsMEJBQTBCO0FBeUJ0RSxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFlBQVksb0JBQW9CO0FBQ3pDLFNBQVMsVUFBVSxZQUFZO0FBQy9CLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsY0FBYyxvQkFBb0I7QUFDM0M7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUDtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxnQkFBZ0IsY0FBYyxvQkFBb0I7QUFDM0Q7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFFUCxTQUFTLGdCQUFnQixPQUFpRDtBQUN4RSxTQUFPLE9BQU87QUFBQSxJQUNaLENBQUMsTUFBTSxPQUFPLE1BQU0sRUFBRTtBQUFBLE1BQVEsQ0FBQyxRQUM3QixNQUFNLEdBQUcsTUFBTSxTQUFZLENBQUMsSUFBSSxDQUFDLENBQUMsS0FBSyxRQUFRLE1BQU0sR0FBRyxHQUFHLDBCQUEwQixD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SixNQUFJLFdBQVc7QUFDYixRQUFJLFVBQVUsbUJBQW1CLEVBQUcsT0FBTSxJQUFJLE1BQU0sa0NBQWtDO0FBQ3RGLGlCQUFhLHdCQUF3QixJQUFJLE9BQU8sYUFBYSxhQUFhLENBQUM7QUFDM0UsZUFBVyxDQUFDLE1BQU0sS0FBSyxLQUFLLE9BQU87QUFBQSxNQUNqQyxPQUFPLE9BQU8sVUFBVSxjQUFjLHdCQUF3QixFQUFFLFVBQVUsNEJBQTRCO0FBQUEsSUFDeEcsR0FBRztBQUNELFVBQUksQ0FBQyxLQUFNO0FBQ1gsWUFBTSxRQUFRLE9BQU8sT0FBTywyQkFBMkI7QUFDdkQsWUFBTSxXQUFXLFVBQVUsZ0JBQWdCLEtBQUssQ0FBQztBQUNqRCxVQUFJLFNBQVM7QUFDWCxlQUFPO0FBQUEsVUFDTDtBQUFBLFlBQ0UsT0FBTyxNQUFNLFVBQVUsdUJBQXVCO0FBQUEsWUFDOUMsTUFBTTtBQUFBLFlBQ04sYUFBYSxLQUFLLFdBQVcsS0FBSyxHQUFHLENBQUM7QUFBQSxZQUN0QztBQUFBLFVBQ0Y7QUFBQSxRQUNGO0FBQUEsSUFDSjtBQUFBLEVBQ0Y7QUFDQSxRQUFNLGVBQWUsb0JBQUksSUFBMkI7QUFDcEQsYUFBVyxTQUFTLFFBQVE7QUFDMUIsVUFBTSxXQUFXLGFBQWEsSUFBSSxNQUFNLFdBQVc7QUFDbkQsUUFBSSxZQUFZLEtBQUssVUFBVSxRQUFRLE1BQU0sS0FBSyxVQUFVLEtBQUs7QUFDL0QsWUFBTSxJQUFJLE1BQU0sOEJBQThCLE1BQU0sV0FBVyxFQUFFO0FBQ25FLGlCQUFhLElBQUksTUFBTSxhQUFhLEtBQUs7QUFBQSxFQUMzQztBQUNBLFNBQU8sbUJBQW1CO0FBQUEsSUFDeEIsZ0JBQWdCO0FBQUEsSUFDaEIsZUFBZSxPQUFPLFlBQVksT0FBTyxRQUFRLFlBQVksRUFBRSxLQUFLLENBQUM7QUFBQSxJQUNyRSxHQUFJLFlBQVksRUFBRSxXQUFXLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDdkMsR0FBSSxXQUFXLEVBQUUsVUFBVSxLQUFLLElBQUksQ0FBQztBQUFBLElBQ3JDLFFBQVEsQ0FBQyxHQUFHLGFBQWEsT0FBTyxDQUFDLEVBQUU7QUFBQSxNQUFLLENBQUMsR0FBRyxNQUMxQyxFQUFFLGNBQWMsRUFBRSxjQUFjLEtBQUssRUFBRSxjQUFjLEVBQUUsY0FBYyxJQUFJO0FBQUEsSUFDM0U7QUFBQSxFQUNGLENBQUM7QUFDSDsiLCJuYW1lcyI6WyJwbGF0Zm9ybXMiLCJzaGEyNTYiLCJyb290Il0sImZpbGUiOiJhcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY2hlY2staW5wdXRzLm1qcyJ9
