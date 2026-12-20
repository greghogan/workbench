// Generated from managed-check-inputs.mts; edit the TypeScript source.
import { mavenChecksums } from "../../../toolchains/maven/maven-lock.mjs";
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
  const checksums = mavenChecksums(text(root, ".mvn/checksums/checksums.sha256"));
  return Array.from(
    checksums,
    ([path, digest]) => artifact(`https://maven-central.storage-download.googleapis.com/maven2/${path}`, sri(digest), `maven/${path}`)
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBtYXZlbkNoZWNrc3VtcyB9IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL21hdmVuL21hdmVuLWxvY2subWpzXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcsIHN0cmluZ3MsIHN0cmluZ1JlY29yZCB9IGZyb20gXCIuLi8uLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IGRlcGVuZGVuY3lJbnB1dEhhc2ggfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9kZXBlbmRlbmN5LWlkZW50aXR5Lm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBNYW5hZ2VkU291cmNlLCBtYW5hZ2VkU291cmNlLCBtYW5hZ2VkRGVjbGFyYXRpb24gfSBmcm9tIFwiLi9tYW5hZ2VkLXNvdXJjZS1jb250cmFjdC5tanNcIjtcbmV4cG9ydCBpbnRlcmZhY2UgUGFja2FnZVBsYXRmb3JtIHtcbiAgb3M/OiBzdHJpbmdbXTtcbiAgY3B1Pzogc3RyaW5nW107XG4gIGxpYmM/OiBzdHJpbmdbXTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9ja2VkUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJlc29sdXRpb24/OiB7IHRhcmJhbGw/OiBzdHJpbmc7IGludGVncml0eT86IHN0cmluZyB9O1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrIHtcbiAgcGFja2FnZXM/OiBSZWNvcmQ8c3RyaW5nLCBOcG1Mb2NrZWRQYWNrYWdlPjtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgQm9vdHN0cmFwUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgcmVzb2x2ZWQ6IHN0cmluZztcbiAgaW50ZWdyaXR5OiBzdHJpbmc7XG59XG5leHBvcnQgaW50ZXJmYWNlIE1hbmFnZWRCb290c3RyYXAge1xuICBzY2hlbWFfdmVyc2lvbjogbnVtYmVyO1xuICBwYWNrYWdlX2pzb246IHVua25vd247XG4gIHBhY2thZ2VfbG9jazogeyBwYWNrYWdlczogUmVjb3JkPHN0cmluZywgQm9vdHN0cmFwUGFja2FnZT4gfTtcbiAgcHJvb2ZzOiB1bmtub3duW107XG59XG5pbXBvcnQgdHlwZSB7IEJpbmFyeUxpa2UgfSBmcm9tIFwiY3J5cHRvXCI7XG5cbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBiYXNlbmFtZSwgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhcnNlVG9tbCB9IGZyb20gXCIuLi8uLi8uLi9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHBucG1QYWNrYWdlcywgcG5wbUlkZW50aXR5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcG5wbS1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFrdUFyY2hpdmVJbnRlZ3JpdHksXG4gIHJha3VJbnB1dEZpbGVzLFxuICByYWt1TG9ja0ZpbGUsXG4gIHJlYWRSYWt1TG9jayxcbn0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcmFrdS1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgbHVhQXJjaGl2ZURlc3RpbmF0aW9uLFxuICBsdWFJbnB1dEZpbGVzLFxuICBsdWFMb2NrRmlsZSxcbiAgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbixcbiAgcmVhZEx1YUFyY2hpdmVzLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9sdWEtbG9jay5tanNcIjtcblxuZnVuY3Rpb24gcGFja2FnZVBsYXRmb3JtKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPik6IFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJldHVybiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgW1wib3NcIiwgXCJjcHVcIiwgXCJsaWJjXCJdLmZsYXRNYXAoKGtleSkgPT5cbiAgICAgIHZhbHVlW2tleV0gPT09IHVuZGVmaW5lZCA/IFtdIDogW1trZXksIHN0cmluZ3ModmFsdWVba2V5XSwgXCJJbnZhbGlkIHBhY2thZ2UgcGxhdGZvcm1cIildXSxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcmVhZE5wbUxvY2sodmFsdWU6IHVua25vd24pOiBOcG1Mb2NrIHtcbiAgY29uc3QgZG9jdW1lbnQgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBucG0gbG9jayBkb2N1bWVudFwiKTtcbiAgcmV0dXJuIHtcbiAgICBwYWNrYWdlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKGRvY3VtZW50LnBhY2thZ2VzID8/IHt9LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZXNcIikpLm1hcCgoW25hbWUsIHJhd10pID0+IHtcbiAgICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQocmF3LCBcIkludmFsaWQgbnBtIGxvY2sgcGFja2FnZVwiKTtcbiAgICAgICAgY29uc3QgcmVzb2x1dGlvbiA9XG4gICAgICAgICAgZW50cnkucmVzb2x1dGlvbiA9PT0gdW5kZWZpbmVkID8gdW5kZWZpbmVkIDogcmVjb3JkKGVudHJ5LnJlc29sdXRpb24sIFwiSW52YWxpZCBwYWNrYWdlIHJlc29sdXRpb25cIik7XG4gICAgICAgIHJldHVybiBbXG4gICAgICAgICAgbmFtZSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICAuLi5wYWNrYWdlUGxhdGZvcm0oZW50cnkpLFxuICAgICAgICAgICAgLi4uKHJlc29sdXRpb25cbiAgICAgICAgICAgICAgPyB7XG4gICAgICAgICAgICAgICAgICByZXNvbHV0aW9uOiB7XG4gICAgICAgICAgICAgICAgICAgIC4uLihyZXNvbHV0aW9uLnRhcmJhbGwgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgdGFyYmFsbDogc3RyaW5nKHJlc29sdXRpb24udGFyYmFsbCwgXCJJbnZhbGlkIHBhY2thZ2UgdGFyYmFsbFwiKSB9KSxcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24uaW50ZWdyaXR5ID09PSB1bmRlZmluZWRcbiAgICAgICAgICAgICAgICAgICAgICA/IHt9XG4gICAgICAgICAgICAgICAgICAgICAgOiB7IGludGVncml0eTogc3RyaW5nKHJlc29sdXRpb24uaW50ZWdyaXR5LCBcIkludmFsaWQgcGFja2FnZSBpbnRlZ3JpdHlcIikgfSksXG4gICAgICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgOiB7fSksXG4gICAgICAgICAgfSxcbiAgICAgICAgXTtcbiAgICAgIH0pLFxuICAgICksXG4gIH07XG59XG5cbmNvbnN0IHNoYTI1NiA9IChieXRlczogQmluYXJ5TGlrZSkgPT4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbmNvbnN0IHNyaSA9IChoZXg6IHN0cmluZykgPT4gYHNoYTI1Ni0ke0J1ZmZlci5mcm9tKGhleCwgXCJoZXhcIikudG9TdHJpbmcoXCJiYXNlNjRcIil9YDtcbmNvbnN0IHRleHQgPSAocm9vdDogc3RyaW5nLCBuYW1lOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIG5hbWUpLCBcInV0ZjhcIik7XG5cbmZ1bmN0aW9uIGFydGlmYWN0KHVybDogc3RyaW5nLCBoYXNoOiB1bmtub3duLCBkZXN0aW5hdGlvbjogc3RyaW5nLCBwbGF0Zm9ybXM/OiBzdHJpbmdbXSkge1xuICByZXR1cm4gbWFuYWdlZFNvdXJjZSh7IHVybCwgaGFzaCwgZGVzdGluYXRpb24sIC4uLihwbGF0Zm9ybXMgPyB7IHBsYXRmb3JtcyB9IDoge30pIH0pO1xufVxuXG5mdW5jdGlvbiBwbGF0Zm9ybXMoZW50cnk6IFBhY2thZ2VQbGF0Zm9ybSkge1xuICBjb25zdCBhY2NlcHRzID0gKHZhbHVlczogc3RyaW5nW10gfCB1bmRlZmluZWQsIHNlbGVjdGVkOiBzdHJpbmcpID0+XG4gICAgIXZhbHVlcyB8fFxuICAgICghdmFsdWVzLmluY2x1ZGVzKGAhJHtzZWxlY3RlZH1gKSAmJlxuICAgICAgKCF2YWx1ZXMuc29tZSgodmFsdWU6IHN0cmluZykgPT4gIXZhbHVlLnN0YXJ0c1dpdGgoXCIhXCIpKSB8fCB2YWx1ZXMuaW5jbHVkZXMoc2VsZWN0ZWQpKSk7XG4gIHJldHVybiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgIC5maWx0ZXIoKGFyY2gpID0+IGFjY2VwdHMoZW50cnkub3MsIFwibGludXhcIikgJiYgYWNjZXB0cyhlbnRyeS5jcHUsIGFyY2gpICYmIGFjY2VwdHMoZW50cnkubGliYywgXCJnbGliY1wiKSlcbiAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbnBtQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHBhY2thZ2VzID0gcmVhZE5wbUxvY2soeyBwYWNrYWdlczogcG5wbVBhY2thZ2VzKHRleHQocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSkgfSkucGFja2FnZXMgPz8ge307XG4gIHJldHVybiBPYmplY3QuZW50cmllcyhwYWNrYWdlcykuZmxhdE1hcCgoW2tleSwgZW50cnldKSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMoZW50cnkpO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgY29uc3QgeyBuYW1lLCB2ZXJzaW9uIH0gPSBwbnBtSWRlbnRpdHkoa2V5KTtcbiAgICBpZiAoIS9eW0EtWmEtejAtOS4rXy1dKyQvLnRlc3QodmVyc2lvbikgfHwgIS9eKEBbYS16MC05Ll8tXStcXC8pP1thLXowLTkuXy1dKyQvLnRlc3QobmFtZSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBucG0gc291cmNlOiAke2tleX1gKTtcbiAgICBjb25zdCB1cmwgPVxuICAgICAgZW50cnkucmVzb2x1dGlvbj8udGFyYmFsbCA/P1xuICAgICAgYGh0dHBzOi8vcmVnaXN0cnkubnBtanMub3JnLyR7bmFtZX0vLS8ke1N0cmluZyhuYW1lLnNwbGl0KFwiL1wiKS5hdCgtMSkpfS0ke3ZlcnNpb259LnRnemA7XG4gICAgcmV0dXJuIFthcnRpZmFjdCh1cmwsIGVudHJ5LnJlc29sdXRpb24/LmludGVncml0eSwgYG5wbS8ke25hbWUucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS0ke3ZlcnNpb259LnRnemAsIHNlbGVjdGVkKV07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbWF2ZW5DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgY2hlY2tzdW1zID0gbWF2ZW5DaGVja3N1bXModGV4dChyb290LCBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIikpO1xuICByZXR1cm4gQXJyYXkuZnJvbShjaGVja3N1bXMsIChbcGF0aCwgZGlnZXN0XSkgPT5cbiAgICBhcnRpZmFjdChgaHR0cHM6Ly9tYXZlbi1jZW50cmFsLnN0b3JhZ2UtZG93bmxvYWQuZ29vZ2xlYXBpcy5jb20vbWF2ZW4yLyR7cGF0aH1gLCBzcmkoZGlnZXN0KSwgYG1hdmVuLyR7cGF0aH1gKSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKS5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpO1xuICBjb25zdCBzZWN0aW9uID0gLyg/Ol58XFxuKUNIRUNLU1VNU1xcbihbXFxzXFxTXSo/KSg/PVxcbltBLVpdfCQpLy5leGVjKGxvY2spPy5bMV07XG4gIGlmIChzZWN0aW9uID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGdlbXMgcmVxdWlyZSB0aGUgbG9jaydzIENIRUNLU1VNUyBzZWN0aW9uXCIpO1xuICByZXR1cm4gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkgc2hhMjU2PShbYS1mMC05XXs2NH0pJC9nbSldLm1hcCgobWF0Y2gpID0+IHtcbiAgICBjb25zdCB2ZXJzaW9uID0gcmVxdWlyZWQobWF0Y2hbMl0sIFwiTWlzc2luZyBnZW0gdmVyc2lvblwiKTtcbiAgICByZXR1cm4ge1xuICAgICAgYXJjaGl2ZTogYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHt2ZXJzaW9ufS5nZW1gLFxuICAgICAgdmVyc2lvbixcbiAgICAgIGNoZWNrc3VtOiByZXF1aXJlZChtYXRjaFszXSwgXCJNaXNzaW5nIGdlbSBjaGVja3N1bVwiKSxcbiAgICB9O1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3Q6IHN0cmluZyk6IHN0cmluZyB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAvKD86XnxcXHI/XFxuKUJVTkRMRUQgV0lUSFxccj9cXG4gKyhbMC05XSsoPzpcXC5bMC05XSspezJ9KVxccyokLy5leGVjKHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpPy5bMV07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlCdW5kbGVyQ2hlY2tzdW0ocm9vdDogc3RyaW5nLCB2ZXJzaW9uOiBzdHJpbmcsIHNoYTI1Njogc3RyaW5nKTogdm9pZCB7XG4gIGlmICghL15DSEVDS1NVTVNcXHI/JC9tLnRlc3QodGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSkpIHJldHVybjtcbiAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5maW5kKCh7IGFyY2hpdmUgfSkgPT4gYXJjaGl2ZSA9PT0gYGJ1bmRsZXItJHt2ZXJzaW9ufS5nZW1gKTtcbiAgaWYgKHNlbGVjdGVkICYmIHNlbGVjdGVkLmNoZWNrc3VtICE9PSBzaGEyNTYpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBHZW1maWxlLmxvY2s6IEJ1bmRsZXIgJHt2ZXJzaW9ufSBjaGVja3N1bSBkaWZmZXJzIGZyb20gdGhlIHRydXN0ZWQgYm9vdHN0cmFwYCk7XG59XG5cbmV4cG9ydCBjb25zdCBnZW1QdWJsaXNoZXJGaWxlID0gXCJ3b3JrYmVuY2gvZ2VtLXB1Ymxpc2hlcnMuanNvblwiO1xuZXhwb3J0IGNvbnN0IGdlbUF0dGVzdGF0aW9uVXJsID0gKGFyY2hpdmU6IHN0cmluZykgPT5cbiAgYGh0dHBzOi8vcnVieWdlbXMub3JnL2FwaS92MS9hdHRlc3RhdGlvbnMvJHthcmNoaXZlLnNsaWNlKDAsIC00KX0uanNvbmA7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZW1QdWJsaXNoZXJzKHJvb3Q6IHN0cmluZyk6IE1hcDxzdHJpbmcsIHsgcHVibGlzaGVyOiBzdHJpbmc7IHByb29mX3NoYTI1Njogc3RyaW5nOyBidW5kbGU/OiBzdHJpbmcgfT4ge1xuICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBnZW1QdWJsaXNoZXJGaWxlKSkpIHJldHVybiBuZXcgTWFwKCk7XG4gIHJldHVybiBuZXcgTWFwKFxuICAgIE9iamVjdC5lbnRyaWVzKHJlY29yZChKU09OLnBhcnNlKHRleHQocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlcnNcIikpLm1hcCgoW25hbWUsIHZhbHVlXSkgPT4ge1xuICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyIGVudHJ5XCIpO1xuICAgICAgY29uc3QgcHVibGlzaGVyID0gc3RyaW5nKGVudHJ5LnB1Ymxpc2hlciwgXCJNaXNzaW5nIGdlbSBwdWJsaXNoZXJcIik7XG4gICAgICBjb25zdCBwcm9vZiA9IHN0cmluZyhlbnRyeS5wcm9vZl9zaGEyNTYsIFwiTWlzc2luZyBSdWJ5R2VtcyBwcm9vZiBkaWdlc3RcIik7XG4gICAgICBpZiAoIS9eaHR0cHM6XFwvXFwvZ2l0aHViXFwuY29tXFwvW15cXHNdKyQvLnRlc3QocHVibGlzaGVyKSB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KHByb29mKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHB1Ymxpc2hlciBvciBwcm9vZiBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIGNvbnN0IGJ1bmRsZSA9XG4gICAgICAgIGVudHJ5LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgPyB1bmRlZmluZWRcbiAgICAgICAgICA6IEpTT04uc3RyaW5naWZ5KHJlY29yZChlbnRyeS5idW5kbGUsIFwiSW52YWxpZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBidW5kbGVcIikpO1xuICAgICAgaWYgKGJ1bmRsZSAhPT0gdW5kZWZpbmVkICYmIHNoYTI1NihidW5kbGUpICE9PSBwcm9vZilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBSZXRhaW5lZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBkb2VzIG5vdCBtYXRjaCBpdHMgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW25hbWUsIHsgcHVibGlzaGVyLCBwcm9vZl9zaGEyNTY6IHByb29mLCAuLi4oYnVuZGxlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgYnVuZGxlIH0pIH1dO1xuICAgIH0pLFxuICApO1xufVxuXG4vKiogUmVnaXN0cnkgcXVlcmllcyBtdXN0IG5ldmVyIHNlbmQgcHJpdmF0ZSwgR2l0IG9yIHBhdGggZGVwZW5kZW5jeSBuYW1lcyB0byBSdWJ5R2Vtcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwdWJsaWNHZW1BcmNoaXZlcyhyb290OiBzdHJpbmcpOiBTZXQ8c3RyaW5nPiB7XG4gIGNvbnN0IGZvdW5kID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGZvciAoY29uc3Qgc2VjdGlvbiBvZiB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpXG4gICAgLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIilcbiAgICAuc3BsaXQoL14oPz1bQS1aXSkvbSkpIHtcbiAgICBpZiAoIXNlY3Rpb24uc3RhcnRzV2l0aChcIkdFTVxcblwiKSkgY29udGludWU7XG4gICAgY29uc3QgcmVtb3RlcyA9IFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfXJlbW90ZTogKC4rKSQvZ20pXTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggPiAxICYmIHJlbW90ZXMuc29tZSgobSkgPT4gL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KG1bMV0gPz8gXCJcIikpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIGxvY2sgbXVzdCBkaXN0aW5ndWlzaCBSdWJ5R2VtcyBmcm9tIG90aGVyIHJlZ2lzdHJpZXMgYmVmb3JlIHZlcmlmeWluZyBpdHMgcHVibGlzaGVyc1wiKTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggIT09IDEgfHwgIS9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChyZW1vdGVzWzBdPy5bMV0gPz8gXCJcIikpIGNvbnRpbnVlO1xuICAgIGZvciAoY29uc3QgbWF0Y2ggb2Ygc2VjdGlvbi5tYXRjaEFsbCgvXiB7NH0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSQvZ20pKVxuICAgICAgZm91bmQuYWRkKGAke1N0cmluZyhtYXRjaFsxXSl9LSR7U3RyaW5nKG1hdGNoWzJdKX0uZ2VtYCk7XG4gIH1cbiAgcmV0dXJuIGZvdW5kO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbjogc3RyaW5nKSB7XG4gIGNvbnN0IHBsYXRmb3JtID0gdmVyc2lvbi5yZXBsYWNlKC9eWzAtOV0rKD86XFwuWzAtOV0rKSooPzpcXC5wcmVcXC5bMC05XSspPy8sIFwiXCIpO1xuICByZXR1cm4gIXBsYXRmb3JtXG4gICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgIDogcGxhdGZvcm0gPT09IFwiLXg4Nl82NC1saW51eC1nbnVcIlxuICAgICAgPyBbXCJsaW51eC14NjRcIl1cbiAgICAgIDogcGxhdGZvcm0gPT09IFwiLWFhcmNoNjQtbGludXgtZ251XCJcbiAgICAgICAgPyBbXCJsaW51eC1hcm02NFwiXVxuICAgICAgICA6IFtdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwdWJsaXNoZXJzID0gZ2VtUHVibGlzaGVycyhyb290KTtcbiAgY29uc3QgcHVibGljQXJjaGl2ZXMgPSBwdWJsaWNHZW1BcmNoaXZlcyhyb290KTtcbiAgLy8gQnVuZGxlciBpcyBpbiBDSEVDS1NVTVMgYW5kIEJVTkRMRUQgV0lUSCBldmVuIHdoZW4gaXQgaXMgYWJzZW50IGZyb20gdGhlIHByb2plY3QncyBHRU0gc3BlY3MuXG4gIGNvbnN0IGJvb3RzdHJhcCA9IGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3QpO1xuICBpZiAoYm9vdHN0cmFwKSBwdWJsaWNBcmNoaXZlcy5hZGQoYGJ1bmRsZXItJHtib290c3RyYXB9LmdlbWApO1xuICByZXR1cm4gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmxhdE1hcCgoeyBhcmNoaXZlLCB2ZXJzaW9uLCBjaGVja3N1bSB9KSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uKTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGlmICghcHVibGljQXJjaGl2ZXMuaGFzKGFyY2hpdmUpKSByZXR1cm4gW107XG4gICAgY29uc3QgcGluID0gcHVibGlzaGVycy5nZXQoYXJjaGl2ZSk7XG4gICAgcmV0dXJuIFtcbiAgICAgIGFydGlmYWN0KGBodHRwczovL3J1YnlnZW1zLm9yZy9kb3dubG9hZHMvJHthcmNoaXZlfWAsIHNyaShjaGVja3N1bSksIGBnZW1zLyR7YXJjaGl2ZX1gLCBzZWxlY3RlZCksXG4gICAgICAuLi4ocGluPy5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IFtcbiAgICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgICBnZW1BdHRlc3RhdGlvblVybChhcmNoaXZlKSxcbiAgICAgICAgICAgICAgc3JpKHBpbj8ucHJvb2Zfc2hhMjU2ID8/IHNoYTI1NihcIltdXCIpKSxcbiAgICAgICAgICAgICAgYGdlbS1wcm9vZnMvJHthcmNoaXZlfS5qc29uYCxcbiAgICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgICApLFxuICAgICAgICAgIF1cbiAgICAgICAgOiBbXSksXG4gICAgXTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjYXJnb0NoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJDYXJnby5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgQ2FyZ28gbG9jayBwYWNrYWdlc1wiKVxuICAgIC5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5zb3VyY2UpXG4gICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgIGlmIChcbiAgICAgICAgZW50cnkuc291cmNlICE9PSBcInJlZ2lzdHJ5K2h0dHBzOi8vZ2l0aHViLmNvbS9ydXN0LWxhbmcvY3JhdGVzLmlvLWluZGV4XCIgfHxcbiAgICAgICAgdHlwZW9mIGVudHJ5LmNoZWNrc3VtICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICEvXlthLWYwLTldezY0fSQvLnRlc3QoZW50cnkuY2hlY2tzdW0pXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIENhcmdvIHNvdXJjZTogJHtTdHJpbmcoZW50cnkubmFtZSl9YCk7XG4gICAgICBjb25zdCBjcmF0ZSA9IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgY3JhdGUgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbiA9IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgY3JhdGUgdmVyc2lvblwiKTtcbiAgICAgIGNvbnN0IG5hbWUgPSBgJHtjcmF0ZX0tJHt2ZXJzaW9ufS5jcmF0ZWA7XG4gICAgICByZXR1cm4gYXJ0aWZhY3QoYGh0dHBzOi8vc3RhdGljLmNyYXRlcy5pby9jcmF0ZXMvJHtjcmF0ZX0vJHtuYW1lfWAsIHNyaShlbnRyeS5jaGVja3N1bSksIGBjYXJnby8ke25hbWV9YCk7XG4gICAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBweXRob25DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbCh0ZXh0KHJvb3QsIFwidXYubG9ja1wiKSk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZSwgXCJJbnZhbGlkIFB5dGhvbiBsb2NrIHBhY2thZ2VzXCIpLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgIFtcbiAgICAgIC4uLihlbnRyeS5zZGlzdCA9PT0gdW5kZWZpbmVkID8gW10gOiBbcmVjb3JkKGVudHJ5LnNkaXN0LCBcIkludmFsaWQgc291cmNlIGRpc3RyaWJ1dGlvblwiKV0pLFxuICAgICAgLi4ucmVjb3JkcyhlbnRyeS53aGVlbHMgPz8gW10sIFwiSW52YWxpZCBsb2NrZWQgd2hlZWxzXCIpLFxuICAgIF0uZmxhdE1hcCgodmFsdWUpID0+IHtcbiAgICAgIGNvbnN0IGZpbGUgPSB7XG4gICAgICAgIHVybDogc3RyaW5nKHZhbHVlLnVybCwgXCJJbnZhbGlkIFB5dGhvbiBhcnRpZmFjdCBVUkxcIiksXG4gICAgICAgIGhhc2g6IHN0cmluZyh2YWx1ZS5oYXNoLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IGhhc2hcIiksXG4gICAgICB9O1xuICAgICAgY29uc3QgbmFtZSA9IGJhc2VuYW1lKG5ldyBVUkwoZmlsZS51cmwpLnBhdGhuYW1lKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID1cbiAgICAgICAgIW5hbWUuZW5kc1dpdGgoXCIud2hsXCIpIHx8IG5hbWUuZW5kc1dpdGgoXCItYW55LndobFwiKVxuICAgICAgICAgID8gW1wibGludXgteDY0XCIsIFwibGludXgtYXJtNjRcIl1cbiAgICAgICAgICA6IFtcIng2NFwiLCBcImFybTY0XCJdXG4gICAgICAgICAgICAgIC5maWx0ZXIoKGFyY2gpID0+IG5ldyBSZWdFeHAoYG1hbnlsaW51eFteL10qJHthcmNoID09PSBcIng2NFwiID8gXCJ4ODZfNjRcIiA6IFwiYWFyY2g2NFwifWApLnRlc3QobmFtZSkpXG4gICAgICAgICAgICAgIC5tYXAoKGFyY2gpID0+IGBsaW51eC0ke2FyY2h9YCk7XG4gICAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgICAgaWYgKCEvXnNoYTI1NjpbYS1mMC05XXs2NH0kLy50ZXN0KGZpbGUuaGFzaCkpIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBsb2NrZWQgUHl0aG9uIGludGVncml0eTogJHtuYW1lfWApO1xuICAgICAgcmV0dXJuIFthcnRpZmFjdChmaWxlLnVybCwgc3JpKGZpbGUuaGFzaC5zbGljZSg3KSksIGBweXRob24vJHtuYW1lfWAsIHNlbGVjdGVkKV07XG4gICAgfSksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wb3NlckNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICByZXR1cm4gW1wiLlwiLCBcInRvb2xzXCIsIFwidG9vbHMvY29tcGF0XCJdLmZsYXRNYXAoKGRpcmVjdG9yeSkgPT4ge1xuICAgIGNvbnN0IGJhc2UgPSBqb2luKHJvb3QsIGRpcmVjdG9yeSk7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4oYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IGxvY2sgPSByZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KGJhc2UsIFwiY29tcG9zZXIubG9ja1wiKSksIFwiSW52YWxpZCBDb21wb3NlciBsb2NrXCIpO1xuICAgIGNvbnN0IGNoZWNrc3VtcyA9IHN0cmluZ1JlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIikpLCBcIkludmFsaWQgQ29tcG9zZXIgY2hlY2tzdW1zXCIpO1xuICAgIHJldHVybiBbXG4gICAgICAuLi5yZWNvcmRzKGxvY2sucGFja2FnZXMsIFwiSW52YWxpZCBDb21wb3NlciBwYWNrYWdlc1wiKSxcbiAgICAgIC4uLnJlY29yZHMobG9ja1tcInBhY2thZ2VzLWRldlwiXSwgXCJJbnZhbGlkIENvbXBvc2VyIGRldiBwYWNrYWdlc1wiKSxcbiAgICBdXG4gICAgICAubWFwKChlbnRyeSkgPT4gKHsgZW50cnksIGRpc3Q6IHJlY29yZChlbnRyeS5kaXN0LCBcIk1pc3NpbmcgQ29tcG9zZXIgZGlzdHJpYnV0aW9uXCIpIH0pKVxuICAgICAgLmZpbHRlcigoeyBkaXN0IH0pID0+IGRpc3QudHlwZSAhPT0gXCJwYXRoXCIpXG4gICAgICAubWFwKCh7IGVudHJ5LCBkaXN0IH0pID0+ICh7XG4gICAgICAgIG5hbWU6IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSBuYW1lXCIpLFxuICAgICAgICB2ZXJzaW9uOiBzdHJpbmcoZW50cnkudmVyc2lvbiwgXCJNaXNzaW5nIENvbXBvc2VyIHBhY2thZ2UgdmVyc2lvblwiKSxcbiAgICAgICAgZGlzdCxcbiAgICAgIH0pKVxuICAgICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgICAgY29uc3QgcmVmZXJlbmNlID1cbiAgICAgICAgICBlbnRyeS5kaXN0LnJlZmVyZW5jZSA9PT0gdW5kZWZpbmVkIHx8IGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSBudWxsXG4gICAgICAgICAgICA/IFwiXCJcbiAgICAgICAgICAgIDogc3RyaW5nKGVudHJ5LmRpc3QucmVmZXJlbmNlLCBcIkludmFsaWQgZGlzdHJpYnV0aW9uIHJlZmVyZW5jZVwiKTtcbiAgICAgICAgY29uc3Qga2V5ID0gYCR7ZW50cnkubmFtZX1AJHtlbnRyeS52ZXJzaW9ufSMke3JlZmVyZW5jZX1gO1xuICAgICAgICBjb25zdCBkaWdlc3QgPSBjaGVja3N1bXNba2V5XTtcbiAgICAgICAgaWYgKCFkaWdlc3QgfHwgIS9eW2EtZjAtOV17NjR9JC8udGVzdChkaWdlc3QpKSB0aHJvdyBuZXcgRXJyb3IoYE1pc3NpbmcgcmV2aWV3ZWQgQ29tcG9zZXIgaW50ZWdyaXR5OiAke2tleX1gKTtcbiAgICAgICAgcmV0dXJuIGFydGlmYWN0KFxuICAgICAgICAgIHN0cmluZyhlbnRyeS5kaXN0LnVybCwgXCJJbnZhbGlkIENvbXBvc2VyIFVSTFwiKSxcbiAgICAgICAgICBzcmkoZGlnZXN0KSxcbiAgICAgICAgICBgY29tcG9zZXIvJHtkaXJlY3RvcnkgPT09IFwiLlwiID8gXCJhcHBsaWNhdGlvblwiIDogZGlyZWN0b3J5fS8ke2VudHJ5Lm5hbWV9LyR7ZGlnZXN0fS56aXBgLFxuICAgICAgICApO1xuICAgICAgfSk7XG4gIH0pO1xufVxuXG4vKiogQSBidWlsZGVyIGNvbnN1bWVzIHRoZXNlIGRlcGVuZGVuY3kgaWRlbnRpdGllczsgZGVwZW5kZW5jeSByZXNvbHV0aW9uIHN0YXlzIGluIHRoZSBsYW5ndWFnZSdzIGxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gbWFuYWdlZENoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZywgcmVnaXN0cnlCeXRlcz86IEJ1ZmZlcikge1xuICBjb25zdCBpbnB1dHM6IE1hbmFnZWRTb3VyY2VbXSA9IFtdO1xuICBjb25zdCBzb3VyY2VIYXNoZXM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fTtcbiAgZm9yIChjb25zdCBbZmlsZSwgZ2VuZXJhdGUsIHNvdXJjZXNdIG9mIFtcbiAgICBbXG4gICAgICBcInBucG0tbG9jay55YW1sXCIsXG4gICAgICBucG1DaGVja0lucHV0cyxcbiAgICAgIFtcInBhY2thZ2UuanNvblwiLCBcInBucG0tbG9jay55YW1sXCIsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiLCBcIi5wbnBtZmlsZS5janNcIiwgXCIubnBtcmNcIl0sXG4gICAgXSxcbiAgICBbXCJDYXJnby5sb2NrXCIsIGNhcmdvQ2hlY2tJbnB1dHMsIFtcIkNhcmdvLnRvbWxcIiwgXCJDYXJnby5sb2NrXCJdXSxcbiAgICBbXCJ1di5sb2NrXCIsIHB5dGhvbkNoZWNrSW5wdXRzLCBbXCJweXByb2plY3QudG9tbFwiLCBcInV2LmxvY2tcIl1dLFxuICAgIFtcIkdlbWZpbGUubG9ja1wiLCBydWJ5Q2hlY2tJbnB1dHMsIFtcIkdlbWZpbGVcIiwgXCJHZW1maWxlLmxvY2tcIiwgZ2VtUHVibGlzaGVyRmlsZV1dLFxuICAgIFtcbiAgICAgIGNwYW5Mb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIFsuLi5yZWFkQ3BhbkxvY2socm9vdCkuYXJjaGl2ZXNdLm1hcCgoW3BhdGgsIGVudHJ5XSkgPT4gYXJ0aWZhY3QoZW50cnkudXJsLCBzcmkoZW50cnkuc2hhMjU2KSwgYGNwYW4vJHtwYXRofWApKSxcbiAgICAgIGNwYW5JbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgcmFrdUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZFJha3VMb2NrKHJvb3QpLm1hcCgoZW50cnkpID0+XG4gICAgICAgICAgYXJ0aWZhY3QoZW50cnkudXJsLCByYWt1QXJjaGl2ZUludGVncml0eShlbnRyeSksIHJha3VBcmNoaXZlRGVzdGluYXRpb24oZW50cnkpKSxcbiAgICAgICAgKSxcbiAgICAgIHJha3VJbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgbHVhTG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICByZWFkTHVhQXJjaGl2ZXMocm9vdCkuZmxhdE1hcCgoYXJjaGl2ZSkgPT4gW1xuICAgICAgICAgIGFydGlmYWN0KGFyY2hpdmUudXJsLCBzcmkoYXJjaGl2ZS5zaGEyNTYpLCBsdWFBcmNoaXZlRGVzdGluYXRpb24oYXJjaGl2ZSkpLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnJvY2tzcGVjXG4gICAgICAgICAgICA/IFthcnRpZmFjdChhcmNoaXZlLnJvY2tzcGVjLnVybCwgc3JpKGFyY2hpdmUucm9ja3NwZWMuc2hhMjU2KSwgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbihhcmNoaXZlKSldXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4oYXJjaGl2ZS5zaWduYXR1cmVcbiAgICAgICAgICAgID8gW2FydGlmYWN0KGFyY2hpdmUuc2lnbmF0dXJlLnVybCwgc3JpKGFyY2hpdmUuc2lnbmF0dXJlLnNoYTI1NiksIGx1YUFyY2hpdmVEZXN0aW5hdGlvbihhcmNoaXZlKSArIFwiLnNpZ1wiKV1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICBdKSxcbiAgICAgIGx1YUlucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCIsIG1hdmVuQ2hlY2tJbnB1dHMsIFtcInBvbS54bWxcIiwgXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCJdXSxcbiAgICBbXG4gICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgIGNvbXBvc2VyQ2hlY2tJbnB1dHMsXG4gICAgICBbXG4gICAgICAgIFwiY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIubG9ja1wiLFxuICAgICAgICBcInRvb2xzLy5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0L2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICBdLFxuICAgIF0sXG4gIF0gYXMgY29uc3QpIHtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBmaWxlKSkpIGNvbnRpbnVlO1xuICAgIGlucHV0cy5wdXNoKC4uLmdlbmVyYXRlKHJvb3QpKTtcbiAgICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKVxuICAgICAgaWYgKGV4aXN0c1N5bmMoam9pbihyb290LCBzb3VyY2UpKSlcbiAgICAgICAgc291cmNlSGFzaGVzW3NvdXJjZV0gPSBkZXBlbmRlbmN5SW5wdXRIYXNoKHNvdXJjZSwgcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpO1xuICB9XG4gIGNvbnN0IGV4dHJhRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCIpO1xuICBpZiAoZXhpc3RzU3luYyhleHRyYUZpbGUpKSB7XG4gICAgY29uc3QgZXh0cmEgPSBtYW5hZ2VkRGVjbGFyYXRpb24oSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoZXh0cmFGaWxlLCBcInV0ZjhcIikpKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCJdID0gc2hhMjU2KHJlYWRGaWxlU3luYyhleHRyYUZpbGUpKTtcbiAgICBpZiAoZXh0cmEuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gbWFuYWdlZCBleHRyYS1pbnB1dCBzY2hlbWFcIik7XG4gICAgZm9yIChjb25zdCBbZmlsZSwgZXhwZWN0ZWRdIG9mIE9iamVjdC5lbnRyaWVzKGV4dHJhLnNvdXJjZV9oYXNoZXMpKSB7XG4gICAgICBpZiAoXG4gICAgICAgICFmaWxlIHx8XG4gICAgICAgIGZpbGUuc3RhcnRzV2l0aChcIi9cIikgfHxcbiAgICAgICAgZmlsZS5pbmNsdWRlcyhcIlxcXFxcIikgfHxcbiAgICAgICAgZmlsZS5zcGxpdChcIi9cIikuc29tZSgocGFydCkgPT4gIXBhcnQgfHwgcGFydCA9PT0gXCIuLlwiIHx8IHBhcnQgPT09IFwiLlwiKVxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJVbnNhZmUgc3VwcGxlbWVudGFsIHNvdXJjZSBwYXRoXCIpO1xuICAgICAgaWYgKGRlcGVuZGVuY3lJbnB1dEhhc2goZmlsZSwgcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSAhPT0gZXhwZWN0ZWQpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgJHtmaWxlfTogcmVmcmVzaCBkZXJpdmVkIG1hbmFnZWQgaW5wdXRzYCk7XG4gICAgICBzb3VyY2VIYXNoZXNbZmlsZV0gPSBleHBlY3RlZDtcbiAgICB9XG4gICAgaW5wdXRzLnB1c2goLi4uZXh0cmEuaW5wdXRzLm1hcCgoZW50cnkpID0+IGFydGlmYWN0KGVudHJ5LnVybCwgZW50cnkuaGFzaCwgZW50cnkuZGVzdGluYXRpb24sIGVudHJ5LnBsYXRmb3JtcykpKTtcbiAgfVxuICBjb25zdCBib290c3RyYXBGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIik7XG4gIGNvbnN0IHJlZ2lzdHJ5RmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLXJlZ2lzdHJ5Lmpzb24uYnJcIik7XG4gIGNvbnN0IHJlZ2lzdHJ5ID0gcmVnaXN0cnlCeXRlcyA/PyAoZXhpc3RzU3luYyhyZWdpc3RyeUZpbGUpID8gcmVhZEZpbGVTeW5jKHJlZ2lzdHJ5RmlsZSkgOiB1bmRlZmluZWQpO1xuICBpZiAocmVnaXN0cnkpIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtcmVnaXN0cnkuanNvbi5iclwiXSA9IHNoYTI1NihyZWdpc3RyeSk7XG4gIGNvbnN0IGJvb3RzdHJhcCA9IGV4aXN0c1N5bmMoYm9vdHN0cmFwRmlsZSlcbiAgICA/IHJlY29yZChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlLCBcInV0ZjhcIikpLCBcIkludmFsaWQgbWFuYWdlZCBib290c3RyYXBcIilcbiAgICA6IHVuZGVmaW5lZDtcbiAgaWYgKGJvb3RzdHJhcCkge1xuICAgIGlmIChib290c3RyYXAuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gbWFuYWdlZCBib290c3RyYXAgc2NoZW1hXCIpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIl0gPSBzaGEyNTYocmVhZEZpbGVTeW5jKGJvb3RzdHJhcEZpbGUpKTtcbiAgICBmb3IgKGNvbnN0IFtwYXRoLCBlbnRyeV0gb2YgT2JqZWN0LmVudHJpZXMoXG4gICAgICByZWNvcmQocmVjb3JkKGJvb3RzdHJhcC5wYWNrYWdlX2xvY2ssIFwiSW52YWxpZCBib290c3RyYXAgbG9ja1wiKS5wYWNrYWdlcywgXCJJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlc1wiKSxcbiAgICApKSB7XG4gICAgICBpZiAoIXBhdGgpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgdmFsdWUgPSByZWNvcmQoZW50cnksIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZVwiKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcGxhdGZvcm1zKHBhY2thZ2VQbGF0Zm9ybSh2YWx1ZSkpO1xuICAgICAgaWYgKHNlbGVjdGVkLmxlbmd0aClcbiAgICAgICAgaW5wdXRzLnB1c2goXG4gICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICBzdHJpbmcodmFsdWUucmVzb2x2ZWQsIFwiSW52YWxpZCBib290c3RyYXAgVVJMXCIpLFxuICAgICAgICAgICAgdmFsdWUuaW50ZWdyaXR5LFxuICAgICAgICAgICAgYGJvb3RzdHJhcC8ke3BhdGgucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS50Z3pgLFxuICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgKSxcbiAgICAgICAgKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgZGVzdGluYXRpb25zID0gbmV3IE1hcDxzdHJpbmcsIE1hbmFnZWRTb3VyY2U+KCk7XG4gIGZvciAoY29uc3QgZW50cnkgb2YgaW5wdXRzKSB7XG4gICAgY29uc3QgcHJldmlvdXMgPSBkZXN0aW5hdGlvbnMuZ2V0KGVudHJ5LmRlc3RpbmF0aW9uKTtcbiAgICBpZiAocHJldmlvdXMgJiYgSlNPTi5zdHJpbmdpZnkocHJldmlvdXMpICE9PSBKU09OLnN0cmluZ2lmeShlbnRyeSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYENvbmZsaWN0aW5nIG1hbmFnZWQgaW5wdXQ6ICR7ZW50cnkuZGVzdGluYXRpb259YCk7XG4gICAgZGVzdGluYXRpb25zLnNldChlbnRyeS5kZXN0aW5hdGlvbiwgZW50cnkpO1xuICB9XG4gIHJldHVybiBtYW5hZ2VkRGVjbGFyYXRpb24oe1xuICAgIHNjaGVtYV92ZXJzaW9uOiAxLFxuICAgIHNvdXJjZV9oYXNoZXM6IE9iamVjdC5mcm9tRW50cmllcyhPYmplY3QuZW50cmllcyhzb3VyY2VIYXNoZXMpLnNvcnQoKSksXG4gICAgLi4uKGJvb3RzdHJhcCA/IHsgYm9vdHN0cmFwOiB0cnVlIH0gOiB7fSksXG4gICAgLi4uKHJlZ2lzdHJ5ID8geyByZWdpc3RyeTogdHJ1ZSB9IDoge30pLFxuICAgIGlucHV0czogWy4uLmRlc3RpbmF0aW9ucy52YWx1ZXMoKV0uc29ydCgoYSwgYikgPT5cbiAgICAgIGEuZGVzdGluYXRpb24gPCBiLmRlc3RpbmF0aW9uID8gLTEgOiBhLmRlc3RpbmF0aW9uID4gYi5kZXN0aW5hdGlvbiA/IDEgOiAwLFxuICAgICksXG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxzQkFBc0I7QUFDL0IsU0FBUyxVQUFVLFFBQVEsU0FBUyxRQUFRLFNBQVMsb0JBQW9CO0FBQ3pFLFNBQVMsMkJBQTJCO0FBQ3BDLFNBQTZCLGVBQWUsMEJBQTBCO0FBeUJ0RSxTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFlBQVksb0JBQW9CO0FBQ3pDLFNBQVMsVUFBVSxZQUFZO0FBQy9CLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsY0FBYyxvQkFBb0I7QUFDM0M7QUFBQSxFQUNFO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLGdCQUFnQixjQUFjLG9CQUFvQjtBQUMzRDtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUVQLFNBQVMsZ0JBQWdCLE9BQWlEO0FBQ3hFLFNBQU8sT0FBTztBQUFBLElBQ1osQ0FBQyxNQUFNLE9BQU8sTUFBTSxFQUFFO0FBQUEsTUFBUSxDQUFDLFFBQzdCLE1BQU0sR0FBRyxNQUFNLFNBQVksQ0FBQyxJQUFJLENBQUMsQ0FBQyxLQUFLLFFBQVEsTUFBTSxHQUFHLEdBQUcsMEJBQTBCLENBQUMsQ0FBQztBQUFBLElBQ3pGO0FBQUEsRUFDRjtBQUNGO0FBRU8sU0FBUyxZQUFZLE9BQXlCO0FBQ25ELFFBQU0sV0FBVyxPQUFPLE9BQU8sMkJBQTJCO0FBQzFELFNBQU87QUFBQSxJQUNMLFVBQVUsT0FBTztBQUFBLE1BQ2YsT0FBTyxRQUFRLE9BQU8sU0FBUyxZQUFZLENBQUMsR0FBRywyQkFBMkIsQ0FBQyxFQUFFLElBQUksQ0FBQyxDQUFDLE1BQU0sR0FBRyxNQUFNO0FBQ2hHLGNBQU0sUUFBUSxPQUFPLEtBQUssMEJBQTBCO0FBQ3BELGNBQU0sYUFDSixNQUFNLGVBQWUsU0FBWSxTQUFZLE9BQU8sTUFBTSxZQUFZLDRCQUE0QjtBQUNwRyxlQUFPO0FBQUEsVUFDTDtBQUFBLFVBQ0E7QUFBQSxZQUNFLEdBQUcsZ0JBQWdCLEtBQUs7QUFBQSxZQUN4QixHQUFJLGFBQ0E7QUFBQSxjQUNFLFlBQVk7QUFBQSxnQkFDVixHQUFJLFdBQVcsWUFBWSxTQUN2QixDQUFDLElBQ0QsRUFBRSxTQUFTLE9BQU8sV0FBVyxTQUFTLHlCQUF5QixFQUFFO0FBQUEsZ0JBQ3JFLEdBQUksV0FBVyxjQUFjLFNBQ3pCLENBQUMsSUFDRCxFQUFFLFdBQVcsT0FBTyxXQUFXLFdBQVcsMkJBQTJCLEVBQUU7QUFBQSxjQUM3RTtBQUFBLFlBQ0YsSUFDQSxDQUFDO0FBQUEsVUFDUDtBQUFBLFFBQ0Y7QUFBQSxNQUNGLENBQUM7QUFBQSxJQUNIO0FBQUEsRUFDRjtBQUNGO0FBRUEsTUFBTSxTQUFTLENBQUMsVUFBc0IsV0FBVyxRQUFRLEVBQUUsT0FBTyxLQUFLLEVBQUUsT0FBTyxLQUFLO0FBQ3JGLE1BQU0sTUFBTSxDQUFDLFFBQWdCLFVBQVUsT0FBTyxLQUFLLEtBQUssS0FBSyxFQUFFLFNBQVMsUUFBUSxDQUFDO0FBQ2pGLE1BQU0sT0FBTyxDQUFDLE1BQWMsU0FBaUIsYUFBYSxLQUFLLE1BQU0sSUFBSSxHQUFHLE1BQU07QUFFbEYsU0FBUyxTQUFTLEtBQWEsTUFBZSxhQUFxQkEsWUFBc0I7QUFDdkYsU0FBTyxjQUFjLEVBQUUsS0FBSyxNQUFNLGFBQWEsR0FBSUEsYUFBWSxFQUFFLFdBQUFBLFdBQVUsSUFBSSxDQUFDLEVBQUcsQ0FBQztBQUN0RjtBQUVBLFNBQVMsVUFBVSxPQUF3QjtBQUN6QyxRQUFNLFVBQVUsQ0FBQyxRQUE4QixhQUM3QyxDQUFDLFVBQ0EsQ0FBQyxPQUFPLFNBQVMsSUFBSSxRQUFRLEVBQUUsTUFDN0IsQ0FBQyxPQUFPLEtBQUssQ0FBQyxVQUFrQixDQUFDLE1BQU0sV0FBVyxHQUFHLENBQUMsS0FBSyxPQUFPLFNBQVMsUUFBUTtBQUN4RixTQUFPLENBQUMsT0FBTyxPQUFPLEVBQ25CLE9BQU8sQ0FBQyxTQUFTLFFBQVEsTUFBTSxJQUFJLE9BQU8sS0FBSyxRQUFRLE1BQU0sS0FBSyxJQUFJLEtBQUssUUFBUSxNQUFNLE1BQU0sT0FBTyxDQUFDLEVBQ3ZHLElBQUksQ0FBQyxTQUFTLFNBQVMsSUFBSSxFQUFFO0FBQ2xDO0FBRU8sU0FBUyxlQUFlLE1BQWM7QUFDM0MsUUFBTSxXQUFXLFlBQVksRUFBRSxVQUFVLGFBQWEsS0FBSyxNQUFNLGdCQUFnQixDQUFDLEVBQUUsQ0FBQyxFQUFFLFlBQVksQ0FBQztBQUNwRyxTQUFPLE9BQU8sUUFBUSxRQUFRLEVBQUUsUUFBUSxDQUFDLENBQUMsS0FBSyxLQUFLLE1BQU07QUFDeEQsVUFBTSxXQUFXLFVBQVUsS0FBSztBQUNoQyxRQUFJLENBQUMsU0FBUyxPQUFRLFFBQU8sQ0FBQztBQUM5QixVQUFNLEVBQUUsTUFBTSxRQUFRLElBQUksYUFBYSxHQUFHO0FBQzFDLFFBQUksQ0FBQyxxQkFBcUIsS0FBSyxPQUFPLEtBQUssQ0FBQyxtQ0FBbUMsS0FBSyxJQUFJO0FBQ3RGLFlBQU0sSUFBSSxNQUFNLGtDQUFrQyxHQUFHLEVBQUU7QUFDekQsVUFBTSxNQUNKLE1BQU0sWUFBWSxXQUNsQiw4QkFBOEIsSUFBSSxNQUFNLE9BQU8sS0FBSyxNQUFNLEdBQUcsRUFBRSxHQUFHLEVBQUUsQ0FBQyxDQUFDLElBQUksT0FBTztBQUNuRixXQUFPLENBQUMsU0FBUyxLQUFLLE1BQU0sWUFBWSxXQUFXLE9BQU8sS0FBSyxXQUFXLEtBQUssR0FBRyxDQUFDLElBQUksT0FBTyxRQUFRLFFBQVEsQ0FBQztBQUFBLEVBQ2pILENBQUM7QUFDSDtBQUVPLFNBQVMsaUJBQWlCLE1BQWM7QUFDN0MsUUFBTSxZQUFZLGVBQWUsS0FBSyxNQUFNLGlDQUFpQyxDQUFDO0FBQzlFLFNBQU8sTUFBTTtBQUFBLElBQUs7QUFBQSxJQUFXLENBQUMsQ0FBQyxNQUFNLE1BQU0sTUFDekMsU0FBUyxnRUFBZ0UsSUFBSSxJQUFJLElBQUksTUFBTSxHQUFHLFNBQVMsSUFBSSxFQUFFO0FBQUEsRUFDL0c7QUFDRjtBQUVPLFNBQVMsa0JBQWtCLE1BQWM7QUFDOUMsUUFBTSxPQUFPLEtBQUssTUFBTSxjQUFjLEVBQUUsV0FBVyxRQUFRLElBQUk7QUFDL0QsUUFBTSxVQUFVLDZDQUE2QyxLQUFLLElBQUksSUFBSSxDQUFDO0FBQzNFLE1BQUksWUFBWSxPQUFXLE9BQU0sSUFBSSxNQUFNLG9EQUFvRDtBQUMvRixTQUFPLENBQUMsR0FBRyxRQUFRLFNBQVMsdUVBQXVFLENBQUMsRUFBRSxJQUFJLENBQUMsVUFBVTtBQUNuSCxVQUFNLFVBQVUsU0FBUyxNQUFNLENBQUMsR0FBRyxxQkFBcUI7QUFDeEQsV0FBTztBQUFBLE1BQ0wsU0FBUyxHQUFHLE9BQU8sTUFBTSxDQUFDLENBQUMsQ0FBQyxJQUFJLE9BQU87QUFBQSxNQUN2QztBQUFBLE1BQ0EsVUFBVSxTQUFTLE1BQU0sQ0FBQyxHQUFHLHNCQUFzQjtBQUFBLElBQ3JEO0FBQUEsRUFDRixDQUFDO0FBQ0g7QUFFTyxTQUFTLHFCQUFxQixNQUFrQztBQUNyRSxTQUFPLDREQUE0RCxLQUFLLEtBQUssTUFBTSxjQUFjLENBQUMsSUFBSSxDQUFDO0FBQ3pHO0FBRU8sU0FBUyxzQkFBc0IsTUFBYyxTQUFpQkMsU0FBc0I7QUFDekYsTUFBSSxDQUFDLGtCQUFrQixLQUFLLEtBQUssTUFBTSxjQUFjLENBQUMsRUFBRztBQUN6RCxRQUFNLFdBQVcsa0JBQWtCLElBQUksRUFBRSxLQUFLLENBQUMsRUFBRSxRQUFRLE1BQU0sWUFBWSxXQUFXLE9BQU8sTUFBTTtBQUNuRyxNQUFJLFlBQVksU0FBUyxhQUFhQTtBQUNwQyxVQUFNLElBQUksTUFBTSx5QkFBeUIsT0FBTyw4Q0FBOEM7QUFDbEc7QUFFTyxNQUFNLG1CQUFtQjtBQUN6QixNQUFNLG9CQUFvQixDQUFDLFlBQ2hDLDRDQUE0QyxRQUFRLE1BQU0sR0FBRyxFQUFFLENBQUM7QUFFM0QsU0FBUyxjQUFjLE1BQXlGO0FBQ3JILE1BQUksQ0FBQyxXQUFXLEtBQUssTUFBTSxnQkFBZ0IsQ0FBQyxFQUFHLFFBQU8sb0JBQUksSUFBSTtBQUM5RCxTQUFPLElBQUk7QUFBQSxJQUNULE9BQU8sUUFBUSxPQUFPLEtBQUssTUFBTSxLQUFLLE1BQU0sZ0JBQWdCLENBQUMsR0FBRyx3QkFBd0IsQ0FBQyxFQUFFLElBQUksQ0FBQyxDQUFDLE1BQU0sS0FBSyxNQUFNO0FBQ2hILFlBQU0sUUFBUSxPQUFPLE9BQU8sNkJBQTZCO0FBQ3pELFlBQU0sWUFBWSxPQUFPLE1BQU0sV0FBVyx1QkFBdUI7QUFDakUsWUFBTSxRQUFRLE9BQU8sTUFBTSxjQUFjLCtCQUErQjtBQUN4RSxVQUFJLENBQUMsa0NBQWtDLEtBQUssU0FBUyxLQUFLLENBQUMsaUJBQWlCLEtBQUssS0FBSztBQUNwRixjQUFNLElBQUksTUFBTSx5Q0FBeUMsSUFBSSxFQUFFO0FBQ2pFLFlBQU0sU0FDSixNQUFNLFdBQVcsU0FDYixTQUNBLEtBQUssVUFBVSxPQUFPLE1BQU0sUUFBUSxxQ0FBcUMsQ0FBQztBQUNoRixVQUFJLFdBQVcsVUFBYSxPQUFPLE1BQU0sTUFBTTtBQUM3QyxjQUFNLElBQUksTUFBTSwrREFBK0QsSUFBSSxFQUFFO0FBQ3ZGLGFBQU8sQ0FBQyxNQUFNLEVBQUUsV0FBVyxjQUFjLE9BQU8sR0FBSSxXQUFXLFNBQVksQ0FBQyxJQUFJLEVBQUUsT0FBTyxFQUFHLENBQUM7QUFBQSxJQUMvRixDQUFDO0FBQUEsRUFDSDtBQUNGO0FBR08sU0FBUyxrQkFBa0IsTUFBMkI7QUFDM0QsUUFBTSxRQUFRLG9CQUFJLElBQVk7QUFDOUIsYUFBVyxXQUFXLEtBQUssTUFBTSxjQUFjLEVBQzVDLFdBQVcsUUFBUSxJQUFJLEVBQ3ZCLE1BQU0sYUFBYSxHQUFHO0FBQ3ZCLFFBQUksQ0FBQyxRQUFRLFdBQVcsT0FBTyxFQUFHO0FBQ2xDLFVBQU0sVUFBVSxDQUFDLEdBQUcsUUFBUSxTQUFTLHNCQUFzQixDQUFDO0FBQzVELFFBQUksUUFBUSxTQUFTLEtBQUssUUFBUSxLQUFLLENBQUMsTUFBTSwrQkFBK0IsS0FBSyxFQUFFLENBQUMsS0FBSyxFQUFFLENBQUM7QUFDM0YsWUFBTSxJQUFJLE1BQU0sMEZBQTBGO0FBQzVHLFFBQUksUUFBUSxXQUFXLEtBQUssQ0FBQywrQkFBK0IsS0FBSyxRQUFRLENBQUMsSUFBSSxDQUFDLEtBQUssRUFBRSxFQUFHO0FBQ3pGLGVBQVcsU0FBUyxRQUFRLFNBQVMsaURBQWlEO0FBQ3BGLFlBQU0sSUFBSSxHQUFHLE9BQU8sTUFBTSxDQUFDLENBQUMsQ0FBQyxJQUFJLE9BQU8sTUFBTSxDQUFDLENBQUMsQ0FBQyxNQUFNO0FBQUEsRUFDM0Q7QUFDQSxTQUFPO0FBQ1Q7QUFFTyxTQUFTLHFCQUFxQixTQUFpQjtBQUNwRCxRQUFNLFdBQVcsUUFBUSxRQUFRLDBDQUEwQyxFQUFFO0FBQzdFLFNBQU8sQ0FBQyxXQUNKLENBQUMsYUFBYSxhQUFhLElBQzNCLGFBQWEsc0JBQ1gsQ0FBQyxXQUFXLElBQ1osYUFBYSx1QkFDWCxDQUFDLGFBQWEsSUFDZCxDQUFDO0FBQ1g7QUFFTyxTQUFTLGdCQUFnQixNQUFjO0FBQzVDLFFBQU0sYUFBYSxjQUFjLElBQUk7QUFDckMsUUFBTSxpQkFBaUIsa0JBQWtCLElBQUk7QUFFN0MsUUFBTSxZQUFZLHFCQUFxQixJQUFJO0FBQzNDLE1BQUksVUFBVyxnQkFBZSxJQUFJLFdBQVcsU0FBUyxNQUFNO0FBQzVELFNBQU8sa0JBQWtCLElBQUksRUFBRSxRQUFRLENBQUMsRUFBRSxTQUFTLFNBQVMsU0FBUyxNQUFNO0FBQ3pFLFVBQU0sV0FBVyxxQkFBcUIsT0FBTztBQUM3QyxRQUFJLENBQUMsU0FBUyxPQUFRLFFBQU8sQ0FBQztBQUM5QixRQUFJLENBQUMsZUFBZSxJQUFJLE9BQU8sRUFBRyxRQUFPLENBQUM7QUFDMUMsVUFBTSxNQUFNLFdBQVcsSUFBSSxPQUFPO0FBQ2xDLFdBQU87QUFBQSxNQUNMLFNBQVMsa0NBQWtDLE9BQU8sSUFBSSxJQUFJLFFBQVEsR0FBRyxRQUFRLE9BQU8sSUFBSSxRQUFRO0FBQUEsTUFDaEcsR0FBSSxLQUFLLFdBQVcsU0FDaEI7QUFBQSxRQUNFO0FBQUEsVUFDRSxrQkFBa0IsT0FBTztBQUFBLFVBQ3pCLElBQUksS0FBSyxnQkFBZ0IsT0FBTyxJQUFJLENBQUM7QUFBQSxVQUNyQyxjQUFjLE9BQU87QUFBQSxVQUNyQjtBQUFBLFFBQ0Y7QUFBQSxNQUNGLElBQ0EsQ0FBQztBQUFBLElBQ1A7QUFBQSxFQUNGLENBQUM7QUFDSDtBQUVPLFNBQVMsaUJBQWlCLE1BQWM7QUFDN0MsUUFBTSxPQUFPLFVBQVUsS0FBSyxNQUFNLFlBQVksQ0FBQztBQUMvQyxTQUFPLFFBQVEsS0FBSyxTQUFTLDZCQUE2QixFQUN2RCxPQUFPLENBQUMsVUFBVSxNQUFNLE1BQU0sRUFDOUIsSUFBSSxDQUFDLFVBQVU7QUFDZCxRQUNFLE1BQU0sV0FBVywyREFDakIsT0FBTyxNQUFNLGFBQWEsWUFDMUIsQ0FBQyxpQkFBaUIsS0FBSyxNQUFNLFFBQVE7QUFFckMsWUFBTSxJQUFJLE1BQU0sb0NBQW9DLE9BQU8sTUFBTSxJQUFJLENBQUMsRUFBRTtBQUMxRSxVQUFNLFFBQVEsT0FBTyxNQUFNLE1BQU0sb0JBQW9CLEdBQ25ELFVBQVUsT0FBTyxNQUFNLFNBQVMsdUJBQXVCO0FBQ3pELFVBQU0sT0FBTyxHQUFHLEtBQUssSUFBSSxPQUFPO0FBQ2hDLFdBQU8sU0FBUyxtQ0FBbUMsS0FBSyxJQUFJLElBQUksSUFBSSxJQUFJLE1BQU0sUUFBUSxHQUFHLFNBQVMsSUFBSSxFQUFFO0FBQUEsRUFDMUcsQ0FBQztBQUNMO0FBRU8sU0FBUyxrQkFBa0IsTUFBYztBQUM5QyxRQUFNLE9BQU8sVUFBVSxLQUFLLE1BQU0sU0FBUyxDQUFDO0FBQzVDLFNBQU8sUUFBUSxLQUFLLFNBQVMsOEJBQThCLEVBQUU7QUFBQSxJQUFRLENBQUMsVUFDcEU7QUFBQSxNQUNFLEdBQUksTUFBTSxVQUFVLFNBQVksQ0FBQyxJQUFJLENBQUMsT0FBTyxNQUFNLE9BQU8sNkJBQTZCLENBQUM7QUFBQSxNQUN4RixHQUFHLFFBQVEsTUFBTSxVQUFVLENBQUMsR0FBRyx1QkFBdUI7QUFBQSxJQUN4RCxFQUFFLFFBQVEsQ0FBQyxVQUFVO0FBQ25CLFlBQU0sT0FBTztBQUFBLFFBQ1gsS0FBSyxPQUFPLE1BQU0sS0FBSyw2QkFBNkI7QUFBQSxRQUNwRCxNQUFNLE9BQU8sTUFBTSxNQUFNLDhCQUE4QjtBQUFBLE1BQ3pEO0FBQ0EsWUFBTSxPQUFPLFNBQVMsSUFBSSxJQUFJLEtBQUssR0FBRyxFQUFFLFFBQVE7QUFDaEQsWUFBTSxXQUNKLENBQUMsS0FBSyxTQUFTLE1BQU0sS0FBSyxLQUFLLFNBQVMsVUFBVSxJQUM5QyxDQUFDLGFBQWEsYUFBYSxJQUMzQixDQUFDLE9BQU8sT0FBTyxFQUNaLE9BQU8sQ0FBQyxTQUFTLElBQUksT0FBTyxpQkFBaUIsU0FBUyxRQUFRLFdBQVcsU0FBUyxFQUFFLEVBQUUsS0FBSyxJQUFJLENBQUMsRUFDaEcsSUFBSSxDQUFDLFNBQVMsU0FBUyxJQUFJLEVBQUU7QUFDdEMsVUFBSSxDQUFDLFNBQVMsT0FBUSxRQUFPLENBQUM7QUFDOUIsVUFBSSxDQUFDLHdCQUF3QixLQUFLLEtBQUssSUFBSSxFQUFHLE9BQU0sSUFBSSxNQUFNLG9DQUFvQyxJQUFJLEVBQUU7QUFDeEcsYUFBTyxDQUFDLFNBQVMsS0FBSyxLQUFLLElBQUksS0FBSyxLQUFLLE1BQU0sQ0FBQyxDQUFDLEdBQUcsVUFBVSxJQUFJLElBQUksUUFBUSxDQUFDO0FBQUEsSUFDakYsQ0FBQztBQUFBLEVBQ0g7QUFDRjtBQUVPLFNBQVMsb0JBQW9CLE1BQWM7QUFDaEQsU0FBTyxDQUFDLEtBQUssU0FBUyxjQUFjLEVBQUUsUUFBUSxDQUFDLGNBQWM7QUFDM0QsVUFBTSxPQUFPLEtBQUssTUFBTSxTQUFTO0FBQ2pDLFFBQUksQ0FBQyxXQUFXLEtBQUssTUFBTSxlQUFlLENBQUMsRUFBRyxRQUFPLENBQUM7QUFDdEQsVUFBTSxPQUFPLE9BQU8sS0FBSyxNQUFNLEtBQUssTUFBTSxlQUFlLENBQUMsR0FBRyx1QkFBdUI7QUFDcEYsVUFBTSxZQUFZLGFBQWEsS0FBSyxNQUFNLEtBQUssTUFBTSwwQkFBMEIsQ0FBQyxHQUFHLDRCQUE0QjtBQUMvRyxXQUFPO0FBQUEsTUFDTCxHQUFHLFFBQVEsS0FBSyxVQUFVLDJCQUEyQjtBQUFBLE1BQ3JELEdBQUcsUUFBUSxLQUFLLGNBQWMsR0FBRywrQkFBK0I7QUFBQSxJQUNsRSxFQUNHLElBQUksQ0FBQyxXQUFXLEVBQUUsT0FBTyxNQUFNLE9BQU8sTUFBTSxNQUFNLCtCQUErQixFQUFFLEVBQUUsRUFDckYsT0FBTyxDQUFDLEVBQUUsS0FBSyxNQUFNLEtBQUssU0FBUyxNQUFNLEVBQ3pDLElBQUksQ0FBQyxFQUFFLE9BQU8sS0FBSyxPQUFPO0FBQUEsTUFDekIsTUFBTSxPQUFPLE1BQU0sTUFBTSwrQkFBK0I7QUFBQSxNQUN4RCxTQUFTLE9BQU8sTUFBTSxTQUFTLGtDQUFrQztBQUFBLE1BQ2pFO0FBQUEsSUFDRixFQUFFLEVBQ0QsSUFBSSxDQUFDLFVBQVU7QUFDZCxZQUFNLFlBQ0osTUFBTSxLQUFLLGNBQWMsVUFBYSxNQUFNLEtBQUssY0FBYyxPQUMzRCxLQUNBLE9BQU8sTUFBTSxLQUFLLFdBQVcsZ0NBQWdDO0FBQ25FLFlBQU0sTUFBTSxHQUFHLE1BQU0sSUFBSSxJQUFJLE1BQU0sT0FBTyxJQUFJLFNBQVM7QUFDdkQsWUFBTSxTQUFTLFVBQVUsR0FBRztBQUM1QixVQUFJLENBQUMsVUFBVSxDQUFDLGlCQUFpQixLQUFLLE1BQU0sRUFBRyxPQUFNLElBQUksTUFBTSx3Q0FBd0MsR0FBRyxFQUFFO0FBQzVHLGFBQU87QUFBQSxRQUNMLE9BQU8sTUFBTSxLQUFLLEtBQUssc0JBQXNCO0FBQUEsUUFDN0MsSUFBSSxNQUFNO0FBQUEsUUFDVixZQUFZLGNBQWMsTUFBTSxnQkFBZ0IsU0FBUyxJQUFJLE1BQU0sSUFBSSxJQUFJLE1BQU07QUFBQSxNQUNuRjtBQUFBLElBQ0YsQ0FBQztBQUFBLEVBQ0wsQ0FBQztBQUNIO0FBR08sU0FBUyxtQkFBbUIsTUFBYyxlQUF3QjtBQUN2RSxRQUFNLFNBQTBCLENBQUM7QUFDakMsUUFBTSxlQUF1QyxDQUFDO0FBQzlDLGFBQVcsQ0FBQyxNQUFNLFVBQVUsT0FBTyxLQUFLO0FBQUEsSUFDdEM7QUFBQSxNQUNFO0FBQUEsTUFDQTtBQUFBLE1BQ0EsQ0FBQyxnQkFBZ0Isa0JBQWtCLHVCQUF1QixpQkFBaUIsUUFBUTtBQUFBLElBQ3JGO0FBQUEsSUFDQSxDQUFDLGNBQWMsa0JBQWtCLENBQUMsY0FBYyxZQUFZLENBQUM7QUFBQSxJQUM3RCxDQUFDLFdBQVcsbUJBQW1CLENBQUMsa0JBQWtCLFNBQVMsQ0FBQztBQUFBLElBQzVELENBQUMsZ0JBQWdCLGlCQUFpQixDQUFDLFdBQVcsZ0JBQWdCLGdCQUFnQixDQUFDO0FBQUEsSUFDL0U7QUFBQSxNQUNFO0FBQUEsTUFDQSxDQUFDQyxVQUNDLENBQUMsR0FBRyxhQUFhQSxLQUFJLEVBQUUsUUFBUSxFQUFFLElBQUksQ0FBQyxDQUFDLE1BQU0sS0FBSyxNQUFNLFNBQVMsTUFBTSxLQUFLLElBQUksTUFBTSxNQUFNLEdBQUcsUUFBUSxJQUFJLEVBQUUsQ0FBQztBQUFBLE1BQ2hIO0FBQUEsSUFDRjtBQUFBLElBQ0E7QUFBQSxNQUNFO0FBQUEsTUFDQSxDQUFDQSxVQUNDLGFBQWFBLEtBQUksRUFBRTtBQUFBLFFBQUksQ0FBQyxVQUN0QixTQUFTLE1BQU0sS0FBSyxxQkFBcUIsS0FBSyxHQUFHLHVCQUF1QixLQUFLLENBQUM7QUFBQSxNQUNoRjtBQUFBLE1BQ0Y7QUFBQSxJQUNGO0FBQUEsSUFDQTtBQUFBLE1BQ0U7QUFBQSxNQUNBLENBQUNBLFVBQ0MsZ0JBQWdCQSxLQUFJLEVBQUUsUUFBUSxDQUFDLFlBQVk7QUFBQSxRQUN6QyxTQUFTLFFBQVEsS0FBSyxJQUFJLFFBQVEsTUFBTSxHQUFHLHNCQUFzQixPQUFPLENBQUM7QUFBQSxRQUN6RSxHQUFJLFFBQVEsV0FDUixDQUFDLFNBQVMsUUFBUSxTQUFTLEtBQUssSUFBSSxRQUFRLFNBQVMsTUFBTSxHQUFHLHVCQUF1QixPQUFPLENBQUMsQ0FBQyxJQUM5RixDQUFDO0FBQUEsUUFDTCxHQUFJLFFBQVEsWUFDUixDQUFDLFNBQVMsUUFBUSxVQUFVLEtBQUssSUFBSSxRQUFRLFVBQVUsTUFBTSxHQUFHLHNCQUFzQixPQUFPLElBQUksTUFBTSxDQUFDLElBQ3hHLENBQUM7QUFBQSxNQUNQLENBQUM7QUFBQSxNQUNIO0FBQUEsSUFDRjtBQUFBLElBQ0EsQ0FBQyxtQ0FBbUMsa0JBQWtCLENBQUMsV0FBVyxpQ0FBaUMsQ0FBQztBQUFBLElBQ3BHO0FBQUEsTUFDRTtBQUFBLE1BQ0E7QUFBQSxNQUNBO0FBQUEsUUFDRTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsTUFDRjtBQUFBLElBQ0Y7QUFBQSxFQUNGLEdBQVk7QUFDVixRQUFJLENBQUMsV0FBVyxLQUFLLE1BQU0sSUFBSSxDQUFDLEVBQUc7QUFDbkMsV0FBTyxLQUFLLEdBQUcsU0FBUyxJQUFJLENBQUM7QUFDN0IsZUFBVyxVQUFVO0FBQ25CLFVBQUksV0FBVyxLQUFLLE1BQU0sTUFBTSxDQUFDO0FBQy9CLHFCQUFhLE1BQU0sSUFBSSxvQkFBb0IsUUFBUSxhQUFhLEtBQUssTUFBTSxNQUFNLENBQUMsQ0FBQztBQUFBLEVBQ3pGO0FBQ0EsUUFBTSxZQUFZLEtBQUssTUFBTSwyQkFBMkI7QUFDeEQsTUFBSSxXQUFXLFNBQVMsR0FBRztBQUN6QixVQUFNLFFBQVEsbUJBQW1CLEtBQUssTUFBTSxhQUFhLFdBQVcsTUFBTSxDQUFDLENBQUM7QUFDNUUsaUJBQWEsMkJBQTJCLElBQUksT0FBTyxhQUFhLFNBQVMsQ0FBQztBQUMxRSxRQUFJLE1BQU0sbUJBQW1CLEVBQUcsT0FBTSxJQUFJLE1BQU0sb0NBQW9DO0FBQ3BGLGVBQVcsQ0FBQyxNQUFNLFFBQVEsS0FBSyxPQUFPLFFBQVEsTUFBTSxhQUFhLEdBQUc7QUFDbEUsVUFDRSxDQUFDLFFBQ0QsS0FBSyxXQUFXLEdBQUcsS0FDbkIsS0FBSyxTQUFTLElBQUksS0FDbEIsS0FBSyxNQUFNLEdBQUcsRUFBRSxLQUFLLENBQUMsU0FBUyxDQUFDLFFBQVEsU0FBUyxRQUFRLFNBQVMsR0FBRztBQUVyRSxjQUFNLElBQUksTUFBTSxpQ0FBaUM7QUFDbkQsVUFBSSxvQkFBb0IsTUFBTSxhQUFhLEtBQUssTUFBTSxJQUFJLENBQUMsQ0FBQyxNQUFNO0FBQ2hFLGNBQU0sSUFBSSxNQUFNLEdBQUcsSUFBSSxrQ0FBa0M7QUFDM0QsbUJBQWEsSUFBSSxJQUFJO0FBQUEsSUFDdkI7QUFDQSxXQUFPLEtBQUssR0FBRyxNQUFNLE9BQU8sSUFBSSxDQUFDLFVBQVUsU0FBUyxNQUFNLEtBQUssTUFBTSxNQUFNLE1BQU0sYUFBYSxNQUFNLFNBQVMsQ0FBQyxDQUFDO0FBQUEsRUFDakg7QUFDQSxRQUFNLGdCQUFnQixLQUFLLE1BQU0sd0JBQXdCO0FBQ3pELFFBQU0sZUFBZSxLQUFLLE1BQU0sMEJBQTBCO0FBQzFELFFBQU0sV0FBVyxrQkFBa0IsV0FBVyxZQUFZLElBQUksYUFBYSxZQUFZLElBQUk7QUFDM0YsTUFBSSxTQUFVLGNBQWEsMEJBQTBCLElBQUksT0FBTyxRQUFRO0FBQ3hFLFFBQU0sWUFBWSxXQUFXLGFBQWEsSUFDdEMsT0FBTyxLQUFLLE1BQU0sYUFBYSxlQUFlLE1BQU0sQ0FBQyxHQUFHLDJCQUEyQixJQUNuRjtBQUNKLE1BQUksV0FBVztBQUNiLFFBQUksVUFBVSxtQkFBbUIsRUFBRyxPQUFNLElBQUksTUFBTSxrQ0FBa0M7QUFDdEYsaUJBQWEsd0JBQXdCLElBQUksT0FBTyxhQUFhLGFBQWEsQ0FBQztBQUMzRSxlQUFXLENBQUMsTUFBTSxLQUFLLEtBQUssT0FBTztBQUFBLE1BQ2pDLE9BQU8sT0FBTyxVQUFVLGNBQWMsd0JBQXdCLEVBQUUsVUFBVSw0QkFBNEI7QUFBQSxJQUN4RyxHQUFHO0FBQ0QsVUFBSSxDQUFDLEtBQU07QUFDWCxZQUFNLFFBQVEsT0FBTyxPQUFPLDJCQUEyQjtBQUN2RCxZQUFNLFdBQVcsVUFBVSxnQkFBZ0IsS0FBSyxDQUFDO0FBQ2pELFVBQUksU0FBUztBQUNYLGVBQU87QUFBQSxVQUNMO0FBQUEsWUFDRSxPQUFPLE1BQU0sVUFBVSx1QkFBdUI7QUFBQSxZQUM5QyxNQUFNO0FBQUEsWUFDTixhQUFhLEtBQUssV0FBVyxLQUFLLEdBQUcsQ0FBQztBQUFBLFlBQ3RDO0FBQUEsVUFDRjtBQUFBLFFBQ0Y7QUFBQSxJQUNKO0FBQUEsRUFDRjtBQUNBLFFBQU0sZUFBZSxvQkFBSSxJQUEyQjtBQUNwRCxhQUFXLFNBQVMsUUFBUTtBQUMxQixVQUFNLFdBQVcsYUFBYSxJQUFJLE1BQU0sV0FBVztBQUNuRCxRQUFJLFlBQVksS0FBSyxVQUFVLFFBQVEsTUFBTSxLQUFLLFVBQVUsS0FBSztBQUMvRCxZQUFNLElBQUksTUFBTSw4QkFBOEIsTUFBTSxXQUFXLEVBQUU7QUFDbkUsaUJBQWEsSUFBSSxNQUFNLGFBQWEsS0FBSztBQUFBLEVBQzNDO0FBQ0EsU0FBTyxtQkFBbUI7QUFBQSxJQUN4QixnQkFBZ0I7QUFBQSxJQUNoQixlQUFlLE9BQU8sWUFBWSxPQUFPLFFBQVEsWUFBWSxFQUFFLEtBQUssQ0FBQztBQUFBLElBQ3JFLEdBQUksWUFBWSxFQUFFLFdBQVcsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUN2QyxHQUFJLFdBQVcsRUFBRSxVQUFVLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDckMsUUFBUSxDQUFDLEdBQUcsYUFBYSxPQUFPLENBQUMsRUFBRTtBQUFBLE1BQUssQ0FBQyxHQUFHLE1BQzFDLEVBQUUsY0FBYyxFQUFFLGNBQWMsS0FBSyxFQUFFLGNBQWMsRUFBRSxjQUFjLElBQUk7QUFBQSxJQUMzRTtBQUFBLEVBQ0YsQ0FBQztBQUNIOyIsIm5hbWVzIjpbInBsYXRmb3JtcyIsInNoYTI1NiIsInJvb3QiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvbWFuYWdlZC1jaGVjay1pbnB1dHMubWpzIn0=
