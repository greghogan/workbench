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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcsIHN0cmluZ3MsIHN0cmluZ1JlY29yZCB9IGZyb20gXCIuLi8uLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IGRlcGVuZGVuY3lJbnB1dEhhc2ggfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9kZXBlbmRlbmN5LWlkZW50aXR5Lm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBNYW5hZ2VkU291cmNlLCBtYW5hZ2VkU291cmNlLCBtYW5hZ2VkRGVjbGFyYXRpb24gfSBmcm9tIFwiLi9tYW5hZ2VkLXNvdXJjZS1jb250cmFjdC5tanNcIjtcbmV4cG9ydCBpbnRlcmZhY2UgUGFja2FnZVBsYXRmb3JtIHtcbiAgb3M/OiBzdHJpbmdbXTtcbiAgY3B1Pzogc3RyaW5nW107XG4gIGxpYmM/OiBzdHJpbmdbXTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9ja2VkUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJlc29sdXRpb24/OiB7IHRhcmJhbGw/OiBzdHJpbmc7IGludGVncml0eT86IHN0cmluZyB9O1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrIHtcbiAgcGFja2FnZXM/OiBSZWNvcmQ8c3RyaW5nLCBOcG1Mb2NrZWRQYWNrYWdlPjtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgQm9vdHN0cmFwUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgcmVzb2x2ZWQ6IHN0cmluZztcbiAgaW50ZWdyaXR5OiBzdHJpbmc7XG59XG5leHBvcnQgaW50ZXJmYWNlIE1hbmFnZWRCb290c3RyYXAge1xuICBzY2hlbWFfdmVyc2lvbjogbnVtYmVyO1xuICBwYWNrYWdlX2pzb246IHVua25vd247XG4gIHBhY2thZ2VfbG9jazogeyBwYWNrYWdlczogUmVjb3JkPHN0cmluZywgQm9vdHN0cmFwUGFja2FnZT4gfTtcbiAgcHJvb2ZzOiB1bmtub3duW107XG59XG5pbXBvcnQgdHlwZSB7IEJpbmFyeUxpa2UgfSBmcm9tIFwiY3J5cHRvXCI7XG5cbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBiYXNlbmFtZSwgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhcnNlVG9tbCB9IGZyb20gXCIuLi8uLi8uLi9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHBucG1QYWNrYWdlcywgcG5wbUlkZW50aXR5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcG5wbS1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFrdUFyY2hpdmVJbnRlZ3JpdHksXG4gIHJha3VJbnB1dEZpbGVzLFxuICByYWt1TG9ja0ZpbGUsXG4gIHJlYWRSYWt1TG9jayxcbn0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcmFrdS1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uLFxuICBsdWFJbnB1dEZpbGVzLFxuICBsdWFMb2NrRmlsZSxcbiAgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbixcbiAgcmVhZEx1YUFyY2hpdmVzLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9sdWEtbG9jay5tanNcIjtcblxuZnVuY3Rpb24gcGFja2FnZVBsYXRmb3JtKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgW1wib3NcIiwgXCJjcHVcIiwgXCJsaWJjXCJdLmZsYXRNYXAoKGtleSkgPT5cbiAgICAgIHZhbHVlW2tleV0gPT09IHVuZGVmaW5lZCA/IFtdIDogW1trZXksIHN0cmluZ3ModmFsdWVba2V5XSwgXCJJbnZhbGlkIHBhY2thZ2UgcGxhdGZvcm1cIildXSxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZE5wbUxvY2sodmFsdWU6IHVua25vd24pOiBOcG1Mb2NrIHtcbiAgY29uc3QgZG9jdW1lbnQgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBucG0gbG9jayBkb2N1bWVudFwiKTtcbiAgcmV0dXJuIHtcbiAgICBwYWNrYWdlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKGRvY3VtZW50LnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZXNcIikpLm1hcCgoW25hbWUsIHJhd10pID0+IHtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQocmF3LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZVwiKTtcbiAgICAgICAgY29uc3QgcmVzb2x1dGlvbiA9XG4gICAgICAgICAgZW50cnkucmVzb2x1dGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogcmVjb3JkKGVudHJ5LnJlc29sdXRpb24sIFwiSW52YWxpZCBwYWNrYWdlIHJlc29sdXRpb25cIik7XG4gICAgICAgIHJldHVybiBbXG4gICAgICAgICAgbmFtZSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICAuLi5wYWNrYWdlUGxhdGZvcm0oZW50cnkpLFxuICAgICAgICAgICAgLi4uKHJlc29sdXRpb25cbiAgICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgICByZXNvbHV0aW9uOiB7XG4gICAgICAgICAgICAgICAgICAgIC4uLihyZXNvbHV0aW9uLnRhcmJhbGwgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgdGFyYmFsbDogc3RyaW5nKHJlc29sdXRpb24udGFyYmFsbCwgXCJJbnZhbGlkIHBhY2thZ2UgdGFyYmFsbFwiKSB9KSxcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24uaW50ZWdyaXR5ID09PSB1bmRlZmluZWRcbiAgICAgICAgICAgICAgICAgICAgICA/IHt9XG4gICAgICAgICAgICAgICAgICAgICAgOiB7IGludGVncml0eTogc3RyaW5nKHJlc29sdXRpb24uaW50ZWdyaXR5LCBcIkludmFsaWQgcGFja2FnZSBpbnRlZ3JpdHlcIikgfSksXG4gICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgfSxcbiAgICAgICAgXTtcbiAgICAgIH0pLFxuICAgICksXG4gIH07XG59XG5cbmNvbnN0IHNoYTI1NiA9IChieXRlczogQmluYXJ5TGlrZSkgPT4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbmNvbnN0IHNyaSA9IChoZXg6IHN0cmluZykgPT4gYHNoYTI1Ni0ke0J1ZmZlci5mcm9tKGhleCwgXCJoZXhcIikudG9TdHJpbmcoXCJiYXNlNjRcIil9YDtcbmNvbnN0IHRleHQgPSAocm9vdDogc3RyaW5nLCBuYW1lOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIG5hbWUpLCBcInV0ZjhcIik7XG5cbmZ1bmN0aW9uIGFydGlmYWN0KHVybDogc3RyaW5nLCBoYXNoOiB1bmtub3duLCBkZXN0aW5hdGlvbjogc3RyaW5nLCBwbGF0Zm9ybXM/OiBzdHJpbmdbXSkge1xuICByZXR1cm4gbWFuYWdlZFNvdXJjZSh7IHVybCwgaGFzaCwgZGVzdGluYXRpb24sIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pIH0pO1xufVxuXG5mdW5jdGlvbiBwbGF0Zm9ybXMoZW50cnk6IFBhY2thZ2VQbGF0Zm9ybSkge1xuICBjb25zdCBhY2NlcHRzID0gKHZhbHVlczogc3RyaW5nW10gfCB1bmRlZmluZWQsIHNlbGVjdGVkOiBzdHJpbmcpID0+XG4gICAgIXZhbHVlcyB8fFxuICAgICghdmFsdWVzLmluY2x1ZGVzKGAhJHtzZWxlY3RlZH1gKSAmJlxuICAgICAgKCF2YWx1ZXMuc29tZSgodmFsdWUpID0+ICF2YWx1ZS5zdGFydHNXaXRoKFwiIVwiKSkgfHwgdmFsdWVzLmluY2x1ZGVzKHNlbGVjdGVkKSkpO1xuICByZXR1cm4gW1wieDY0XCIsIFwiYXJtNjRcIl1cbiAgICAuZmlsdGVyKChhcmNoKSA9PiBhY2NlcHRzKGVudHJ5Lm9zLCBcImxpbnV4XCIpICYmIGFjY2VwdHMoZW50cnkuY3B1LCBhcmNoKSAmJiBhY2NlcHRzKGVudHJ5LmxpYmMsIFwiZ2xpYmNcIikpXG4gICAgLm1hcCgoYXJjaCkgPT4gYGxpbnV4LSR7YXJjaH1gKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG5wbUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwYWNrYWdlcyA9IHJlYWROcG1Mb2NrKHsgcGFja2FnZXM6IHBucG1QYWNrYWdlcyh0ZXh0KHJvb3QsIFwicG5wbS1sb2NrLnlhbWxcIikpIH0pLnBhY2thZ2VzID8/IHt9O1xuICByZXR1cm4gT2JqZWN0LmVudHJpZXMocGFja2FnZXMpLmZsYXRNYXAoKFtrZXksIGVudHJ5XSkgPT4ge1xuICAgIGNvbnN0IHNlbGVjdGVkID0gcGxhdGZvcm1zKGVudHJ5KTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IHsgbmFtZSwgdmVyc2lvbiB9ID0gcG5wbUlkZW50aXR5KGtleSk7XG4gICAgaWYgKCEvXltBLVphLXowLTkuK18tXSskLy50ZXN0KHZlcnNpb24pIHx8ICEvXihAW2EtejAtOS5fLV0rXFwvKT9bYS16MC05Ll8tXSskLy50ZXN0KG5hbWUpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBVbnN1cHBvcnRlZCBsb2NrZWQgbnBtIHNvdXJjZTogJHtrZXl9YCk7XG4gICAgY29uc3QgdXJsID1cbiAgICAgIGVudHJ5LnJlc29sdXRpb24/LnRhcmJhbGwgPz9cbiAgICAgIGBodHRwczovL3JlZ2lzdHJ5Lm5wbWpzLm9yZy8ke25hbWV9Ly0vJHtTdHJpbmcobmFtZS5zcGxpdChcIi9cIikuYXQoLTEpKX0tJHt2ZXJzaW9ufS50Z3pgO1xuICAgIHJldHVybiBbYXJ0aWZhY3QodXJsLCBlbnRyeS5yZXNvbHV0aW9uPy5pbnRlZ3JpdHksIGBucG0vJHtuYW1lLnJlcGxhY2VBbGwoXCIvXCIsIFwiLVwiKX0tJHt2ZXJzaW9ufS50Z3pgLCBzZWxlY3RlZCldO1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG1hdmVuQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIHJldHVybiB0ZXh0KHJvb3QsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiKVxuICAgIC50cmltKClcbiAgICAuc3BsaXQoXCJcXG5cIilcbiAgICAubWFwKChsaW5lKSA9PiB7XG4gICAgICBjb25zdCBtYXRjaCA9IC9eKFthLWYwLTldezY0fSkgezJ9KFtBLVphLXowLTkuXysvLV0rKSQvLmV4ZWMobGluZSk7XG4gICAgICBpZiAoIW1hdGNoKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIGxvY2tlZCBNYXZlbiBjaGVja3N1bVwiKTtcbiAgICAgIHJldHVybiBhcnRpZmFjdChcbiAgICAgICAgYGh0dHBzOi8vbWF2ZW4tY2VudHJhbC5zdG9yYWdlLWRvd25sb2FkLmdvb2dsZWFwaXMuY29tL21hdmVuMi8ke1N0cmluZyhtYXRjaFsyXSl9YCxcbiAgICAgICAgc3JpKHJlcXVpcmVkKG1hdGNoWzFdLCBcIk1pc3NpbmcgTWF2ZW4gY2hlY2tzdW1cIikpLFxuICAgICAgICBgbWF2ZW4vJHtTdHJpbmcobWF0Y2hbMl0pfWAsXG4gICAgICApO1xuICAgIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUxvY2tDaGVja3N1bXMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIik7XG4gIGNvbnN0IHNlY3Rpb24gPSAvKD86XnxcXG4pQ0hFQ0tTVU1TXFxuKFtcXHNcXFNdKj8pKD89XFxuW0EtWl18JCkvLmV4ZWMobG9jayk/LlsxXTtcbiAgaWYgKHNlY3Rpb24gPT09IHVuZGVmaW5lZCkgdGhyb3cgbmV3IEVycm9yKFwiUHJlcGFyZWQgZ2VtcyByZXF1aXJlIHRoZSBsb2NrJ3MgQ0hFQ0tTVU1TIHNlY3Rpb25cIik7XG4gIHJldHVybiBbLi4uc2VjdGlvbi5tYXRjaEFsbCgvXiB7Mn0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSBzaGEyNTY9KFthLWYwLTldezY0fSkkL2dtKV0ubWFwKChtYXRjaCkgPT4ge1xuICAgIGNvbnN0IHZlcnNpb24gPSByZXF1aXJlZChtYXRjaFsyXSwgXCJNaXNzaW5nIGdlbSB2ZXJzaW9uXCIpO1xuICAgIHJldHVybiB7XG4gICAgICBhcmNoaXZlOiBgJHtTdHJpbmcobWF0Y2hbMV0pfS0ke3ZlcnNpb259LmdlbWAsXG4gICAgICB2ZXJzaW9uLFxuICAgICAgY2hlY2tzdW06IHJlcXVpcmVkKG1hdGNoWzNdLCBcIk1pc3NpbmcgZ2VtIGNoZWNrc3VtXCIpLFxuICAgIH07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbG9ja2VkQnVuZGxlclZlcnNpb24ocm9vdDogc3RyaW5nKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIC8oPzpefFxccj9cXG4pQlVORExFRCBXSVRIXFxyP1xcbiArKFswLTldKyg/OlxcLlswLTldKyl7Mn0pXFxzKiQvLmV4ZWModGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSk/LlsxXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHZlcmlmeUJ1bmRsZXJDaGVja3N1bShyb290OiBzdHJpbmcsIHZlcnNpb246IHN0cmluZywgc2hhMjU2OiBzdHJpbmcpOiB2b2lkIHtcbiAgaWYgKCEvXkNIRUNLU1VNU1xccj8kL20udGVzdCh0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpKSkgcmV0dXJuO1xuICBjb25zdCBzZWxlY3RlZCA9IHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3QpLmZpbmQoKHsgYXJjaGl2ZSB9KSA9PiBhcmNoaXZlID09PSBgYnVuZGxlci0ke3ZlcnNpb259LmdlbWApO1xuICBpZiAoc2VsZWN0ZWQgJiYgc2VsZWN0ZWQuY2hlY2tzdW0gIT09IHNoYTI1NilcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEdlbWZpbGUubG9jazogQnVuZGxlciAke3ZlcnNpb259IGNoZWNrc3VtIGRpZmZlcnMgZnJvbSB0aGUgdHJ1c3RlZCBib290c3RyYXBgKTtcbn1cblxuZXhwb3J0IGNvbnN0IGdlbVB1Ymxpc2hlckZpbGUgPSBcIndvcmtiZW5jaC9nZW0tcHVibGlzaGVycy5qc29uXCI7XG5leHBvcnQgY29uc3QgZ2VtQXR0ZXN0YXRpb25VcmwgPSAoYXJjaGl2ZTogc3RyaW5nKSA9PlxuICBgaHR0cHM6Ly9ydWJ5Z2Vtcy5vcmcvYXBpL3YxL2F0dGVzdGF0aW9ucy8ke2FyY2hpdmUuc2xpY2UoMCwgLTQpfS5qc29uYDtcblxuZXhwb3J0IGZ1bmN0aW9uIGdlbVB1Ymxpc2hlcnMocm9vdDogc3RyaW5nKTogTWFwPHN0cmluZywgeyBwdWJsaXNoZXI6IHN0cmluZzsgcHJvb2Zfc2hhMjU2OiBzdHJpbmc7IGJ1bmRsZT86IHN0cmluZyB9PiB7XG4gIGlmICghZXhpc3RzU3luYyhqb2luKHJvb3QsIGdlbVB1Ymxpc2hlckZpbGUpKSkgcmV0dXJuIG5ldyBNYXAoKTtcbiAgcmV0dXJuIG5ldyBNYXAoXG4gICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKEpTT04ucGFyc2UodGV4dChyb290LCBnZW1QdWJsaXNoZXJGaWxlKSksIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyc1wiKSkubWFwKChbbmFtZSwgdmFsdWVdKSA9PiB7XG4gICAgICBjb25zdCBlbnRyeSA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIGdlbSBwdWJsaXNoZXIgZW50cnlcIik7XG4gICAgICBjb25zdCBwdWJsaXNoZXIgPSBzdHJpbmcoZW50cnkucHVibGlzaGVyLCBcIk1pc3NpbmcgZ2VtIHB1Ymxpc2hlclwiKTtcbiAgICAgIGNvbnN0IHByb29mID0gc3RyaW5nKGVudHJ5LnByb29mX3NoYTI1NiwgXCJNaXNzaW5nIFJ1YnlHZW1zIHByb29mIGRpZ2VzdFwiKTtcbiAgICAgIGlmICghL15odHRwczpcXC9cXC9naXRodWJcXC5jb21cXC9bXlxcc10rJC8udGVzdChwdWJsaXNoZXIpIHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3QocHJvb2YpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgcHVibGlzaGVyIG9yIHByb29mIGRpZ2VzdCBmb3IgJHtuYW1lfWApO1xuICAgICAgY29uc3QgYnVuZGxlID1cbiAgICAgICAgZW50cnkuYnVuZGxlID09PSB1bmRlZmluZWRcbiAgICAgICAgICA/IHVuZGVmaW5lZFxuICAgICAgICAgIDogSlNPTi5zdHJpbmdpZnkocmVjb3JkKGVudHJ5LmJ1bmRsZSwgXCJJbnZhbGlkIFJ1YnlHZW1zIGF0dGVzdGF0aW9uIGJ1bmRsZVwiKSk7XG4gICAgICBpZiAoYnVuZGxlICE9PSB1bmRlZmluZWQgJiYgc2hhMjU2KGJ1bmRsZSkgIT09IHByb29mKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYFJldGFpbmVkIFJ1YnlHZW1zIGF0dGVzdGF0aW9uIGRvZXMgbm90IG1hdGNoIGl0cyBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIHJldHVybiBbbmFtZSwgeyBwdWJsaXNoZXIsIHByb29mX3NoYTI1NjogcHJvb2YsIC4uLihidW5kbGUgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBidW5kbGUgfSkgfV07XG4gICAgfSksXG4gICk7XG59XG5cbi8qKiBSZWdpc3RyeSBxdWVyaWVzIG11c3QgbmV2ZXIgc2VuZCBwcml2YXRlLCBHaXQgb3IgcGF0aCBkZXBlbmRlbmN5IG5hbWVzIHRvIFJ1YnlHZW1zLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHB1YmxpY0dlbUFyY2hpdmVzKHJvb3Q6IHN0cmluZyk6IFNldDxzdHJpbmc+IHtcbiAgY29uc3QgZm91bmQgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBzZWN0aW9uIG9mIHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIilcbiAgICAucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKVxuICAgIC5zcGxpdCgvXig/PVtBLVpdKS9tKSkge1xuICAgIGlmICghc2VjdGlvbi5zdGFydHNXaXRoKFwiR0VNXFxuXCIpKSBjb250aW51ZTtcbiAgICBjb25zdCByZW1vdGVzID0gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9cmVtb3RlOiAoLispJC9nbSldO1xuICAgIGlmIChyZW1vdGVzLmxlbmd0aCA+IDEgJiYgcmVtb3Rlcy5zb21lKChtKSA9PiAvXmh0dHBzOlxcL1xcL3J1YnlnZW1zXFwub3JnXFwvPyQvLnRlc3QobVsxXSA/PyBcIlwiKSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgbG9jayBtdXN0IGRpc3Rpbmd1aXNoIFJ1YnlHZW1zIGZyb20gb3RoZXIgcmVnaXN0cmllcyBiZWZvcmUgdmVyaWZ5aW5nIGl0cyBwdWJsaXNoZXJzXCIpO1xuICAgIGlmIChyZW1vdGVzLmxlbmd0aCAhPT0gMSB8fCAhL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KHJlbW90ZXNbMF0/LlsxXSA/PyBcIlwiKSkgY29udGludWU7XG4gICAgZm9yIChjb25zdCBtYXRjaCBvZiBzZWN0aW9uLm1hdGNoQWxsKC9eIHs0fShbQS1aYS16MC05Ll8tXSspIFxcKChbQS1aYS16MC05Ll8tXSspXFwpJC9nbSkpXG4gICAgICBmb3VuZC5hZGQoYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHtTdHJpbmcobWF0Y2hbMl0pfS5nZW1gKTtcbiAgfVxuICByZXR1cm4gZm91bmQ7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uOiBzdHJpbmcpIHtcbiAgY29uc3QgcGxhdGZvcm0gPSB2ZXJzaW9uLnJlcGxhY2UoL15bMC05XSsoPzpcXC5bMC05XSspKig/OlxcLnByZVxcLlswLTldKyk/LywgXCJcIik7XG4gIHJldHVybiAhcGxhdGZvcm1cbiAgICA/IFtcImxpbnV4LXg2NFwiLCBcImxpbnV4LWFybTY0XCJdXG4gICAgOiBwbGF0Zm9ybSA9PT0gXCIteDg2XzY0LWxpbnV4LWdudVwiXG4gICAgICA/IFtcImxpbnV4LXg2NFwiXVxuICAgICAgOiBwbGF0Zm9ybSA9PT0gXCItYWFyY2g2NC1saW51eC1nbnVcIlxuICAgICAgICA/IFtcImxpbnV4LWFybTY0XCJdXG4gICAgICAgIDogW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5Q2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHB1Ymxpc2hlcnMgPSBnZW1QdWJsaXNoZXJzKHJvb3QpO1xuICBjb25zdCBwdWJsaWNBcmNoaXZlcyA9IHB1YmxpY0dlbUFyY2hpdmVzKHJvb3QpO1xuICAvLyBCdW5kbGVyIGlzIGluIENIRUNLU1VNUyBhbmQgQlVORExFRCBXSVRIIGV2ZW4gd2hlbiBpdCBpcyBhYnNlbnQgZnJvbSB0aGUgcHJvamVjdCdzIEdFTSBzcGVjcy5cbiAgY29uc3QgYm9vdHN0cmFwID0gbG9ja2VkQnVuZGxlclZlcnNpb24ocm9vdCk7XG4gIGlmIChib290c3RyYXApIHB1YmxpY0FyY2hpdmVzLmFkZChgYnVuZGxlci0ke2Jvb3RzdHJhcH0uZ2VtYCk7XG4gIHJldHVybiBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5mbGF0TWFwKCh7IGFyY2hpdmUsIHZlcnNpb24sIGNoZWNrc3VtIH0pID0+IHtcbiAgICBjb25zdCBzZWxlY3RlZCA9IHJ1YnlNYW5hZ2VkUGxhdGZvcm1zKHZlcnNpb24pO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgaWYgKCFwdWJsaWNBcmNoaXZlcy5oYXMoYXJjaGl2ZSkpIHJldHVybiBbXTtcbiAgICBjb25zdCBwaW4gPSBwdWJsaXNoZXJzLmdldChhcmNoaXZlKTtcbiAgICByZXR1cm4gW1xuICAgICAgYXJ0aWZhY3QoYGh0dHBzOi8vcnVieWdlbXMub3JnL2Rvd25sb2Fkcy8ke2FyY2hpdmV9YCwgc3JpKGNoZWNrc3VtKSwgYGdlbXMvJHthcmNoaXZlfWAsIHNlbGVjdGVkKSxcbiAgICAgIC4uLihwaW4/LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgID8gW1xuICAgICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICAgIGdlbUF0dGVzdGF0aW9uVXJsKGFyY2hpdmUpLFxuICAgICAgICAgICAgICBzcmkocGluPy5wcm9vZl9zaGEyNTYgPz8gc2hhMjU2KFwiW11cIikpLFxuICAgICAgICAgICAgICBgZ2VtLXByb29mcy8ke2FyY2hpdmV9Lmpzb25gLFxuICAgICAgICAgICAgICBzZWxlY3RlZCxcbiAgICAgICAgICAgICksXG4gICAgICAgICAgXVxuICAgICAgICA6IFtdKSxcbiAgICBdO1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNhcmdvQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSBwYXJzZVRvbWwodGV4dChyb290LCBcIkNhcmdvLmxvY2tcIikpO1xuICByZXR1cm4gcmVjb3Jkcyhsb2NrLnBhY2thZ2UsIFwiSW52YWxpZCBDYXJnbyBsb2NrIHBhY2thZ2VzXCIpXG4gICAgLmZpbHRlcigoZW50cnkpID0+IGVudHJ5LnNvdXJjZSlcbiAgICAubWFwKChlbnRyeSkgPT4ge1xuICAgICAgaWYgKFxuICAgICAgICBlbnRyeS5zb3VyY2UgIT09IFwicmVnaXN0cnkraHR0cHM6Ly9naXRodWIuY29tL3J1c3QtbGFuZy9jcmF0ZXMuaW8taW5kZXhcIiB8fFxuICAgICAgICB0eXBlb2YgZW50cnkuY2hlY2tzdW0gIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICAgIS9eW2EtZjAtOV17NjR9JC8udGVzdChlbnRyeS5jaGVja3N1bSlcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBVbnN1cHBvcnRlZCBsb2NrZWQgQ2FyZ28gc291cmNlOiAke1N0cmluZyhlbnRyeS5uYW1lKX1gKTtcbiAgICAgIGNvbnN0IGNyYXRlID0gc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBjcmF0ZSBuYW1lXCIpLFxuICAgICAgICB2ZXJzaW9uID0gc3RyaW5nKGVudHJ5LnZlcnNpb24sIFwiTWlzc2luZyBjcmF0ZSB2ZXJzaW9uXCIpO1xuICAgICAgY29uc3QgbmFtZSA9IGAke2NyYXRlfS0ke3ZlcnNpb259LmNyYXRlYDtcbiAgICAgIHJldHVybiBhcnRpZmFjdChgaHR0cHM6Ly9zdGF0aWMuY3JhdGVzLmlvL2NyYXRlcy8ke2NyYXRlfS8ke25hbWV9YCwgc3JpKGVudHJ5LmNoZWNrc3VtKSwgYGNhcmdvLyR7bmFtZX1gKTtcbiAgICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHB5dGhvbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJ1di5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgUHl0aG9uIGxvY2sgcGFja2FnZXNcIikuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgW1xuICAgICAgLi4uKGVudHJ5LnNkaXN0ID09PSB1bmRlZmluZWQgPyBbXSA6IFtyZWNvcmQoZW50cnkuc2Rpc3QsIFwiSW52YWxpZCBzb3VyY2UgZGlzdHJpYnV0aW9uXCIpXSksXG4gICAgICAuLi5yZWNvcmRzKGVudHJ5LndoZWVscyA/PyBbXSwgXCJJbnZhbGlkIGxvY2tlZCB3aGVlbHNcIiksXG4gICAgXS5mbGF0TWFwKCh2YWx1ZSkgPT4ge1xuICAgICAgY29uc3QgZmlsZSA9IHtcbiAgICAgICAgdXJsOiBzdHJpbmcodmFsdWUudXJsLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IFVSTFwiKSxcbiAgICAgICAgaGFzaDogc3RyaW5nKHZhbHVlLmhhc2gsIFwiSW52YWxpZCBQeXRob24gYXJ0aWZhY3QgaGFzaFwiKSxcbiAgICAgIH07XG4gICAgICBjb25zdCBuYW1lID0gYmFzZW5hbWUobmV3IFVSTChmaWxlLnVybCkucGF0aG5hbWUpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPVxuICAgICAgICAhbmFtZS5lbmRzV2l0aChcIi53aGxcIikgfHwgbmFtZS5lbmRzV2l0aChcIi1hbnkud2hsXCIpXG4gICAgICAgICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgICAgICAgIDogW1wieDY0XCIsIFwiYXJtNjRcIl1cbiAgICAgICAgICAgICAgLmZpbHRlcigoYXJjaCkgPT4gbmV3IFJlZ0V4cChgbWFueWxpbnV4W14vXSoke2FyY2ggPT09IFwieDY0XCIgPyBcIng4Nl82NFwiIDogXCJhYXJjaDY0XCJ9YCkudGVzdChuYW1lKSlcbiAgICAgICAgICAgICAgLm1hcCgoYXJjaCkgPT4gYGxpbnV4LSR7YXJjaH1gKTtcbiAgICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgICBpZiAoIS9ec2hhMjU2OlthLWYwLTldezY0fSQvLnRlc3QoZmlsZS5oYXNoKSkgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIGxvY2tlZCBQeXRob24gaW50ZWdyaXR5OiAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW2FydGlmYWN0KGZpbGUudXJsLCBzcmkoZmlsZS5oYXNoLnNsaWNlKDcpKSwgYHB5dGhvbi8ke25hbWV9YCwgc2VsZWN0ZWQpXTtcbiAgICB9KSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXBvc2VyQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIHJldHVybiBbXCIuXCIsIFwidG9vbHNcIiwgXCJ0b29scy9jb21wYXRcIl0uZmxhdE1hcCgoZGlyZWN0b3J5KSA9PiB7XG4gICAgY29uc3QgYmFzZSA9IGpvaW4ocm9vdCwgZGlyZWN0b3J5KTtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihiYXNlLCBcImNvbXBvc2VyLmxvY2tcIikpKSByZXR1cm4gW107XG4gICAgY29uc3QgbG9jayA9IHJlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSwgXCJJbnZhbGlkIENvbXBvc2VyIGxvY2tcIik7XG4gICAgY29uc3QgY2hlY2tzdW1zID0gc3RyaW5nUmVjb3JkKEpTT04ucGFyc2UodGV4dChiYXNlLCBcIi5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiKSksIFwiSW52YWxpZCBDb21wb3NlciBjaGVja3N1bXNcIik7XG4gICAgcmV0dXJuIFtcbiAgICAgIC4uLnJlY29yZHMobG9jay5wYWNrYWdlcywgXCJJbnZhbGlkIENvbXBvc2VyIHBhY2thZ2VzXCIpLFxuICAgICAgLi4ucmVjb3Jkcyhsb2NrW1wicGFja2FnZXMtZGV2XCJdLCBcIkludmFsaWQgQ29tcG9zZXIgZGV2IHBhY2thZ2VzXCIpLFxuICAgIF1cbiAgICAgIC5tYXAoKGVudHJ5KSA9PiAoeyBlbnRyeSwgZGlzdDogcmVjb3JkKGVudHJ5LmRpc3QsIFwiTWlzc2luZyBDb21wb3NlciBkaXN0cmlidXRpb25cIikgfSkpXG4gICAgICAuZmlsdGVyKCh7IGRpc3QgfSkgPT4gZGlzdC50eXBlICE9PSBcInBhdGhcIilcbiAgICAgIC5tYXAoKHsgZW50cnksIGRpc3QgfSkgPT4gKHtcbiAgICAgICAgbmFtZTogc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBDb21wb3NlciBwYWNrYWdlIG5hbWVcIiksXG4gICAgICAgIHZlcnNpb246IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSB2ZXJzaW9uXCIpLFxuICAgICAgICBkaXN0LFxuICAgICAgfSkpXG4gICAgICAubWFwKChlbnRyeSkgPT4ge1xuICAgICAgICBjb25zdCByZWZlcmVuY2UgPVxuICAgICAgICAgIGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSB1bmRlZmluZWQgfHwgZW50cnkuZGlzdC5yZWZlcmVuY2UgPT09IG51bGxcbiAgICAgICAgICAgID8gXCJcIlxuICAgICAgICAgICAgOiBzdHJpbmcoZW50cnkuZGlzdC5yZWZlcmVuY2UsIFwiSW52YWxpZCBkaXN0cmlidXRpb24gcmVmZXJlbmNlXCIpO1xuICAgICAgICBjb25zdCBrZXkgPSBgJHtlbnRyeS5uYW1lfUAke2VudHJ5LnZlcnNpb259IyR7cmVmZXJlbmNlfWA7XG4gICAgICAgIGNvbnN0IGRpZ2VzdCA9IGNoZWNrc3Vtc1trZXldO1xuICAgICAgICBpZiAoIWRpZ2VzdCB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGRpZ2VzdCkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyByZXZpZXdlZCBDb21wb3NlciBpbnRlZ3JpdHk6ICR7a2V5fWApO1xuICAgICAgICByZXR1cm4gYXJ0aWZhY3QoXG4gICAgICAgICAgc3RyaW5nKGVudHJ5LmRpc3QudXJsLCBcIkludmFsaWQgQ29tcG9zZXIgVVJMXCIpLFxuICAgICAgICAgIHNyaShkaWdlc3QpLFxuICAgICAgICAgIGBjb21wb3Nlci8ke2RpcmVjdG9yeSA9PT0gXCIuXCIgPyBcImFwcGxpY2F0aW9uXCIgOiBkaXJlY3Rvcnl9LyR7ZW50cnkubmFtZX0vJHtkaWdlc3R9LnppcGAsXG4gICAgICAgICk7XG4gICAgICB9KTtcbiAgfSk7XG59XG5cbi8qKiBBIGJ1aWxkZXIgY29uc3VtZXMgdGhlc2UgZGVwZW5kZW5jeSBpZGVudGl0aWVzOyBkZXBlbmRlbmN5IHJlc29sdXRpb24gc3RheXMgaW4gdGhlIGxhbmd1YWdlJ3MgbG9jay4gKi9cbmV4cG9ydCBmdW5jdGlvbiBtYW5hZ2VkQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nLCByZWdpc3RyeUJ5dGVzPzogQnVmZmVyKSB7XG4gIGNvbnN0IGlucHV0czogTWFuYWdlZFNvdXJjZVtdID0gW107XG4gIGNvbnN0IHNvdXJjZUhhc2hlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICBmb3IgKGNvbnN0IFtmaWxlLCBnZW5lcmF0ZSwgc291cmNlc10gb2YgW1xuICAgIFtcbiAgICAgIFwicG5wbS1sb2NrLnlhbWxcIixcbiAgICAgIG5wbUNoZWNrSW5wdXRzLFxuICAgICAgW1wicGFja2FnZS5qc29uXCIsIFwicG5wbS1sb2NrLnlhbWxcIiwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIsIFwiLnBucG1maWxlLmNqc1wiLCBcIi5ucG1yY1wiXSxcbiAgICBdLFxuICAgIFtcIkNhcmdvLmxvY2tcIiwgY2FyZ29DaGVja0lucHV0cywgW1wiQ2FyZ28udG9tbFwiLCBcIkNhcmdvLmxvY2tcIl1dLFxuICAgIFtcInV2LmxvY2tcIiwgcHl0aG9uQ2hlY2tJbnB1dHMsIFtcInB5cHJvamVjdC50b21sXCIsIFwidXYubG9ja1wiXV0sXG4gICAgW1wiR2VtZmlsZS5sb2NrXCIsIHJ1YnlDaGVja0lucHV0cywgW1wiR2VtZmlsZVwiLCBcIkdlbWZpbGUubG9ja1wiLCBnZW1QdWJsaXNoZXJGaWxlXV0sXG4gICAgW1xuICAgICAgY3BhbkxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgWy4uLnJlYWRDcGFuTG9jayhyb290KS5hcmNoaXZlc10ubWFwKChbcGF0aCwgZW50cnldKSA9PiBhcnRpZmFjdChlbnRyeS51cmwsIHNyaShlbnRyeS5zaGEyNTYpLCBgY3Bhbi8ke3BhdGh9YCkpLFxuICAgICAgY3BhbklucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICByYWt1TG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICByZWFkUmFrdUxvY2socm9vdCkubWFwKChlbnRyeSkgPT5cbiAgICAgICAgICBhcnRpZmFjdChlbnRyeS51cmwsIHJha3VBcmNoaXZlSW50ZWdyaXR5KGVudHJ5KSwgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbihlbnRyeSkpLFxuICAgICAgICApLFxuICAgICAgcmFrdUlucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICBsdWFMb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIHJlYWRMdWFBcmNoaXZlcyhyb290KS5mbGF0TWFwKChhcmNoaXZlKSA9PiBbXG4gICAgICAgICAgYXJ0aWZhY3QoYXJjaGl2ZS51cmwsIHNyaShhcmNoaXZlLnNoYTI1NiksIGx1YUFyY2hpdmVEZXN0aW5hdGlvbihhcmNoaXZlKSksXG4gICAgICAgICAgLi4uKGFyY2hpdmUucm9ja3NwZWNcbiAgICAgICAgICAgID8gW2FydGlmYWN0KGFyY2hpdmUucm9ja3NwZWMudXJsLCBzcmkoYXJjaGl2ZS5yb2Nrc3BlYy5zaGEyNTYpLCBsdWFSb2Nrc3BlY0Rlc3RpbmF0aW9uKGFyY2hpdmUpKV1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnNpZ25hdHVyZVxuICAgICAgICAgICAgPyBbYXJ0aWZhY3QoYXJjaGl2ZS5zaWduYXR1cmUudXJsLCBzcmkoYXJjaGl2ZS5zaWduYXR1cmUuc2hhMjU2KSwgbHVhQXJjaGl2ZURlc3RpbmF0aW9uKGFyY2hpdmUpICsgXCIuc2lnXCIpXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgIF0pLFxuICAgICAgbHVhSW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIiwgbWF2ZW5DaGVja0lucHV0cywgW1wicG9tLnhtbFwiLCBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIl1dLFxuICAgIFtcbiAgICAgIFwiY29tcG9zZXIubG9ja1wiLFxuICAgICAgY29tcG9zZXJDaGVja0lucHV0cyxcbiAgICAgIFtcbiAgICAgICAgXCJjb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwiY29tcG9zZXIubG9ja1wiLFxuICAgICAgICBcIi5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwidG9vbHMvLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0L2NvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvY29tcG9zZXIubG9ja1wiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC8uY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgIF0sXG4gICAgXSxcbiAgXSBhcyBjb25zdCkge1xuICAgIGlmICghZXhpc3RzU3luYyhqb2luKHJvb3QsIGZpbGUpKSkgY29udGludWU7XG4gICAgaW5wdXRzLnB1c2goLi4uZ2VuZXJhdGUocm9vdCkpO1xuICAgIGZvciAoY29uc3Qgc291cmNlIG9mIHNvdXJjZXMpXG4gICAgICBpZiAoZXhpc3RzU3luYyhqb2luKHJvb3QsIHNvdXJjZSkpKVxuICAgICAgICBzb3VyY2VIYXNoZXNbc291cmNlXSA9IGRlcGVuZGVuY3lJbnB1dEhhc2goc291cmNlLCByZWFkRmlsZVN5bmMoam9pbihyb290LCBzb3VyY2UpKSk7XG4gIH1cbiAgY29uc3QgZXh0cmFGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtZXh0cmEtaW5wdXRzLmpzb25cIik7XG4gIGlmIChleGlzdHNTeW5jKGV4dHJhRmlsZSkpIHtcbiAgICBjb25zdCBleHRyYSA9IG1hbmFnZWREZWNsYXJhdGlvbihKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhleHRyYUZpbGUsIFwidXRmOFwiKSkpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtZXh0cmEtaW5wdXRzLmpzb25cIl0gPSBzaGEyNTYocmVhZEZpbGVTeW5jKGV4dHJhRmlsZSkpO1xuICAgIGlmIChleHRyYS5zY2hlbWFfdmVyc2lvbiAhPT0gMSkgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBtYW5hZ2VkIGV4dHJhLWlucHV0IHNjaGVtYVwiKTtcbiAgICBmb3IgKGNvbnN0IFtmaWxlLCBleHBlY3RlZF0gb2YgT2JqZWN0LmVudHJpZXMoZXh0cmEuc291cmNlX2hhc2hlcykpIHtcbiAgICAgIGlmIChcbiAgICAgICAgIWZpbGUgfHxcbiAgICAgICAgZmlsZS5zdGFydHNXaXRoKFwiL1wiKSB8fFxuICAgICAgICBmaWxlLmluY2x1ZGVzKFwiXFxcXFwiKSB8fFxuICAgICAgICBmaWxlLnNwbGl0KFwiL1wiKS5zb21lKChwYXJ0KSA9PiAhcGFydCB8fCBwYXJ0ID09PSBcIi4uXCIgfHwgcGFydCA9PT0gXCIuXCIpXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcIlVuc2FmZSBzdXBwbGVtZW50YWwgc291cmNlIHBhdGhcIik7XG4gICAgICBpZiAoZGVwZW5kZW5jeUlucHV0SGFzaChmaWxlLCByZWFkRmlsZVN5bmMoam9pbihyb290LCBmaWxlKSkpICE9PSBleHBlY3RlZClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGAke2ZpbGV9OiByZWZyZXNoIGRlcml2ZWQgbWFuYWdlZCBpbnB1dHNgKTtcbiAgICAgIHNvdXJjZUhhc2hlc1tmaWxlXSA9IGV4cGVjdGVkO1xuICAgIH1cbiAgICBpbnB1dHMucHVzaCguLi5leHRyYS5pbnB1dHMubWFwKChlbnRyeSkgPT4gYXJ0aWZhY3QoZW50cnkudXJsLCBlbnRyeS5oYXNoLCBlbnRyeS5kZXN0aW5hdGlvbiwgZW50cnkucGxhdGZvcm1zKSkpO1xuICB9XG4gIGNvbnN0IGJvb3RzdHJhcEZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1ib290c3RyYXAuanNvblwiKTtcbiAgY29uc3QgcmVnaXN0cnlGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtcmVnaXN0cnkuc2hhMjU2XCIpO1xuICBjb25zdCByZWdpc3RyeSA9IHJlZ2lzdHJ5Qnl0ZXMgPz8gKGV4aXN0c1N5bmMocmVnaXN0cnlGaWxlKSA/IHJlYWRGaWxlU3luYyhyZWdpc3RyeUZpbGUpIDogdW5kZWZpbmVkKTtcbiAgaWYgKHJlZ2lzdHJ5KSB7XG4gICAgaWYgKCEvXlthLWYwLTldezY0fVxcbiQvLnRlc3QocmVnaXN0cnkudG9TdHJpbmcoXCJ1dGY4XCIpKSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBtYW5hZ2VkIG5wbSByZWdpc3RyeSBwaW5cIik7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1yZWdpc3RyeS5zaGEyNTZcIl0gPSBzaGEyNTYocmVnaXN0cnkpO1xuICB9XG4gIGNvbnN0IGJvb3RzdHJhcCA9IGV4aXN0c1N5bmMoYm9vdHN0cmFwRmlsZSlcbiAgICA/IHJlY29yZChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlLCBcInV0ZjhcIikpLCBcIkludmFsaWQgbWFuYWdlZCBib290c3RyYXBcIilcbiAgICA6IHVuZGVmaW5lZDtcbiAgaWYgKGJvb3RzdHJhcCkge1xuICAgIGlmIChib290c3RyYXAuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gbWFuYWdlZCBib290c3RyYXAgc2NoZW1hXCIpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIl0gPSBzaGEyNTYocmVhZEZpbGVTeW5jKGJvb3RzdHJhcEZpbGUpKTtcbiAgICBmb3IgKGNvbnN0IFtwYXRoLCBlbnRyeV0gb2YgT2JqZWN0LmVudHJpZXMoXG4gICAgICByZWNvcmQocmVjb3JkKGJvb3RzdHJhcC5wYWNrYWdlX2xvY2ssIFwiSW52YWxpZCBib290c3RyYXAgbG9ja1wiKS5wYWNrYWdlcywgXCJJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlc1wiKSxcbiAgICApKSB7XG4gICAgICBpZiAoIXBhdGgpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgdmFsdWUgPSByZWNvcmQoZW50cnksIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZVwiKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcGxhdGZvcm1zKHBhY2thZ2VQbGF0Zm9ybSh2YWx1ZSkpO1xuICAgICAgaWYgKHNlbGVjdGVkLmxlbmd0aClcbiAgICAgICAgaW5wdXRzLnB1c2goXG4gICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICBzdHJpbmcodmFsdWUucmVzb2x2ZWQsIFwiSW52YWxpZCBib290c3RyYXAgVVJMXCIpLFxuICAgICAgICAgICAgdmFsdWUuaW50ZWdyaXR5LFxuICAgICAgICAgICAgYGJvb3RzdHJhcC8ke3BhdGgucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS50Z3pgLFxuICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgKSxcbiAgICAgICAgKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgZGVzdGluYXRpb25zID0gbmV3IE1hcDxzdHJpbmcsIE1hbmFnZWRTb3VyY2U+KCk7XG4gIGZvciAoY29uc3QgZW50cnkgb2YgaW5wdXRzKSB7XG4gICAgY29uc3QgcHJldmlvdXMgPSBkZXN0aW5hdGlvbnMuZ2V0KGVudHJ5LmRlc3RpbmF0aW9uKTtcbiAgICBpZiAocHJldmlvdXMgJiYgSlNPTi5zdHJpbmdpZnkocHJldmlvdXMpICE9PSBKU09OLnN0cmluZ2lmeShlbnRyeSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYENvbmZsaWN0aW5nIG1hbmFnZWQgaW5wdXQ6ICR7ZW50cnkuZGVzdGluYXRpb259YCk7XG4gICAgZGVzdGluYXRpb25zLnNldChlbnRyeS5kZXN0aW5hdGlvbiwgZW50cnkpO1xuICB9XG4gIHJldHVybiBtYW5hZ2VkRGVjbGFyYXRpb24oe1xuICAgIHNjaGVtYV92ZXJzaW9uOiAxLFxuICAgIHNvdXJjZV9oYXNoZXM6IE9iamVjdC5mcm9tRW50cmllcyhPYmplY3QuZW50cmllcyhzb3VyY2VIYXNoZXMpLnNvcnQoKSksXG4gICAgLi4uKGJvb3RzdHJhcCA/IHsgYm9vdHN0cmFwOiB0cnVlIH0gOiB7fSksXG4gICAgLi4uKHJlZ2lzdHJ5ID8geyByZWdpc3RyeTogdHJ1ZSB9IDoge30pLFxuICAgIGlucHV0czogWy4uLmRlc3RpbmF0aW9ucy52YWx1ZXMoKV0uc29ydCgoYSwgYikgPT5cbiAgICAgIGEuZGVzdGluYXRpb24gPCBiLmRlc3RpbmF0aW9uID8gLTEgOiBhLmRlc3RpbmF0aW9uID4gYi5kZXN0aW5hdGlvbiA/IDEgOiAwLFxuICAgICksXG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxVQUFVLFFBQVEsU0FBUyxRQUFRLFNBQVMsb0JBQW9CO0FBQ3pFLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQTZCLGVBQWUsMEJBQTBCO0FBeUJ0RSxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFlBQVksb0JBQW9CO0FBQ3pDLFNBQVMsVUFBVSxZQUFZO0FBQy9CLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsY0FBYyxvQkFBb0I7QUFDM0M7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLGdCQUFnQixjQUFjLG9CQUFvQjtBQUMzRDtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUVQLFNBQVMsZ0JBQWdCLE9BQWlEO0FBQ3hFLFNBQU8sT0FBTztBQUFBLElBQ1osQ0FBQyxNQUFNLE9BQU8sTUFBTSxFQUFFO0FBQUEsTUFBUSxDQUFDLFFBQzdCLE1BQU0sR0FBRyxNQUFNLFNBQVksQ0FBQyxJQUFJLENBQUMsQ0FBQyxLQUFLLFFBQVEsTUFBTSxHQUFHLEdBQUcsMEJBQTBCLENBQUMsQ0FBQztBQUFBLElBQ3pGO0FBQUEsRUFDRjtBQUNGO0FBRU8sU0FBUyxZQUFZLE9BQXlCO0FBQ25ELFFBQU0sV0FBVyxPQUFPLE9BQU8sMkJBQTJCO0FBQzFELFNBQU87QUFBQSxJQUNMLFVBQVUsT0FBTztBQUFBLE1BQ2YsT0FBTyxRQUFRLE9BQU8sU0FBUyxZQUFZLENBQUMsR0FBRywyQkFBMkIsQ0FBQyxFQUFFLElBQUksQ0FBQyxDQUFDLE1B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YSx3QkFBd0IsSUFBSSxPQUFPLGFBQWEsYUFBYSxDQUFDO0FBQzNFLGVBQVcsQ0FBQyxNQUFNLEtBQUssS0FBSyxPQUFPO0FBQUEsTUFDakMsT0FBTyxPQUFPLFVBQVUsY0FBYyx3QkFBd0IsRUFBRSxVQUFVLDRCQUE0QjtBQUFBLElBQ3hHLEdBQUc7QUFDRCxVQUFJLENBQUMsS0FBTTtBQUNYLFlBQU0sUUFBUSxPQUFPLE9BQU8sMkJBQTJCO0FBQ3ZELFlBQU0sV0FBVyxVQUFVLGdCQUFnQixLQUFLLENBQUM7QUFDakQsVUFBSSxTQUFTO0FBQ1gsZUFBTztBQUFBLFVBQ0w7QUFBQSxZQUNFLE9BQU8sTUFBTSxVQUFVLHVCQUF1QjtBQUFBLFlBQzlDLE1BQU07QUFBQSxZQUNOLGFBQWEsS0FBSyxXQUFXLEtBQUssR0FBRyxDQUFDO0FBQUEsWUFDdEM7QUFBQSxVQUNGO0FBQUEsUUFDRjtBQUFBLElBQ0o7QUFBQSxFQUNGO0FBQ0EsUUFBTSxlQUFlLG9CQUFJLElBQTJCO0FBQ3BELGFBQVcsU0FBUyxRQUFRO0FBQzFCLFVBQU0sV0FBVyxhQUFhLElBQUksTUFBTSxXQUFXO0FBQ25ELFFBQUksWUFBWSxLQUFLLFVBQVUsUUFBUSxNQUFNLEtBQUssVUFBVSxLQUFLO0FBQy9ELFlBQU0sSUFBSSxNQUFNLDhCQUE4QixNQUFNLFdBQVcsRUFBRTtBQUNuRSxpQkFBYSxJQUFJLE1BQU0sYUFBYSxLQUFLO0FBQUEsRUFDM0M7QUFDQSxTQUFPLG1CQUFtQjtBQUFBLElBQ3hCLGdCQUFnQjtBQUFBLElBQ2hCLGVBQWUsT0FBTyxZQUFZLE9BQU8sUUFBUSxZQUFZLEVBQUUsS0FBSyxDQUFDO0FBQUEsSUFDckUsR0FBSSxZQUFZLEVBQUUsV0FBVyxLQUFLLElBQUksQ0FBQztBQUFBLElBQ3ZDLEdBQUksV0FBVyxFQUFFLFVBQVUsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUNyQyxRQUFRLENBQUMsR0FBRyxhQUFhLE9BQU8sQ0FBQyxFQUFFO0FBQUEsTUFBSyxDQUFDLEdBQUcsTUFDMUMsRUFBRSxjQUFjLEVBQUUsY0FBYyxLQUFLLEVBQUUsY0FBYyxFQUFFLGNBQWMsSUFBSTtBQUFBLElBQzNFO0FBQUEsRUFDRixDQUFDO0FBQ0g7IiwibmFtZXMiOlsicGxhdGZvcm1zIiwic2hhMjU2Iiwicm9vdCJdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNoZWNrLWlucHV0cy5tanMifQ==
