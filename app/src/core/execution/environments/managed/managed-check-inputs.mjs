// Generated from managed-check-inputs.mts; edit the TypeScript source.
import { required, record, records, string, strings, stringRecord } from "../../../runtime/values.mjs";
import { dependencyInputHash } from "../../../toolchains/dependency-identity.mjs";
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
const sri = (hex) => `sha256-${Buffer.from(hex, "hex").toString("base64")}`;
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
function mavenCheckInputs(root) {
  return text(root, ".mvn/checksums/checksums.sha256").trim().split("\n").map((line) => {
    const match = /^([a-f0-9]{64}) {2}([A-Za-z0-9._+/-]+)$/.exec(line);
    if (!match) throw new Error("Invalid locked Maven checksum");
    return artifact(
      `https://maven-central.storage-download.googleapis.com/maven2/${String(match[2])}`,
      sri(required(match[1], "Missing Maven checksum")),
      `maven/${String(match[2])}`
    );
  });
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
      artifact(`https://rubygems.org/downloads/${archive}`, sri(checksum), `gems/${archive}`, selected),
      ...pin?.bundle === void 0 ? [
        artifact(
          gemAttestationUrl(archive),
          sri(pin?.proof_sha256 ?? sha256("[]")),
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
    return artifact(`https://static.crates.io/crates/${crate}/${name}`, sri(entry.checksum), `cargo/${name}`);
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
      return [artifact(file.url, sri(file.hash.slice(7)), `python/${name}`, selected)];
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
        sri(digest),
        `composer/${directory === "." ? "application" : directory}/${entry.name}/${digest}.zip`
      );
    });
  });
}
function managedCheckInputs(root, registryBytes) {
  const inputs = [];
  const sourceHashes = {};
  for (const [file, generate, sources] of [
    [
      "pnpm-lock.yaml",
      npmCheckInputs,
      ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".npmrc"]
    ],
    ["Cargo.lock", cargoCheckInputs, ["Cargo.toml", "Cargo.lock"]],
    ["uv.lock", pythonCheckInputs, ["pyproject.toml", "uv.lock"]],
    ["Gemfile.lock", rubyCheckInputs, ["Gemfile", "Gemfile.lock", gemPublisherFile]],
    [
      cpanLockFile,
      (root2) => [...readCpanLock(root2).archives].map(([path, entry]) => artifact(entry.url, sri(entry.sha256), `cpan/${path}`)),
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
        artifact(archive.url, sri(archive.sha256), luaArchiveDestination(archive)),
        ...archive.rockspec ? [artifact(archive.rockspec.url, sri(archive.rockspec.sha256), luaRockspecDestination(archive))] : [],
        ...archive.signature ? [artifact(archive.signature.url, sri(archive.signature.sha256), luaArchiveDestination(archive) + ".sig")] : []
      ]),
      luaInputFiles
    ],
    [".mvn/checksums/checksums.sha256", mavenCheckInputs, ["pom.xml", ".mvn/checksums/checksums.sha256"]],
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
  if (existsSync(extraFile)) {
    const extra = managedDeclaration(JSON.parse(readFileSync(extraFile, "utf8")));
    sourceHashes["managed-extra-inputs.json"] = sha256(readFileSync(extraFile));
    if (extra.schema_version !== 1) throw new Error("Unknown managed extra-input schema");
    for (const [file, expected] of Object.entries(extra.source_hashes)) {
      if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => !part || part === ".." || part === "."))
        throw new Error("Unsafe supplemental source path");
      if (dependencyInputHash(file, readFileSync(join(root, file))) !== expected)
        throw new Error(`${file}: refresh derived managed inputs`);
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcsIHN0cmluZ3MsIHN0cmluZ1JlY29yZCB9IGZyb20gXCIuLi8uLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IGRlcGVuZGVuY3lJbnB1dEhhc2ggfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9kZXBlbmRlbmN5LWlkZW50aXR5Lm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBNYW5hZ2VkU291cmNlLCBtYW5hZ2VkU291cmNlLCBtYW5hZ2VkRGVjbGFyYXRpb24gfSBmcm9tIFwiLi9tYW5hZ2VkLXNvdXJjZS1jb250cmFjdC5tanNcIjtcbmV4cG9ydCBpbnRlcmZhY2UgUGFja2FnZVBsYXRmb3JtIHtcbiAgb3M/OiBzdHJpbmdbXTtcbiAgY3B1Pzogc3RyaW5nW107XG4gIGxpYmM/OiBzdHJpbmdbXTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9ja2VkUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJlc29sdXRpb24/OiB7IHRhcmJhbGw/OiBzdHJpbmc7IGludGVncml0eT86IHN0cmluZyB9O1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrIHtcbiAgcGFja2FnZXM/OiBSZWNvcmQ8c3RyaW5nLCBOcG1Mb2NrZWRQYWNrYWdlPjtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgQm9vdHN0cmFwUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgcmVzb2x2ZWQ6IHN0cmluZztcbiAgaW50ZWdyaXR5OiBzdHJpbmc7XG59XG5leHBvcnQgaW50ZXJmYWNlIE1hbmFnZWRCb290c3RyYXAge1xuICBzY2hlbWFfdmVyc2lvbjogbnVtYmVyO1xuICBwYWNrYWdlX2pzb246IHVua25vd247XG4gIHBhY2thZ2VfbG9jazogeyBwYWNrYWdlczogUmVjb3JkPHN0cmluZywgQm9vdHN0cmFwUGFja2FnZT4gfTtcbiAgcHJvb2ZzOiB1bmtub3duW107XG59XG5pbXBvcnQgdHlwZSB7IEJpbmFyeUxpa2UgfSBmcm9tIFwiY3J5cHRvXCI7XG5cbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBiYXNlbmFtZSwgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhcnNlVG9tbCB9IGZyb20gXCIuLi8uLi8uLi9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHBucG1QYWNrYWdlcywgcG5wbUlkZW50aXR5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcG5wbS1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFrdUFyY2hpdmVJbnRlZ3JpdHksXG4gIHJha3VJbnB1dEZpbGVzLFxuICByYWt1TG9ja0ZpbGUsXG4gIHJlYWRSYWt1TG9jayxcbn0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcmFrdS1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uLFxuICBsdWFJbnB1dEZpbGVzLFxuICBsdWFMb2NrRmlsZSxcbiAgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbixcbiAgcmVhZEx1YUFyY2hpdmVzLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9sdWEtbG9jay5tanNcIjtcblxuZnVuY3Rpb24gcGFja2FnZVBsYXRmb3JtKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgW1wib3NcIiwgXCJjcHVcIiwgXCJsaWJjXCJdLmZsYXRNYXAoKGtleSkgPT5cbiAgICAgIHZhbHVlW2tleV0gPT09IHVuZGVmaW5lZCA/IFtdIDogW1trZXksIHN0cmluZ3ModmFsdWVba2V5XSwgXCJJbnZhbGlkIHBhY2thZ2UgcGxhdGZvcm1cIildXSxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZE5wbUxvY2sodmFsdWU6IHVua25vd24pOiBOcG1Mb2NrIHtcbiAgY29uc3QgZG9jdW1lbnQgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBucG0gbG9jayBkb2N1bWVudFwiKTtcbiAgcmV0dXJuIHtcbiAgICBwYWNrYWdlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKGRvY3VtZW50LnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZXNcIikpLm1hcCgoW25hbWUsIHJhd10pID0+IHtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQocmF3LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZVwiKTtcbiAgICAgICAgY29uc3QgcmVzb2x1dGlvbiA9XG4gICAgICAgICAgZW50cnkucmVzb2x1dGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogcmVjb3JkKGVudHJ5LnJlc29sdXRpb24sIFwiSW52YWxpZCBwYWNrYWdlIHJlc29sdXRpb25cIik7XG4gICAgICAgIHJldHVybiBbXG4gICAgICAgICAgbmFtZSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICAuLi5wYWNrYWdlUGxhdGZvcm0oZW50cnkpLFxuICAgICAgICAgICAgLi4uKHJlc29sdXRpb25cbiAgICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgICByZXNvbHV0aW9uOiB7XG4gICAgICAgICAgICAgICAgICAgIC4uLihyZXNvbHV0aW9uLnRhcmJhbGwgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgdGFyYmFsbDogc3RyaW5nKHJlc29sdXRpb24udGFyYmFsbCwgXCJJbnZhbGlkIHBhY2thZ2UgdGFyYmFsbFwiKSB9KSxcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24uaW50ZWdyaXR5ID09PSB1bmRlZmluZWRcbiAgICAgICAgICAgICAgICAgICAgICA/IHt9XG4gICAgICAgICAgICAgICAgICAgICAgOiB7IGludGVncml0eTogc3RyaW5nKHJlc29sdXRpb24uaW50ZWdyaXR5LCBcIkludmFsaWQgcGFja2FnZSBpbnRlZ3JpdHlcIikgfSksXG4gICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgfSxcbiAgICAgICAgXTtcbiAgICAgIH0pLFxuICAgICksXG4gIH07XG59XG5cbmNvbnN0IHNoYTI1NiA9IChieXRlczogQmluYXJ5TGlrZSkgPT4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbmNvbnN0IHNyaSA9IChoZXg6IHN0cmluZykgPT4gYHNoYTI1Ni0ke0J1ZmZlci5mcm9tKGhleCwgXCJoZXhcIikudG9TdHJpbmcoXCJiYXNlNjRcIil9YDtcbmNvbnN0IHRleHQgPSAocm9vdDogc3RyaW5nLCBuYW1lOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIG5hbWUpLCBcInV0ZjhcIik7XG5cbmZ1bmN0aW9uIGFydGlmYWN0KHVybDogc3RyaW5nLCBoYXNoOiB1bmtub3duLCBkZXN0aW5hdGlvbjogc3RyaW5nLCBwbGF0Zm9ybXM/OiBzdHJpbmdbXSkge1xuICByZXR1cm4gbWFuYWdlZFNvdXJjZSh7IHVybCwgaGFzaCwgZGVzdGluYXRpb24sIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pIH0pO1xufVxuXG5mdW5jdGlvbiBwbGF0Zm9ybXMoZW50cnk6IFBhY2thZ2VQbGF0Zm9ybSkge1xuICBjb25zdCBhY2NlcHRzID0gKHZhbHVlczogc3RyaW5nW10gfCB1bmRlZmluZWQsIHNlbGVjdGVkOiBzdHJpbmcpID0+XG4gICAgIXZhbHVlcyB8fFxuICAgICghdmFsdWVzLmluY2x1ZGVzKGAhJHtzZWxlY3RlZH1gKSAmJlxuICAgICAgKCF2YWx1ZXMuc29tZSgodmFsdWU6IHN0cmluZykgPT4gIXZhbHVlLnN0YXJ0c1dpdGgoXCIhXCIpKSB8fCB2YWx1ZXMuaW5jbHVkZXMoc2VsZWN0ZWQpKSk7XG4gIHJldHVybiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgIC5maWx0ZXIoKGFyY2gpID0+IGFjY2VwdHMoZW50cnkub3MsIFwibGludXhcIikgJiYgYWNjZXB0cyhlbnRyeS5jcHUsIGFyY2gpICYmIGFjY2VwdHMoZW50cnkubGliYywgXCJnbGliY1wiKSlcbiAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbnBtQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHBhY2thZ2VzID0gcmVhZE5wbUxvY2soeyBwYWNrYWdlczogcG5wbVBhY2thZ2VzKHRleHQocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSkgfSkucGFja2FnZXMgPz8ge307XG4gIHJldHVybiBPYmplY3QuZW50cmllcyhwYWNrYWdlcykuZmxhdE1hcCgoW2tleSwgZW50cnldKSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMoZW50cnkpO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgY29uc3QgeyBuYW1lLCB2ZXJzaW9uIH0gPSBwbnBtSWRlbnRpdHkoa2V5KTtcbiAgICBpZiAoIS9eW0EtWmEtejAtOS4rXy1dKyQvLnRlc3QodmVyc2lvbikgfHwgIS9eKEBbYS16MC05Ll8tXStcXC8pP1thLXowLTkuXy1dKyQvLnRlc3QobmFtZSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBucG0gc291cmNlOiAke2tleX1gKTtcbiAgICBjb25zdCB1cmwgPVxuICAgICAgZW50cnkucmVzb2x1dGlvbj8udGFyYmFsbCA/P1xuICAgICAgYGh0dHBzOi8vcmVnaXN0cnkubnBtanMub3JnLyR7bmFtZX0vLS8ke1N0cmluZyhuYW1lLnNwbGl0KFwiL1wiKS5hdCgtMSkpfS0ke3ZlcnNpb259LnRnemA7XG4gICAgcmV0dXJuIFthcnRpZmFjdCh1cmwsIGVudHJ5LnJlc29sdXRpb24/LmludGVncml0eSwgYG5wbS8ke25hbWUucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS0ke3ZlcnNpb259LnRnemAsIHNlbGVjdGVkKV07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbWF2ZW5DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgcmV0dXJuIHRleHQocm9vdCwgXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCIpXG4gICAgLnRyaW0oKVxuICAgIC5zcGxpdChcIlxcblwiKVxuICAgIC5tYXAoKGxpbmUpID0+IHtcbiAgICAgIGNvbnN0IG1hdGNoID0gL14oW2EtZjAtOV17NjR9KSB7Mn0oW0EtWmEtejAtOS5fKy8tXSspJC8uZXhlYyhsaW5lKTtcbiAgICAgIGlmICghbWF0Y2gpIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbG9ja2VkIE1hdmVuIGNoZWNrc3VtXCIpO1xuICAgICAgcmV0dXJuIGFydGlmYWN0KFxuICAgICAgICBgaHR0cHM6Ly9tYXZlbi1jZW50cmFsLnN0b3JhZ2UtZG93bmxvYWQuZ29vZ2xlYXBpcy5jb20vbWF2ZW4yLyR7U3RyaW5nKG1hdGNoWzJdKX1gLFxuICAgICAgICBzcmkocmVxdWlyZWQobWF0Y2hbMV0sIFwiTWlzc2luZyBNYXZlbiBjaGVja3N1bVwiKSksXG4gICAgICAgIGBtYXZlbi8ke1N0cmluZyhtYXRjaFsyXSl9YCxcbiAgICAgICk7XG4gICAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5TG9ja0NoZWNrc3Vtcyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKTtcbiAgY29uc3Qgc2VjdGlvbiA9IC8oPzpefFxcbilDSEVDS1NVTVNcXG4oW1xcc1xcU10qPykoPz1cXG5bQS1aXXwkKS8uZXhlYyhsb2NrKT8uWzFdO1xuICBpZiAoc2VjdGlvbiA9PT0gdW5kZWZpbmVkKSB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBnZW1zIHJlcXVpcmUgdGhlIGxvY2sncyBDSEVDS1NVTVMgc2VjdGlvblwiKTtcbiAgcmV0dXJuIFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfShbQS1aYS16MC05Ll8tXSspIFxcKChbQS1aYS16MC05Ll8tXSspXFwpIHNoYTI1Nj0oW2EtZjAtOV17NjR9KSQvZ20pXS5tYXAoKG1hdGNoKSA9PiB7XG4gICAgY29uc3QgdmVyc2lvbiA9IHJlcXVpcmVkKG1hdGNoWzJdLCBcIk1pc3NpbmcgZ2VtIHZlcnNpb25cIik7XG4gICAgcmV0dXJuIHtcbiAgICAgIGFyY2hpdmU6IGAke1N0cmluZyhtYXRjaFsxXSl9LSR7dmVyc2lvbn0uZ2VtYCxcbiAgICAgIHZlcnNpb24sXG4gICAgICBjaGVja3N1bTogcmVxdWlyZWQobWF0Y2hbM10sIFwiTWlzc2luZyBnZW0gY2hlY2tzdW1cIiksXG4gICAgfTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBsb2NrZWRCdW5kbGVyVmVyc2lvbihyb290OiBzdHJpbmcpOiBzdHJpbmcgfCB1bmRlZmluZWQge1xuICByZXR1cm4gLyg/Ol58XFxyP1xcbilCVU5ETEVEIFdJVEhcXHI/XFxuICsoWzAtOV0rKD86XFwuWzAtOV0rKXsyfSlcXHMqJC8uZXhlYyh0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpKT8uWzFdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gdmVyaWZ5QnVuZGxlckNoZWNrc3VtKHJvb3Q6IHN0cmluZywgdmVyc2lvbjogc3RyaW5nLCBzaGEyNTY6IHN0cmluZyk6IHZvaWQge1xuICBpZiAoIS9eQ0hFQ0tTVU1TXFxyPyQvbS50ZXN0KHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpKSByZXR1cm47XG4gIGNvbnN0IHNlbGVjdGVkID0gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmluZCgoeyBhcmNoaXZlIH0pID0+IGFyY2hpdmUgPT09IGBidW5kbGVyLSR7dmVyc2lvbn0uZ2VtYCk7XG4gIGlmIChzZWxlY3RlZCAmJiBzZWxlY3RlZC5jaGVja3N1bSAhPT0gc2hhMjU2KVxuICAgIHRocm93IG5ldyBFcnJvcihgR2VtZmlsZS5sb2NrOiBCdW5kbGVyICR7dmVyc2lvbn0gY2hlY2tzdW0gZGlmZmVycyBmcm9tIHRoZSB0cnVzdGVkIGJvb3RzdHJhcGApO1xufVxuXG5leHBvcnQgY29uc3QgZ2VtUHVibGlzaGVyRmlsZSA9IFwid29ya2JlbmNoL2dlbS1wdWJsaXNoZXJzLmpzb25cIjtcbmV4cG9ydCBjb25zdCBnZW1BdHRlc3RhdGlvblVybCA9IChhcmNoaXZlOiBzdHJpbmcpID0+XG4gIGBodHRwczovL3J1YnlnZW1zLm9yZy9hcGkvdjEvYXR0ZXN0YXRpb25zLyR7YXJjaGl2ZS5zbGljZSgwLCAtNCl9Lmpzb25gO1xuXG5leHBvcnQgZnVuY3Rpb24gZ2VtUHVibGlzaGVycyhyb290OiBzdHJpbmcpOiBNYXA8c3RyaW5nLCB7IHB1Ymxpc2hlcjogc3RyaW5nOyBwcm9vZl9zaGEyNTY6IHN0cmluZzsgYnVuZGxlPzogc3RyaW5nIH0+IHtcbiAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpKSByZXR1cm4gbmV3IE1hcCgpO1xuICByZXR1cm4gbmV3IE1hcChcbiAgICBPYmplY3QuZW50cmllcyhyZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KHJvb3QsIGdlbVB1Ymxpc2hlckZpbGUpKSwgXCJJbnZhbGlkIGdlbSBwdWJsaXNoZXJzXCIpKS5tYXAoKFtuYW1lLCB2YWx1ZV0pID0+IHtcbiAgICAgIGNvbnN0IGVudHJ5ID0gcmVjb3JkKHZhbHVlLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlciBlbnRyeVwiKTtcbiAgICAgIGNvbnN0IHB1Ymxpc2hlciA9IHN0cmluZyhlbnRyeS5wdWJsaXNoZXIsIFwiTWlzc2luZyBnZW0gcHVibGlzaGVyXCIpO1xuICAgICAgY29uc3QgcHJvb2YgPSBzdHJpbmcoZW50cnkucHJvb2Zfc2hhMjU2LCBcIk1pc3NpbmcgUnVieUdlbXMgcHJvb2YgZGlnZXN0XCIpO1xuICAgICAgaWYgKCEvXmh0dHBzOlxcL1xcL2dpdGh1YlxcLmNvbVxcL1teXFxzXSskLy50ZXN0KHB1Ymxpc2hlcikgfHwgIS9eW2EtZjAtOV17NjR9JC8udGVzdChwcm9vZikpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBwdWJsaXNoZXIgb3IgcHJvb2YgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICBjb25zdCBidW5kbGUgPVxuICAgICAgICBlbnRyeS5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICAgID8gdW5kZWZpbmVkXG4gICAgICAgICAgOiBKU09OLnN0cmluZ2lmeShyZWNvcmQoZW50cnkuYnVuZGxlLCBcIkludmFsaWQgUnVieUdlbXMgYXR0ZXN0YXRpb24gYnVuZGxlXCIpKTtcbiAgICAgIGlmIChidW5kbGUgIT09IHVuZGVmaW5lZCAmJiBzaGEyNTYoYnVuZGxlKSAhPT0gcHJvb2YpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgUmV0YWluZWQgUnVieUdlbXMgYXR0ZXN0YXRpb24gZG9lcyBub3QgbWF0Y2ggaXRzIGRpZ2VzdCBmb3IgJHtuYW1lfWApO1xuICAgICAgcmV0dXJuIFtuYW1lLCB7IHB1Ymxpc2hlciwgcHJvb2Zfc2hhMjU2OiBwcm9vZiwgLi4uKGJ1bmRsZSA9PT0gdW5kZWZpbmVkID8ge30gOiB7IGJ1bmRsZSB9KSB9XTtcbiAgICB9KSxcbiAgKTtcbn1cblxuLyoqIFJlZ2lzdHJ5IHF1ZXJpZXMgbXVzdCBuZXZlciBzZW5kIHByaXZhdGUsIEdpdCBvciBwYXRoIGRlcGVuZGVuY3kgbmFtZXMgdG8gUnVieUdlbXMuICovXG5leHBvcnQgZnVuY3Rpb24gcHVibGljR2VtQXJjaGl2ZXMocm9vdDogc3RyaW5nKTogU2V0PHN0cmluZz4ge1xuICBjb25zdCBmb3VuZCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IHNlY3Rpb24gb2YgdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKVxuICAgIC5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpXG4gICAgLnNwbGl0KC9eKD89W0EtWl0pL20pKSB7XG4gICAgaWYgKCFzZWN0aW9uLnN0YXJ0c1dpdGgoXCJHRU1cXG5cIikpIGNvbnRpbnVlO1xuICAgIGNvbnN0IHJlbW90ZXMgPSBbLi4uc2VjdGlvbi5tYXRjaEFsbCgvXiB7Mn1yZW1vdGU6ICguKykkL2dtKV07XG4gICAgaWYgKHJlbW90ZXMubGVuZ3RoID4gMSAmJiByZW1vdGVzLnNvbWUoKG0pID0+IC9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChtWzFdID8/IFwiXCIpKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihcIlRoZSBsb2NrIG11c3QgZGlzdGluZ3Vpc2ggUnVieUdlbXMgZnJvbSBvdGhlciByZWdpc3RyaWVzIGJlZm9yZSB2ZXJpZnlpbmcgaXRzIHB1Ymxpc2hlcnNcIik7XG4gICAgaWYgKHJlbW90ZXMubGVuZ3RoICE9PSAxIHx8ICEvXmh0dHBzOlxcL1xcL3J1YnlnZW1zXFwub3JnXFwvPyQvLnRlc3QocmVtb3Rlc1swXT8uWzFdID8/IFwiXCIpKSBjb250aW51ZTtcbiAgICBmb3IgKGNvbnN0IG1hdGNoIG9mIHNlY3Rpb24ubWF0Y2hBbGwoL14gezR9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkkL2dtKSlcbiAgICAgIGZvdW5kLmFkZChgJHtTdHJpbmcobWF0Y2hbMV0pfS0ke1N0cmluZyhtYXRjaFsyXSl9LmdlbWApO1xuICB9XG4gIHJldHVybiBmb3VuZDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlNYW5hZ2VkUGxhdGZvcm1zKHZlcnNpb246IHN0cmluZykge1xuICBjb25zdCBwbGF0Zm9ybSA9IHZlcnNpb24ucmVwbGFjZSgvXlswLTldKyg/OlxcLlswLTldKykqKD86XFwucHJlXFwuWzAtOV0rKT8vLCBcIlwiKTtcbiAgcmV0dXJuICFwbGF0Zm9ybVxuICAgID8gW1wibGludXgteDY0XCIsIFwibGludXgtYXJtNjRcIl1cbiAgICA6IHBsYXRmb3JtID09PSBcIi14ODZfNjQtbGludXgtZ251XCJcbiAgICAgID8gW1wibGludXgteDY0XCJdXG4gICAgICA6IHBsYXRmb3JtID09PSBcIi1hYXJjaDY0LWxpbnV4LWdudVwiXG4gICAgICAgID8gW1wibGludXgtYXJtNjRcIl1cbiAgICAgICAgOiBbXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlDaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgcHVibGlzaGVycyA9IGdlbVB1Ymxpc2hlcnMocm9vdCk7XG4gIGNvbnN0IHB1YmxpY0FyY2hpdmVzID0gcHVibGljR2VtQXJjaGl2ZXMocm9vdCk7XG4gIC8vIEJ1bmRsZXIgaXMgaW4gQ0hFQ0tTVU1TIGFuZCBCVU5ETEVEIFdJVEggZXZlbiB3aGVuIGl0IGlzIGFic2VudCBmcm9tIHRoZSBwcm9qZWN0J3MgR0VNIHNwZWNzLlxuICBjb25zdCBib290c3RyYXAgPSBsb2NrZWRCdW5kbGVyVmVyc2lvbihyb290KTtcbiAgaWYgKGJvb3RzdHJhcCkgcHVibGljQXJjaGl2ZXMuYWRkKGBidW5kbGVyLSR7Ym9vdHN0cmFwfS5nZW1gKTtcbiAgcmV0dXJuIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3QpLmZsYXRNYXAoKHsgYXJjaGl2ZSwgdmVyc2lvbiwgY2hlY2tzdW0gfSkgPT4ge1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbik7XG4gICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICBpZiAoIXB1YmxpY0FyY2hpdmVzLmhhcyhhcmNoaXZlKSkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IHBpbiA9IHB1Ymxpc2hlcnMuZ2V0KGFyY2hpdmUpO1xuICAgIHJldHVybiBbXG4gICAgICBhcnRpZmFjdChgaHR0cHM6Ly9ydWJ5Z2Vtcy5vcmcvZG93bmxvYWRzLyR7YXJjaGl2ZX1gLCBzcmkoY2hlY2tzdW0pLCBgZ2Vtcy8ke2FyY2hpdmV9YCwgc2VsZWN0ZWQpLFxuICAgICAgLi4uKHBpbj8uYnVuZGxlID09PSB1bmRlZmluZWRcbiAgICAgICAgPyBbXG4gICAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgICAgZ2VtQXR0ZXN0YXRpb25VcmwoYXJjaGl2ZSksXG4gICAgICAgICAgICAgIHNyaShwaW4/LnByb29mX3NoYTI1NiA/PyBzaGEyNTYoXCJbXVwiKSksXG4gICAgICAgICAgICAgIGBnZW0tcHJvb2ZzLyR7YXJjaGl2ZX0uanNvbmAsXG4gICAgICAgICAgICAgIHNlbGVjdGVkLFxuICAgICAgICAgICAgKSxcbiAgICAgICAgICBdXG4gICAgICAgIDogW10pLFxuICAgIF07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY2FyZ29DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbCh0ZXh0KHJvb3QsIFwiQ2FyZ28ubG9ja1wiKSk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZSwgXCJJbnZhbGlkIENhcmdvIGxvY2sgcGFja2FnZXNcIilcbiAgICAuZmlsdGVyKChlbnRyeSkgPT4gZW50cnkuc291cmNlKVxuICAgIC5tYXAoKGVudHJ5KSA9PiB7XG4gICAgICBpZiAoXG4gICAgICAgIGVudHJ5LnNvdXJjZSAhPT0gXCJyZWdpc3RyeStodHRwczovL2dpdGh1Yi5jb20vcnVzdC1sYW5nL2NyYXRlcy5pby1pbmRleFwiIHx8XG4gICAgICAgIHR5cGVvZiBlbnRyeS5jaGVja3N1bSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgICAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGVudHJ5LmNoZWNrc3VtKVxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBDYXJnbyBzb3VyY2U6ICR7U3RyaW5nKGVudHJ5Lm5hbWUpfWApO1xuICAgICAgY29uc3QgY3JhdGUgPSBzdHJpbmcoZW50cnkubmFtZSwgXCJNaXNzaW5nIGNyYXRlIG5hbWVcIiksXG4gICAgICAgIHZlcnNpb24gPSBzdHJpbmcoZW50cnkudmVyc2lvbiwgXCJNaXNzaW5nIGNyYXRlIHZlcnNpb25cIik7XG4gICAgICBjb25zdCBuYW1lID0gYCR7Y3JhdGV9LSR7dmVyc2lvbn0uY3JhdGVgO1xuICAgICAgcmV0dXJuIGFydGlmYWN0KGBodHRwczovL3N0YXRpYy5jcmF0ZXMuaW8vY3JhdGVzLyR7Y3JhdGV9LyR7bmFtZX1gLCBzcmkoZW50cnkuY2hlY2tzdW0pLCBgY2FyZ28vJHtuYW1lfWApO1xuICAgIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcHl0aG9uQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSBwYXJzZVRvbWwodGV4dChyb290LCBcInV2LmxvY2tcIikpO1xuICByZXR1cm4gcmVjb3Jkcyhsb2NrLnBhY2thZ2UsIFwiSW52YWxpZCBQeXRob24gbG9jayBwYWNrYWdlc1wiKS5mbGF0TWFwKChlbnRyeSkgPT5cbiAgICBbXG4gICAgICAuLi4oZW50cnkuc2Rpc3QgPT09IHVuZGVmaW5lZCA/IFtdIDogW3JlY29yZChlbnRyeS5zZGlzdCwgXCJJbnZhbGlkIHNvdXJjZSBkaXN0cmlidXRpb25cIildKSxcbiAgICAgIC4uLnJlY29yZHMoZW50cnkud2hlZWxzID8/IFtdLCBcIkludmFsaWQgbG9ja2VkIHdoZWVsc1wiKSxcbiAgICBdLmZsYXRNYXAoKHZhbHVlKSA9PiB7XG4gICAgICBjb25zdCBmaWxlID0ge1xuICAgICAgICB1cmw6IHN0cmluZyh2YWx1ZS51cmwsIFwiSW52YWxpZCBQeXRob24gYXJ0aWZhY3QgVVJMXCIpLFxuICAgICAgICBoYXNoOiBzdHJpbmcodmFsdWUuaGFzaCwgXCJJbnZhbGlkIFB5dGhvbiBhcnRpZmFjdCBoYXNoXCIpLFxuICAgICAgfTtcbiAgICAgIGNvbnN0IG5hbWUgPSBiYXNlbmFtZShuZXcgVVJMKGZpbGUudXJsKS5wYXRobmFtZSk7XG4gICAgICBjb25zdCBzZWxlY3RlZCA9XG4gICAgICAgICFuYW1lLmVuZHNXaXRoKFwiLndobFwiKSB8fCBuYW1lLmVuZHNXaXRoKFwiLWFueS53aGxcIilcbiAgICAgICAgICA/IFtcImxpbnV4LXg2NFwiLCBcImxpbnV4LWFybTY0XCJdXG4gICAgICAgICAgOiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgICAgICAgICAgICAuZmlsdGVyKChhcmNoKSA9PiBuZXcgUmVnRXhwKGBtYW55bGludXhbXi9dKiR7YXJjaCA9PT0gXCJ4NjRcIiA/IFwieDg2XzY0XCIgOiBcImFhcmNoNjRcIn1gKS50ZXN0KG5hbWUpKVxuICAgICAgICAgICAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xuICAgICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICAgIGlmICghL15zaGEyNTY6W2EtZjAtOV17NjR9JC8udGVzdChmaWxlLmhhc2gpKSB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgbG9ja2VkIFB5dGhvbiBpbnRlZ3JpdHk6ICR7bmFtZX1gKTtcbiAgICAgIHJldHVybiBbYXJ0aWZhY3QoZmlsZS51cmwsIHNyaShmaWxlLmhhc2guc2xpY2UoNykpLCBgcHl0aG9uLyR7bmFtZX1gLCBzZWxlY3RlZCldO1xuICAgIH0pLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gY29tcG9zZXJDaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgcmV0dXJuIFtcIi5cIiwgXCJ0b29sc1wiLCBcInRvb2xzL2NvbXBhdFwiXS5mbGF0TWFwKChkaXJlY3RvcnkpID0+IHtcbiAgICBjb25zdCBiYXNlID0gam9pbihyb290LCBkaXJlY3RvcnkpO1xuICAgIGlmICghZXhpc3RzU3luYyhqb2luKGJhc2UsIFwiY29tcG9zZXIubG9ja1wiKSkpIHJldHVybiBbXTtcbiAgICBjb25zdCBsb2NrID0gcmVjb3JkKEpTT04ucGFyc2UodGV4dChiYXNlLCBcImNvbXBvc2VyLmxvY2tcIikpLCBcIkludmFsaWQgQ29tcG9zZXIgbG9ja1wiKTtcbiAgICBjb25zdCBjaGVja3N1bXMgPSBzdHJpbmdSZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KGJhc2UsIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIpKSwgXCJJbnZhbGlkIENvbXBvc2VyIGNoZWNrc3Vtc1wiKTtcbiAgICByZXR1cm4gW1xuICAgICAgLi4ucmVjb3Jkcyhsb2NrLnBhY2thZ2VzLCBcIkludmFsaWQgQ29tcG9zZXIgcGFja2FnZXNcIiksXG4gICAgICAuLi5yZWNvcmRzKGxvY2tbXCJwYWNrYWdlcy1kZXZcIl0sIFwiSW52YWxpZCBDb21wb3NlciBkZXYgcGFja2FnZXNcIiksXG4gICAgXVxuICAgICAgLm1hcCgoZW50cnkpID0+ICh7IGVudHJ5LCBkaXN0OiByZWNvcmQoZW50cnkuZGlzdCwgXCJNaXNzaW5nIENvbXBvc2VyIGRpc3RyaWJ1dGlvblwiKSB9KSlcbiAgICAgIC5maWx0ZXIoKHsgZGlzdCB9KSA9PiBkaXN0LnR5cGUgIT09IFwicGF0aFwiKVxuICAgICAgLm1hcCgoeyBlbnRyeSwgZGlzdCB9KSA9PiAoe1xuICAgICAgICBuYW1lOiBzdHJpbmcoZW50cnkubmFtZSwgXCJNaXNzaW5nIENvbXBvc2VyIHBhY2thZ2UgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbjogc3RyaW5nKGVudHJ5LnZlcnNpb24sIFwiTWlzc2luZyBDb21wb3NlciBwYWNrYWdlIHZlcnNpb25cIiksXG4gICAgICAgIGRpc3QsXG4gICAgICB9KSlcbiAgICAgIC5tYXAoKGVudHJ5KSA9PiB7XG4gICAgICAgIGNvbnN0IHJlZmVyZW5jZSA9XG4gICAgICAgICAgZW50cnkuZGlzdC5yZWZlcmVuY2UgPT09IHVuZGVmaW5lZCB8fCBlbnRyeS5kaXN0LnJlZmVyZW5jZSA9PT0gbnVsbFxuICAgICAgICAgICAgPyBcIlwiXG4gICAgICAgICAgICA6IHN0cmluZyhlbnRyeS5kaXN0LnJlZmVyZW5jZSwgXCJJbnZhbGlkIGRpc3RyaWJ1dGlvbiByZWZlcmVuY2VcIik7XG4gICAgICAgIGNvbnN0IGtleSA9IGAke2VudHJ5Lm5hbWV9QCR7ZW50cnkudmVyc2lvbn0jJHtyZWZlcmVuY2V9YDtcbiAgICAgICAgY29uc3QgZGlnZXN0ID0gY2hlY2tzdW1zW2tleV07XG4gICAgICAgIGlmICghZGlnZXN0IHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3QoZGlnZXN0KSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIHJldmlld2VkIENvbXBvc2VyIGludGVncml0eTogJHtrZXl9YCk7XG4gICAgICAgIHJldHVybiBhcnRpZmFjdChcbiAgICAgICAgICBzdHJpbmcoZW50cnkuZGlzdC51cmwsIFwiSW52YWxpZCBDb21wb3NlciBVUkxcIiksXG4gICAgICAgICAgc3JpKGRpZ2VzdCksXG4gICAgICAgICAgYGNvbXBvc2VyLyR7ZGlyZWN0b3J5ID09PSBcIi5cIiA/IFwiYXBwbGljYXRpb25cIiA6IGRpcmVjdG9yeX0vJHtlbnRyeS5uYW1lfS8ke2RpZ2VzdH0uemlwYCxcbiAgICAgICAgKTtcbiAgICAgIH0pO1xuICB9KTtcbn1cblxuLyoqIEEgYnVpbGRlciBjb25zdW1lcyB0aGVzZSBkZXBlbmRlbmN5IGlkZW50aXRpZXM7IGRlcGVuZGVuY3kgcmVzb2x1dGlvbiBzdGF5cyBpbiB0aGUgbGFuZ3VhZ2UncyBsb2NrLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG1hbmFnZWRDaGVja0lucHV0cyhyb290OiBzdHJpbmcsIHJlZ2lzdHJ5Qnl0ZXM/OiBCdWZmZXIpIHtcbiAgY29uc3QgaW5wdXRzOiBNYW5hZ2VkU291cmNlW10gPSBbXTtcbiAgY29uc3Qgc291cmNlSGFzaGVzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge307XG4gIGZvciAoY29uc3QgW2ZpbGUsIGdlbmVyYXRlLCBzb3VyY2VzXSBvZiBbXG4gICAgW1xuICAgICAgXCJwbnBtLWxvY2sueWFtbFwiLFxuICAgICAgbnBtQ2hlY2tJbnB1dHMsXG4gICAgICBbXCJwYWNrYWdlLmpzb25cIiwgXCJwbnBtLWxvY2sueWFtbFwiLCBcInBucG0td29ya3NwYWNlLnlhbWxcIiwgXCIucG5wbWZpbGUuY2pzXCIsIFwiLm5wbXJjXCJdLFxuICAgIF0sXG4gICAgW1wiQ2FyZ28ubG9ja1wiLCBjYXJnb0NoZWNrSW5wdXRzLCBbXCJDYXJnby50b21sXCIsIFwiQ2FyZ28ubG9ja1wiXV0sXG4gICAgW1widXYubG9ja1wiLCBweXRob25DaGVja0lucHV0cywgW1wicHlwcm9qZWN0LnRvbWxcIiwgXCJ1di5sb2NrXCJdXSxcbiAgICBbXCJHZW1maWxlLmxvY2tcIiwgcnVieUNoZWNrSW5wdXRzLCBbXCJHZW1maWxlXCIsIFwiR2VtZmlsZS5sb2NrXCIsIGdlbVB1Ymxpc2hlckZpbGVdXSxcbiAgICBbXG4gICAgICBjcGFuTG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICBbLi4ucmVhZENwYW5Mb2NrKHJvb3QpLmFyY2hpdmVzXS5tYXAoKFtwYXRoLCBlbnRyeV0pID0+IGFydGlmYWN0KGVudHJ5LnVybCwgc3JpKGVudHJ5LnNoYTI1NiksIGBjcGFuLyR7cGF0aH1gKSksXG4gICAgICBjcGFuSW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIHJha3VMb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIHJlYWRSYWt1TG9jayhyb290KS5tYXAoKGVudHJ5KSA9PlxuICAgICAgICAgIGFydGlmYWN0KGVudHJ5LnVybCwgcmFrdUFyY2hpdmVJbnRlZ3JpdHkoZW50cnkpLCByYWt1QXJjaGl2ZURlc3RpbmF0aW9uKGVudHJ5KSksXG4gICAgICAgICksXG4gICAgICByYWt1SW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIGx1YUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZEx1YUFyY2hpdmVzKHJvb3QpLmZsYXRNYXAoKGFyY2hpdmUpID0+IFtcbiAgICAgICAgICBhcnRpZmFjdChhcmNoaXZlLnVybCwgc3JpKGFyY2hpdmUuc2hhMjU2KSwgbHVhQXJjaGl2ZURlc3RpbmF0aW9uKGFyY2hpdmUpKSxcbiAgICAgICAgICAuLi4oYXJjaGl2ZS5yb2Nrc3BlY1xuICAgICAgICAgICAgPyBbYXJ0aWZhY3QoYXJjaGl2ZS5yb2Nrc3BlYy51cmwsIHNyaShhcmNoaXZlLnJvY2tzcGVjLnNoYTI1NiksIGx1YVJvY2tzcGVjRGVzdGluYXRpb24oYXJjaGl2ZSkpXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgICAgLi4uKGFyY2hpdmUuc2lnbmF0dXJlXG4gICAgICAgICAgICA/IFthcnRpZmFjdChhcmNoaXZlLnNpZ25hdHVyZS51cmwsIHNyaShhcmNoaXZlLnNpZ25hdHVyZS5zaGEyNTYpLCBsdWFBcmNoaXZlRGVzdGluYXRpb24oYXJjaGl2ZSkgKyBcIi5zaWdcIildXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgXSksXG4gICAgICBsdWFJbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1wiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLCBtYXZlbkNoZWNrSW5wdXRzLCBbXCJwb20ueG1sXCIsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiXV0sXG4gICAgW1xuICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICBjb21wb3NlckNoZWNrSW5wdXRzLFxuICAgICAgW1xuICAgICAgICBcImNvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy8uY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0Ly5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgXSxcbiAgICBdLFxuICBdIGFzIGNvbnN0KSB7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSBjb250aW51ZTtcbiAgICBpbnB1dHMucHVzaCguLi5nZW5lcmF0ZShyb290KSk7XG4gICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcylcbiAgICAgIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpXG4gICAgICAgIHNvdXJjZUhhc2hlc1tzb3VyY2VdID0gZGVwZW5kZW5jeUlucHV0SGFzaChzb3VyY2UsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIHNvdXJjZSkpKTtcbiAgfVxuICBjb25zdCBleHRyYUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiKTtcbiAgaWYgKGV4aXN0c1N5bmMoZXh0cmFGaWxlKSkge1xuICAgIGNvbnN0IGV4dHJhID0gbWFuYWdlZERlY2xhcmF0aW9uKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGV4dHJhRmlsZSwgXCJ1dGY4XCIpKSk7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiXSA9IHNoYTI1NihyZWFkRmlsZVN5bmMoZXh0cmFGaWxlKSk7XG4gICAgaWYgKGV4dHJhLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgZXh0cmEtaW5wdXQgc2NoZW1hXCIpO1xuICAgIGZvciAoY29uc3QgW2ZpbGUsIGV4cGVjdGVkXSBvZiBPYmplY3QuZW50cmllcyhleHRyYS5zb3VyY2VfaGFzaGVzKSkge1xuICAgICAgaWYgKFxuICAgICAgICAhZmlsZSB8fFxuICAgICAgICBmaWxlLnN0YXJ0c1dpdGgoXCIvXCIpIHx8XG4gICAgICAgIGZpbGUuaW5jbHVkZXMoXCJcXFxcXCIpIHx8XG4gICAgICAgIGZpbGUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLi5cIiB8fCBwYXJ0ID09PSBcIi5cIilcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVW5zYWZlIHN1cHBsZW1lbnRhbCBzb3VyY2UgcGF0aFwiKTtcbiAgICAgIGlmIChkZXBlbmRlbmN5SW5wdXRIYXNoKGZpbGUsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIGZpbGUpKSkgIT09IGV4cGVjdGVkKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZX06IHJlZnJlc2ggZGVyaXZlZCBtYW5hZ2VkIGlucHV0c2ApO1xuICAgICAgc291cmNlSGFzaGVzW2ZpbGVdID0gZXhwZWN0ZWQ7XG4gICAgfVxuICAgIGlucHV0cy5wdXNoKC4uLmV4dHJhLmlucHV0cy5tYXAoKGVudHJ5KSA9PiBhcnRpZmFjdChlbnRyeS51cmwsIGVudHJ5Lmhhc2gsIGVudHJ5LmRlc3RpbmF0aW9uLCBlbnRyeS5wbGF0Zm9ybXMpKSk7XG4gIH1cbiAgY29uc3QgYm9vdHN0cmFwRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCIpO1xuICBjb25zdCByZWdpc3RyeUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1yZWdpc3RyeS5qc29uLmJyXCIpO1xuICBjb25zdCByZWdpc3RyeSA9IHJlZ2lzdHJ5Qnl0ZXMgPz8gKGV4aXN0c1N5bmMocmVnaXN0cnlGaWxlKSA/IHJlYWRGaWxlU3luYyhyZWdpc3RyeUZpbGUpIDogdW5kZWZpbmVkKTtcbiAgaWYgKHJlZ2lzdHJ5KSBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLXJlZ2lzdHJ5Lmpzb24uYnJcIl0gPSBzaGEyNTYocmVnaXN0cnkpO1xuICBjb25zdCBib290c3RyYXAgPSBleGlzdHNTeW5jKGJvb3RzdHJhcEZpbGUpXG4gICAgPyByZWNvcmQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoYm9vdHN0cmFwRmlsZSwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIG1hbmFnZWQgYm9vdHN0cmFwXCIpXG4gICAgOiB1bmRlZmluZWQ7XG4gIGlmIChib290c3RyYXApIHtcbiAgICBpZiAoYm9vdHN0cmFwLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgYm9vdHN0cmFwIHNjaGVtYVwiKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCJdID0gc2hhMjU2KHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlKSk7XG4gICAgZm9yIChjb25zdCBbcGF0aCwgZW50cnldIG9mIE9iamVjdC5lbnRyaWVzKFxuICAgICAgcmVjb3JkKHJlY29yZChib290c3RyYXAucGFja2FnZV9sb2NrLCBcIkludmFsaWQgYm9vdHN0cmFwIGxvY2tcIikucGFja2FnZXMsIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZXNcIiksXG4gICAgKSkge1xuICAgICAgaWYgKCFwYXRoKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHZhbHVlID0gcmVjb3JkKGVudHJ5LCBcIkludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2VcIik7XG4gICAgICBjb25zdCBzZWxlY3RlZCA9IHBsYXRmb3JtcyhwYWNrYWdlUGxhdGZvcm0odmFsdWUpKTtcbiAgICAgIGlmIChzZWxlY3RlZC5sZW5ndGgpXG4gICAgICAgIGlucHV0cy5wdXNoKFxuICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgc3RyaW5nKHZhbHVlLnJlc29sdmVkLCBcIkludmFsaWQgYm9vdHN0cmFwIFVSTFwiKSxcbiAgICAgICAgICAgIHZhbHVlLmludGVncml0eSxcbiAgICAgICAgICAgIGBib290c3RyYXAvJHtwYXRoLnJlcGxhY2VBbGwoXCIvXCIsIFwiLVwiKX0udGd6YCxcbiAgICAgICAgICAgIHNlbGVjdGVkLFxuICAgICAgICAgICksXG4gICAgICAgICk7XG4gICAgfVxuICB9XG4gIGNvbnN0IGRlc3RpbmF0aW9ucyA9IG5ldyBNYXA8c3RyaW5nLCBNYW5hZ2VkU291cmNlPigpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGlucHV0cykge1xuICAgIGNvbnN0IHByZXZpb3VzID0gZGVzdGluYXRpb25zLmdldChlbnRyeS5kZXN0aW5hdGlvbik7XG4gICAgaWYgKHByZXZpb3VzICYmIEpTT04uc3RyaW5naWZ5KHByZXZpb3VzKSAhPT0gSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBDb25mbGljdGluZyBtYW5hZ2VkIGlucHV0OiAke2VudHJ5LmRlc3RpbmF0aW9ufWApO1xuICAgIGRlc3RpbmF0aW9ucy5zZXQoZW50cnkuZGVzdGluYXRpb24sIGVudHJ5KTtcbiAgfVxuICByZXR1cm4gbWFuYWdlZERlY2xhcmF0aW9uKHtcbiAgICBzY2hlbWFfdmVyc2lvbjogMSxcbiAgICBzb3VyY2VfaGFzaGVzOiBPYmplY3QuZnJvbUVudHJpZXMoT2JqZWN0LmVudHJpZXMoc291cmNlSGFzaGVzKS5zb3J0KCkpLFxuICAgIC4uLihib290c3RyYXAgPyB7IGJvb3RzdHJhcDogdHJ1ZSB9IDoge30pLFxuICAgIC4uLihyZWdpc3RyeSA/IHsgcmVnaXN0cnk6IHRydWUgfSA6IHt9KSxcbiAgICBpbnB1dHM6IFsuLi5kZXN0aW5hdGlvbnMudmFsdWVzKCldLnNvcnQoKGEsIGIpID0+XG4gICAgICBhLmRlc3RpbmF0aW9uIDwgYi5kZXN0aW5hdGlvbiA/IC0xIDogYS5kZXN0aW5hdGlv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VSxnQkFBZ0IsS0FBSyxDQUFDO0FBQ2pELFVBQUksU0FBUztBQUNYLGVBQU87QUFBQSxVQUNMO0FBQUEsWUFDRSxPQUFPLE1BQU0sVUFBVSx1QkFBdUI7QUFBQSxZQUM5QyxNQUFNO0FBQUEsWUFDTixhQUFhLEtBQUssV0FBVyxLQUFLLEdBQUcsQ0FBQztBQUFBLFlBQ3RDO0FBQUEsVUFDRjtBQUFBLFFBQ0Y7QUFBQSxJQUNKO0FBQUEsRUFDRjtBQUNBLFFBQU0sZUFBZSxvQkFBSSxJQUEyQjtBQUNwRCxhQUFXLFNBQVMsUUFBUTtBQUMxQixVQUFNLFdBQVcsYUFBYSxJQUFJLE1BQU0sV0FBVztBQUNuRCxRQUFJLFlBQVksS0FBSyxVQUFVLFFBQVEsTUFBTSxLQUFLLFVBQVUsS0FBSztBQUMvRCxZQUFNLElBQUksTUFBTSw4QkFBOEIsTUFBTSxXQUFXLEVBQUU7QUFDbkUsaUJBQWEsSUFBSSxNQUFNLGFBQWEsS0FBSztBQUFBLEVBQzNDO0FBQ0EsU0FBTyxtQkFBbUI7QUFBQSxJQUN4QixnQkFBZ0I7QUFBQSxJQUNoQixlQUFlLE9BQU8sWUFBWSxPQUFPLFFBQVEsWUFBWSxFQUFFLEtBQUssQ0FBQztBQUFBLElBQ3JFLEdBQUksWUFBWSxFQUFFLFdBQVcsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUN2QyxHQUFJLFdBQVcsRUFBRSxVQUFVLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDckMsUUFBUSxDQUFDLEdBQUcsYUFBYSxPQUFPLENBQUMsRUFBRTtBQUFBLE1BQUssQ0FBQyxHQUFHLE1BQzFDLEVBQUUsY0FBYyxFQUFFLGNBQWMsS0FBSyxFQUFFLGNBQWMsRUFBRSxjQUFjLElBQUk7QUFBQSxJQUMzRTtBQUFBLEVBQ0YsQ0FBQztBQUNIOyIsIm5hbWVzIjpbInBsYXRmb3JtcyIsInNoYTI1NiIsInJvb3QiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvbWFuYWdlZC1jaGVjay1pbnB1dHMubWpzIn0=
